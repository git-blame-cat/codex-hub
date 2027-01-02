import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import process from "node:process";

import { build } from "esbuild";
import { signMac, workerIdentifier } from "./macos-signing.mjs";
import { resolveVersion } from "./resolve-version.mjs";
import { stripWindowsAuthenticode } from "./windows-sea-support.mjs";

const options = parseOptions(process.argv.slice(2));
const root = resolve(import.meta.dirname, "..");
const output = resolve(options.output);
const nodeBinary = resolve(options.nodeBinary);
const workDir = resolve(root, "build", `sea-${process.platform}-${process.arch}`);
const bundle = resolve(workDir, "launcher.cjs");
const configPath = resolve(workDir, "sea-config.json");

await rm(workDir, { recursive: true, force: true });
await mkdir(workDir, { recursive: true });
await mkdir(dirname(output), { recursive: true });

const rootPackageJsonPath = resolve(root, "package.json");
const resolvedVersion = resolveVersion();
// 编译 SEA 时注入单源 Git 版本号，不修改工作区跟踪的 package.json。
const injectResolvedVersionPlugin = {
  name: "inject-resolved-version",
  setup(buildApi) {
    buildApi.onLoad({ filter: /package\.json$/ }, async (args) => {
      if (resolve(args.path) !== rootPackageJsonPath) return null;
      const pkg = JSON.parse(await readFile(args.path, "utf8"));
      pkg.version = resolvedVersion;
      return { contents: JSON.stringify(pkg), loader: "json" };
    });
  },
};

await build({
  entryPoints: [resolve(root, "src", "main.mjs")],
  outfile: bundle,
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node26",
  sourcemap: false,
  minify: false,
  legalComments: "none",
  plugins: [injectResolvedVersionPlugin],
});

// Node 26 原生注入在 Windows 上不会剥除官方签名，须先清理临时副本以免破坏 PE 证书表。
let executable = nodeBinary;
if (process.platform === "win32") {
  executable = resolve(workDir, "node-stripped.exe");
  await copyFile(nodeBinary, executable);
  await stripWindowsAuthenticode(executable);
}

await writeFile(configPath, JSON.stringify({
  main: bundle,
  executable,
  output,
  disableExperimentalSEAWarning: true,
  useSnapshot: false,
  useCodeCache: false,
}, null, 2));

// Windows 交叉构建复用宿主 Node，macOS 调用官方二进制以避免精简构建缺少 SEA 能力。
const builder = process.platform === "win32" ? process.execPath : nodeBinary;
execFileSync(builder, ["--build-sea", configPath], {
  cwd: root,
  stdio: "inherit",
});

if (process.platform === "darwin") {
  await chmod(output, 0o755);
  signMac(output, workerIdentifier);
} else if (process.platform === "win32") {
  await patchWindowsGuiSubsystem(output);
}

function parseOptions(args) {
  const values = {};
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (key === "--output") values.output = args[++index];
    if (key === "--node-binary") values.nodeBinary = args[++index];
  }
  if (!values.output || !values.nodeBinary) {
    throw new Error("用法: build-sea.mjs --node-binary <node> --output <executable>");
  }
  return values;
}

async function patchWindowsGuiSubsystem(path) {
  const image = Buffer.from(await readFile(path));
  const peOffset = image.readUInt32LE(0x3c);
  if (image.toString("ascii", peOffset, peOffset + 4) !== "PE\0\0") {
    throw new Error("生成的 Windows 文件不是有效 PE 可执行文件");
  }
  const optionalHeaderOffset = peOffset + 24;
  const magic = image.readUInt16LE(optionalHeaderOffset);
  if (magic !== 0x10b && magic !== 0x20b) {
    throw new Error(`不支持的 PE Optional Header: 0x${magic.toString(16)}`);
  }
  image.writeUInt16LE(2, optionalHeaderOffset + 68);
  await writeFile(path, image);
}
