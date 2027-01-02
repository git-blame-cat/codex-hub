import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { runtimeName } from "../src/updater/artifacts.mjs";
import { resolveVersion } from "./resolve-version.mjs";

const { values } = parseArgs({ options: {
  architecture: { type: "string" },
  "input-executable": { type: "string" },
  "node-license": { type: "string" },
  "output-dir": { type: "string" },
} });
const arch = values.architecture;
const version = resolveVersion();
const name = runtimeName("win32", arch, version);
const input = resolve(values["input-executable"]);
const dir = resolve(values["output-dir"]);
const root = resolve(import.meta.dirname, "..");
const bytes = await readFile(input);
const pe = bytes.readUInt32LE(0x3c);
if (bytes.toString("ascii", 0, 2) !== "MZ" || bytes.toString("ascii", pe, pe + 4) !== "PE\0\0" ||
    bytes.readUInt16LE(pe + 4) !== (arch === "arm64" ? 0xaa64 : 0x8664)) {
  throw new Error("Windows 主程序与安装包架构不匹配");
}

await mkdir(dir, { recursive: true });
const runtime = join(dir, name);
await copyFile(input, runtime);
const installer = join(dir, "Codex-Hub-" + version + "-windows-" + arch + "-Setup.exe");
const makensis = process.env.MAKENSIS || join(process.env["ProgramFiles(x86)"] || process.env.ProgramFiles, "NSIS", "makensis.exe");
execFileSync(makensis, [
  "/DVERSION=" + version, "/DARCH=" + arch, "/DAPP_ICON=" + join(root, "assets", "AppIcon.ico"),
  "/DINPUT_EXE=" + runtime, "/DNODE_LICENSE=" + resolve(values["node-license"]), "/DOUTPUT_EXE=" + installer,
  join(root, "installer", "windows-installer.nsi"),
], { stdio: "inherit" });
