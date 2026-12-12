// Browser-serializable factory: all external values arrive through this explicit boundary.
function createAccounts({ state, renderCapacity, renderWakeupStatus, enqueue, formatReset, formatExpiry, formatUpdatedAt, formatPlan, levelClass, number, escapeHtml }) {
  function renderAccount(account) {
    const windows = Array.isArray(account.windows) ? account.windows : [];
    const credits = account.credits?.unlimited ? "无限" : account.credits?.formattedUsd;
    const quotaHtml = windows.length || credits
      ? `<div class="window-list">${windows.map(renderWindow).join("")}${credits && (!account.current || !windows.length)
        ? `<span class="window-credit">点数：${escapeHtml(credits)}</span>` : ""}</div>`
      : '<div class="expiry">暂无额度数据</div>';
    const expiry = formatExpiry(account.subscriptionActiveUntil);
    const updatedAt = formatUpdatedAt(account.quotaUpdatedAt);
    const busy = state.data.operation?.state === "loading";
    const needsReauth = account.authStatus === "needsReauth";
    const transferred = account.authStatus === "transferred";
    const temporary = account.authStatus === "temporary";
    const switchControl = account.current
      ? ""
      : transferred
        ? ""
      : needsReauth
        ? '<span class="badge">需要重新授权</span>'
        : `<button class="btn primary account-switch switch-account" type="button" data-account-id="${escapeHtml(account.id)}" data-account-tooltip="切换到此账号" aria-label="切换到此账号" ${busy ? "disabled" : ""}>切换</button>`;
    const removeControl = `<button class="btn account-remove remove-account" type="button" data-account-id="${escapeHtml(account.id)}" data-account-email="${escapeHtml(account.email)}" title="${account.current ? "当前账号请先切换后再移除" : "移除本工具保存的账号凭据"}" ${busy || account.current ? "disabled" : ""}>移除</button>`;
    const authStateControl = transferred
      ? `<button class="badge transferred restore-transferred" type="button" data-account-id="${escapeHtml(account.id)}" data-account-email="${escapeHtml(account.email)}" data-auth-mode="${escapeHtml(account.authMode)}" title="点击验证并恢复本机使用" ${busy ? "disabled" : ""}>已转出</button>`
      : temporary
        ? '<span class="badge">临时</span>'
        : "";
    const stateMeta = transferred
      ? `<span>转出：${escapeHtml(formatUpdatedAt(account.transferredAt))}</span>`
      : temporary
        ? `<span>临时至：${escapeHtml(formatUpdatedAt(account.temporaryExpiresAt))}</span>`
        : `<span title="${escapeHtml(expiry)}">订阅：${escapeHtml(formatExpiry(account.subscriptionActiveUntil, true))}</span>`;
    return `<article class="account-card ${account.current ? "current" : ""} ${transferred ? "transferred" : ""}">
      <div class="account-head"><span class="account-email" title="${escapeHtml(account.email)}">${escapeHtml(account.email)}</span><span class="badges">${account.current ? '<span class="badge current">当前</span>' : ""}${authStateControl}${switchControl}${removeControl}${renderWakeupStatus(account)}<span class="badge">${escapeHtml(formatPlan(account.planType ?? account.authMode))}</span></span></div>
      <div class="expiry account-meta">${stateMeta}<span title="${escapeHtml(updatedAt)}">最后刷新：${escapeHtml(formatUpdatedAt(account.quotaUpdatedAt, true))}</span></div>
      ${quotaHtml}
      ${renderCapacity(account)}
      ${account.quotaError ? `<div class="quota-error">刷新异常：${escapeHtml(account.quotaError)}</div>` : ""}
    </article>`;
  }

  function renderWindow(quota) {
    const remaining = number(quota.remainingPercent);
    const resetText = quota.resetsAt ? `重置：${escapeHtml(formatReset(quota.resetsAt, true))}` : "";
    return `<div class="window-row">
      <span class="window-label">${escapeHtml(quota.label ?? "Usage")}</span>
      <span class="window-left ${levelClass(remaining)}">${remaining}%</span>
      <span class="window-track"><i style="width:${remaining}%"></i></span>
      <span class="window-reset" title="${quota.resetsAt ? escapeHtml(formatReset(quota.resetsAt)) : ""}">${resetText}</span>
    </div>`;
  }

  function bindLoginPicker(wrap, picker) {
    const toggle = picker.querySelector(".login-toggle");
    const options = picker.querySelector("#login-options");
    const imports = options.querySelectorAll("[aria-controls]");
    const showOptions = (open) => {
      options.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
    };
    const showForm = (selected) => {
      showOptions(false);
      for (const button of imports) {
        const pane = state.shadow.getElementById(button.getAttribute("aria-controls"));
        pane.hidden = button !== selected;
        button.setAttribute("aria-expanded", String(!pane.hidden));
        if (!pane.hidden) pane.querySelector("textarea, input").focus();
      }
      if (!selected) toggle.focus();
    };
    toggle.addEventListener("click", () => showOptions(options.hidden));
    picker.addEventListener("keydown", event => {
      if (event.key === "Escape" && !options.hidden) {
        event.preventDefault();
        event.stopPropagation();
        showOptions(false);
        toggle.focus();
      }
    });
    const panel = picker.closest(".quota-popover");
    const closeOutside = event => {
      if (!options.hidden && !picker.contains(event.target)) showOptions(false);
    };
    panel.addEventListener("pointerdown", closeOutside);
    panel.addEventListener("focusin", closeOutside);
    for (const button of imports) button.addEventListener("click", () => showForm(button));
    for (const button of wrap.querySelectorAll(".login-cancel")) {
      button.addEventListener("click", () => showForm(null));
    }
    options.querySelector(".oauth-add").addEventListener("click", () => {
      showForm(null);
      enqueue({ type: "oauth-add" });
    });
  }

  function bindAccountEvents(wrap) {
    const picker = wrap.querySelector(".login-picker");
    if (picker) bindLoginPicker(wrap, picker);
    wrap.querySelectorAll(".switch-account").forEach((button) => button.addEventListener("click", () => {
      if (window.confirm("切换账号需要重新打开官方窗口，存在活动回合时将取消。继续？")) {
        enqueue({ type: "switch-account", accountId: button.dataset.accountId });
      }
    }));
    wrap.querySelectorAll(".restore-transferred").forEach((button) => button.addEventListener("click", () => {
      const email = button.dataset.accountEmail || "该账号";
      const apiKey = button.dataset.authMode === "apiKey";
      const warning = apiKey
        ? `确认恢复 ${email} 在本机的使用？\n\n恢复后，本机与新设备可能同时使用同一 API Key 并分别产生费用。请确认新设备已经停止使用。`
        : `确认恢复 ${email} 在本机的使用？\n\n仅在迁移数据尚未导入，或新设备已经停止使用时恢复。恢复会刷新本机保留的 refresh token，可能使新设备登录失效；如果 Token 已被新设备轮换，本机将需要重新 OAuth。`;
      if (!window.confirm(warning)) return;
      button.disabled = true;
      enqueue({ type: "restore-transferred", accountId: button.dataset.accountId });
    }));
    wrap.querySelectorAll(".remove-account").forEach((button) => button.addEventListener("click", () => {
      const email = button.dataset.accountEmail || "该账号";
      if (!window.confirm(`确定移除 ${email}？\n\n将删除本工具保存的账号凭据，不会注销 OpenAI 账号。`)) return;
      button.disabled = true;
      enqueue({ type: "remove-account", accountId: button.dataset.accountId });
    }));
    wrap.querySelector(".oauth-cancel")?.addEventListener("click", () => enqueue({ type: "oauth-cancel" }));
    wrap.querySelector(".token-form")?.addEventListener("submit", (event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      if (enqueue({ type: "token-add", token: String(form.get("token") ?? "") })) event.currentTarget.reset();
    });
    wrap.querySelector(".api-key-form")?.addEventListener("submit", (event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      if (enqueue({ type: "api-key-add", name: String(form.get("name") ?? ""), apiKey: String(form.get("apiKey") ?? "") })) {
        event.currentTarget.reset();
      }
    });
  }

  return { renderAccount, bindAccountEvents };
}

export { createAccounts };
