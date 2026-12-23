import { join } from "node:path";
import { mkdtemp, rename, rm, realpath } from "node:fs/promises";
import { AccountStore, decryptAccountFile } from "../account-store.mjs";
import { sha256 } from "../account-manager/contract.mjs";
import { officialLoginStatus } from "../instances/config.mjs";
import { dataRoot, desktopEnvironment, readJson, readLegacyFile, run, writeJson } from "../platform.mjs";
import { legacyRunning } from "../instances/desktop.mjs";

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

export async function openAccounts() {
  const path = join(dataRoot, "login");
  const marker = join(path, "import.json");
  if (await readJson(marker)) return new AccountStore({ dataDir: path });
  if (await legacyRunning()) throw new Error("请先退出旧注入器，暂未接入账号");
  let index;
  try { index = JSON.parse(await readLegacyFile("accounts.json")); }
  catch (error) {
    if (error.code !== "ENOENT") throw new Error("旧账号索引不可读，已停止导入");
    index = { accounts: [] };
  }
  if (!Array.isArray(index.accounts) || index.version > 3) throw new Error("旧账号库格式不支持");
  const directory = await mkdtemp(join(dataRoot, ".import-"));
  const stage = new AccountStore({ dataDir: directory });
  try {
    await stage.initialize();
    const counts = { imported: 0, skipped: 0, damaged: 0, inactive: 0, incomplete: 0, duplicate: 0 };
    const seen = new Set();
    if (index.accounts.length) {
      const key = Buffer.from(await readLegacyFile("account-storage.key"), "base64");
      if (key.length !== 32) throw new Error("旧库加密密钥不可用");
      for (const { id } of index.accounts) {
        let row;
        try {
          if (!/^[\w.-]+$/.test(id)) throw new Error();
          const raw = await readLegacyFile("accounts/" + id + ".json");
          if (JSON.parse(raw).algorithm !== "AES-256-GCM") throw new Error();
          row = decryptAccountFile(raw, key);
          if (row.id !== id) throw new Error();
        } catch { counts.damaged++; continue; }
        const { accountId, organizationId, email, tokens, authStatus, authMode } = row;
        const identity = JSON.stringify([accountId, organizationId ?? ""]);
        if (authMode !== "oauth" || authStatus !== "active" || !accountId ||
            !tokens?.accessToken || !tokens.refreshToken || seen.has(identity) || seen.has(tokens.refreshToken)) {
          counts.skipped++;
          if (authMode !== "oauth" || authStatus !== "active") counts.inactive++;
          else if (!accountId || !tokens?.accessToken || !tokens.refreshToken) counts.incomplete++;
          else counts.duplicate++;
          continue;
        }
        seen.add(identity);
        seen.add(tokens.refreshToken);
        await stage.upsert({ id, email, accountId, organizationId, authMode, authStatus,
          tokens: { accessToken: tokens.accessToken, idToken: tokens.idToken, refreshToken: tokens.refreshToken } });
        // 暂借旧索引识别原登录者。调度前必须先同步官方状态，退出登录时冻结该副本。
        if (id === index.currentAccountId) await stage.setCurrent(id);
        counts.imported++;
      }
      key.fill(0);
      if (counts.damaged === index.accounts.length) throw new Error("未能解密账号库，已保留旧库");
    }
    if (await legacyRunning()) throw new Error("旧注入器仍在运行，已取消导入");
    await writeJson(join(directory, "import.json"), counts);
    await rename(directory, path);
    return new AccountStore({ dataDir: path });
  } finally { await rm(directory, { recursive: true, force: true }); }
}
