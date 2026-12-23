import { open, readdir, stat } from "node:fs/promises";
import { join, resolve, toNamespacedPath } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { inspectThreadHistoryStore, locateHistoryDatabases } from "./lifecycle-history-store.mjs";

// 只检查即将退出的桌面。面板重载不改变桌面启动时间，长任务也不会按天过期。
export async function requireIdleDesktop(profile, desktopStartedAt, threadId) {
  const files = await collectRolloutFiles(join(profile.home, "sessions")).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const indexedPaths = await currentRolloutPaths(profile.sqlite);
  for (const path of files) {
    // 崩溃可能没写结束事件，启动前就停止写入的会话不属于本次桌面。
    if ((await stat(path)).mtimeMs < desktopStartedAt) continue;
    const current = indexedPaths.get(rolloutThreadId(path));
    if (current && toNamespacedPath(resolve(current)) !== toNamespacedPath(resolve(path))) {
      // 恢复会话可能留下旧副本。只有索引指向的新文件确实存在时才忽略它。
      await stat(current);
      continue;
    }
    if (await hasActiveTurn(path)) throw new Error("仍有任务在运行，请完成后再试");
  }

  // 回答结束后还要等当前会话写入官方历史，避免重启丢失最后一条回复。
  const rolloutPath = indexedPaths.get(threadId);
  if (!rolloutPath) return;
  const history = await inspectThreadHistoryStore({ sqliteHome: profile.sqlite, threadId, rolloutPath });
  if (!history.healthy) throw new Error("会话历史仍在落盘，请稍后再试");
}

function rolloutThreadId(path) {
  return String(path ?? "").split(/[\\/]/).pop()
    .match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i)?.[0] ?? null;
}

async function currentRolloutPaths(sqliteHome) {
  const { state } = await locateHistoryDatabases(sqliteHome);
  if (!state) return new Map();
  const database = new DatabaseSync(state, { readOnly: true });
  try {
    return new Map(database.prepare("SELECT id, rollout_path FROM threads").all()
      .map(row => [row.id, row.rollout_path]));
  } finally {
    database.close();
  }
}

async function hasActiveTurn(path) {
  const chunkSize = 256 * 1024;
  const handle = await open(path, "r");
  try {
    let end = (await handle.stat()).size;
    let suffix = Buffer.alloc(0);
    while (end > 0) {
      const start = Math.max(0, end - chunkSize);
      const chunk = Buffer.alloc(end - start);
      await handle.read(chunk, 0, chunk.length, start);
      const combined = Buffer.concat([chunk, suffix]);
      const firstNewline = start === 0 ? -1 : combined.indexOf(0x0a);
      const complete = start === 0
        ? combined
        : firstNewline < 0 ? Buffer.alloc(0) : combined.subarray(firstNewline + 1);
      const lines = complete.toString("utf8").split(/\r?\n/);
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const state = latestTurnStateFromLine(lines[index]);
        if (state !== undefined) return state;
      }
      suffix = start === 0
        ? Buffer.alloc(0)
        : firstNewline < 0 ? combined : combined.subarray(0, firstNewline);
      end = start;
    }
    return false;
  } finally {
    await handle.close();
  }
}

function latestTurnStateFromLine(line) {
  if (!line) return undefined;
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    return undefined;
  }
  const payload = record?.type === "event_msg" ? record.payload : null;
  if (payload?.type === "task_started" && payload.turn_id) return true;
  if (payload?.type === "task_complete" || payload?.type === "turn_aborted") return false;
}

async function collectRolloutFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await collectRolloutFiles(path));
    else if (entry.isFile() && entry.name.endsWith(".jsonl")) files.push(path);
  }
  return files;
}
