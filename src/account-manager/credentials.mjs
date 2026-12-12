import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { atomicWrite } from "./contract.mjs";
import { decodeJwt } from "./tokens.mjs";

async function writeOfficialCredentials(codexHome, account) {
  const payload = account.authMode === "apiKey"
    ? { auth_mode: "apikey", OPENAI_API_KEY: account.openaiApiKey }
    : account.tokens.idToken || account.tokens.refreshToken
      ? {
          OPENAI_API_KEY: null,
          tokens: {
            id_token: account.tokens.idToken,
            access_token: account.tokens.accessToken,
            refresh_token: account.tokens.refreshToken ?? "",
            account_id: account.accountId,
          },
          last_refresh: new Date().toISOString(),
        }
      : { OPENAI_API_KEY: null, personal_access_token: account.tokens.accessToken };
  await mkdir(codexHome, { recursive: true, mode: 0o700 });
  await atomicWrite(join(codexHome, "auth.json"), `${JSON.stringify(payload, null, 2)}\n`);
  // 用户主动切换仅允许文件后端，其他后端由官方客户端处理。
}

function matchOfficialAccount(credentials, accounts) {
  if (!credentials || typeof credentials !== "object") return undefined;

  const apiKey = typeof credentials.OPENAI_API_KEY === "string"
    ? credentials.OPENAI_API_KEY.trim()
    : "";
  if (apiKey) {
    return accounts.find((account) =>
      account.authMode === "apiKey" && account.openaiApiKey === apiKey
    ) ?? null;
  }

  const tokens = credentials.tokens && typeof credentials.tokens === "object"
    ? credentials.tokens
    : {};
  const idToken = tokens.id_token ?? tokens.idToken ?? "";
  const accessToken =
    tokens.access_token ?? tokens.accessToken ?? credentials.personal_access_token ?? "";
  const idClaims = decodeJwt(idToken) ?? {};
  const accessClaims = decodeJwt(accessToken) ?? {};
  const auth = idClaims["https://api.openai.com/auth"] ??
    accessClaims["https://api.openai.com/auth"] ?? {};
  const accountId = tokens.account_id ?? tokens.accountId ?? auth.chatgpt_account_id ?? null;
  const org = auth.chatgpt_organization_id ?? auth.organization_id ?? null;
  const exact = accounts.filter(a => a.authMode === "oauth" &&
    ((accessToken && a.tokens.accessToken === accessToken) ||
      (tokens.refresh_token && a.tokens.refreshToken === tokens.refresh_token)));
  if (exact.length > 1) throw new Error("官方登录凭据对应多个账号，已暂停同步");
  if (exact.length === 1) return exact[0];
  if (!accountId) throw new Error("无法确认官方工作区身份");
  const matches = accounts.filter(a => a.authMode === "oauth" && a.accountId === accountId &&
    (!org || !a.organizationId || org === a.organizationId));
  if (matches.length > 1) throw new Error("工作区身份存在冲突，已暂停同步");
  return matches[0] ?? null;
}

export { writeOfficialCredentials, matchOfficialAccount };
