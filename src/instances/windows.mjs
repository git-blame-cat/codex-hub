import { knownDesktop, powershell, samePath, tcpOwners } from "../windows.mjs";

export const listeners = port => tcpOwners(port, true);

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
    found.push({ pid, started, executable, port: Number(argument(item.command, "remote-debugging-port")) || null });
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
  const owners = await listeners(entry.port);
  return { ...entry, attached: owners.length === 1 && owners[0] === item.pid };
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
