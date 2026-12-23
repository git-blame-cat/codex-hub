import { spawn } from "node:child_process";
import { once } from "node:events";
import { basename, dirname, join } from "node:path";
import { knownDesktop, localData, powershell, samePath, tcpOwners } from "../windows.mjs";
import { isLegacyProject } from "../platform.mjs";
export { showLaunchError } from "../windows.mjs";

export async function listeners(port) {
  const owners = await tcpOwners(port);
  if (owners.some(owner => owner.address !== "127.0.0.1:" + port)) throw new Error("监听地址不属于本机回环");
  return [...new Set(owners.map(owner => owner.pid))];
}

export async function launch(executable, args, env, cwd) {
  const child = spawn(executable, args, { env, cwd, detached: true, stdio: "ignore" });
  await once(child, "spawn");
  child.unref();
  return {
    pid: child.pid,
    async waitForExit() {
      if (child.exitCode == null && !child.signalCode) await once(child, "exit");
    },
  };
}

// PID 会复用。每次操作都核对进程创建时刻、所属用户和可执行文件路径。
async function processes(filter) {
  const output = await powershell(String.raw`
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $items = @(Get-CimInstance Win32_Process -Filter $env:CODEX_HUB_PROCESS_FILTER | ForEach-Object {
      if ($_.ExecutablePath -and $_.CommandLine -and $_.CommandLine -notmatch '--type=|crashpad_handler') {
        $owner = Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid
        if ($owner.Sid -eq $me) {
          [PSCustomObject]@{pid=$_.ProcessId; started=$_.CreationDate.ToUniversalTime().Ticks.ToString();
            executable=$_.ExecutablePath; command=$_.CommandLine}
        }
      }
    })
    ConvertTo-Json -InputObject $items -Compress
  `, { CODEX_HUB_PROCESS_FILTER: filter });
  return JSON.parse(output);
}

export async function identity(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  return (await processes("ProcessId=" + pid))[0] ?? null;
}

export async function legacyProcesses() {
  const items = await processes("Name='Codex Quota Injector.exe' OR Name LIKE 'codex-quota-relay-windows-%.exe' OR (Name='node.exe' AND CommandLine LIKE '%launcher.mjs%')");
  if (!items.length) return [];
  // 0.x 安装器允许自选目录，只认当前用户登记的安装位置和旧版源码工程。
  const installed = await powershell("[Microsoft.Win32.Registry]::GetValue('HKEY_CURRENT_USER\\Software\\Codex Quota Injector', 'InstallDir', $null)");
  const root = installed || join(localData, "Programs", "Codex Quota Injector");
  const found = [];
  for (const item of items) {
    const name = basename(item.executable);
    if (samePath(item.executable, join(root, "Codex Quota Injector.exe"))) {
      found.push(item);
    } else if (/^codex-quota-relay-windows-0\.\d+\.\d+\.exe$/i.test(name)) {
      const dir = dirname(item.executable);
      if (samePath(dir, join(root, "relay")) || (basename(dir) === "build" && await isLegacyProject(dirname(dir)))) found.push(item);
    } else if (name.toLowerCase() === "node.exe") {
      const script = item.command.match(/^(?:"[^"]+"|\S+)\s+"?([a-z]:[\\/][^"]*[\\/]src[\\/]launcher\.mjs)"?(?:\s|$)/i);
      if (script && await isLegacyProject(dirname(dirname(script[1])))) found.push(item);
    }
  }
  return found;
}

function argument(command, name) {
  // Node 启动时可能为整个开关或仅为路径加引号。
  const pattern = '(?:^|\\s)(?:"--' + name + '=([^"]*)"|--' + name + '(?:=|\\s+)(?:"([^"]*)"|([^"\\s]+)))';
  const matches = [...command.matchAll(new RegExp(pattern, "gi"))];
  if (matches.length > 1) throw new Error("启动参数重复");
  return matches[0]?.[1] ?? matches[0]?.[2] ?? matches[0]?.[3];
}

export async function officialProcess() {
  const found = [];
  for (const item of await processes("Name='ChatGPT.exe' OR Name='Codex.exe'")) {
    if (/--user-data-dir(?:=|\s)/i.test(item.command) || !await knownDesktop(item.executable)) continue;
    const { pid, started, executable } = item;
    const port = Number(argument(item.command, "remote-debugging-port"));
    found.push({ pid, started, executable, port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : null });
  }
  if (found.length > 1) throw new Error("官方实例归属不明，未自动接管");
  return found[0];
}

export async function inspect(profile, entry) {
  if (!entry || entry.id !== profile.id || !await knownDesktop(entry.executable)) return null;
  const item = await identity(entry.pid);
  if (!item || item.started !== entry.started || !samePath(item.executable, entry.executable)) return null;
  const data = argument(item.command, "user-data-dir");
  if (profile.desktop ? !samePath(profile.desktop, data) : /--user-data-dir(?:=|\s)/i.test(item.command)) return null;
  if (!entry.port || Number(argument(item.command, "remote-debugging-port")) !== entry.port) {
    return { ...entry, attached: false };
  }
  const owners = await tcpOwners(entry.port);
  const attached = owners.length === 1 && owners[0].pid === item.pid && owners[0].address === "127.0.0.1:" + entry.port;
  return { ...entry, attached };
}

export async function focus(profile, entry) {
  if (!await inspect(profile, entry)) throw new Error("桌面实例已变化");
  await powershell(String.raw`
    $p = Get-Process -Id ([int]$env:CODEX_HUB_PID)
    if ([Math]::Abs($p.StartTime.ToUniversalTime().Ticks - [long]$env:CODEX_HUB_STARTED) -ge 10000) { throw 'Desktop changed' }
    $shell = New-Object -ComObject WScript.Shell
    if (!$shell.AppActivate($p.Id)) { throw 'Unable to focus desktop' }
  `, { CODEX_HUB_PID: String(entry.pid), CODEX_HUB_STARTED: entry.started });
}

export async function confirmRestart(message) {
  // 前台警告框，默认选“否”。只接受明确的“是”，等待用户期间不设命令超时。
  const result = await powershell(`
    $shell = New-Object -ComObject WScript.Shell
    $shell.Popup($env:CODEX_HUB_NOTICE, 0, 'Codex Hub', 0x10134)
  `, { CODEX_HUB_NOTICE: message }, 0);
  return result === "6";
}

export async function forceQuit(entry) {
  await powershell(`
    $p = Get-Process -Id ([int]$env:CODEX_HUB_PID)
    [void]$p.Handle
    if ($p.Path -ne $env:CODEX_HUB_EXE -or [Math]::Abs($p.StartTime.ToUniversalTime().Ticks - [long]$env:CODEX_HUB_STARTED) -ge 10000) { throw 'Desktop changed' }
    $p.Kill()
    if (!$p.WaitForExit(10000)) { throw 'Desktop still running' }
  `, { CODEX_HUB_PID: String(entry.pid), CODEX_HUB_STARTED: entry.started, CODEX_HUB_EXE: entry.executable });
}

export async function requestQuit(profile, entry) {
  if (!(await inspect(profile, entry))?.attached) throw new Error("桌面实例已变化");
  await powershell(String.raw`
    $p = Get-Process -Id ([int]$env:CODEX_HUB_PID)
    if ([Math]::Abs($p.StartTime.ToUniversalTime().Ticks - [long]$env:CODEX_HUB_STARTED) -ge 10000) { throw 'Desktop changed' }
    if (!$p.CloseMainWindow() -or !$p.WaitForExit(10000)) { throw 'Desktop still running' }
  `, { CODEX_HUB_PID: String(entry.pid), CODEX_HUB_STARTED: entry.started }).catch(() => {
    throw new Error("目标仍在运行，没有强制退出");
  });
}
