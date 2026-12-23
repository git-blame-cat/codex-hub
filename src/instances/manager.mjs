import { spawn } from "node:child_process";
import { once } from "node:events";
import { basename, join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { unlink } from "node:fs/promises";
import pkg from "../../package.json" with { type: "json" };
import { acquire, dataRoot, readJson, writeJson, resolveCodexExecutable, desktopEnvironment, runtimeArgs } from "../platform.mjs";
import { hash, profileFor, freePort, serve, query } from "./local.mjs";
import { confirmRestart, focus, forceQuitOfficial, identity, inspect, legacyRunning, listeners, officialProcess, quitIdle, startDesktop } from "./desktop.mjs";
import { samePath } from "../windows.mjs";
import { configure } from "./config.mjs";
import { cleanRemovedPlatform } from "./cache.mjs";
import { serveModels } from "../providers/server.mjs";

const disabledPath = profile => join(profile.dir, "disabled.json");

export async function control(profile, entry, op) {
  const pid = await identity(entry.worker);
  if (!pid || pid.started !== entry.workerStarted) throw new Error("兼容进程已离线");
  const matches = pid.executable ? samePath(pid.executable, entry.workerPath)
    : (pid.command + " ").includes(entry.workerPath + " ");
  if (!matches) throw new Error("兼容进程路径已变化");
  const owners = await listeners(entry.apiPort);
  if (owners.length !== 1 || owners[0] !== entry.worker) throw new Error("平台端口归属已变化");
  const request = { version: 1, requestId: randomUUID(), boot: entry.boot, op };
  const result = await query(profile.socket, request);
  if (!result.ok || result.requestId !== request.requestId || result.boot !== entry.boot) throw new Error("平台控制协议不兼容");
  return result;
}

export class Instances {
  constructor(models) {
    this.models = models;
    this.opening = new Map();
    this.models.onDisable = id => this.disable(id);
  }

  async current(id) {
    const profile = await profileFor(id);
    const old = await readJson(profile.file);
    if (old && old.id !== id) throw new Error("实例索引冲突");
    if (id === "official") {
      const current = await officialProcess();
      if (!current) return null;
      const owned = current.pid === old?.pid && current.started === old.started;
      const entry = { ...current, id, boot: owned ? old.boot : current.pid + "-" + current.started,
        status: owned ? "官方原生" : "外部启动，配置未核实" };
      return inspect(profile, entry);
    }
    const entry = await inspect(profile, old);
    if (!entry) {
      // 进程身份已由 inspect 核对，旧 PID 可能被复用。启动和退出期间由平台锁保护。
      const release = acquire(profile.lock);
      if (!release) throw new Error("平台正在启动或退出");
      release();
      return null;
    }
    try {
      const disabled = await readJson(disabledPath(profile));
      const info = await control(profile, entry, disabled ? "disable" : "status");
      entry.status = info.disabled ? "已停用" : "运行中";
      entry.busy = info.busy;
    } catch { entry.status = "连接中断"; }
    return entry;
  }

  get platforms() {
    return [{ id: "official", name: "官方", enabled: true }, ...this.models.settings.platforms];
  }

  async list() {
    return Promise.all(this.platforms.map(async ({ id, name, revision, enabled }) => {
      try {
        const entry = await this.current(id);
        const pending = entry && revision !== undefined && entry.revision !== revision;
        return { id, name, enabled, entry, state: !entry ? "未启动" : entry.status +
          (pending ? " · 待重新打开" : "") + (!entry.attached ? " · 未连接面板" : "") };
      } catch { return { id, name, enabled, state: "启动中或归属待确认" }; }
    }));
  }

  open(id, { fromLauncher = false } = {}) {
    if (!this.opening.has(id)) this.opening.set(id, this.start(id, fromLauncher).finally(() => this.opening.delete(id)));
    return this.opening.get(id);
  }

  async start(id, fromLauncher) {
    const profile = await profileFor(id);
    let current = await this.current(id);
    // 刚启动的桌面可能尚未开始监听，手动打开时等它就绪后再决定是否询问重启。
    if (fromLauncher && id === "official" && current?.port && !current.attached) {
      await delay(1500);
      current = await this.current(id);
    }
    if (!await readJson(join(profile.dir, "usage-start.json"))) {
      await writeJson(join(profile.dir, "usage-start.json"), Date.now());
    }
    if (current) {
      if (!fromLauncher || id !== "official" || current.attached) {
        await focus(profile, current);
        return current;
      }
      const app = basename(current.executable, ".exe");
      const message = app + " 的调试端口不可用，Codex Hub 无法连接。是否强制重启 " + app + " 并使用新的本机调试端口？" +
        "\n\n这会立即中断官方窗口中的任务，未保存的内容可能丢失。";
      if (!await confirmRestart(message)) return current;
    }
    const boot = randomUUID();
    if (id === "official") {
      const executable = await resolveCodexExecutable(current?.executable);
      if (await legacyRunning()) throw new Error("请先正常退出旧注入器");
      const port = await freePort();
      if (current && !await forceQuitOfficial(profile, current)) return current;
      const { entry } = await startDesktop(executable, profile, port, desktopEnvironment());
      await writeJson(profile.file, { ...entry, boot, version: pkg.version });
      return { ...entry, boot };
    }
    const platform = this.models.settings.platforms.find(item => item.id === id);
    if (!platform?.enabled || this.models.readOnly) throw new Error("请先启用平台");
    const disabled = await readJson(disabledPath(profile));
    if (disabled && disabled.revision >= platform.revision) throw new Error("停用尚待确认，请重新保存平台");
    if (disabled) await unlink(disabledPath(profile));
    const reserved = (await this.list()).flatMap(item => item.entry?.apiPort ? [item.entry.apiPort] : []);
    const child = spawn(process.execPath, [...runtimeArgs, "--provider"], {
      detached: true, windowsHide: true, cwd: dataRoot, env: desktopEnvironment({}), stdio: ["pipe", "ignore", "ignore"],
    });
    child.stdin.on("error", () => {});
    await once(child, "spawn");
    child.stdin.end(JSON.stringify({ boot, platform, reserved }));
    child.unref();
    for (let i = 0; i < 100; i++) {
      await delay(200);
      const entry = await readJson(profile.file);
      if (entry?.boot === boot && entry.status === "ready") return entry;
      if (child.exitCode != null || child.signalCode) throw new Error("平台启动失败，请核对本地配置与官方策略");
    }
    throw new Error("平台仍在启动或归属待确认，未启动第二份");
  }

  async pendingDisable(id) {
    const current = this.models.settings.platforms.find(item => item.id === id);
    if (!current) return false;
    const pending = await readJson(disabledPath(await profileFor(id)));
    return !!pending && pending.revision >= current.revision;
  }

  async disable(id) {
    const profile = await profileFor(id);
    const platform = this.models.settings.platforms.find(item => item.id === id);
    if (!platform) throw new Error("找不到平台");
    await writeJson(disabledPath(profile), { revision: platform.revision });
    this.models.cancelPlatform(id);
    await this.opening.get(id)?.catch(() => {});
    const entry = await this.current(id);
    if (entry && entry.status !== "已停用") throw new Error("已禁止新开，原实例停用待确认");
  }

  async restart(id, boot, threadId, beforeOpen) {
    const profile = await profileFor(id);
    const current = await this.current(id);
    if (!current?.attached || current.boot !== boot || current.busy || current.status === "连接中断") {
      throw new Error("有活动请求或未能确认目标，已取消重启");
    }
    await quitIdle(profile, current, threadId);
    if (beforeOpen) {
      try { await beforeOpen(); }
      catch (error) {
        // 用户已要求重新打开。交接失败仍用该桌面现有的官方凭据，绝不回写旧副本。
        await this.open(id);
        throw error;
      }
    }
    if (profile.desktop) {
      for (let i = 0; i < 50; i++) {
        const release = acquire(profile.lock);
        if (release) { release(); break; }
        await delay(100);
      }
    }
    return this.open(id);
  }
}

// 只有本平台桌面持有模型连接。面板退出或升级不影响此进程。
export async function runProvider() {
  let payload = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    payload += chunk;
    if (payload.length > 16 * 1024 * 1024) throw new Error("平台配置过大");
  }
  const { boot, platform, reserved } = JSON.parse(payload);
  payload = "";
  const profile = await profileFor(platform.id);
  if (!profile.desktop) throw new Error("官方实例不使用兼容进程");
  const release = acquire(profile.lock);
  if (!release) return;
  let models, server, disabled = false;
  const check = async () => {
    const current = await readJson(join(dataRoot, "extra-model-settings.json"));
    const saved = current?.platforms?.find(item => item.id === platform.id);
    if (disabled || await readJson(disabledPath(profile)) || !saved?.enabled || saved.revision !== platform.revision) {
      throw new Error("平台配置已变化");
    }
  };
  try {
    await check();
    if (await inspect(profile, await readJson(profile.file))) throw new Error("原桌面仍在运行");
    const executable = await resolveCodexExecutable();
    models = await serveModels(platform, profile, reserved);
    const env = desktopEnvironment(profile, models.token);
    await configure(executable, profile, platform, models.port, env);
    await check();
    server = await serve(profile.socket, async request => {
      if (request.boot !== boot || request.version !== 1 || !["status", "disable"].includes(request.op)) return { ok: false };
      if (request.op === "disable") { disabled = true; models.disable(); }
      return { ok: true, requestId: request.requestId, boot, disabled, busy: models.busy };
    });
    const started = await startDesktop(executable, profile, await freePort(), env);
    const entry = { ...started.entry, boot, revision: platform.revision, worker: process.pid,
      workerStarted: (await identity(process.pid)).started, workerPath: process.execPath,
      apiPort: models.port, version: pkg.version };
    await writeJson(profile.file, { ...entry, status: "starting" });
    try {
      await check();
      models.enable();
    } catch { disabled = true; models.disable(); }
    await writeJson(profile.file, { ...entry, status: "ready" });
    await started.waitForExit();
    if ((await readJson(profile.file))?.boot === boot) await unlink(profile.file);
  } finally {
    server?.close();
    models?.close();
    release();
  }
  // 面板可能已经退出，平台进程只接手已登记的删除操作。
  if (disabled) await cleanRemovedPlatform(hash(profile.id)).catch(() => {});
}
