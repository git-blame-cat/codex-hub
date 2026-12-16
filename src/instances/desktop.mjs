import { homedir } from "node:os";
import { inspectCodexShutdownReadiness } from "../lifecycle-shutdown-gate.mjs";
import * as mac from "./mac.mjs";
import * as windows from "./windows.mjs";

const desktop = process.platform === "win32" ? windows : mac;
export const { identity, listeners, officialProcess, inspect, focus, confirmRestart, showLaunchError } = desktop;

// 确认只对弹窗打开时的官方进程有效，不能把同意重启的操作转给新窗口。
export async function forceQuitOfficial(entry) {
  const current = await officialProcess();
  if (!current || entry.id !== "official" || current.pid !== entry.pid || current.started !== entry.started ||
      current.executable !== entry.executable || current.port !== null) {
    throw new Error("官方窗口已变化，已取消重启");
  }
  await desktop.forceQuit(current);
  if (await officialProcess()) throw new Error("已有官方窗口，未启动第二份");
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
  const state = await inspectCodexShutdownReadiness({ codexHome: profile.home, sqliteHome: profile.sqlite, threadId });
  if (!state.ready) throw new Error("已有回合或历史仍在落盘，请稍后再试");
  await desktop.requestQuit(profile, entry);
}
