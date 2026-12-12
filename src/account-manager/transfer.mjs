import { spawn } from "node:child_process";
import { once } from "node:events";
import { finished } from "node:stream/promises";
import { join } from "node:path";
import { TRANSFER_KIND, TRANSFER_VERSION, TRANSFER_MODES, atomicWrite } from "./contract.mjs";
import { jwtExpiration, isPermanentRefreshError } from "./tokens.mjs";

// 迁移内容只通过标准输入交给系统剪贴板，不进入命令行、页面或临时文件。
async function copyMigration(json) {
  const windows = process.platform === "win32";
  const command = windows
    ? join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : "/usr/bin/pbcopy";
  const args = windows ? ["-NoProfile", "-NonInteractive", "-STA", "-Command", `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Windows.Forms
    $reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
    [System.Windows.Forms.Clipboard]::SetText($reader.ReadToEnd())
  `] : [];
  try {
    const child = spawn(command, args, {
      windowsHide: true, timeout: 15000, stdio: ["pipe", "ignore", "ignore"],
      env: windows ? process.env : { ...process.env, LC_ALL: "en_US.UTF-8" },
    });
    const closed = once(child, "close");
    const written = finished(child.stdin, { readable: false });
    child.stdin.end(json, "utf8");
    const [[code]] = await Promise.all([closed, written]);
    if (code !== 0) throw new Error();
  } catch {
    throw new Error("未能确认剪贴板写入成功，未生成文件。请检查剪贴板后重试。");
  }
}

function toTransferAccount(account, mode) {
  const common = {
    id: account.id,
    email: account.email,
    authMode: account.authMode,
  };
  if (account.authMode === "apiKey") {
    return { ...common, OPENAI_API_KEY: account.openaiApiKey };
  }
  const result = {
    ...common,
    tokens: {
      id_token: account.tokens.idToken,
      access_token: account.tokens.accessToken,
      account_id: account.accountId,
    },
  };
  if (mode === "handoff") result.tokens.refresh_token = account.tokens.refreshToken ?? "";
  if (mode === "temporary") {
    result.temporary_expires_at = jwtExpiration(account.tokens.accessToken);
  }
  return result;
}

function canExportAccount(account, mode, current) {
  if (!account || account.renewalPending || account.authStatus !== "active") return false;
  if (current) {
    return mode === "temporary" && account.authMode === "oauth" &&
      jwtExpiration(account.tokens.accessToken) > Date.now() / 1000;
  }
  if (account.authMode === "apiKey") return mode === "handoff" && Boolean(account.openaiApiKey);
  return Boolean(account.tokens.accessToken && account.tokens.refreshToken);
}

async function transferAccounts({ mode, accountIds, currentAccountId, destination }, {
  store, exportDirectory, syncCurrentAccountFromOfficialCredentials, withAccountLock, refreshStoredTokens,
}) {
  if (!TRANSFER_MODES.has(mode)) throw new Error("请选择临时使用或完整转移");
  if (destination !== "file" && destination !== "clipboard") throw new Error("请选择导出方式");
  const ids = [...new Set(Array.isArray(accountIds) ? accountIds : [])];
  if (!ids.length) throw new Error("请至少选择一个可迁移账号");

  // 以用户点击时看到的登录身份为准。不能让切换账号把只读导出变成主动续期。
  function selectedAccount(id) {
    if (store.index.currentAccountId !== currentAccountId) throw new Error("官方登录已切换，请重新选择账号");
    const account = store.get(id);
    const current = id === currentAccountId;
    if (current && mode === "handoff") throw new Error("完整转移前请先切换到其他账号");
    if (!canExportAccount(account, mode, current)) {
      if (current) throw new Error("当前登录已失效或无法确认有效期，请在 Codex 中更新登录后重试");
      throw new Error("所选账号已不可迁移，请刷新列表后重新选择");
    }
    return account;
  }

  await syncCurrentAccountFromOfficialCredentials();
  const selected = ids.map(selectedAccount);
  for (const account of selected) {
    // 当前账号仅使用官方客户端最近同步的访问凭据，续期仍由客户端负责。
    if (account.id === currentAccountId || account.authMode !== "oauth") continue;
    try {
      await withAccountLock(account.id, () => refreshStoredTokens(selectedAccount(account.id)));
    } catch (error) {
      if (isPermanentRefreshError(error)) {
        await store.update(account.id, {
          authStatus: "needsReauth",
          quotaError: `迁移前刷新失败，需要重新授权（${error.code ?? error.message}）`,
        });
      }
      throw error;
    }
  }
  if (selected.some(account => account.authMode === "oauth" && account.id !== currentAccountId)) {
    await syncCurrentAccountFromOfficialCredentials();
  }
  const accounts = ids.map(selectedAccount);
  if (mode === "temporary" && accounts.some(account => !(jwtExpiration(account.tokens.accessToken) > Date.now() / 1000))) {
    throw new Error("临时凭据已过期或无法确认有效期，请刷新账号后重试");
  }
  const exportedAt = new Date();
  const payload = {
    version: TRANSFER_VERSION,
    kind: TRANSFER_KIND,
    mode,
    exportedAt: exportedAt.toISOString(),
    accounts: accounts.map((account) => toTransferAccount(account, mode)),
  };

  const json = JSON.stringify(payload, null, 2);
  const transferred = [];
  let exportPath;
  try {
    if (mode === "handoff") {
      for (const account of accounts) {
        await store.update(account.id, latest => {
          if (store.index.currentAccountId !== currentAccountId || latest.tokenGeneration !== account.tokenGeneration ||
              !canExportAccount(latest, mode, latest.id === store.index.currentAccountId)) {
            throw new Error("账号状态已变化，请重新选择账号");
          }
          return {
            authStatus: "transferred",
            transferredAt: exportedAt.getTime(),
            temporaryExpiresAt: null,
            quotaError: null,
            wakeup: { ...latest.wakeup, enabled: false },
          };
        });
        transferred.push(account);
      }
    }
    if (destination === "clipboard") {
      await copyMigration(json);
    } else {
      const fileName = `codex-quota-${mode}-${exportedAt.toISOString().replace(/[:.]/g, "-")}.json`;
      exportPath = join(exportDirectory, fileName);
      await atomicWrite(exportPath, json + "\n");
    }
  } catch (error) {
    // 仅撤销此次标记，不能用旧快照覆盖期间发生变化的登录凭据。
    let failed = false;
    for (const account of transferred) {
      try {
        await store.update(account.id, latest => {
          if (latest.authStatus !== "transferred" || latest.transferredAt !== exportedAt.getTime() ||
              latest.tokenGeneration !== account.tokenGeneration) throw new Error("账号状态已变化");
          return {
            authStatus: account.authStatus, transferredAt: account.transferredAt,
            temporaryExpiresAt: account.temporaryExpiresAt, quotaError: account.quotaError, wakeup: account.wakeup,
          };
        });
      } catch { failed = true; }
    }
    if (failed) throw new Error("完整转移未完成，部分账号未能恢复。请核对账号状态后再操作。");
    throw error;
  }

  const label = mode === "handoff" ? "完整转移" : "临时迁移";
  return {
    message: destination === "clipboard"
      ? `已将 ${accounts.length} 个账号的${label} JSON 复制到剪贴板，粘贴后请清理剪贴板。`
      : `已生成 ${accounts.length} 个账号的${label}文件，保存在 ${exportPath}`,
    exportPath,
    mode,
    restartRequired: false,
  };
}

export { transferAccounts, canExportAccount };
