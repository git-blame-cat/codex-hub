export const product = "codex-quota-direct";

// 保留已安装 macOS 客户端使用的清单名。平台和架构共同决定下载目标。
export function manifestName(os) {
  if (os === "darwin") return "direct-v1.json";
  if (os === "win32") return "direct-windows-v1.json";
  throw new Error("不支持的更新平台");
}

export function runtimeName(os, arch, version) {
  if (!["x64", "arm64"].includes(arch)) throw new Error("不支持的处理器架构");
  if (os === "darwin") return product + "-" + version + "-macos-" + arch;
  if (os === "win32") return product + "-" + version + "-windows-" + arch + ".exe";
  throw new Error("不支持的更新平台");
}
