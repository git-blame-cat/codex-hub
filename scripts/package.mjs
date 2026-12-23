import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import checksums from "./node-shasums.json" with { type: "json" };

const { values: { architecture: arch } } = parseArgs({
  options: { architecture: { type: "string", default: process.arch } },
});
const windows = process.platform === "win32";
if (!windows && process.platform !== "darwin") throw new Error("仅支持在 macOS 和 Windows 打包");
const version = readFileSync(join(import.meta.dirname, ".node-version"), "utf8").trim();
const runtime = `node-v${version}-${windows ? "win" : "darwin"}-${arch}`;
const archive = runtime + (windows ? ".zip" : ".tar.gz");
const expected = checksums[archive];
if (!expected) throw new Error(`缺少官方 Node.js 校验值：${archive}`);

// 官方原包独立于仓库和应用版本。每次都用随源码固定的官方摘要校验，命中时无需联网。
const cache = windows
  ? join(process.env.LOCALAPPDATA, "Codex Hub", "Cache", "node-runtimes")
  : join(homedir(), "Library", "Caches", "Codex Hub", "node-runtimes");
const file = join(cache, archive);
if (existsSync(file) && hash("sha256", readFileSync(file)) === expected) {
  console.log("复用官方 Node.js 缓存", file);
} else {
  mkdirSync(cache, { recursive: true });
  const temp = `${file}.${process.pid}.part`;
  try {
    console.log("下载官方 Node.js", archive);
    execFileSync("curl", ["-fsSL", "--retry", "3", "-o", temp, `https://nodejs.org/dist/v${version}/${archive}`],
      { stdio: "inherit" });
    if (hash("sha256", readFileSync(temp)) !== expected) throw new Error(`Node.js 校验失败：${archive}`);
    // 仅在下载完整且校验通过后替换缓存，避免中断留下半包。
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

// 解压副本随构建目录清理，签名和封装不触碰缓存。
const dir = join("build", "node-runtimes");
const node = runtime + (windows ? "/node.exe" : "/bin/node");
const license = runtime + "/LICENSE";
mkdirSync(dir, { recursive: true });
const tar = windows ? join(process.env.SystemRoot, "System32", "tar.exe") : "/usr/bin/tar";
execFileSync(tar, ["-xf", file, "-C", dir, node, license], { stdio: "inherit" });

const platform = windows ? "windows" : "macos";
const output = join("build", "native", `Codex Hub-${arch}${windows ? ".exe" : ""}`);
execFileSync(process.execPath, [
  "scripts/build-sea.mjs", "--node-binary", join(dir, node), "--output", output,
], { stdio: "inherit" });
execFileSync(process.execPath, [
  `scripts/package-${platform}.mjs`, "--architecture", arch, "--input-executable", output,
  "--node-license", join(dir, license), "--output-dir", join("release", `${platform}-${arch}`),
], { stdio: "inherit" });
