import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { cp, lstat, mkdtemp, mkdir, realpath, rename, rm } from "node:fs/promises";
import { createHash } from "node:crypto";

const exec = promisify(execFile);
const system = join(process.env.SystemRoot || "C:\\Windows", "System32");
export const localData = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
export const roamingData = process.env.APPDATA || join(homedir(), "AppData", "Roaming");
const copies = join(localData, "Codex Hub", "desktop");
const previousCopies = join(localData, "Codex Quota Direct", "desktop");
export const samePath = (a, b) => !!a && !!b && relative(resolve(a), resolve(b)) === "";

export async function powershell(script, variables = {}, timeout = 15000) {
  const env = { ...process.env, ...variables };
  // 不把平台令牌交给辅助命令，用户路径通过环境变量传递。
  delete env.CODEX_HUB_LOCAL_ACCESS_TOKEN;
  delete env.CQI_LOCAL_ACCESS_TOKEN;
  const { stdout } = await exec(join(system, "WindowsPowerShell", "v1.0", "powershell.exe"), [
    "-NoProfile", "-NonInteractive", "-Command",
    "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);" + script,
  ], { env, windowsHide: true, timeout, maxBuffer: 8 << 20 });
  return stdout.trim();
}

// 正式版没有控制台。仅在用户从入口打开失败时提示，后台更新不打断用户。
export async function showLaunchError(message) {
  await powershell(`
    $shell = New-Object -ComObject WScript.Shell
    [void]$shell.Popup($env:CODEX_HUB_NOTICE, 12, 'Codex Hub', 48)
  `, { CODEX_HUB_NOTICE: message }).catch(() => {});
}

export async function protectRoot(dir, verifyOnly = false) {
  // 仅本产品目录设置 DACL，不修改用户的官方目录和旧版文件。
  const result = await powershell(String.raw`
    $path = $env:CODEX_HUB_PRIVATE
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $sid = [Security.Principal.SecurityIdentifier]
    function Confirm-PrivateRoot($acl) {
      $rules = $acl.GetAccessRules($true, $true, $sid)
      return $acl.GetOwner($sid) -eq $me -and $acl.AreAccessRulesProtected -and
        $rules.Count -eq 1 -and $rules[0].IdentityReference -eq $me -and
        $rules[0].AccessControlType -eq 'Allow' -and $rules[0].FileSystemRights -eq 'FullControl' -and
        [int]$rules[0].InheritanceFlags -eq 3 -and [int]$rules[0].PropagationFlags -eq 0
    }

    if (([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return 'refused' }
    $acl = [IO.Directory]::GetAccessControl($path)
    if (Confirm-PrivateRoot $acl) { return 'ok' }
    if ($env:CODEX_HUB_VERIFY_ONLY -eq '1') { return 'refused' }
    $owner = $acl.GetOwner($sid)
    if ($owner -ne $me) {
      # 提权创建时默认所有者可能是内置管理员组。只接收当前用户默认位置下仍保持继承权限的空目录。
      $parent = [Environment]::GetFolderPath('LocalApplicationData')
      if ($owner.Value -ne 'S-1-5-32-544' -or !$parent -or
          $path -ne [IO.Path]::Combine($parent, 'Codex Hub') -or
          [IO.Directory]::GetAccessControl($parent).GetOwner($sid) -ne $me -or
          $acl.AreAccessRulesProtected -or $acl.GetAccessRules($true, $false, $sid).Count -ne 0 -or
          [IO.Directory]::GetFileSystemEntries($path).Length -ne 0) { return 'refused' }
      $acl.SetOwner($me)
    }
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($rule in $acl.GetAccessRules($true, $false, $sid)) { $acl.RemoveAccessRuleSpecific($rule) }
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
      $me,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
    [IO.Directory]::SetAccessControl($path, $acl)
    if (Confirm-PrivateRoot ([IO.Directory]::GetAccessControl($path))) { return 'ok' }
  `, { CODEX_HUB_PRIVATE: dir, CODEX_HUB_VERIFY_ONLY: verifyOnly ? "1" : "0" });
  if (result === "refused") throw new Error("无法确认数据目录归属，已保留原目录及权限：" + dir);
  if (result !== "ok") throw new Error("未能确认数据目录的私有权限，已停止启动：" + dir);
}

export async function isRegular(path) {
  const info = await lstat(path).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  return info?.isFile() && samePath(path, await realpath(path));
}

export async function windowsCli(app) {
  for (const name of ["codex.exe", "codex-cli/codex.exe"]) {
    const path = join(dirname(app), "resources", name);
    if (await isRegular(path)) return path;
  }
  throw new Error("未找到 Windows 桌面随附的 Codex CLI");
}

let installed;
export async function desktopPaths() {
  if (installed?.length && await isRegular(installed[0])) return installed;
  const list = [];
  const roots = [join(localData, "Programs"), process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter(Boolean);
  const stores = await powershell(String.raw`
    Get-AppxPackage | Where-Object { $_.Name -in @('OpenAI.ChatGPT','OpenAI.ChatGPT-Desktop','OpenAI.Codex') } |
      Sort-Object Version -Descending | ForEach-Object { $_.InstallLocation }
  `).catch(() => "");
  for (const name of ["ChatGPT", "Codex"]) {
    const candidates = stores.split(/\r?\n/).filter(Boolean).map(root => join(root, "app", name + ".exe"));
    for (const root of roots) {
      for (const folder of [name, "OpenAI " + name]) candidates.push(join(root, folder, name + ".exe"));
    }
    for (const path of candidates) {
      if (await isRegular(path) && await windowsCli(path).catch(() => null)) list.push(path);
    }
  }
  installed = list;
  return list;
}

// Store 主程序有时不允许从包目录直接启动。沿用按版本原样复制整个 app 的方式，不改动官方文件。
export async function resolveWindowsDesktop(preferred) {
  if (preferred && !await knownDesktop(preferred)) throw new Error("原桌面路径已变化");
  const source = preferred || (await desktopPaths())[0];
  if (!source) throw new Error("未找到附带 CLI 的 Windows ChatGPT 或 Codex 桌面");
  if (!source.toLowerCase().includes("\\windowsapps\\")) return source;
  const key = createHash("sha256").update(source).digest("hex");
  const dir = join(copies, key);
  const target = join(dir, basename(source));
  if (await isRegular(target)) return target;
  await mkdir(copies, { recursive: true });
  const stage = await mkdtemp(join(copies, ".copy-"));
  try {
    await cp(dirname(source), stage, { recursive: true, preserveTimestamps: true });
    await windowsCli(join(stage, basename(source)));
    await rename(stage, dir).catch(async error => {
      if (!await isRegular(target)) throw error;
    });
    return target;
  } finally { await rm(stage, { recursive: true, force: true }); }
}

export async function knownDesktop(path) {
  if (!path) return false;
  for (const root of [copies, previousCopies]) {
    if (/^[0-9a-f]{64}\\(ChatGPT|Codex)\.exe$/i.test(relative(root, path))) return isRegular(path);
  }
  return (await desktopPaths()).some(item => samePath(item, path));
}

export async function previousDesktopRunning() {
  return (await powershell(String.raw`
    $running = Get-CimInstance Win32_Process -Filter "Name='ChatGPT.exe' OR Name='Codex.exe'"
    if ($running | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($env:CODEX_HUB_OLD_DESKTOP, [StringComparison]::OrdinalIgnoreCase) }) { 'yes' }
  `, { CODEX_HUB_OLD_DESKTOP: previousCopies + "\\" })) === "yes";
}

// 仅从已安装的 Hub 启动后整理原版入口。未知安装目录和用户自建快捷方式均保留。
export async function retirePreviousInstaller() {
  const programs = join(localData, "Programs");
  if (!samePath(process.execPath, join(programs, "Codex Hub", "Codex Hub.exe"))) return;
  await powershell(String.raw`
    $programs = [IO.Path]::Combine([Environment]::GetFolderPath('LocalApplicationData'), 'Programs')
    $old = [IO.Path]::Combine($programs, 'Codex Quota Direct')
    $exe = [IO.Path]::Combine($old, 'Codex Quota Direct.exe')
    $base = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\'
    $registry = [Microsoft.Win32.Registry]::CurrentUser
    $key = $registry.OpenSubKey($base + 'CodexQuotaDirect')
    if (!$key) { return }
    try {
      if ($key.GetValue('InstallLocation') -ne $old -or $key.GetValue('DisplayName') -ne 'Codex Quota Direct' -or
          $key.GetValue('UninstallString') -ne ('"' + $old + '\Uninstall.exe"')) { return }
    } finally { $key.Close() }
    if ([IO.Directory]::Exists($old)) {
      if (([IO.File]::GetAttributes($old) -band [IO.FileAttributes]::ReparsePoint) -or
          ![IO.File]::Exists($exe) -or ![IO.File]::Exists($old + '\Uninstall.exe')) { return }
      if (Get-ChildItem -LiteralPath $old -Force | Where-Object {
        $_.PSIsContainer -or ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $_.Name -notin @('Codex Quota Direct.exe', 'AppIcon.ico', 'NODE_LICENSE.txt', 'Uninstall.exe')
      }) { return }
      [IO.Directory]::Move($old, $env:CODEX_HUB_INSTALL_BACKUP)
    }
    if (![IO.File]::Exists($env:CODEX_HUB_INSTALL_BACKUP + '\Codex Quota Direct.exe')) { return }
    $shell = New-Object -ComObject WScript.Shell
    foreach ($place in @('Programs','DesktopDirectory')) {
      $folder = [Environment]::GetFolderPath($place)
      if (!$folder) { continue }
      $link = [IO.Path]::Combine($folder, 'Codex Quota Direct.lnk')
      if ([IO.File]::Exists($link) -and $shell.CreateShortcut($link).TargetPath -in @($exe, ($env:CODEX_HUB_INSTALL_BACKUP + '\Codex Quota Direct.exe'))) {
        Remove-Item -LiteralPath $link
      }
    }
    $registry.DeleteSubKey($base + 'CodexQuotaDirect', $false)
  `, { CODEX_HUB_INSTALL_BACKUP: join(localData, "Codex Hub", "previous-installer") });
}

export async function tcpOwners(port, loopbackOnly = false) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("端口无效");
  const { stdout } = await exec(join(system, "netstat.exe"), ["-ano", "-p", "tcp"],
    { windowsHide: true, timeout: 5000, maxBuffer: 8 << 20 });
  const owners = new Set();
  for (const line of stdout.split(/\r?\n/)) {
    const [protocol, local, remote, , pid] = line.trim().split(/\s+/);
    if (protocol !== "TCP" || !local?.endsWith(":" + port) || remote !== "0.0.0.0:0") continue;
    if (loopbackOnly && local !== "127.0.0.1:" + port) throw new Error("监听地址不属于本机回环");
    if (!/^\d+$/.test(pid)) throw new Error("无法确认监听进程");
    owners.add(Number(pid));
  }
  return [...owners];
}

export async function windowsLegacyRunning() {
  if ((await tcpOwners(49229)).length) return true;
  return (await powershell(String.raw`
    $old = Get-CimInstance Win32_Process -Filter "Name='Codex Quota Injector.exe' OR Name LIKE 'codex-quota-relay-windows-%' OR Name='node.exe'" |
      Where-Object { $_.Name -ne 'node.exe' -or $_.CommandLine -match 'codex-quota-injector[\\/]src[\\/]launcher\.mjs' }
    if ($old) { 'yes' }
  `)) === "yes";
}

export async function executableInUse(path) {
  return (await powershell(String.raw`
    $workers = Get-CimInstance Win32_Process -Filter "Name='worker.exe'"
    if ($workers | Where-Object { !$_.ExecutablePath -or $_.ExecutablePath -eq $env:CODEX_HUB_WORKER }) { 'yes' }
  `, { CODEX_HUB_WORKER: path })) === "yes";
}
