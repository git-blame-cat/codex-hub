import { manifestName, runtimeName, product } from "../src/updater/artifacts.mjs";
import { createHash, createPrivateKey, sign, verify } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import pkg from "../package.json" with { type: "json" };

const channel = process.env.CQI_RELEASE_REPO;
if (!/^[\w.-]+\/[\w.-]+$/.test(channel ?? "") ||
    channel.toLowerCase() === process.env.GITHUB_REPOSITORY?.toLowerCase() ||
    channel.toLowerCase() === "git-blame-cat/codex-quota-injector") throw new Error("必须提供独立的发布仓库");
const key = createPrivateKey(process.env.CQI_SIGNING_KEY);
if (key.asymmetricKeyType !== "ed25519") throw new Error("需要 Ed25519 发布密钥");
const notes = await readFile("docs/releases/" + pkg.version + ".md", "utf8");
for (const os of ["darwin", "win32"]) {
  const files = {};
  for (const arch of ["arm64", "x64"]) {
    const bytes = await readFile("release-assets/" + runtimeName(os, arch, pkg.version));
    files[arch] = { size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  }
  const payload = Buffer.from(JSON.stringify({ product, os,
    version: pkg.version, launcher: 1, storage: 1, control: 1, channel, notes, files }));
  const signature = sign(null, payload, key);
  if (!verify(null, payload, process.env.CQI_PUBLIC_KEY, signature)) throw new Error("发布密钥和客户端公钥不匹配");
  await writeFile("release-assets/" + manifestName(os), JSON.stringify({
    payload: payload.toString("base64"), signature: signature.toString("base64"),
  }));
}
