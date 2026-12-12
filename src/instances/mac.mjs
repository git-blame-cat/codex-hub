import { setTimeout as delay } from "node:timers/promises";
import { applications, run } from "../platform.mjs";

export async function identity(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  try {
    const { stdout } = await run("/bin/ps", ["-ww", "-p", String(pid), "-o", "uid=,lstart=,command="],
      { env: { ...process.env, LC_ALL: "C" } });
    const m = stdout.trim().match(/^(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.+)$/);
    if (!m || +m[1] !== process.getuid()) throw new Error("进程归属不明");
    return { pid, started: m[2], command: m[3] };
  } catch (error) {
    if (error.code === 1 && !error.stderr) return null;
    throw error;
  }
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

export async function officialProcess() {
  const { stdout } = await run("/bin/ps", ["-U", String(process.getuid()), "-ww", "-o", "pid=,command="],
    { maxBuffer: 8 << 20 });
  const found = [];
  for (const line of stdout.split("\n")) {
    const match = line.trim().match(/^(\d+)\s+(.+)$/);
    if (!match) continue;
    const cmd = match[2];
    const executable = applications.find(path => cmd === path || cmd.startsWith(path + " "));
    if (!executable || cmd.includes("--user-data-dir=") || cmd.includes("--type=")) continue;
    const item = await identity(+match[1]);
    if (item && item.command === cmd) found.push({
      pid: item.pid, started: item.started, executable,
      port: Number(cmd.match(/--remote-debugging-port=(\d+)/)?.[1]) || null,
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
  if (!entry.port || !cmd.includes("--remote-debugging-port=" + entry.port + " ")) return { ...entry, attached: false };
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

export async function requestQuit(profile, entry) {
  await nativeAction(profile, entry, "terminate");
  for (let i = 0; i < 80; i++) {
    await delay(250);
    if (!await identity(entry.pid)) return;
  }
  throw new Error("目标仍在运行，没有强制退出");
}
