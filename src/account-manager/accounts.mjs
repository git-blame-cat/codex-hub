import { sha256 } from "./contract.mjs";
import { decodeJwt, jwtExpiration, isAuthenticationError } from "./tokens.mjs";
import { canExportAccount } from "./transfer.mjs";

function toPublicAccount(account, current) {
  return {
    id: account.id,
    email: account.email,
    authMode: account.authMode,
    planType: account.planType,
    subscriptionActiveUntil: account.subscriptionActiveUntil,
    windows: account.quota?.windows ?? [],
    credits: account.quota?.credits ?? null,
    quotaUpdatedAt: account.quotaUpdatedAt,
    quotaError: account.renewalPending ? "上次续期结果未知，请核对后重新授权" : account.quotaError,
    authStatus: account.authStatus,
    transferredAt: account.transferredAt,
    temporaryExpiresAt: account.temporaryExpiresAt,
    canTransfer: canExportAccount(account, "handoff", current),
    canTemporaryTransfer: canExportAccount(account, "temporary", current),
    currentAccessExpiresAt: current && account.authMode === "oauth" ? jwtExpiration(account.tokens.accessToken) : null,
    current,
  };
}

// 临时账号只能在原有有效期内使用，不能参与续期。
function hasUsableCredentials(account) {
  if (!account || account.renewalPending) return false;
  if (account.authStatus === "active") return true;
  return account.authStatus === "temporary" && account.authMode === "oauth" &&
    Math.min(account.temporaryExpiresAt, jwtExpiration(account.tokens.accessToken)) > Date.now() / 1000;
}

async function upsertOAuthTokens(store, tokens, existingAccount = null, { authStatus = null, temporaryExpiresAt = null } = {}) {
    if (!tokens.accessToken) throw new Error("OAuth 凭据缺少 access_token");
    const idClaims = decodeJwt(tokens.idToken) ?? {};
    const accessClaims = decodeJwt(tokens.accessToken) ?? {};
    const auth = idClaims["https://api.openai.com/auth"] ??
      accessClaims["https://api.openai.com/auth"] ?? {};
    const profile = accessClaims["https://api.openai.com/profile"] ?? {};
    const email = idClaims.email ?? profile.email ?? auth.email;
    if (!email) throw new Error("无法从凭据中识别账号邮箱");
    // auth.json can explicitly select a workspace different from the JWT default.
    const accountId = tokens.accountId ?? auth.chatgpt_account_id ?? null;
    const organizationId = auth.chatgpt_organization_id ?? auth.organization_id ?? null;
    const matches = store.list().filter(account => account.authMode === "oauth" &&
      (account.tokens.accessToken === tokens.accessToken ||
        (tokens.refreshToken && account.tokens.refreshToken === tokens.refreshToken) ||
        (accountId && account.accountId === accountId &&
          (!organizationId || !account.organizationId || organizationId === account.organizationId))));
    if (matches.length > 1 || (existingAccount && matches.length && existingAccount.id !== matches[0].id)) {
      throw new Error("同一凭据或工作区对应多个账号，已暂停覆盖");
    }
    const existing = existingAccount ?? matches[0];
    if (authStatus === "temporary" && existing?.authStatus === "active" &&
      existing.authMode === "oauth" && existing.tokens.refreshToken) {
      return existing;
    }
    const id = existing?.id ?? `codex_${sha256(
      `${email}:${accountId ?? ""}:${organizationId ?? ""}`,
    ).slice(0, 32)}`;
    const nextAuthStatus = authStatus ??
      (existing?.authStatus === "temporary" && !tokens.refreshToken ? "temporary" : "active");
    return store.upsert({
      id,
      email,
      authMode: "oauth",
      tokens: {
        idToken: tokens.idToken || existing?.tokens.idToken || "",
        accessToken: tokens.accessToken,
        refreshToken: nextAuthStatus === "temporary"
          ? null
          : tokens.refreshToken ?? existing?.tokens.refreshToken ?? null,
      },
      accountId: accountId ?? existing?.accountId ?? null,
      organizationId: organizationId ?? existing?.organizationId ?? null,
      planType: auth.chatgpt_plan_type ?? existing?.planType ?? null,
      authStatus: nextAuthStatus,
      transferredAt: null,
      temporaryExpiresAt: nextAuthStatus === "temporary"
        ? temporaryExpiresAt ?? jwtExpiration(tokens.accessToken)
        : null,
      quotaError: isAuthenticationError(existing?.quotaError) ? null : existing?.quotaError,
      renewalPending: false,
      tokenGeneration: (existing?.tokenGeneration ?? 0) + 1,
    });
  }

async function upsertApiKey(store, apiKey, accountName = "API Key") {
    const key = String(apiKey ?? "").trim();
    if (!key) throw new Error("API Key 不能为空");
    return store.upsert({
      id: `apikey_${sha256(key).slice(0, 32)}`,
      email: String(accountName ?? "API Key").trim() || "API Key",
      authMode: "apiKey",
      openaiApiKey: key,
      planType: "API_KEY",
      tokens: {},
      authStatus: "active",
      transferredAt: null,
      temporaryExpiresAt: null,
    });
  }

export { hasUsableCredentials, toPublicAccount, upsertOAuthTokens, upsertApiKey };
