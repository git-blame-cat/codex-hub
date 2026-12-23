import { homedir } from "node:os";
import { requireIdleDesktop } from "../lifecycle-shutdown-gate.mjs";
import * as mac from "./mac.mjs";
import * as windows from "./windows.mjs";

const desktop = process.platform === "win32" ? windows : mac;
export const { identity, listeners, officialProcess, inspect, focus, confirmRestart, showLaunchError } = desktop;

// 面板扫描、账号同步和更新交接只查询，不能在后台终止进程。
export async function legacyRunning() {
  return (await desktop.legacyProcesses()).length > 0;
}

export async function stopLegacyInjector() {
  const processes = await desktop.legacyProcesses();
  if (!processes.length) return true;
  for (const entry of processes) {
    try { await desktop.forceQuit(entry); }
    catch {
      // 主进程退出时，旧版子进程可能已自行结束。
      if ((await identity(entry.pid))?.started === entry.started) return false;
    }
  }
  return !await legacyRunning();
}

// 确认只对弹窗打开时的官方进程有效，不能把同意重启的操作转给新窗口。
export async function forceQuitOfficial(profile, entry) {
  const current = await officialProcess();
  const verified = await inspect(profile, entry);
  if (!current || !verified || entry.id !== "official" || current.pid !== entry.pid || current.started !== entry.started ||
      current.executable !== entry.executable || current.port !== entry.port) {
    throw new Error("官方窗口已变化，已取消重启");
  }
  // 用户确认期间调试端口可能已恢复，此时保留原窗口。
  if (verified.attached) return false;
  await desktop.forceQuit(current);
  if (await officialProcess()) throw new Error("已有官方窗口，未启动第二份");
  return true;
}

export async function startDesktop(executable, profile, port, env) {
  if ((await listeners(port)).length) throw new Error("调试端口已占用，未启动第二个实例");
  const args = ["--remote-debugging-address=127.0.0.1", "--remote-debugging-port=" + port];
  if (profile.desktop) args.push("--user-data-dir=" + profile.desktop);
  const launched = await desktop.launch(executable, args, env, profile.desktop ? profile.home : homedir());
  const item = await identity(launched.pid);
  if (!item || (process.platform === "darwin" && !(item.command + " ").includes("--remote-debugging-port=" + port + " "))) {
    throw new Error("未确认新桌面归属");
  }
  const entry = { id: profile.id, executable, port, pid: item.pid, started: item.started };
  if (!await inspect(profile, entry)) throw new Error("桌面目录与预期不一致");
  return { entry, waitForExit: () => launched.waitForExit(item.started) };
}

export async function quitIdle(profile, entry, threadId) {
  // 使用本次桌面进程的启动时间，面板重载不会改变任务的归属。Windows 记录的是 .NET UTC ticks。
  const desktopStartedAt = process.platform === "win32"
    ? Number(BigInt(entry.started) / 10000n) - 62135596800000 : Date.parse(entry.started);
  if (!Number.isFinite(desktopStartedAt)) throw new Error("无法核实桌面启动时间，已取消重启");
  await requireIdleDesktop(profile, desktopStartedAt, threadId);
  await desktop.requestQuit(profile, entry);
}
