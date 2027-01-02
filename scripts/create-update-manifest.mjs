import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { newer, product, releasesUrl, repository, runtimeName, versionPattern } from "../src/updater/artifacts.mjs";
import { resolveVersion } from "./resolve-version.mjs";

const version = resolveVersion();
if (!versionPattern.test(version) || process.env.GITHUB_REPOSITORY !== repository) {
  throw new Error(`请在 ${repository} 发布有效的 1.x 版本`);
}
const tag = "v" + version;
let body = "";
try {
  body = await readFile("docs/releases/" + version + ".md", "utf8");
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
  let gitLog = "";
  try {
    gitLog = execFileSync("git", ["log", "-n", "10", "--pretty=format:- %s"], { encoding: "utf8" }).trim();
  } catch {
    gitLog = "- 常规更新与问题修复";
  }
  body = `# ${version}\n\n${gitLog || "- 常规更新与问题修复"}\n`;
}
const assets = [];
for (const arch of ["arm64", "x64"]) {
  const installers = [
    `Codex-Hub-${version}-macos-${arch}.dmg`,
    `Codex-Hub-${version}-windows-${arch}-Setup.exe`,
  ];
  for (const name of [...installers, runtimeName("darwin", arch, version), runtimeName("win32", arch, version)]) {
    const path = join("release-assets", name);
    const info = await stat(path);
    if (!info.isFile() || !info.size || info.size > 512 * 1024 * 1024) throw new Error("发布文件异常：" + name);
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    const digest = hash.digest("hex");
    assets.push({
      id: Number.parseInt(digest.slice(0, 13), 16) || 1, name, state: "uploaded", size: info.size,
      digest: "sha256:" + digest, browser_download_url: `${releasesUrl}/download/${tag}/${name}`,
    });
  }
}

// 沿用 update.json 的发布列表，保留跨版本更新说明。旧版安装器无法接管 Hub 安装包。
const releases = [{ tag_name: tag, draft: false, prerelease: false, body, assets }];
for (let page = 1; ; page++) {
  const response = await fetch(`https://api.github.com/repos/${repository}/releases?per_page=100&page=${page}`, {
    headers: { Authorization: "Bearer " + process.env.GITHUB_TOKEN, "User-Agent": product },
    redirect: "error", signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error("无法读取发布历史，HTTP " + response.status);
  const items = await response.json();
  for (const item of items) {
    if (item.draft || item.prerelease || !item.tag_name.startsWith("v") || !newer(version, item.tag_name.slice(1))) continue;
    releases.push({ tag_name: item.tag_name, draft: false, prerelease: false, body: item.body ?? "", assets: [] });
  }
  if (items.length < 100) break;
}

releases.sort((a, b) => newer(a.tag_name.slice(1), b.tag_name.slice(1)) ? -1 :
  newer(b.tag_name.slice(1), a.tag_name.slice(1)) ? 1 : 0);
const hub = { product, repository, launcher: 1, storage: 1, control: 1 };
const manifest = JSON.stringify({ schemaVersion: 1, version, hub, releases });
if (Buffer.byteLength(manifest) > 8 * 1024 * 1024) throw new Error("更新清单过大");
await writeFile("release-assets/update.json", manifest);
