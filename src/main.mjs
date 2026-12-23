#!/usr/bin/env node
import { basename, join } from "node:path";
import { once } from "node:events";
import { isSea } from "node:sea";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import pkg from "../package.json" with { type: "json" };
import { acquire, dataRoot, privateDir, readJson, writeJson } from "./platform.mjs";
import { panelSocket, query, serve, profileFor, socketRoot } from "./instances/local.mjs";
import { inspect, legacyRunning, stopLegacyInjector } from "./instances/desktop.mjs";
import { current, executable, pointerPath, newer } from "./updater/release.mjs";
import { showLaunchError, retirePreviousInstaller } from "./windows.mjs";
import { migratePrevious, MigrationError, requireMigrationComplete } from "./migrate-direct.mjs";
import { CdpClient, pages } from "./cdp-client.mjs";

const panelLock = join(dataRoot, "panel.lock");
const updateLock = join(dataRoot, "update.lock");
const role = process.argv[2] ?? (isSea() && process.platform === "win32" ? "--explicit-start" : null);
const version = pkg.version;

class LaunchError extends Error {}

function windowsLaunchMessage(error) {
  // 外部命令的原始异常可能包含整段脚本和用户路径，只显示已知原因。
  if (error instanceof LaunchError || error instanceof MigrationError) return error.message;
  if (error.message?.startsWith("无法确认数据目录归属")) return "无法确认数据目录的所有者。请用原来的 Windows 账号打开面板。";
  if (error.message?.startsWith("未能确认数据目录的私有权限")) return "无法确认数据目录的私有权限。请检查当前用户对应用数据目录的访问权限。";
  if (error.message === "私有目录真实路径不符合要求") return "应用数据目录路径异常，请检查是否使用了目录链接。";
  if (error.code === "EACCES" || error.code === "EPERM") return "Windows 拒绝访问，请检查当前用户对应用及数据目录的权限。";
  if (error.errcode === 5 || error.errcode === 6) return "面板数据库正被占用，请稍后重新打开面板。";
  const code = /^[A-Z][A-Z0-9_]{1,39}$/.test(error.code) ? "（" + error.code + "）" : "";
  return "面板启动失败" + code + "，请稍后重试。";
}

async function reportLaunchError(message) {
  console.error(message);
  if (process.platform === "win32" && isSea() && (role === "--explicit-start" || role === "--installed")) {
    await showLaunchError(message);
  }
}

async function startPanel(explicit, release, expectedPages = [], previousWidget) {
  const { Panel } = await import("./panel.mjs");
  const panel = new Panel();
  if (previousWidget) panel.widget = previousWidget;
  let ending = false, listener;
  async function close(replace) {
    if (ending) return;
    ending = true;
    for (const signal of ["SIGTERM", "SIGINT"]) process.off(signal, shutdown);
    if (listener) await new Promise(resolve => listener.close(resolve));
    await panel.close(replace);
    release();
  }
  listener = await serve(panelSocket, async request => {
    if (request.op === "quota") return { ok: true, windows: panel.accounts.manager.getViewModel().windows };
    if (request.op === "status") return {
      ok: true, version, pid: process.pid, dev: !isSea(), ready: !!panel.started, attached: panel.pages.connections.size,
      instances: panel.choices.map(({ name, state }) => ({ name, state })),
      message: panel.message("official") || undefined,
    };
    if (!panel.started || panel.paused) return { ok: false, reason: "busy" };
    if (request.op === "focus") {
      void panel.openFromLauncher();
      return { ok: true };
    }
    if (request.op !== "replace" || (request.pid !== undefined && request.pid !== process.pid)) {
      return { ok: false, reason: "changed" };
    }
    if (ending || panel.updater.pending || panel.busy) return { ok: false, reason: "busy" };
    if (!await panel.freeze()) return { ok: false, reason: "pending" };
    setImmediate(() => void close(true).then(() => process.exit(0)));
    return { ok: true };
  });
  panel.handoff = (file, next) => handoff(panel, file, next, () => close(true));
  function shutdown() { if (!ending) void close(false).finally(() => process.exit(0)); }
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, shutdown);
  await panel.start(explicit, expectedPages);
  return { panel, close, shutdown };
}

function childProgram(path, option, ipc = false) {
  const proc = spawn(path, [option], { detached: true, windowsHide: true, cwd: dataRoot,
    stdio: ipc ? ["ignore", "ignore", "ignore", "ipc"] : "ignore" });
  if (!ipc) proc.unref();
  return proc;
}

async function acknowledgement(proc, expected) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const [msg] = await Promise.race([
      once(proc, "message", { signal: controller.signal }),
      once(proc, "disconnect", { signal: controller.signal }).then(() => { throw new Error("交接连接中断"); }),
    ]);
    if (msg.phase !== expected) throw new Error("交接阶段不匹配");
    return msg;
  } finally { clearTimeout(timeout); controller.abort(); }
}

async function handoffState(panel) {
  const instances = await panel.instances.list();
  if (instances.some(item => item.state === "启动中或归属待确认")) return null;
  const running = instances.filter(item => item.entry?.worker).map(item => item.entry);
  const targets = [...panel.pages.connections.values()].map(({ entry, key }) => ({ entry, key }));
  return { targets, running };
}

// 旧面板负责协调。候选进程在提交前不领取操作、不刷新账号、不打开模型服务。
async function handoff(panel, file, next, close) {
  const state = await handoffState(panel);
  if (!state) throw new Error("已有实例归属未确认");
  const child = childProgram(file, "--candidate", true);
  let released = false;
  try {
    const hello = await acknowledgement(child, "hello");
    if (hello.version !== next) throw new Error("候选版本不符");
    child.send({ phase: "check", ...state });
    await acknowledgement(child, "prepared");
    await close();
    released = true;
    child.send({ phase: "acquire" });
    await acknowledgement(child, "owned");
    await writeJson(pointerPath, { version: next, previous: version });
    child.send({ phase: "commit" });
    await acknowledgement(child, "active");
    if (child.connected) child.disconnect();
    child.unref();
    process.exit(0);
  } catch (error) {
    if (child.connected) child.disconnect();
    if (!released) throw error;
    if (child.exitCode == null && !child.signalCode) await Promise.race([once(child, "exit"), delay(1000)]);
    const lock = acquire(panelLock);
    if (!lock) process.exit(0);
    await writeJson(pointerPath, { version, previous: null });
    await markFailed(next);
    lock();
    const restored = childProgram(process.execPath, "--restore");
    await once(restored, "spawn");
    process.exit(0);
  }
}

async function markFailed(failed) {
  const path = join(dataRoot, "update.json");
  const prior = await readJson(path, {});
  await writeJson(path, { ...prior, failed, message: "新版未能接管，已恢复上一个可用版本" });
}

async function verifyTargets({ targets, running }) {
  const settings = await readJson(join(dataRoot, "extra-model-settings.json"));
  if (settings && settings.version !== 17) throw new Error("模型设置版本不兼容");
  const login = await readJson(join(dataRoot, "login", "accounts.json"));
  if (login && login.version !== 4) throw new Error("账号库版本不兼容");
  const { control } = await import("./instances/manager.mjs");
  if (await legacyRunning()) throw new Error("旧版重新启动，暂停更新");
  for (const entry of running) {
    const profile = await profileFor(entry.id);
    if (await inspect(profile, entry)) await control(profile, entry, "status");
  }
  const keys = await Promise.all(targets.map(async ({ entry, key }) => {
    const profile = await profileFor(entry.id);
    const active = await inspect(profile, entry);
    if (!active) return;
    if (!active.attached) throw new Error("原有窗口调试通道不可用");
    const page = (await pages(entry.port)).find(item => entry.boot + "/" + item.id === key);
    if (!page) throw new Error("未找到原有页面");
    const client = new CdpClient(page.webSocketDebuggerUrl);
    try {
      await client.connect();
      const { frameTree } = await client.request("Page.getFrameTree");
      if (frameTree?.frame?.url !== page.url) throw new Error("页面已经变更");
    } finally { client.close(); }
    return key;
  }));
  return keys.filter(Boolean);
}

async function candidate() {
  if (!isSea() || !process.send) throw new Error("候选启动缺少交接连接");
  process.send({ phase: "hello", version });
  const { targets, running } = await acknowledgement(process, "check");
  await verifyTargets({ targets, running });
  process.send({ phase: "prepared" });
  await acknowledgement(process, "acquire");
  const release = acquire(panelLock);
  if (!release) throw new Error("面板已有持有者");
  await verifyTargets({ targets, running });
  process.send({ phase: "owned" });
  await acknowledgement(process, "commit").catch(() => {});
  // 初次更新可能尚无版本记录，绝不能把候选自己的内置版本当成已提交。
  if ((await readJson(pointerPath))?.version !== version) { release(); return; }
  await startPanel(false, release);
  if (process.connected) process.send({ phase: "active" });
}

async function openInstalled(path) {
  const child = childProgram(path, "--installed", true);
  try {
    await acknowledgement(child, "active");
  } finally {
    if (child.connected) child.disconnect();
    child.unref();
  }
}

// 开发版的交接只走启动器创建的父子进程通道。旧进程在新面板接入前保留已加载的模块。
async function devSession(session) {
  let unlock, expectedPages, previousWidget;
  if (!session) {
    await Promise.all([import("./panel.mjs"), import("./usage/service.mjs")]);
  }
  async function handle(message) {
    if (message.op === "activate" && !session) {
      const release = acquire(panelLock);
      if (!release) throw new Error("已有其他面板接管");
      session = await startPanel(false, release, expectedPages, previousWidget);
      expectedPages = previousWidget = undefined;
      unlock?.();
      unlock = null;
      return { phase: "active" };
    }
    if (!session && message.op === "check") {
      expectedPages = await verifyTargets(message);
      return { phase: "prepared" };
    }
    if (!session) throw new Error("开发面板未就绪");
    const { panel, close } = session;
    if (message.op === "widget") return { phase: "widget", busy: !await panel.reload() };
    if (message.op === "freeze") {
      if (!await panel.freeze()) return { phase: "freeze", busy: true };
      let state;
      try {
        unlock = acquire(updateLock);
        if (unlock) state = await handoffState(panel);
        return { phase: "freeze", busy: !state, ...state };
      } finally {
        if (!state) {
          unlock?.();
          unlock = null;
          await panel.resume();
        }
      }
    }
    if (message.op === "resume" && unlock) {
      unlock();
      unlock = null;
      await panel.resume();
      return { phase: "active" };
    }
    if (message.op === "release" && unlock && panel.paused) {
      // 若交接失败，恢复先前热加载的页面版本。
      previousWidget = panel.widget;
      await close(!message.resetWidget);
      session = null;
      return { phase: "released" };
    }
    throw new Error("开发面板交接阶段不匹配");
  }

  process.once("disconnect", () => {
    if (session) session.shutdown();
    else process.exit(0);
  });
  process.on("message", async message => {
    try {
      const result = await handle(message);
      if (process.connected) process.send(result);
    } catch (error) {
      if (process.connected) process.send({ error: error.message });
      if (message.op === "activate") process.exit(1);
    }
  });
  if (process.connected) process.send({ phase: session ? "active" : "ready" });
  else process.exit(0);
}

async function panelRequest(request, socket = panelSocket) {
  try { return await query(socket, request); }
  catch { throw new LaunchError("暂时无法连接已运行的面板，请稍后重新打开。"); }
}

async function replacePanel(owner, socket = panelSocket) {
  // 旧版只返回 ok。重试前重新确认版本和面板类型。
  const deadline = Date.now() + 8000;
  for (;;) {
    const result = await panelRequest({ op: "replace", pid: owner.pid ?? null }, socket);
    if (result.ok) return;
    if (result.reason === "pending") throw new LaunchError("面板仍有未保存的编辑或未确认的操作，请处理后重新打开。");
    if (result.reason === "changed") throw new LaunchError("面板已切换，请重新打开。");
    if (Date.now() >= deadline || (!owner.dev && socket === panelSocket)) {
      throw new LaunchError(result.reason === "busy" ? "面板仍在处理其他操作，请稍后重新打开。" :
        "请先保存面板中的编辑，等待当前操作完成后重新打开。");
    }
    await delay(400);
    if (!owner.pid) {
      const current = await panelRequest({ op: "status" }, socket);
      if (!current.ok || current.dev !== owner.dev || current.version !== owner.version || current.pid) {
        throw new LaunchError("面板已切换，请重新打开。");
      }
    }
  }
}

async function run() {
  if (!["darwin", "win32"].includes(process.platform)) throw new Error("当前仅支持 macOS 和 Windows");
  // 旧启动器仍从 worker 启动。兼容进程需保留完整命令行，供面板核对程序路径。
  if (process.platform === "darwin" && isSea() && role !== "--provider" && basename(process.execPath) === "worker") {
    process.title = "Codex Hub";
  }
  process.umask(0o077);
  if (!isSea() && !process.send && ["--explicit-start", "--attach"].includes(role)) {
    const { supervise } = await import("../scripts/dev-supervisor.mjs");
    return supervise(process.argv[1], role);
  }
  await privateDir(dataRoot);
  await privateDir(socketRoot);
  if (role === "--provider") return (await import("./instances/manager.mjs")).runProvider();
  if (role === "--usage") return (await import("./usage/service.mjs")).runUsage();
  if (role === "--candidate") return candidate();
  if (role === "--dev-candidate" && !isSea() && process.send) {
    await requireMigrationComplete();
    return devSession(null);
  }
  if (!["--attach", "--explicit-start", "--restore", "--installed"].includes(role)) throw new Error("缺少启动方式");
  const explicit = role === "--explicit-start" || role === "--installed";
  try {
    // 仅在用户打开面板时处理 0.x 进程，自动回退不接管旧版。
    if (explicit || role === "--attach") await stopLegacyInjector();
    else if (await legacyRunning()) throw new Error("旧注入器仍在运行");
  } catch {
    await reportLaunchError("未能确认旧注入器已退出。请退出 Codex Quota Injector 后重新打开。");
    process.exitCode = 20;
    return;
  }
  if (role === "--explicit-start" || role === "--attach") {
    try {
      await migratePrevious(async socket => {
        const owner = await panelRequest({ op: "status" }, socket);
        if (!owner.ok || !/^1\./.test(owner.version)) throw new MigrationError("无法核实旧版面板，已暂停迁移。");
        await replacePanel(owner, socket);
      });
    } catch (error) {
      if (process.platform === "darwin" && isSea()) {
        console.error(error.message);
        process.exitCode = 21;
        return;
      }
      if (error instanceof MigrationError || error instanceof LaunchError || !isSea()) throw error;
      throw new LaunchError("旧版数据迁移未完成，请检查目录权限和文件占用后重新打开 Codex Hub。");
    }
  }
  if (role !== "--restore") {
    const guard = acquire(updateLock);
    if (!guard) {
      await reportLaunchError("正在交接面板，请稍后重新打开");
      return;
    }
    guard();
  }
  if (isSea() && role === "--explicit-start") {
    const state = await current();
    if (newer(state.version, version)) {
      try {
        const path = await executable(state.version);
        await openInstalled(path);
        return;
      } catch {
        const guard = acquire(panelLock);
        if (!guard) return;
        try {
          const previous = state.previous && newer(state.previous, version) ? state.previous : version;
          const path = previous === version ? null : await executable(previous);
          await markFailed(state.version);
          await writeJson(pointerPath, { version: previous, previous: null });
          if (path) {
            guard();
            await openInstalled(path);
            return;
          }
        } finally { try { guard(); } catch {} }
      }
    }
  }
  let release = acquire(panelLock);
  if (!release) {
    const owner = await panelRequest({ op: "status" });
    if (!owner.ok) throw new LaunchError("无法确认当前面板状态，请稍后重新打开。");
    if (isSea() && !owner.dev) {
      if (explicit && !(await panelRequest({ op: "focus" })).ok) {
        throw new LaunchError("面板已在运行，暂时无法打开官方窗口，请稍后重试。");
      }
      return;
    }
    await replacePanel(owner);
    for (let i = 0; i < 100 && !release; i++) {
      await delay(100);
      release = acquire(panelLock);
    }
    if (!release) throw new LaunchError("面板交接尚未完成，请稍后重新打开。");
  }
  const session = await startPanel(explicit, release);
  if (!isSea() && process.send) await devSession(session);
}

run().then(async () => {
  if (role === "--installed" && !process.exitCode && process.connected) process.send({ phase: "active" });
  if (role === "--explicit-start" && !process.exitCode && isSea() && process.platform === "win32") {
    await retirePreviousInstaller().catch(() => {});
  }
}).catch(async error => {
  if (!["--provider", "--usage", "--candidate"].includes(role)) {
    await reportLaunchError(isSea() && process.platform === "win32"
      ? windowsLaunchMessage(error)
      : "[启动] " + error.message);
  }
  process.exit(1);
});
