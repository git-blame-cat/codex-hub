import { execFileSync } from "node:child_process";

// codesign 用证书的 SHA-1 指纹选择密钥。应用和独立更新的 Worker 各自保持固定身份。
const certificate = "EE36494C3878DDEF203A52CCDEC3E6AC437FD712";
export const appIdentifier = "com.git-blame-cat.codex-hub";
export const workerIdentifier = appIdentifier + ".worker";

function requirement(identifier) {
  return `identifier "${identifier}" and certificate leaf = H"${certificate}"`;
}

export function signMac(path, identifier) {
  const keychain = process.env.MACOS_SIGNING_KEYCHAIN;
  execFileSync("/usr/bin/codesign", [
    "--force", "--sign", certificate, "--identifier", identifier,
    ...(keychain ? ["--keychain", keychain] : []),
    "-r", "=designated => " + requirement(identifier), path,
  ], { stdio: "inherit" });
}

export function verifyMac(path, identifier) {
  execFileSync("/usr/bin/codesign", [
    "--verify", "--strict", "-R", "=" + requirement(identifier), path,
  ], { stdio: "inherit" });
}
