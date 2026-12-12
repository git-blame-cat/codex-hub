export const product = "codex-quota-direct";

export const repository = "git-blame-cat/codex-quota-injector";
export const releasesUrl = "https://github.com/" + repository + "/releases";
export const versionPattern = /^1\.(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})$/;

export function newer(a, b) {
  if (!versionPattern.test(a) || !versionPattern.test(b)) return false;
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  return x[1] > y[1] || x[1] === y[1] && x[2] > y[2];
}

export function runtimeName(os, arch, version) {
  if (os !== "darwin" && os !== "win32") throw new Error("不支持的更新平台");
  if (!["x64", "arm64"].includes(arch)) throw new Error("不支持的处理器架构");
  if (os === "darwin") return product + "-" + version + "-macos-" + arch;
  if (os === "win32") return product + "-" + version + "-windows-" + arch + ".exe";
  throw new Error("不支持的更新平台");
}
