import { join } from "node:path";
import { realpath } from "node:fs/promises";
import { sha256 } from "../account-manager/contract.mjs";
import { officialLoginStatus } from "../instances/config.mjs";
import { desktopEnvironment, readJson, run } from "../platform.mjs";

export async function readLogin(home, backend) {
  if (backend === "auto" || backend === "keyring") {
    if (process.platform === "win32") {
      // 自动和系统存储由官方 CLI 选择。只同步当前访问状态，不读取凭据库或请求续期。
      try {
        const status = await officialLoginStatus(home, desktopEnvironment());
        if (!status.authMethod && !status.authToken && status.requiresOpenaiAuth === true) return null;
        if (!status.authToken) throw new Error();
        const method = String(status.authMethod).toLowerCase();
        if (method === "apikey") return { OPENAI_API_KEY: status.authToken };
        if (method === "chatgpt") return { tokens: { access_token: status.authToken } };
        throw new Error();
      } catch {
        throw new Error("Windows 官方登录状态不可确认，已暂停凭据同步");
      }
    }
    const account = "cli|" + sha256(await realpath(home)).slice(0, 16);
    try {
      const { stdout } = await run("/usr/bin/security", ["find-generic-password", "-s", "Codex Auth", "-a", account, "-w"],
        { timeout: 5000 });
      return JSON.parse(stdout);
    } catch (error) {
      if (error.code !== 44) throw new Error("官方钥匙串不可读，已暂停凭据同步");
      if (backend === "keyring") return null;
    }
  } else if (backend !== "file") throw new Error("尚未确认官方凭据后端");
  try { return await readJson(join(home, "auth.json")); }
  catch { throw new Error("无法读取官方登录状态"); }
}
