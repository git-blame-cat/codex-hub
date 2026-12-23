import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, link, lstat, mkdtemp, open, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { dataRoot, privateDir, readJson, run, verifyPrivateDir, writeJson } from "../platform.mjs";
import { newer, product, releasesUrl, repository, runtimeName, versionPattern } from "./artifacts.mjs";
import { executableInUse } from "../windows.mjs";
import { identity } from "../instances/desktop.mjs";
import { profileFor } from "../instances/local.mjs";
import pkg from "../../package.json" with { type: "json" };

export { newer };
const api = "https://api.github.com/repos/" + repository + "/releases";
const windows = process.platform === "win32";
const worker = windows ? "worker.exe" : "worker";
const programFiles = windows ? [worker] : [worker, "Codex Hub"];
const versions = join(dataRoot, windows ? "versions-" + process.arch : "versions");
export const pointerPath = join(dataRoot, windows ? "current-" + process.arch + ".json" : "current.json");
export const current = () => readJson(pointerPath, { version: pkg.version, previous: null });
export const artifactName = version => runtimeName(process.platform, process.arch, version);

function releaseAsset(release, version) {
  const name = artifactName(version);
  const asset = release?.assets?.find(item => item.name === name);
  if (release?.tag_name !== "v" + version || release.draft !== false || release.prerelease !== false ||
      asset?.state !== "uploaded" || asset.browser_download_url !== `${releasesUrl}/download/v${version}/${name}` ||
      !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > 512 * 1024 * 1024 ||
      !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) throw new Error("发布文件信息不完整");
  return asset;
}

function checkManifest(manifest, version) {
  const meta = manifest?.hub;
  if (!versionPattern.test(version) || manifest?.version !== version || meta?.product !== product ||
      meta.repository !== repository || meta.launcher !== 1 || meta.storage !== 1 || meta.control !== 1) {
    throw new Error("更新清单与当前环境不兼容");
  }
  return releaseAsset(manifest.release, version);
}

async function readRelease(response) {
  if (!response.ok) throw new Error("GitHub 更新查询失败，HTTP " + response.status);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 8 * 1024 * 1024) throw new Error("更新清单过大");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export async function fetchRelease() {
  const signal = AbortSignal.timeout(15000);
  let response = await fetch(releasesUrl + "/latest/download/update.json", { signal });
  if (response.status === 404) {
    await response.body?.cancel();
    const latest = await readRelease(await fetch(api + "/latest", { signal, redirect: "error" }));
    if (/^v0\.\d+\.\d+$/.test(latest.tag_name)) return null;
    if (!/^v1\.\d+\.\d+$/.test(latest.tag_name)) throw new Error("发布版本不兼容");
    response = await fetch(releasesUrl + "/download/" + latest.tag_name + "/update.json", { signal });
  }
  const { schemaVersion, version, hub, releases } = await readRelease(response);
  if (schemaVersion !== 1 || typeof version !== "string" || !Array.isArray(releases) || releases[0]?.tag_name !== "v" + version) {
    throw new Error("更新清单格式无效");
  }
  // 原仓库在首次发布 1.x 前仍提供 0.x 清单，不将旧版当作可用更新。
  if (/^0\.\d+\.\d+$/.test(version)) return null;
  if (!hub && versionPattern.test(version) && !newer(version, pkg.version)) return null;
  const manifest = { version, hub, release: releases[0] };
  const asset = checkManifest(manifest, version);
  return { manifest, digest: asset.digest };
}

export async function executable(version, expectedDigest) {
  if (!versionPattern.test(version)) throw new Error("版本无效");
  // 只读校验不能创建空版本目录，否则下次更新会误以为已有下载。
  const dir = await verifyPrivateDir(join(versions, version));
  const asset = checkManifest(await readJson(join(dir, "release.json")), version);
  if (expectedDigest && asset.digest !== expectedDigest) throw new Error("本地更新包与发布记录不符");
  const path = join(dir, worker);
  const info = await lstat(path, { bigint: true });
  if (!info.isFile() || (!windows && info.uid !== BigInt(process.getuid())) || info.size !== BigInt(asset.size)) {
    throw new Error("安装目录无效");
  }
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if ("sha256:" + hash.digest("hex") !== asset.digest) throw new Error("更新包摘要不符");
  if (windows) return path;
  await run("/usr/bin/codesign", ["--verify", "--strict", path]);
  // 旧更新包只有 worker。新入口必须与已校验的程序是同一个文件。
  const named = join(dir, "Codex Hub");
  const alias = await lstat(named, { bigint: true }).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!alias) return path;
  if (alias.dev !== info.dev || alias.ino !== info.ino) throw new Error("更新程序入口不一致");
  return named;
}

async function download(body, output, file, report) {
  const hash = createHash("sha256");
  let size = 0;
  report({ phase: "downloading", received: 0, total: file.size });
  // 按时间采样，避免每个数据块都推送面板，也让停传时的速度归零。
  let lastTime = performance.now(), lastSize = 0, lastSpeed;
  const timer = setInterval(() => {
    const now = performance.now();
    const bytesPerSecond = Math.round((size - lastSize) * 1000 / (now - lastTime));
    lastTime = now;
    lastSize = size;
    if (bytesPerSecond === 0 && lastSpeed === 0) return;
    lastSpeed = bytesPerSecond;
    report({ phase: "downloading", received: size, total: file.size, bytesPerSecond });
  }, 1000);
  try {
    for await (const chunk of body) {
      size += chunk.length;
      if (size > file.size) throw new Error("更新文件过大");
      hash.update(chunk);
      await output.writeFile(chunk);
    }
  } finally { clearInterval(timer); }
  if (size !== file.size) throw new Error("包内容不匹配");
  report({ phase: "verifying", downloaded: true });
  await output.sync();
  if ("sha256:" + hash.digest("hex") !== file.digest) throw new Error("包内容不匹配");
}

async function inUse(path) {
  if (windows) return executableInUse(path);
  return run("/usr/sbin/lsof", ["-t", path]).then(() => true, error => error.code !== 1 || !!error.stderr);
}

export async function prepare({ manifest }, signal, report) {
  const { version } = manifest;
  const file = checkManifest(manifest, version);
  // 以原仓库对应标签下的发布文件为准，不执行清单单方面指定的下载。
  const github = await readRelease(await fetch(api + "/tags/v" + version, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), redirect: "error",
  }));
  const published = releaseAsset(github, version);
  if (published.digest !== file.digest || published.size !== file.size) throw new Error("发布文件与清单不一致");
  await privateDir(versions);
  const target = join(versions, version);
  const existing = await verifyPrivateDir(target).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (existing) {
    report({ phase: "verifying" });
    const cached = await executable(version, file.digest).catch(() => null);
    if (cached) return cached;
  }
  const dir = await mkdtemp(join(versions, ".download-"));
  try {
    report({ phase: "connecting" });
    const response = await fetch(published.browser_download_url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(300000)]),
    });
    if (!response.ok) throw new Error("下载失败");
    const path = join(dir, windows ? worker : "Codex Hub");
    const output = await open(path, "wx", 0o600);
    try {
      await download(response.body, output, file, report);
    } finally { await output.close(); }
    if (!windows) {
      await chmod(path, 0o500);
      await run("/usr/bin/codesign", ["--verify", "--strict", path]);
      // 旧版启动器固定校验 worker，保留该入口并用同一份程序提供活动监视器名称。
      await link(path, join(dir, worker));
    }
    await writeJson(join(dir, "release.json"), manifest);
    // 新包验完再隔离坏包。未知文件、链接和在用程序留在原位。
    if (existing) {
      for (const item of await readdir(target, { withFileTypes: true })) {
        if (item.isFile() && item.name === "release.json") continue;
        if (!item.isFile() || !programFiles.includes(item.name)) throw new Error("更新目录包含未知文件");
        if (await inUse(join(target, item.name))) throw new Error("更新程序仍在使用");
      }
      await rename(target, join(versions, `.invalid-${version}-${randomUUID()}`));
    }
    await rename(dir, target);
    return await executable(version, file.digest);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

// 无法证实引用已释放时宁可保留。仅删除清单校验通过且目录内容完全受管理的旧程序。
export async function collectVersions() {
  const state = await current();
  const keep = new Set([state.version, state.previous, pkg.version]);
  for (const dir of await readdir(join(dataRoot, "instances"), { withFileTypes: true })) {
    if (!dir.isDirectory() || !/^[a-f0-9]{64}$/.test(dir.name)) continue;
    const record = await readJson(join(dataRoot, "instances", dir.name, "runtime.json"));
    if (!record?.worker) continue;
    if ((await profileFor(record.id)).dir !== join(dataRoot, "instances", dir.name)) return;
    if ((await identity(record.worker))?.started === record.workerStarted ||
        (await identity(record.pid))?.started === record.started) keep.add(record.version);
  }
  for (const value of await readdir(versions)) {
    if (!versionPattern.test(value) || keep.has(value)) continue;
    const dir = join(versions, value);
    const files = new Set(await readdir(dir));
    if (!files.delete("release.json") || !files.has(worker) || [...files].some(name => !programFiles.includes(name))) continue;
    const path = await executable(value).catch(() => null);
    if (path && !await inUse(path)) await rm(dir, { recursive: true });
  }
}
