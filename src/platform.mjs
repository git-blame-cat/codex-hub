import { access, lstat, mkdir, readFile, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isSea } from "node:sea";
import { DatabaseSync } from "node:sqlite";
import { localData, roamingData, protectRoot, resolveWindowsDesktop, samePath, windowsCli, windowsLegacyRunning } from "./windows.mjs";
import { atomicWrite } from "./account-manager/contract.mjs";

export const run = promisify(execFile);
const windows = process.platform === "win32";
const support = join(homedir(), "Library", "Application Support");
export const dataRoot = join(windows ? localData : support, "Codex Hub");
export const previousRoot = join(windows ? localData : support, "Codex Quota Direct");
let rootPermissions;
export const officialHome = resolve(process.env.CODEX_HOME || join(homedir(), ".codex"));
export const runtimeArgs = isSea() ? [] : [process.argv[1]];
export const defaultAccountDataDir = () => dataRoot;
export const applications = ["/Applications/ChatGPT.app/Contents/MacOS/ChatGPT", "/Applications/Codex.app/Contents/MacOS/Codex"];

export async function resolveCodexExecutable(preferred) {
  if (windows) return resolveWindowsDesktop(preferred);
  for (const path of applications) {
    if (preferred && path !== preferred) continue;
    if (await access(path, constants.X_OK).then(() => true, () => false)) return path;
  }
  throw new Error("未找到官方 ChatGPT 或 Codex 桌面");
}

export async function resolveCodexCliExecutable(app) {
  if (windows) return windowsCli(app || await resolveWindowsDesktop());
  const root = join(dirname(dirname(app || await resolveCodexExecutable())), "Resources");
  for (const name of ["codex-cli/CodexCLI.app/Contents/MacOS/codex", "codex"]) {
    const path = join(root, name);
    if (await access(path, constants.X_OK).then(() => true, () => false)) return path;
  }
  throw new Error("未找到该桌面随附的 Codex CLI");
}

export async function privateDir(path) {
  await mkdir(path, { mode: 0o700, recursive: true });
  return verifyPrivateDir(path);
}

export async function verifyPrivateDir(path) {
  const stat = await lstat(path);
  if (!stat.isDirectory() || !samePath(await realpath(path), path)) throw new Error("私有目录真实路径不符合要求");
  if (windows) {
    if (path === dataRoot) await (rootPermissions ??= protectRoot(path));
    if (path === previousRoot) await protectRoot(path, true);
  } else if (stat.uid !== process.getuid() || (stat.mode & 0o077)) {
    throw new Error("私有目录权限不符合要求");
  }
  return path;
}

export async function readJson(path, missing = null) {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return missing; throw error; }
}

// 登录账号和第三方配置分别导入，只读取当前用户旧目录中的普通文件。
export async function readLegacyFile(name) {
  const path = join(windows ? roamingData : support, "Codex Quota Injector", name);
  const info = await lstat(path);
  if (!info.isFile() || (!windows && info.uid !== process.getuid()) || !samePath(await realpath(path), path)) {
    throw new Error("旧版数据文件路径异常");
  }
  return readFile(path, "utf8");
}

export const writeJson = (path, value) => atomicWrite(path, JSON.stringify(value) + "\n");

// 操作系统在进程退出时释放数据库锁，崩溃后不需要猜测哪个锁文件可以删除。
export function acquire(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec("BEGIN EXCLUSIVE");
    return () => db.close();
  } catch (error) {
    db.close();
    if (error.errcode === 5 || error.errcode === 6) return null;
    throw error;
  }
}

export function desktopEnvironment(profile, token) {
  const env = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (/^(CODEX_HUB_|CODEX_QUOTA_|CQI_|CODEX_CLI_PATH|CODEX_APP_SERVER|CODEX_APP_TOOLS_PIPE_PATH|CODEX_ELECTRON_|ELECTRON_|NODE_OPTIONS|NODE_PATH|VSCODE_INSPECTOR_OPTIONS)/i.test(name)) continue;
    if (profile && !/^(HOME|USER|USERPROFILE|USERNAME|USERDOMAIN|APPDATA|LOCALAPPDATA|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|PROGRAMFILES(?:\(X86\))?|PROGRAMW6432|COMMONPROGRAMFILES(?:\(X86\)|W6432)?|PROCESSOR_ARCHITECTURE|PROCESSOR_ARCHITEW6432|PSMODULEPATH|PROGRAMDATA|HOMEDRIVE|HOMEPATH|TEMP|TMP|LOGNAME|TMPDIR|LANG|LC_\w+|PATH|SHELL|TERM|SSH_AUTH_SOCK|__CF_USER_TEXT_ENCODING|XPC_SERVICE_NAME|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_FILE)$/i.test(name)) continue;
    env[name] = value;
  }
  if (profile?.desktop) Object.assign(env, {
    CODEX_HOME: profile.home, CODEX_SQLITE_HOME: profile.sqlite,
    CODEX_ELECTRON_USER_DATA_PATH: profile.desktop, CODEX_HUB_LOCAL_ACCESS_TOKEN: token,
  });
  return env;
}

export async function legacyRunning() {
  if (windows) return windowsLegacyRunning();
  // 旧注入器固定持有 49229。只读检查，绝不发送旧协议的接管指令。
  try {
    const { stdout } = await run("/usr/sbin/lsof", ["-nP", "-tiTCP:49229", "-sTCP:LISTEN"]);
    if (stdout.trim()) return true;
  } catch (error) { if (error.code !== 1 || error.stderr) throw new Error("无法确认旧注入器状态"); }
  const { stdout } = await run("/bin/ps", ["-U", String(process.getuid()), "-ww", "-o", "command="], { maxBuffer: 8 << 20 });
  return stdout.split("\n").some(line => /Codex Quota Injector (?:Shim|Worker)|codex-quota-injector\/src\/launcher\.mjs/.test(line));
}
