// Browser-serializable factory: all external values arrive through this explicit boundary.
function createMigration({ state, render, renderPanelControls, captureDetailPanelBaseSize, resetDetailPanelSize, enqueue, formatPlan, formatUpdatedAt, escapeHtml }) {
  function selectMode(mode) {
    state.migrationMode = mode;
    state.migrationCurrentId = state.data.currentAccountId;
    const field = mode === "handoff" ? "canTransfer" : "canTemporaryTransfer";
    state.migrationSelectedIds = new Set((state.data.accounts ?? [])
      .filter(account => !account.current && account[field])
      .map(account => account.id));
  }

  function renderMigrationPage(accounts, busy, operation) {
    const mode = state.migrationMode === "handoff" ? "handoff" : "temporary";
    if (state.migrationCurrentId !== state.data.currentAccountId) {
      state.migrationSelectedIds.clear();
      state.migrationCurrentId = state.data.currentAccountId;
    }
    const isEligible = (account) => mode === "handoff"
      ? account.canTransfer === true
      : account.canTemporaryTransfer === true && (!account.current || account.currentAccessExpiresAt > Date.now() / 1000);
    for (const accountId of state.migrationSelectedIds) {
      const account = accounts.find((item) => item.id === accountId);
      if (!account || !isEligible(account)) state.migrationSelectedIds.delete(accountId);
    }
    const rows = accounts.map((account) => {
      const eligible = isEligible(account);
      const checked = eligible && state.migrationSelectedIds.has(account.id);
      let stateText = formatPlan(account.authMode);
      if (account.authStatus === "transferred") stateText = "已转出";
      else if (account.authStatus === "needsReauth") stateText = "需要重新授权";
      else if (account.authStatus === "temporary") stateText = "临时凭据";
      else if (mode === "temporary" && account.authMode === "apiKey") stateText = "仅支持完整转移";
      else if (account.current) {
        if (mode === "handoff") stateText = "当前账号 · 请先切换";
        else if (eligible) stateText = "当前账号";
        else if (!account.currentAccessExpiresAt) stateText = "当前账号 · 有效期未知";
        else if (account.currentAccessExpiresAt <= Date.now() / 1000) stateText = "当前账号 · 已过期";
        else stateText = "当前账号 · 请核实登录";
      }
      return `<label class="migration-account-row">
        <input class="migration-account-checkbox" type="checkbox" value="${escapeHtml(account.id)}" ${checked ? "checked" : ""} ${busy || !eligible ? "disabled" : ""}>
        <span class="migration-account-label" title="${escapeHtml(account.email)}">${escapeHtml(account.email)}</span>
        <span class="migration-account-state">${escapeHtml(stateText)}</span>
      </label>`;
    }).join("");
    const current = accounts.find(account => account.current && isEligible(account));
    const currentNote = current
      ? '<div class="migration-current-note">当前账号的临时凭据有效至 ' + escapeHtml(formatUpdatedAt(current.currentAccessExpiresAt)) + '，到期后需重新导出。</div>'
      : "";
    const modeNote = mode === "temporary"
      ? "当前账号沿用现有登录，不主动续期或改写 Codex 登录。其他所选账号会在导出前续期。新设备无法自动续期。"
      : "如需完整转移当前账号，请先切换到其他账号。所选 OAuth 账号会先续期。导出成功后，本机将所选账号标记为已转出，停止刷新、切换和唤醒。";
    const disabled = !state.data.canCopyMigration || busy || state.migrationSelectedIds.size === 0 ? "disabled" : "";
    const feedback = operation || (state.data.notice
      ? `<div class="instance-notice" role="status">${escapeHtml(state.data.notice)}</div>`
      : "");
    return `<header class="panel-head"><div class="panel-title-wrap"><button class="icon-btn migration-back" type="button" aria-label="返回账号额度">←</button><div><div class="panel-title">账号迁移</div><div class="panel-subtitle">在目标设备选择「登录账号 → Token / JSON」导入</div></div></div>${renderPanelControls()}</header>
      <form class="migration-form">
        <div class="migration-options">
          <label class="migration-option ${mode === "temporary" ? "selected" : ""}"><input class="migration-mode" type="radio" name="migrationMode" value="temporary" ${mode === "temporary" ? "checked" : ""} ${busy ? "disabled" : ""}><span><span class="migration-option-title">临时使用</span><span class="migration-option-note">不导出 refresh token，本机账号不停止。</span></span></label>
          <label class="migration-option ${mode === "handoff" ? "selected" : ""}"><input class="migration-mode" type="radio" name="migrationMode" value="handoff" ${mode === "handoff" ? "checked" : ""} ${busy ? "disabled" : ""}><span><span class="migration-option-title">完整转移</span><span class="migration-option-note">新设备接管刷新凭据，本机进入已转出状态。</span></span></label>
        </div>
        <section class="provider-summary"><div class="provider-note">${escapeHtml(modeNote)}</div><div class="provider-warning">导出内容含明文凭据。剪贴板历史或跨设备同步可能保留副本，请只在可信设备上使用。</div></section>
        <div class="add-title">选择账号</div>
        <div class="migration-account-list">${rows || '<div class="empty">暂无账号</div>'}</div>
        ${currentNote}
        ${feedback}
        <div class="migration-actions">
          <button class="btn migration-submit" type="submit" value="file" ${disabled}>保存为文件</button>
          <button class="btn primary migration-copy" type="submit" value="clipboard" ${disabled}>复制到剪贴板</button>
        </div>
      </form>`;
  }

  function bindMigrationEvents(wrap) {
    wrap.querySelector(".migration-open")?.addEventListener("click", () => {
      captureDetailPanelBaseSize(wrap);
      selectMode("temporary");
      state.page = "migration";
      state.pinned = true;
      state.dismissed = false;
      render();
    });
    wrap.querySelector(".migration-back")?.addEventListener("click", () => {
      state.page = "accounts";
      resetDetailPanelSize();
      state.migrationSelectedIds.clear();
      render();
    });
    wrap.querySelectorAll(".migration-mode").forEach((input) => input.addEventListener("change", () => {
      if (!input.checked) return;
      selectMode(input.value === "handoff" ? "handoff" : "temporary");
      render();
    }));
    wrap.querySelectorAll(".migration-account-checkbox").forEach((input) => input.addEventListener("change", () => {
      if (input.checked) state.migrationSelectedIds.add(input.value);
      else state.migrationSelectedIds.delete(input.value);
      render();
    }));
    wrap.querySelector(".migration-form")?.addEventListener("submit", (event) => {
      event.preventDefault();
      const accountIds = [...state.migrationSelectedIds];
      if (!state.data.canCopyMigration || state.data.operation?.state === "loading" || !accountIds.length) return;
      const copy = event.submitter?.value === "clipboard";
      if (state.migrationMode === "handoff") {
        const warning = [
          `确认完整转移 ${accountIds.length} 个账号？`,
          "",
          "导出前会刷新所选 OAuth 账号。导出成功后，本机将这些账号标记为已转出，停止刷新、切换和唤醒。",
          copy ? "完整凭据将复制到系统剪贴板。粘贴后请清理剪贴板和历史记录。" : "迁移文件包含明文凭据，请只交给目标设备。",
        ].join("\n");
        if (!window.confirm(warning)) return;
      }
      const type = copy ? "account-transfer-copy" : "account-transfer";
      if (enqueue({ type, mode: state.migrationMode, accountIds, currentAccountId: state.migrationCurrentId })) {
        for (const button of event.currentTarget.querySelectorAll(".migration-actions button")) button.disabled = true;
      }
    });
  }

  return { renderMigrationPage, bindMigrationEvents };
}

export { createMigration };
