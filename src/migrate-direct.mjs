import { lstat, readdir, rename } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { acquire, dataRoot, previousRoot, readJson, verifyPrivateDir, writeJson } from "./platform.mjs";
import { hash } from "./instances/local.mjs";
import { identity } from "./instances/desktop.mjs";
import { isRegular, previousDesktopRunning } from "./windows.mjs";

const windows = process.platform === "win32";
const marker = join(dataRoot, "migration.json");
const files = [
  "login", "instances", "extra-model-settings.json", "balance.json", "usd-cny-exchange-rate.json",
  "actions.sqlite", "actions.sqlite-journal", "actions.sqlite-wal", "actions.sqlite-shm",
];

export class MigrationError extends Error {}

async function stat(path) {
  return lstat(path).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
}

async function profiles(root) {
  const base = join(root, "instances");
  if (!await stat(base)) return [];
  await verifyPrivateDir(base);
  const paths = [];
  for (const name of await readdir(base)) {
    if (/^[0-9a-f]{64}$/.test(name) && name !== hash("official")) {
      paths.push(await verifyPrivateDir(join(base, name)));
    }
  }
  return paths;
}

async function tryLock(path) {
  if (await stat(path) && !await isRegular(path)) throw new MigrationError("旧版锁文件路径异常，已暂停迁移。");
  return acquire(path);
}

// 平台兼容进程独立于面板，仍可能持有会话、数据库或模型连接。
async function requireIdlePlatforms() {
  for (const dir of await profiles(previousRoot)) {
    const unlock = await tryLock(join(dir, "owner.lock"));
    if (!unlock) throw new MigrationError("请等旧版第三方平台任务完成，正常退出对应平台窗口后再打开 Codex Hub。");
    try {
      const entry = await readJson(join(dir, "runtime.json"));
      const active = entry?.pid && await identity(entry.pid);
      if (active && active.started === entry.started) {
        throw new MigrationError("旧版第三方窗口仍在使用会话目录，请正常退出该窗口后再打开 Codex Hub。");
      }
    } finally { unlock(); }
  }
}

// 只迁移专用平台自己的会话索引。官方 ~/.codex、对话内容和外部路径保持原样。
async function relocateSessions() {
  for (const dir of await profiles(dataRoot)) {
    const sqlite = join(dir, "sqlite");
    if (!await stat(sqlite)) continue;
    await verifyPrivateDir(sqlite);
    const oldHome = join(previousRoot, relative(dataRoot, dir), "codex");
    for (const name of await readdir(sqlite)) {
      if (!/^state_\d+\.sqlite$/.test(name)) continue;
      const path = join(sqlite, name);
      if (!await isRegular(path) || (await lstat(path)).nlink !== 1) throw new MigrationError("第三方会话索引路径异常，已暂停迁移。");
      const db = new DatabaseSync(path);
      try {
        if (!db.prepare("PRAGMA table_info(threads)").all().some(column => column.name === "rollout_path")) continue;
        db.exec("BEGIN IMMEDIATE");
        const update = db.prepare("UPDATE threads SET rollout_path=? WHERE id=? AND rollout_path=?");
        for (const { id, rollout_path: value } of db.prepare("SELECT id, rollout_path FROM threads").all()) {
          if (typeof value !== "string" || !isAbsolute(value)) continue;
          const prefix = windows && value.startsWith("\\\\?\\") ? "\\\\?\\" : "";
          const suffix = relative(oldHome, value.slice(prefix.length));
          if (suffix.startsWith("sessions" + sep) || suffix.startsWith("archived_sessions" + sep)) {
            update.run(prefix + join(dir, "codex", suffix), id, value);
          }
        }
        db.exec("COMMIT");
      } finally { db.close(); }
    }
  }
}

async function transfer(state) {
  const source = new Set(await readdir(previousRoot));
  const target = new Set(await readdir(dataRoot));
  const names = state ? state.files : files.filter(name => source.has(name));
  if (!Array.isArray(names) || names.some(name => !files.includes(name)) || new Set(names).size !== names.length ||
      files.some(name => (source.has(name) && target.has(name)) ||
        (target.has(name) && !state) || names.includes(name) !== (target.has(name) || source.has(name)))) {
    throw new MigrationError("新旧目录中的数据有冲突，已停止迁移，不会覆盖任一份数据。");
  }
  for (const name of names) {
    const path = join(source.has(name) ? previousRoot : dataRoot, name);
    if (name === "instances" || name === "login") await verifyPrivateDir(path);
    else if (!await isRegular(path)) throw new MigrationError("旧版数据文件路径异常，已暂停迁移。");
  }
  // 先记下完整清单，单项在同卷改名。崩溃重开时从仍在源目录的项目继续。
  if (!state) await writeJson(marker, { phase: "moving", files: names });
  for (const name of names) {
    if (!source.has(name)) continue;
    const destination = join(dataRoot, name);
    if (await stat(destination)) throw new MigrationError("目标位置已有数据，已停止迁移，请核对新旧目录。");
    await rename(join(previousRoot, name), destination);
  }
  await relocateSessions();
  await writeJson(marker, { phase: "complete" });
}

// Windows Store 的桌面副本可能仍在使用。下次启动再收尾，绝不结束桌面进程。
async function archivePrevious() {
  const desktop = join(previousRoot, "desktop");
  if (windows && await stat(desktop)) {
    await verifyPrivateDir(desktop);
    if (await previousDesktopRunning()) return;
    if (!await stat(join(dataRoot, "desktop"))) await rename(desktop, join(dataRoot, "desktop"));
  }
  // 隔离旧版本指针、运行包、锁和 IPC 文件，Hub 启动器不会执行它们。
  const archive = join(dataRoot, "previous-runtime");
  if (!await stat(archive) && !(await readdir(previousRoot)).some(name => files.includes(name))) {
    await rename(previousRoot, archive);
  }
}

async function previousEntries() {
  const root = await stat(previousRoot);
  if (!root) return null;
  if (!root.isDirectory()) throw new MigrationError("旧版数据目录路径异常，请核对目录后再试。");
  return readdir(previousRoot);
}

async function migrate(replace) {
  const state = await readJson(marker);
  if (state && !["moving", "complete"].includes(state.phase)) throw new MigrationError("迁移记录异常，已保留原数据。");
  const old = await previousEntries();
  if (!old?.length) {
    if (state?.phase === "moving") throw new MigrationError("找不到正在迁移的旧目录，请恢复原目录后重试。");
    return;
  }
  if (!state && !old.includes("panel.lock") && !files.some(name => old.includes(name))) return;
  await verifyPrivateDir(previousRoot);
  const complete = state?.phase === "complete";
  if (complete && files.some(name => old.includes(name))) {
    throw new MigrationError("迁移后旧版又生成了数据。请先核对两份目录，已保留双方文件。");
  }
  if (!state && (await readdir(dataRoot)).some(name => files.includes(name))) {
    throw new MigrationError("新旧目录都已有数据，已停止迁移，不会覆盖任一份数据。");
  }
  const releaseUpdate = await tryLock(join(previousRoot, "update.lock"));
  if (!releaseUpdate) throw new MigrationError("旧版正在更新，请稍后重新打开 Codex Hub。");
  let releasePanel;
  try {
    if (!complete) await requireIdlePlatforms();
    const lock = join(previousRoot, "panel.lock");
    releasePanel = await tryLock(lock);
    if (!releasePanel && !complete) {
      const ipc = windows ? join(previousRoot, "ipc") : "/private/tmp/cqi1-" + process.getuid();
      await verifyPrivateDir(ipc);
      await replace(join(ipc, "panel.sock"));
      for (let i = 0; i < 100 && !releasePanel; i++) {
        await delay(100);
        releasePanel = await tryLock(lock);
      }
    }
    if (!releasePanel) throw new MigrationError("旧版面板仍在运行，请稍后重新打开 Codex Hub。");
    if (!complete) {
      await requireIdlePlatforms();
      await transfer(state);
    }
  } finally {
    releasePanel?.();
    releaseUpdate();
  }
  await archivePrevious().catch(() => {});
}

export async function migratePrevious(replace) {
  const unlock = await tryLock(join(dataRoot, "migration.lock"));
  if (!unlock) throw new MigrationError("另一窗口正在迁移数据，请稍后重新打开 Codex Hub。");
  try { await migrate(replace); }
  finally { unlock(); }
}

// 旧开发版热重载也会创建候选进程，禁止绕过显式启动在新目录初始化空账号库。
export async function requireMigrationComplete() {
  const state = await readJson(marker);
  if (state?.phase === "moving" || (!state && (await previousEntries())?.length)) {
    throw new MigrationError("请重新打开开发版入口以迁移旧版数据。");
  }
}
