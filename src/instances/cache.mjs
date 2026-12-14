import { chmod, lstat, readdir, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import { acquire, dataRoot, privateDir, readJson, run, verifyPrivateDir, writeJson } from "../platform.mjs";
import { isRegular, powershell } from "../windows.mjs";
import { identity } from "./desktop.mjs";
import { hash } from "./local.mjs";

const pending = root => join(root, "pending-platform-cleanup");

export async function queuePlatformCleanup(root, { id, revision }) {
  const dir = await privateDir(pending(root));
  await writeJson(join(dir, hash(id) + ".json"), { id, revision });
}

// 面板启动时尚未接收操作。仍在配置中的平台未完成删除，只撤销意图，不碰实例目录。
export async function pendingPlatformCleanups(platforms) {
  const dir = pending(dataRoot);
  const keys = new Set();
  let names;
  try { names = await readdir(await verifyPrivateDir(dir)); }
  catch (error) { if (error.code === "ENOENT") return keys; throw error; }
  const configured = new Set(platforms.map(platform => hash(platform.id)));
  for (const name of names) {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
    const key = name.slice(0, -5);
    if (configured.has(key)) await unlink(join(dir, name)).catch(() => {});
    else keys.add(key);
  }
  return keys;
}

// 桌面退出后，文档进程可能仍在使用独立运行副本。
async function inUse(key) {
  if (process.platform === "win32") {
    return (await powershell(`
      if (Get-CimInstance Win32_Process | Where-Object {
        $_.CommandLine -like "*$env:CODEX_HUB_INSTANCE_KEY*" -or $_.ExecutablePath -like "*$env:CODEX_HUB_INSTANCE_KEY*"
      }) { 'yes' }
    `, { CODEX_HUB_INSTANCE_KEY: key })) === "yes";
  }
  const { stdout } = await run("/bin/ps", ["-U", String(process.getuid()), "-ww", "-o", "command="],
    { maxBuffer: 8 << 20 });
  return stdout.includes(key);
}

// macOS 的文档运行副本目录是只读的。只恢复目录的用户写权限，不跟随链接或修改文件权限。
async function unlockRuntime(path) {
  await verifyPrivateDir(path);
  await chmod(path, 0o700);
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.isDirectory()) await unlockRuntime(join(path, entry.name));
  }
}

async function clearDesktop(desktop) {
  await verifyPrivateDir(desktop);
  const caches = ["Cache", "Code Cache", "GPUCache", "DawnGraphiteCache", "DawnWebGPUCache"];
  const paths = [
    "component_crx_cache", "extensions_crx_cache", "GPUPersistentCache", "GraphiteDawnCache", "ShaderCache",
    ...caches, ...caches.map(name => join("Default", name)),
  ];
  for (const name of paths) {
    try {
      const path = await verifyPrivateDir(join(desktop, name));
      await rm(path, { recursive: true });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  // 只删除客户端生成的运行副本，保留同级的文档存储和导出目录。
  if (process.platform !== "darwin") return;
  const root = join(desktop, "artifact-sessions", "runtime-generations");
  try { await verifyPrivateDir(root); }
  catch (error) { if (error.code === "ENOENT") return; throw error; }
  for (const name of await readdir(root)) {
    if (!/^generation-[A-Za-z0-9_-]+$/.test(name)) continue;
    const path = join(root, name);
    await unlockRuntime(path);
    await rm(path, { recursive: true });
  }
}

// 只有确实被占用时才返回 false。其余异常交给面板提示，不在每轮窗口扫描时重试。
export async function cleanRemovedPlatform(key) {
  if (!/^[a-f0-9]{64}$/.test(key) || key === hash("official")) throw new Error("清理目标无效");
  const file = join(pending(dataRoot), key + ".json");
  const record = await lstat(file).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!record) return true;
  if (!record.isFile() || record.nlink !== 1) throw new Error("清理记录路径异常");
  await verifyPrivateDir(pending(dataRoot));
  const dir = await verifyPrivateDir(join(dataRoot, "instances", key));
  const lock = join(dir, "owner.lock");
  if (!await isRegular(lock) || (await lstat(lock)).nlink !== 1) throw new Error("平台锁路径异常");
  const release = acquire(lock);
  if (!release) return false;
  try {
    // 等待锁期间另一方可能已经完成清理并移除登记。
    const task = await readJson(file);
    if (task === null && !await isRegular(file)) return true;
    if (!task || typeof task.id !== "string" || hash(task.id) !== key || !Number.isInteger(task.revision)) {
      throw new Error("清理记录无效");
    }
    const settings = await readJson(join(dataRoot, "extra-model-settings.json"));
    if (settings?.version !== 17 || !Array.isArray(settings.platforms)) throw new Error("无法确认平台配置");
    // 兼容进程可能在配置提交前退出，保留登记给提交成功后的面板接手。
    if (settings.platforms.some(item => item.id === task.id)) return true;
    const disabled = await readJson(join(dir, "disabled.json"));
    if (disabled?.revision !== task.revision) throw new Error("停用记录与删除请求不匹配");
    const entry = await readJson(join(dir, "runtime.json"));
    if (entry) {
      if (entry.id !== task.id || !Number.isSafeInteger(entry.pid) || entry.pid <= 1) throw new Error("实例登记无效");
      const owner = await identity(entry.pid);
      if (owner && owner.started === entry.started) return false;
    }
    if (await inUse(key)) return false;
    await clearDesktop(join(dir, "desktop"));
    await unlink(file);
    return true;
  } finally { release(); }
}
