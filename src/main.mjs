#!/usr/bin/env node
import { join } from "node:path";
import { once } from "node:events";
import { isSea } from "node:sea";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import pkg from "../package.json" with { type: "json" };
import { acquire, dataRoot, privateDir, readJson, writeJson, legacyRunning } from "./platform.mjs";
import { panelSocket, query, serve, profileFor, socketRoot } from "./instances/local.mjs";
import { inspect } from "./instances/desktop.mjs";
import { current, executable, pointerPath, newer } from "./updater/release.mjs";
import { showLaunchError } from "./windows.mjs";
import { CdpClient, pages } from "./cdp-client.mjs";

const panelLock = join(dataRoot, "panel.lock");
const updateLock = join(dataRoot, "update.lock");
const role = process.argv[2] ?? (isSea() && process.platform === "win32" ? "--explicit-start" : null);
const version = pkg.version;

async function reportLaunchError(message) {
  console.error(message);
  if (process.platform === "win32" && isSea() && role === "--explicit-start") await showLaunchError(message);
}

async function startPanel(explicit, release, expectedPages = [], previousWidget) {
  const { Panel } = await import("./injector.mjs");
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
      ok: true, version, dev: !isSea(), ready: !!panel.started, attached: panel.pages.connections.size,
      instances: panel.choices.map(({ name, state }) => ({ name, state })),
      message: panel.message("official") || undefined,
    };
    if (!panel.started || panel.paused) return { ok: false };
    if (request.op === "focus") {
      await panel.instances.open("official");
      return { ok: true };
    }
    if (request.op !== "replace" || ending || panel.updater.installing || !await panel.freeze()) return { ok: false };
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
    await Promise.all([import("./injector.mjs"), import("./usage/service.mjs")]);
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

async function run() {
  if (!["darwin", "win32"].includes(process.platform)) throw new Error("当前仅支持 macOS 和 Windows");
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
  if (role === "--dev-candidate" && !isSea() && process.send) return devSession(null);
  if (!["--attach", "--explicit-start", "--restore", "--installed"].includes(role)) throw new Error("缺少启动方式");
  if (await legacyRunning()) {
    await reportLaunchError("请先正常退出旧注入器及其链路，现有桌面保持运行");
    process.exitCode = 20;
    return;
  }
  const explicit = role === "--explicit-start" || role === "--installed";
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
    const owner = await query(panelSocket, { op: "status" });
    if (!owner.ok) throw new Error("无法确认面板所有者");
    if (isSea() && !owner.dev) {
      if (explicit) await query(panelSocket, { op: "focus" });
      return;
    }
    if (!(await query(panelSocket, { op: "replace" })).ok) throw new Error("存在未完成的编辑或操作，请稍后重新打开面板");
    for (let i = 0; i < 100 && !release; i++) {
      await delay(100);
      release = acquire(panelLock);
    }
    if (!release) throw new Error("未接管面板，保留原实例");
  }
  const session = await startPanel(explicit, release);
  if (!isSea() && process.send) await devSession(session);
}

run().then(() => {
  if (role === "--installed" && process.connected) process.send({ phase: "active" });
}).catch(async error => {
  if (!["--provider", "--usage", "--candidate"].includes(role)) {
    await reportLaunchError(isSea() && process.platform === "win32"
      ? "面板启动失败，请检查当前用户的应用目录权限，或在当前操作完成后重试。"
      : "[启动] " + error.message);
  }
  process.exit(1);
});
