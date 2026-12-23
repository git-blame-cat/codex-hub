import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { applications, isLegacyProject, run } from "../platform.mjs";

export async function launch(executable, args, env, cwd) {
  // 交由 Launch Services 独立启动应用。通过环境传递平台令牌，不写入命令行。
  // 同步取得本次启动的 NSRunningApplication，避免多平台同时打开时按应用名猜测 PID。
  const bundle = resolve(executable, "../../..");
  const { stdout } = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", `
    ObjC.import("AppKit");
    function run(argv) {
      const url = $.NSURL.fileURLWithPath(argv[0]);
      const config = $.NSMutableDictionary.alloc.init;
      config.setObjectForKey($(argv.slice(1)), $.NSWorkspaceLaunchConfigurationArguments);
      config.setObjectForKey($.NSProcessInfo.processInfo.environment, $.NSWorkspaceLaunchConfigurationEnvironment);
      const app = $.NSWorkspace.sharedWorkspace.launchApplicationAtURLOptionsConfigurationError(
        url, $.NSWorkspaceLaunchNewInstance, config, Ref()
      );
      if (!app || app.isNil()) throw Error("系统未能启动桌面");
      return String(app.processIdentifier);
    }
  `, bundle, ...args], { env, cwd });
  const pid = Number(stdout.trim());
  return {
    pid,
    async waitForExit(started) {
      // 第三方窗口不再是兼容进程的子进程。只有原实例退出后才释放平台锁和模型连接。
      for (;;) {
        await delay(1500);
        // 暂时无法读取进程信息时保留连接，避免误把系统查询失败当作窗口关闭。
        const current = await identity(pid).catch(() => undefined);
        if (current === null || (current && current.started !== started)) return;
      }
    },
  };
}

export async function identity(pid, executableOnly = false) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  try {
    const { stdout } = await run("/bin/ps", ["-ww", "-p", String(pid), "-o", executableOnly ? "uid=,lstart=,comm=" : "uid=,lstart=,command="],
      { env: { ...process.env, LC_ALL: "C" } });
    const m = stdout.trim().match(/^(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.+)$/);
    if (!m) throw new Error("进程归属不明");
    if (+m[1] !== process.getuid()) return null;
    return executableOnly ? { pid, started: m[2], executable: m[3] } : { pid, started: m[2], command: m[3] };
  } catch (error) {
    if (error.code === 1 && !error.stderr) return null;
    throw error;
  }
}

export async function legacyProcesses() {
  const { stdout } = await run("/bin/ps", ["-U", String(process.getuid()), "-ww", "-o", "pid=,command="],
    { maxBuffer: 8 << 20 });
  const found = [];
  for (const line of stdout.split("\n")) {
    const match = line.trim().match(/^(\d+)\s+(.+)$/);
    if (!match || !/Codex Quota (?:Injector|Token Usage)|\/src\/launcher\.mjs/.test(match[2])) continue;
    // 旧版会改写进程标题，必须核对实际程序。Shim 会原地切换为官方 CLI，不能终止它。
    const item = await identity(+match[1], true);
    if (!item) continue;
    if (item.executable.endsWith("/Codex Quota Injector.app/Contents/Resources/Codex Quota Injector Worker")) {
      found.push(item);
      continue;
    }
    if (!item.executable.endsWith("/node")) continue;
    const script = match[2].match(/^(?:node|\/\S+\/node)\s+(\/.+?\/src\/launcher\.mjs)(?:\s|$)/);
    let root;
    if (script) root = dirname(dirname(script[1]));
    else if (/^Codex Quota (?:Injector|Token Usage)(?: \(node\))?$/.test(match[2])) {
      // 开发版主进程的标题会覆盖脚本路径，按启动目录核对旧工程。
      const cwd = await run("/usr/sbin/lsof", ["-a", "-p", match[1], "-d", "cwd", "-Fn"]).catch(() => null);
      root = cwd?.stdout.match(/^n(\/.+)$/m)?.[1];
    }
    if (root && await isLegacyProject(root)) found.push(item);
  }
  return found;
}

async function listenerFiles(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("端口无效");
  try {
    const { stdout } = await run("/usr/sbin/lsof", ["-nP", "-iTCP:" + port, "-sTCP:LISTEN", "-FpRufdn"]);
    const files = [];
    let owner, file;
    for (const line of stdout.split("\n")) {
      const value = line.slice(1);
      switch (line[0]) {
        case "p": owner = { pid: Number(value) }; break;
        case "R": owner.parent = Number(value); break;
        case "u": owner.uid = Number(value); break;
        case "f": file = { ...owner, fd: value }; files.push(file); break;
        case "d": file.device = value; break;
        case "n": file.address = value; break;
      }
    }
    return files;
  } catch (error) {
    if (error.code === 1 && !error.stderr) return [];
    throw error;
  }
}

export async function listeners(port) {
  const files = await listenerFiles(port);
  return [...new Set(files.map(file => file.pid))];
}

function debugPort(command) {
  const value = Number(command.match(/(?:^|\s)--remote-debugging-port(?:=|\s+)(\d+)(?:\s|$)/)?.[1]);
  return value > 0 && value <= 65535 ? value : null;
}

export async function officialProcess() {
  const { stdout } = await run("/bin/ps", ["-U", String(process.getuid()), "-ww", "-o", "pid=,command="],
    { maxBuffer: 8 << 20 });
  const found = [];
  for (const line of stdout.split("\n")) {
    const match = line.trim().match(/^(\d+)\s+(.+)$/);
    if (!match) continue;
    const cmd = match[2];
    const executable = applications.find(path => cmd === path || cmd.startsWith(path + " "));
    if (!executable || /--(?:user-data-dir|type)(?:=|\s|$)/.test(cmd)) continue;
    const item = await identity(+match[1]);
    if (item && item.command === cmd) found.push({
      pid: item.pid, started: item.started, executable, port: debugPort(cmd),
    });
  }
  if (found.length > 1) throw new Error("官方实例归属不明，未自动接管");
  return found[0];
}

export async function inspect(profile, entry) {
  if (!entry || entry.id !== profile.id || !applications.includes(entry.executable)) return null;
  const item = await identity(entry.pid);
  if (!item || item.started !== entry.started) return null;
  const cmd = item.command + " ";
  if (!cmd.startsWith(entry.executable + " ")) return null;
  if (profile.desktop ? !cmd.includes("--user-data-dir=" + profile.desktop + " ") : cmd.includes("--user-data-dir=")) return null;
  if (!entry.port || debugPort(cmd) !== entry.port) return { ...entry, attached: false };
  const files = await listenerFiles(entry.port);
  const main = files.find(file => file.pid === item.pid);
  // 桌面可能把调试套接字传给直属子进程。只接受同用户、同回环地址、同一内核套接字的继承副本。
  const attached = !!main && files.every(file =>
    file.uid === process.getuid() && file.address === "127.0.0.1:" + entry.port &&
    (file === main || (file.parent === item.pid && file.fd === main.fd &&
      /^0x[0-9a-f]+$/i.test(main.device) && main.device === file.device)));
  return { ...entry, attached };
}

async function nativeAction(profile, entry, action) {
  const current = await inspect(profile, entry);
  if (!current) throw new Error("实例已经变化");
  const script = 'ObjC.import("AppKit"); var app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(' +
    current.pid + '); if (!app.' + action + ') throw Error("无法操作目标窗口");';
  await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", script]);
}

export const focus = (p, entry) => nativeAction(p, entry, "activateWithOptions(2)");

export async function confirmRestart(message) {
  const { stdout } = await run("/usr/bin/osascript", ["-e", `
    on run argv
      activate
      try
        set choice to display dialog (item 1 of argv) with title "Codex Hub" buttons {"强制重启", "取消"} default button "取消" cancel button "取消" with icon caution
        if button returned of choice is "强制重启" then return "restart"
      on error number -128
        return "cancel"
      end try
    end run
  `, message]);
  return stdout.trim() === "restart";
}

export async function showLaunchError(message) {
  await run("/usr/bin/osascript", ["-e", `
    on run argv
      activate
      display alert "Codex Hub" message (item 1 of argv) as warning giving up after 12
    end run
  `, message]).catch(() => {});
}

export async function forceQuit(entry) {
  // 发送信号前再次核对用户、启动时间和实际程序，避免终止已复用 PID 的进程。
  const current = await identity(entry.pid, true);
  if (!current || current.started !== entry.started || current.executable !== entry.executable) return;
  process.kill(entry.pid, "SIGKILL");
  await waitForExit(entry, "官方窗口未退出，已停止重启");
}

export async function requestQuit(profile, entry) {
  await nativeAction(profile, entry, "terminate");
  await waitForExit(entry, "目标仍在运行，没有强制退出");
}

async function waitForExit(entry, failure) {
  for (let i = 0; i < 80; i++) {
    await delay(250);
    if ((await identity(entry.pid))?.started !== entry.started) return;
  }
  throw new Error(failure);
}
