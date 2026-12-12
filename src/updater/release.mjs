import { createHash, createPublicKey, verify } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, lstat, mkdtemp, open, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { dataRoot, privateDir, readJson, run, writeJson } from "../platform.mjs";
import { manifestName, runtimeName, product } from "./artifacts.mjs";
import { executableInUse } from "../windows.mjs";
import { identity } from "../instances/desktop.mjs";
import { profileFor } from "../instances/local.mjs";
import pkg from "../../package.json" with { type: "json" };

export const channel = typeof CQI_CHANNEL === "undefined" ? process.env.CQI_DEV_RELEASE_REPO : CQI_CHANNEL;
const trusted = typeof CQI_PUBLIC_KEY === "undefined" ? process.env.CQI_DEV_PUBLIC_KEY : CQI_PUBLIC_KEY;
const windows = process.platform === "win32";
const worker = windows ? "worker.exe" : "worker";
const versions = join(dataRoot, windows ? "versions-" + process.arch : "versions");
const versionPattern = /^1\.(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})$/;
export const pointerPath = join(dataRoot, windows ? "current-" + process.arch + ".json" : "current.json");
export const current = () => readJson(pointerPath, { version: pkg.version, previous: null });
export const artifactName = version => runtimeName(process.platform, process.arch, version);

function url(path) {
  if (!trusted || !/^[\w.-]+\/[\w.-]+$/.test(channel ?? "") ||
      channel.toLowerCase() === "git-blame-cat/codex-quota-injector") throw new Error("独立更新渠道或签名公钥未配置");
  return "https://github.com/" + channel + "/releases/" + path;
}

export function newer(a, b) {
  if (!versionPattern.test(a) || !versionPattern.test(b)) return false;
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  return x[1] > y[1] || x[1] === y[1] && x[2] > y[2];
}

export function authenticate(envelope) {
  const key = createPublicKey(trusted);
  const bytes = Buffer.from(envelope.payload, "base64");
  if (key.asymmetricKeyType !== "ed25519" || !verify(null, bytes, key, Buffer.from(envelope.signature, "base64"))) {
    throw new Error("更新签名无效");
  }
  const m = JSON.parse(bytes.toString("utf8"));
  const file = m.files?.[process.arch];
  if (m.product !== product || m.channel !== channel || !versionPattern.test(m.version) ||
      m.os !== process.platform || m.launcher !== 1 || m.storage !== 1 || m.control !== 1 ||
      !Number.isSafeInteger(file?.size) || file.size <= 0 || file.size > 512 * 1024 * 1024 ||
      !/^[a-f0-9]{64}$/.test(file.sha256) || typeof m.notes !== "string") throw new Error("更新清单与当前环境不兼容");
  return { ...m, file };
}

export async function fetchRelease() {
  const response = await fetch(url("latest/download/" + manifestName(process.platform)), { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error("更新渠道暂不可用");
  let raw = "";
  for await (const chunk of response.body) {
    raw += Buffer.from(chunk).toString("ascii");
    if (raw.length > 512 * 1024) throw new Error("更新清单过大");
  }
  const envelope = JSON.parse(raw);
  return { manifest: authenticate(envelope), envelope };
}

export async function executable(version) {
  if (!versionPattern.test(version)) throw new Error("版本无效");
  await privateDir(versions);
  const dir = await privateDir(join(versions, version));
  const manifest = authenticate(await readJson(join(dir, "signed.json")));
  const path = join(dir, worker);
  const info = await lstat(path);
  if (!info.isFile() || (!windows && info.uid !== process.getuid()) || info.size !== manifest.file.size ||
      manifest.version !== version) throw new Error("安装目录无效");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (hash.digest("hex") !== manifest.file.sha256) throw new Error("更新包摘要不符");
  if (!windows) await run("/usr/bin/codesign", ["--verify", "--strict", path]);
  return path;
}

export async function prepare({ manifest, envelope }, signal) {
  await privateDir(versions);
  const dir = await mkdtemp(join(versions, ".download-"));
  const version = manifest.version;
  try {
    const target = join(versions, version);
    if (await lstat(target).catch(() => null)) return await executable(version);
    const response = await fetch(url("download/v" + version + "/" + artifactName(version)), {
      signal: AbortSignal.any([signal, AbortSignal.timeout(300000)]),
    });
    if (!response.ok) throw new Error("下载失败");
    const path = join(dir, worker);
    const output = await open(path, "wx", 0o600);
    const hash = createHash("sha256");
    let size = 0;
    try {
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > manifest.file.size) throw new Error("更新文件过大");
        hash.update(chunk);
        await output.writeFile(chunk);
      }
      await output.sync();
    } finally { await output.close(); }
    if (size !== manifest.file.size || hash.digest("hex") !== manifest.file.sha256) throw new Error("包内容不匹配");
    if (!windows) {
      await chmod(path, 0o500);
      await run("/usr/bin/codesign", ["--verify", "--strict", path]);
    }
    await writeJson(join(dir, "signed.json"), envelope);
    await rename(dir, target);
    return await executable(version);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

// 无法证实引用已释放时宁可保留。仅删除签名格式正确且目录内容完全受管理的旧程序。
export async function collectVersions() {
  const state = await current();
  const keep = new Set([state.version, state.previous, pkg.version]);
  for (const dir of await readdir(join(dataRoot, "instances"), { withFileTypes: true })) {
    if (!dir.isDirectory() || !/^[a-f0-9]{64}$/.test(dir.name)) continue;
    const record = await readJson(join(dataRoot, "instances", dir.name, "runtime.json"));
    if (!record?.worker) continue;
    if ((await profileFor(record.id)).dir !== join(dataRoot, "instances", dir.name)) return;
    if (await identity(record.worker) || await identity(record.pid)) keep.add(record.version);
  }
  for (const value of await readdir(versions)) {
    if (!versionPattern.test(value) || keep.has(value)) continue;
    const dir = join(versions, value);
    if ((await readdir(dir)).sort().join() !== "signed.json," + worker) continue;
    await executable(value);
    const owners = windows ? await executableInUse(join(dir, worker)) : await run("/usr/sbin/lsof", ["-t", join(dir, worker)])
      .then(() => true, error => error.code !== 1 || !!error.stderr);
    if (!owners) await rm(dir, { recursive: true });
  }
}
