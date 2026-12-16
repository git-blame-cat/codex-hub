import { MAX_CONVERSATION_USAGE_CACHE, WIDGET_RUNTIME_VERSION } from "./contract.mjs";
import { paginateGenerationDetails, formatGenerationDetailTitle, formatGenerationPhaseText, generationToolRows, generationExecutionRemainder, formatGenerationPrimaryText, averageGenerationNetworkLatency } from "./generation-display.mjs";
import { createGenerationToolRow } from "./generation-display.mjs";
import { selectConversationNetworkLatency, formatNetworkLatencyText, formatConversationUsageSummary } from "./usage-display.mjs";
import { calculateScrollbarEndPadding } from "./layout-display.mjs";
import { WIDGET_FEATURES } from "./browser-features.mjs";
import { WIDGET_STYLES } from "./styles.mjs";

function installQuotaWidget(
  calculateMaxHeight = (chipTop) => Math.max(0, Math.min(720, Math.floor(Number(chipTop) - 54))),
  runtimeVersion = WIDGET_RUNTIME_VERSION,
  paginateDetails = paginateGenerationDetails,
  detailTitle = formatGenerationDetailTitle,
  phaseText = formatGenerationPhaseText,
  primaryText = formatGenerationPrimaryText,
  usageSummaryText = formatConversationUsageSummary,
  selectNetworkLatency = selectConversationNetworkLatency,
  networkLatencyText = formatNetworkLatencyText,
  averageNetworkLatency = averageGenerationNetworkLatency,
  toolRows = generationToolRows,
  toolRowElement = createGenerationToolRow,
  executionRemainder = generationExecutionRemainder,
  scrollbarEndPadding = calculateScrollbarEndPadding,
  features = WIDGET_FEATURES,
  styles = WIDGET_STYLES,
  conversationUsageCacheLimit = MAX_CONVERSATION_USAGE_CACHE,
) {
  const GLOBAL_KEY = "__codexHubWidget";
  const ROOT_ID = "codex-hub-root";
  const GLOBAL_STYLE_ID = "codex-hub-global-style";
  const VERSION = runtimeVersion;
  const CONVERSATION_TOOLTIP_DELAY_MS = 500;
  const ACCOUNT_TOOLTIP_DELAY_MS = 300;
  const CUSTOM_REASONING_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
  if (window[GLOBAL_KEY]?.version === VERSION) return VERSION;
  for (const [legacyKey, legacyRootId, legacyStyleId] of [
    ["__codexQuotaWidget", "codex-quota-injector-root", "codex-quota-injector-global-style"],
    [GLOBAL_KEY, ROOT_ID, GLOBAL_STYLE_ID],
  ]) {
    try {
      window[legacyKey]?.destroy?.();
    } catch {}
    document.getElementById(legacyRootId)?.remove();
    document.getElementById(legacyStyleId)?.remove();
    delete window[legacyKey];
  }

  const globalStyleText = styles.globalStyleText;

  function ensureGlobalStyle() {
    let style = document.getElementById(GLOBAL_STYLE_ID);
    if (!style) {
      style = document.createElement("style");
      style.id = GLOBAL_STYLE_ID;
      (document.head ?? document.documentElement).append(style);
    }
    if (style.textContent !== globalStyleText) {
      style.textContent = globalStyleText;
    }
  }

  const state = {
    data: {
      accounts: [],
      windows: [],
      currentAccountId: null,
      operation: null,
      extraModels: { platforms: [] },
      tokenUsage: { status: "ready", turns: [] },
      safeRestart: null,
    },
    dataJson: "",
    dataRevision: null,
    tokenUsageRevision: null,
    root: null,
    shadow: null,
    layout: "legacy",
    mountContainer: null,
    mountAnchor: null,
    resizeHandler: null,
    documentPointerHandler: null,
    pinned: false,
    toolsExpanded: false,
    dismissed: false,
    actions: [],
    frozen: false,
    dirty: new Set(),
    safeRestartRequested: false,
    safeRestartForcing: false,
    page: "accounts",
    migrationMode: "temporary",
    migrationCurrentId: null,
    migrationSelectedIds: new Set(),
    wakeupDrafts: new Map(),
    accountTooltipTimer: null,
    extraPlatformDraft: null,
    extraPlatformDrafts: new Map(),
    modelDiscoveryRequest: null,
    extraModelDetectionRequests: new Map(),
    extraPlatformSaveRequest: null,
    panelScrollPosition: null,
    renderedPanelKey: null,
    renderedPanelCommon: null,
    renderedChromeKey: null,
    renderedPage: null,
    panelRefreshPending: false,
    extraModelOperationDraft: null,
    detailPanelBaseSize: null,
    detailPanelSize: null,
    detailPanelResize: null,
    detailPanelResizeCleanup: null,
    conversationRenderFrame: null,
    conversationTooltip: null,
    conversationTooltipBridge: null,
    conversationTooltipTimer: null,
    conversationTooltipPendingLine: null,
    conversationTooltipPendingPointer: null,
    conversationTooltipTarget: null,
    conversationTooltipPointer: null,
    conversationUsageByTurn: new Map(),
    conversationTurnNodes: new Map(),
    conversationUsageLines: new Map(),
    conversationDomDirty: true,
    mountObserver: null,
    mountCheckFrame: null,
  };

  const conversationTurnSelector = "[data-turn-key], [data-content-search-turn-key]:not([data-search-markdown])";

  const { formatContextTier, formatUnitPrice, isLightTheme, formatReset, formatExpiry, formatUpdatedAt, formatPlan, levelClass, contextTokensToK, contextKToTokens, formatTokenCount, formatGenerationRate, formatFirstTokenLatency, formatMetricDuration, formatCny, formatTooltipPercent, formatExchangeRate, number, escapeHtml } = features.formatting();

  const { renderQuotaChip } = features.quota_chip({ escapeHtml, number, levelClass });

  const { renderPanelBalance, patchPanelBalance } = features.balance({
    state,
    escapeHtml,
  });

  // 按最终显示尺寸绘制，避免把细线随 24px 图标一起缩小。
  function headerIcon(shapes) {
    return `<svg width="13" height="13" viewBox="0 0 13 13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${shapes}</svg>`;
  }

  function renderPanelControls() {
    const busy = state.data.safeRestart?.phase === "restarting";
    const safeRestart = { phase: busy ? "restarting" : "idle", busy, disabled: busy };
    const safeRestartText = busy ? "正在重新打开当前平台" : "仅重启当前平台，任务未完成时取消";
    return `<div class="panel-controls">
      <button class="icon-btn safe-restart ${safeRestart.phase}" type="button" title="${safeRestartText}" data-account-tooltip="${safeRestartText}" aria-label="${safeRestartText}" ${safeRestart.busy ? 'aria-busy="true"' : ""} ${safeRestart.disabled ? "disabled" : ""}>
        ${headerIcon('<path d="M11 6.5a4.5 4.5 0 1 1-1.32-3.18L11 4.6M11 1.7v2.9H8.1"/>')}
      </button>
      <button class="icon-btn close-panel" type="button" aria-label="关闭">
        ${headerIcon('<path d="m3 3 7 7m0-7-7 7"/>')}
      </button>
    </div>`;
  }

  const { positionPopover, captureDetailPanelBaseSize, resetDetailPanelSize, cancelDetailPanelResize, dismissPanel, bindGeneralEvents, bindPanelEvents, hideAccountTooltip, preservePanelInputs } = features.panel({
    calculateMaxHeight,
    state,
    render,
    enqueue,
    ACCOUNT_TOOLTIP_DELAY_MS,
  });

  const { appendGenerationDetails, syncConversationScrollbarPadding } = features.usage_details({
    paginateDetails,
    detailTitle,
    phaseText,
    primaryText,
    networkLatencyText,
    averageNetworkLatency,
    toolRows,
    toolRowElement,
    executionRemainder,
    scrollbarEndPadding,
    formatGenerationRate,
    formatFirstTokenLatency,
    formatMetricDuration,
  });

  const { renderMigrationPage, bindMigrationEvents } = features.migration({
    state,
    formatUpdatedAt,
    render,
    renderPanelControls,
    captureDetailPanelBaseSize,
    resetDetailPanelSize,
    enqueue,
    formatPlan,
    escapeHtml,
  });

  const { renderWakeupPage, renderWakeupStatus, bindWakeupNavigation, bindWakeupFormEvents } = features.wakeup({
    state,
    render,
    renderPanelControls,
    captureDetailPanelBaseSize,
    resetDetailPanelSize,
    enqueue,
    formatUpdatedAt,
    escapeHtml,
  });

  const statistics = features.statistics({ state, enqueue, escapeHtml, formatPlan, dismissPanel });
  const { renderAccount, bindAccountEvents } = features.accounts({
    renderCapacity: statistics.renderCapacity,
    state,
    renderWakeupStatus,
    enqueue,
    formatReset,
    formatExpiry,
    formatUpdatedAt,
    formatPlan,
    levelClass,
    number,
    escapeHtml,
  });

  const { scheduleConversationTokenTooltip, moveConversationTokenTooltip, conversationTooltipPointer, ensureConversationTokenTooltip, positionConversationTokenTooltip, isConversationTooltipArea, hideConversationTokenTooltip, clearConversationTooltipTimer } = features.tooltip_position({
    CONVERSATION_TOOLTIP_DELAY_MS,
    state,
    showConversationTokenTooltip: (...args) => showConversationTokenTooltip(...args),
  });

  const { scheduleConversationTokenUsageRender, conversationSubagentLabel, cacheWriteLabel, mutationTouchesConversation } = features.conversation_usage({
    usageSummaryText,
    selectNetworkLatency,
    MAX_CONVERSATION_USAGE_CACHE: conversationUsageCacheLimit,
    state,
    showConversationTokenTooltip: (...args) => showConversationTokenTooltip(...args),
    scheduleConversationTokenTooltip,
    moveConversationTokenTooltip,
    isConversationTooltipArea,
    hideConversationTokenTooltip,
    formatTokenCount,
    conversationTurnSelector,
  });

  const { showConversationTokenTooltip } = features.usage_tooltip({
    state,
    conversationTooltipPointer,
    appendGenerationDetails,
    syncConversationScrollbarPadding,
    conversationSubagentLabel,
    cacheWriteLabel,
    formatContextTier,
    formatUnitPrice,
    ensureConversationTokenTooltip,
    positionConversationTokenTooltip,
    clearConversationTooltipTimer,
    isLightTheme,
    formatTokenCount,
    formatCny,
    formatTooltipPercent,
    formatExchangeRate,
  });

  const { renderExtraModelsPage, renderExtraModelCompatibility, setExtraPlatformDraft, patchExtraModelsDom, forgetModelDetection, bindExtraModelDetectButtons, showExtraModelOperation, bindManagedDeepSeekBalanceButtons, renderModelDetectionProgress, bindModelNavigation } = features.models_page({
    CUSTOM_REASONING_EFFORTS,
    state,
    renderPanelControls,
    renderExtraPlatformForm: (...args) => renderExtraPlatformForm(...args),
    formatUpdatedAt,
    escapeHtml,
    patchPanelBalance,
    renderDeepSeekModelPicker: (...args) => renderDeepSeekModelPicker(...args),
    renderExtraModelReasoning: (...args) => renderExtraModelReasoning(...args),
    readExtraPlatformForm: (...args) => readExtraPlatformForm(...args),
    enqueue,
    render,
    captureDetailPanelBaseSize,
    resetDetailPanelSize,
  });

  const { renderExtraPlatformForm, renderDeepSeekModelPicker, renderExtraModelReasoning, readExtraPlatformForm, bindModelFormEvents } = features.model_editor({
    state,
    renderModelDetectionProgress,
    renderExtraModelCompatibility,
    formatUpdatedAt,
    contextTokensToK,
    contextKToTokens,
    escapeHtml,
    render,
    setExtraPlatformDraft,
    forgetModelDetection,
    bindExtraModelDetectButtons,
    showExtraModelOperation,
    bindManagedDeepSeekBalanceButtons,
    enqueue,
  });

  const styleText = styles.styleText;

  function isProfileButton(button) {
    const label = button.getAttribute("aria-label") ?? "";
    return button.matches("button[aria-label]") && (
        /open profile menu/i.test(label) || /打开.*个人.*菜单/.test(label) ||
        /開啟.*個人.*選單/.test(label) || /open settings/i.test(label) ||
        /打开设置/.test(label) || /開啟設定/.test(label)
    );
  }

  function findMount() {
    // 折叠时旧导航栏可能仍在 DOM 中，优先使用可见的账户入口。
    const buttons = [...document.querySelectorAll("button[aria-label]")]
      .filter(button => isProfileButton(button) && button.checkVisibility({ checkVisibilityCSS: true }));
    const profileButton = buttons.find(button => button.closest('[data-app-navigation-rail="true"]')) ??
      buttons.find(button => button.closest("#app-shell-sidebar .sidebar-item")) ??
      buttons.find(button => button.closest("#app-shell-sidebar")) ?? buttons[0];
    if (!profileButton) return null;
    const rail = profileButton.closest('[data-app-navigation-rail="true"]');
    if (!rail) return { container: profileButton.parentElement, anchor: profileButton.nextSibling, layout: "legacy" };
    let anchor = profileButton;
    // Place the entry immediately above the profile branch in the rail's
    // native vertical stack, retaining any accessory buttons above it.
    while (anchor.parentElement !== rail) {
      const parent = anchor.parentElement;
      const style = getComputedStyle(parent);
      if (style.display === "flex" && style.flexDirection === "column") {
        return { container: parent, anchor, layout: "rail" };
      }
      anchor = parent;
    }
    return { container: rail, anchor, layout: "rail" };
  }

  function ensureMounted() {
    ensureGlobalStyle();
    const mount = findMount();
    if (!mount) {
      detachRoot();
      return false;
    }
    // In legacy mode the injected root is itself the profile's next sibling.
    if (state.root && mount.anchor === state.root) mount.anchor = state.root.nextSibling;
    const layoutChanged = state.layout !== mount.layout;
    state.layout = mount.layout;
    state.mountContainer = mount.container;
    state.mountAnchor = mount.anchor;
    if (state.root) {
      state.root.setAttribute("data-layout", mount.layout);
      if (state.root.parentElement !== mount.container || state.root.nextSibling !== mount.anchor) {
        mount.container.insertBefore(state.root, mount.anchor);
      }
      const wrap = state.shadow?.querySelector(".quota-wrap");
      syncPanelTheme(wrap);
      if (layoutChanged) render({ background: true });
      if (wrap) positionPopover(wrap);
      return true;
    }
    document.getElementById(ROOT_ID)?.remove();
    const root = document.createElement("span");
    root.id = ROOT_ID;
    root.setAttribute("data-layout", mount.layout);
    root.setAttribute("data-codex-hub", `v${VERSION}`);
    const shadow = root.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = styleText;
    const wrap = document.createElement("span");
    wrap.className = "quota-wrap";
    statistics.bind(wrap);
    shadow.append(style, wrap);
    mount.container.insertBefore(root, mount.anchor);
    state.root = root;
    state.shadow = shadow;
    render();
    return true;
  }

  function syncPanelTheme(wrap) {
    const light = isLightTheme();
    wrap?.classList.toggle("is-light", light);
    state.root.dataset.theme = light ? "light" : "dark";
  }

  function detachRoot() {
    if (!state.root) return;
    statistics.close();
    dismissPanel();
    state.root.remove();
    state.root = null;
    state.shadow = null;
  }

  function isUpdateAction(action) {
    return action.type === "app-update-check" || action.type === "app-update-install";
  }

  function pendingUpdate() {
    return state.actions.find(isUpdateAction)?.type;
  }

  function downloadSpeed(rate) {
    if (!Number.isFinite(rate)) return "—";
    if (rate < 1000) return rate + " B/s";
    if (rate < 1000000) return Math.round(rate / 1000) + " KB/s";
    return (rate / 1000000).toFixed(1) + " MB/s";
  }

  function renderUpdateProgress(progress) {
    switch (progress?.phase) {
      case "checking": return "正在核对发布信息…";
      case "connecting": return "正在连接下载服务器…";
      case "downloading": {
        const percent = Math.floor(progress.received * 100 / progress.total);
        return `<progress max="100" value="${percent}" aria-label="更新包下载进度"></progress>
          下载 ${percent}% · ${downloadSpeed(progress.bytesPerSecond)}`;
      }
      case "verifying": return progress.downloaded ? "下载 100% · 正在校验更新包…" : "正在校验本地更新包…";
      case "waiting": return "等待安装 · 保存编辑并完成当前操作后自动继续";
      case "installing": return "正在安装新版面板…";
      default: return "正在准备更新…";
    }
  }

  function renderVersionFooter() {
    if (!state.data.version) return "";
    const current = "v" + escapeHtml(String(state.data.version));
    const balanceHtml = renderPanelBalance();
    const update = state.data.appUpdate;
    const pending = pendingUpdate();
    const checking = pending === "app-update-check";
    const available = update?.available && update.version;
    const install = available && !update.dev;
    const installing = update?.installing || pending === "app-update-install";
    if (installing) {
      return `<div class="panel-version">${balanceHtml}
        <span class="app-update-progress" role="status" aria-live="${update?.progress?.phase === "downloading" ? "off" : "polite"}">${renderUpdateProgress(update?.progress)}</span></div>`;
    }
    const label = checking ? "正在检查更新…" :
      available ? `${current} → v${escapeHtml(update.version)}` : current;
    const action = install ? "点击更新到 v" + escapeHtml(update.version) : "检查更新";
    const actions = update ? `<button type="button" class="app-update-open${available ? "" : " panel-version-text"}"
        ${install ? `data-version="${escapeHtml(update.version)}"` : ""}
        ${checking ? 'disabled aria-busy="true"' : `title="${action}" aria-label="${label}，${action}"`}>${label}</button>
      ${!checking && update.message ? `<span role="status">${escapeHtml(update.message)}</span>` : ""}`
      : `<span class="panel-version-text">${current}</span>`;
    return `<div class="panel-version" style="flex-wrap:wrap;gap:6px">${balanceHtml}${actions}</div>`;
  }

  function patchPanelChrome(wrap) {
    const template = document.createElement("template");
    template.innerHTML = renderPanelControls();
    const nextControls = template.content.firstElementChild;
    const controls = wrap.querySelector(".panel-controls");
    if (controls && !controls.isEqualNode(nextControls)) {
      hideAccountTooltip();
      controls.replaceWith(nextControls);
      bindGeneralEvents(nextControls);
      bindPanelEvents(nextControls);
    }
    template.innerHTML = renderVersionFooter();
    const nextFooter = template.content.firstElementChild;
    const footer = wrap.querySelector(".panel-version");
    if (!footer?.isEqualNode(nextFooter)) {
      if (footer) footer.replaceWith(...(nextFooter ? [nextFooter] : []));
      else if (nextFooter) wrap.querySelector(".panel-scroll").append(nextFooter);
      if (nextFooter) bindGeneralEvents(nextFooter);
    }
  }

  function fitRailChipText(chipButton, layout) {
    if (!chipButton || layout !== "rail") return;
    const items = chipButton.querySelectorAll(".quota-chip-item");
    for (const item of items) {
      item.style.fontSize = "";
      item.style.transform = "";
      item.style.transformOrigin = "";
      const available = item.clientWidth;
      const needed = item.scrollWidth;
      if (available > 0 && needed > available) {
        const computed = parseFloat(getComputedStyle(item).fontSize) || 11;
        const ratio = available / needed;
        const target = Math.max(6.5, Math.floor(computed * ratio * 10) / 10);
        item.style.fontSize = `${target}px`;
        if (item.scrollWidth > available) {
          const finalRatio = Math.max(0.65, available / item.scrollWidth);
          item.style.transform = `scaleX(${finalRatio.toFixed(3)})`;
          item.style.transformOrigin = "center center";
        }
      }
    }
  }

  function renderInstanceSwitch(currentId, accountActions) {
    const instances = (state.data.instances ?? []).filter(item => item.enabled || item.running);
    const switchable = instances.some(item => item.id !== currentId);
    const choices = [];
    const notices = [];
    for (const item of instances) {
      if (item.state && !["官方配置", "官方原生", "运行中", "未启动"].includes(item.state)) {
        notices.push(switchable ? item.name + " · " + item.state : item.state);
      }
      if (!switchable) continue;
      const name = escapeHtml(item.name);
      const title = escapeHtml(item.state);
      choices.push(item.id === currentId
        ? `<span aria-current="true" title="${title}">${name}</span>`
        : `<button type="button" class="instance-open" data-instance="${escapeHtml(item.id)}" title="${title}">${name}</button>`);
    }
    if (state.data.notice) notices.push(state.data.notice);
    const row = switchable ? `<nav class="instance-switch" aria-label="切换平台">${choices.join("")}</nav>` : "";
    const toolbar = row || accountActions ? `<div class="account-toolbar">${row}${accountActions}</div>` : "";
    return toolbar + notices.map(text => `<div class="instance-notice" role="status">${escapeHtml(text)}</div>`).join("");
  }

  function render({ background = false } = {}) {
    const wrap = state.shadow?.querySelector(".quota-wrap");
    if (!wrap) return;
    const previousScroller = wrap.querySelector(".panel-scroll");
    const retainedScroll = state.panelScrollPosition?.page === state.page ? state.panelScrollPosition : null;
    const previousScrollTop = state.dismissed ? retainedScroll?.top ?? 0 : previousScroller?.scrollTop ?? retainedScroll?.top ?? 0;
    const previousScrollLeft = state.dismissed ? retainedScroll?.left ?? 0 : previousScroller?.scrollLeft ?? retainedScroll?.left ?? 0;
    const wakeupFocus = state.shadow.activeElement?.closest?.(".wakeup-popover")
      ? state.shadow.activeElement.id : null;
    syncPanelTheme(wrap);
    wrap.classList.toggle("is-open", state.pinned);
    wrap.classList.toggle("is-dismissed", state.dismissed);
    const accounts = Array.isArray(state.data.accounts) ? state.data.accounts : [];
    const accountListHtml = () => accounts.length
      ? accounts.map(renderAccount).join("")
      : '<div class="empty">暂无账号，请从「登录账号」中选择登录方式</div>';
    const currentAccount = accounts.find((a) => a.current) ?? accounts[0] ?? null;
    const currentCredits = currentAccount?.credits ?? state.data.credits ?? null;
    const windows = Array.isArray(state.data.windows) ? state.data.windows : [];
    const quotaChip = renderQuotaChip(currentCredits, windows, state.layout);
    const chip = `${quotaChip.html}${state.data.appUpdate?.available ? '<span class="app-update-dot" aria-hidden="true"></span>' : ""}`;
    const chipLabel = "查看账号额度与平台";
    const chipButton = wrap.querySelector(".quota-chip");
    if (chipButton) {
      if (chipButton.innerHTML !== chip) chipButton.innerHTML = chip;
      if (chipButton.getAttribute("aria-label") !== chipLabel) chipButton.setAttribute("aria-label", chipLabel);
      fitRailChipText(chipButton, state.layout);
    }
    // A detail page does not display quota timestamps or live network samples.
    // Compare its actual inputs, not the complete app view or editable DOM.
    const chromeKey = JSON.stringify([state.data.version, state.data.safeRestart, state.data.appUpdate, pendingUpdate()]);
    const common = JSON.stringify([state.page, state.data.operation, state.data.instances, state.data.notice, state.data.platformId, state.data.canCopyMigration]);
    const pageData = state.page === "wakeup" ? accounts.map(({ id, email, current, authMode, authStatus, wakeup }) =>
        ({ id, email, current, authMode, authStatus, wakeup }))
      : accounts;
    const panelKey = JSON.stringify([common, pageData]);
    if (background && wrap.querySelector(".quota-popover")) {
      if (state.detailPanelResize) {
        state.panelRefreshPending = true;
        scheduleConversationTokenUsageRender();
        return;
      }
      patchPanelBalance(wrap);
      if (chromeKey !== state.renderedChromeKey) {
        patchPanelChrome(wrap);
        state.renderedChromeKey = chromeKey;
      }
      // Model results patch their own DOM. Public status still updates above,
      // while the editor keeps its exact nodes, selection and in-progress input.
      if (state.page === "extra-models" || panelKey === state.renderedPanelKey) {
        state.panelRefreshPending = false;
        scheduleConversationTokenUsageRender();
        return;
      }
      if (state.page === "accounts" && common === state.renderedPanelCommon) {
        const list = wrap.querySelector(".account-list");
        statistics.hideQuotaCapTooltip();
        hideAccountTooltip();
        list.innerHTML = accountListHtml();
        bindAccountEvents(list);
        bindWakeupNavigation(wrap, list);
        bindGeneralEvents(list);
        const migration = wrap.querySelector(".migration-open");
        if (migration) migration.disabled = !state.data.canCopyMigration || state.data.operation?.state === "loading" || !accounts.length;
        state.renderedPanelKey = panelKey;
        state.panelRefreshPending = false;
        scheduleConversationTokenUsageRender();
        return;
      }
    }
    const openImport = wrap.querySelector(".login-form:not([hidden])")?.id;
    const restoreInputs = state.renderedPage === state.page ? preservePanelInputs(wrap) : () => {};
    cancelDetailPanelResize();
    hideAccountTooltip();
    state.renderedPanelKey = panelKey;
    state.renderedPanelCommon = common;
    state.renderedChromeKey = chromeKey;
    state.renderedPage = state.page;
    state.panelRefreshPending = false;
    const oauthCancellable =
      state.data.operation?.state === "loading" &&
      state.data.operation?.cancellable === "oauth";
    const operation = state.data.operation
      ? `<div class="operation ${escapeHtml(state.data.operation.state)} ${oauthCancellable ? "has-action" : ""}"><span>${escapeHtml(state.data.operation.message)}</span>${oauthCancellable ? '<button class="btn oauth-cancel" type="button">取消授权</button>' : ""}</div>`
      : "";
    const busy = state.data.operation?.state === "loading";
    const platformId = state.data.platformId || "official";
    const official = platformId === "official";
    const accountActions = official && state.page === "accounts" ? `
      <div class="account-actions" role="group" aria-label="账号管理">
        <div class="login-picker">
          <button type="button" class="login-toggle" aria-controls="login-options" aria-expanded="false" ${busy ? "disabled" : ""}>
            登录账号<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 6 5 5 5-5"/></svg>
          </button>
          <div id="login-options" hidden>
            <button type="button" class="oauth-add">OAuth</button>
            <button type="button" aria-controls="token-import" aria-expanded="${openImport === "token-import"}">Token / JSON</button>
            <button type="button" aria-controls="key-import" aria-expanded="${openImport === "key-import"}">API Key</button>
          </div>
        </div>
        <span class="action-divider" aria-hidden="true"></span>
        <button class="migration-open" type="button" ${!state.data.canCopyMigration || busy || !accounts.length ? "disabled" : ""}>迁移账号</button>
      </div>` : "";
    const extraModelsPage = state.page === "extra-models";
    const wakeupPage = state.page === "wakeup";
    const migrationPage = state.page === "migration";
    const popoverClass = wakeupPage
        ? "quota-popover detail-popover wakeup-popover"
      : migrationPage
        ? "quota-popover detail-popover migration-popover"
      : extraModelsPage
          ? "quota-popover detail-popover extra-models-popover"
        : "quota-popover";
    const popoverContent = wakeupPage
        ? renderWakeupPage(busy)
      : migrationPage
        ? renderMigrationPage(accounts, busy, operation)
      : extraModelsPage
          ? renderExtraModelsPage()
        : `
        <header class="panel-head accounts-head">
          <div class="panel-title">${official ? "账号额度" : "平台管理"}</div>
          <div class="header-tools">
            <button type="button" class="icon-btn tools-toggle" aria-controls="header-actions" aria-expanded="${state.toolsExpanded}" aria-label="更多操作" title="更多操作">
              ${headerIcon('<g fill="currentColor" stroke="none"><circle cx="2.5" cy="6.5" r="1"/><circle cx="6.5" cy="6.5" r="1"/><circle cx="10.5" cy="6.5" r="1"/></g>')}
            </button>
            <div class="header-actions" id="header-actions">
              <button class="icon-btn extra-models-open" type="button" aria-label="模型管理" title="模型管理">
                ${headerIcon('<path d="m6.5 1.2 5.3 2.6-5.3 2.6-5.3-2.6zM1.2 6.5l5.3 2.6 5.3-2.6M1.2 9.2l5.3 2.6 5.3-2.6"/>')}
              </button>
              <button ${official ? "" : "hidden"} class="icon-btn wakeup-open" type="button" aria-label="定时任务" title="定时任务">
                ${headerIcon('<circle cx="6.5" cy="6.5" r="5.25"/><path d="M6.5 3.5v3l2 1"/>')}
              </button>
              <button type="button" class="icon-btn" data-aq-usage-stats-open="1" title="额度统计与历史" aria-label="额度统计与历史">
                ${headerIcon('<path d="M2.5 10.5v-5m4 5v-9m4 9v-7"/>')}
              </button>
            </div>
          </div>
          ${renderPanelControls()}
        </header>
        ${renderInstanceSwitch(platformId, accountActions)}
        <div ${official ? "" : "hidden"}>
          <div class="login-form" id="token-import" ${openImport === "token-import" ? "" : "hidden"}>
            <form class="token-form">
              <textarea name="token" autocomplete="off" placeholder="粘贴迁移 JSON、auth.json、access token 或 refresh token" required ${busy ? "disabled" : ""}></textarea>
              <button class="btn primary" type="submit" ${busy ? "disabled" : ""}>解析并导入</button>
            </form>
            <button type="button" class="btn login-cancel">收起</button>
          </div>
          <div class="login-form" id="key-import" ${openImport === "key-import" ? "" : "hidden"}>
            <form class="api-key-form">
              <input name="name" placeholder="账号名称（可选）" ${busy ? "disabled" : ""}>
              <input name="apiKey" type="password" autocomplete="off" placeholder="OpenAI API Key" required ${busy ? "disabled" : ""}>
              <button class="btn primary" type="submit" ${busy ? "disabled" : ""}>添加 API Key</button>
            </form>
            <button type="button" class="btn login-cancel">收起</button>
          </div>
          ${operation}
          <div class="account-list">${accountListHtml()}</div>
        </div>`;
    statistics.hideQuotaCapTooltip();
    wrap.innerHTML = `
      <button class="quota-chip" type="button" aria-label="${chipLabel}">${chip}</button>
      <section class="${popoverClass}" popover="manual" aria-label="${wakeupPage ? "账号定时唤醒" : migrationPage ? "账号迁移" : extraModelsPage ? "模型管理" : "Codex 账号与额度"}"><div class="panel-scroll">${popoverContent}${renderVersionFooter()}</div></section>`;
    const nextPopover = wrap.querySelector(".quota-popover");
    if (nextPopover) {
      const nextScroller = nextPopover.querySelector(".panel-scroll");
      const header = nextScroller.querySelector(".panel-head");
      if (header) nextPopover.prepend(header);
      nextPopover.showPopover();
      positionPopover(wrap);
      restoreInputs();
      // Native time inputs may scroll their internal editor even with
      // preventScroll. Restore the user's scroll after restoring focus.
      if (wakeupFocus) state.shadow.getElementById(wakeupFocus)?.focus({ preventScroll: true });
      nextScroller.scrollTop = previousScrollTop;
      nextScroller.scrollLeft = previousScrollLeft;
    }
    bindEvents(wrap);
    scheduleConversationTokenUsageRender();
  }

  function bindEvents(wrap) {
    bindGeneralEvents(wrap);
    bindWakeupNavigation(wrap);
    bindMigrationEvents(wrap);
    bindWakeupFormEvents(wrap);
    bindPanelEvents(wrap);
    bindModelNavigation(wrap);
    bindModelFormEvents(wrap);
    bindAccountEvents(wrap);
  }

  function enqueue(action) {
    if (isUpdateAction(action) && (pendingUpdate() || state.data.appUpdate?.installing)) return;
    if (state.frozen || state.actions.length >= 100) {
      state.data.operation = { state: "error", message: "当前操作未受理，请稍后重试" };
      render({ background: true });
      return;
    }
    const id = crypto.randomUUID();
    state.actions.push({ ...action, id });
    window.__codexHubWake?.("pending");
    if (action.type === "statistics") return id;
    state.dismissed = false;
    state.pinned = true;
    if (isUpdateAction(action)) render({ background: true });
    return id;
  }

  state.mountObserver = new MutationObserver((mutations) => {
    if (mutationTouchesConversation(mutations)) {
      state.conversationDomDirty = true;
      scheduleConversationTokenUsageRender();
    }
    // This observer already covers the whole document. A second observer on
    // the conversation and a per-frame root search only duplicate its work.
    if (state.mountCheckFrame != null) return;
    const mountValid = state.root?.isConnected && state.root.parentElement === state.mountContainer &&
      state.root.nextSibling === state.mountAnchor && state.mountAnchor?.isConnected !== false;
    const mountChanged = !mountValid || mutations.some(mutation => {
      if (mutation.type === "attributes") {
        return mutation.attributeName === "data-app-navigation-rail" ||
          mutation.attributeName === "data-app-shell-sidebar-open" ||
          (mutation.attributeName === "hidden" &&
            mutation.target.matches("[data-app-navigation-rail], #app-shell-sidebar")) ||
          (mutation.attributeName === "aria-label" && (isProfileButton(mutation.target) ||
            mutation.target.parentElement === state.mountContainer || state.mountAnchor?.contains(mutation.target)));
      }
      return [...mutation.addedNodes, ...mutation.removedNodes].some(node => {
        if (node.nodeType !== Node.ELEMENT_NODE || node.closest?.(`#${ROOT_ID}`)) return false;
        return node.matches?.("[data-app-navigation-rail]") ||
          node.querySelector?.("[data-app-navigation-rail]") || isProfileButton(node) ||
          [...node.querySelectorAll("button[aria-label]")].some(isProfileButton);
      });
    });
    if (!mountChanged) return;
    state.mountCheckFrame = window.requestAnimationFrame(() => {
      state.mountCheckFrame = null;
      ensureMounted();
    });
  });
  state.mountObserver.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-content-search-turn-key", "data-turn-key", "data-app-navigation-rail",
      "data-app-shell-sidebar-open", "hidden", "aria-label"],
  });
  // Theme changes need no data revision and must not rebuild an active form.
  const themeQuery = window.matchMedia?.("(prefers-color-scheme: light)");
  const syncTheme = () => ensureMounted();
  const themeObserver = new MutationObserver(syncTheme);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  themeQuery?.addEventListener("change", syncTheme);
  state.resizeHandler = () => {
    statistics.hideQuotaCapTooltip();
    hideAccountTooltip();
    ensureMounted();
    if (state.conversationTooltipTarget) {
      positionConversationTokenTooltip(state.conversationTooltipTarget);
    }
  };
  state.documentPointerHandler = (event) => {
    if (state.root && event.composedPath().includes(state.root)) return;
    if (state.conversationTooltip && event.composedPath().includes(state.conversationTooltip)) return;
    if (state.conversationTooltipBridge && event.composedPath().includes(state.conversationTooltipBridge)) return;
    dismissPanel();
  };
  window.addEventListener("resize", state.resizeHandler);
  document.addEventListener("pointerdown", state.documentPointerHandler, true);
  ensureMounted();

  window[GLOBAL_KEY] = {
    version: VERSION,
    statistics: statistics.receive,
    update(data, revision = null) {
      const json = revision == null ? JSON.stringify(data ?? {}) : `revision:${revision}`;
      if (revision != null && revision === state.dataRevision) return;
      if (json === state.dataJson) return;
      state.dataJson = json;
      state.dataRevision = revision;
      if (data && Object.prototype.hasOwnProperty.call(data, "tokenUsage")) {
        // 面板重新接入时以新快照为准，避免沿用上一版缓存的历史行。
        state.conversationUsageByTurn.clear();
        state.tokenUsageRevision = revision;
      }
      state.data = { ...state.data, ...data };
      for (const account of data?.accounts ?? []) {
        const draft = state.wakeupDrafts.get(account.id);
        if (draft && draft.enabled === account.wakeup?.enabled &&
            JSON.stringify(draft.times) === JSON.stringify(account.wakeup.times)) state.wakeupDrafts.delete(account.id);
      }
      if (data && Object.prototype.hasOwnProperty.call(data, "safeRestart")) {
        const phase = data.safeRestart?.phase;
        if (phase === "waiting") state.safeRestartRequested = true;
        else if (phase) state.safeRestartRequested = false;
        state.safeRestartForcing = phase === "restarting";
      }
      ensureMounted();
      if (data && Object.prototype.hasOwnProperty.call(data, "extraModels")) {
        patchExtraModelsDom(data.extraModels, { clearDraftOperation: true });
      }
      render({ background: true });
    },
    updateNetwork(network) {
      state.data = { ...state.data, network };
      scheduleConversationTokenUsageRender();
    },
    updateBalance(deepSeekBalance) {
      patchExtraModelsDom({ ...state.data.extraModels, deepSeekBalance });
    },
    updateExtraModels(extraModels, revision = null) {
      if (revision != null && revision === state.dataRevision) return;
      state.dataRevision = revision;
      ensureMounted();
      patchExtraModelsDom(extraModels, { clearDraftOperation: true });
    },
    updateTokenUsage(tokenUsage, revision = null) {
      if (revision != null && revision === state.tokenUsageRevision) return;
      state.conversationUsageByTurn.clear();
      state.tokenUsageRevision = revision;
      state.data = { ...state.data, tokenUsage: tokenUsage ?? { status: "ready", turns: [] } };
      ensureMounted();
      scheduleConversationTokenUsageRender();
    },
    updateTokenUsageDelta(delta, revision = null) {
      if (revision != null && revision === state.tokenUsageRevision) return;
      const current = state.data.tokenUsage ?? { status: "ready", turns: [] };
      const turnsById = new Map(
        (Array.isArray(current.turns) ? current.turns : [])
          .map((turn) => [String(turn?.turnId ?? ""), turn])
          .filter(([turnId]) => turnId),
      );
      for (const turnId of Array.isArray(delta?.removedTurnIds) ? delta.removedTurnIds : []) {
        turnsById.delete(String(turnId));
      }
      for (const turn of Array.isArray(delta?.updates) ? delta.updates : []) {
        const turnId = String(turn?.turnId ?? "");
        if (turnId) turnsById.set(turnId, turn);
      }
      const nextTokenUsage = {
        ...current,
        status: delta?.status ?? current.status,
        error: Object.prototype.hasOwnProperty.call(delta ?? {}, "error")
          ? delta.error
          : current.error,
        turns: [...turnsById.values()].sort((left, right) =>
          Number(left?.updatedAt) - Number(right?.updatedAt)),
      };
      state.tokenUsageRevision = revision;
      state.data = { ...state.data, tokenUsage: nextTokenUsage };
      ensureMounted();
      scheduleConversationTokenUsageRender();
    },
    claim() {
      return state.frozen ? null : state.actions[0] ?? null;
    },
    ack(id) {
      if (state.actions[0]?.id !== id) return;
      if (isUpdateAction(state.actions.shift())) render({ background: true });
    },
    freeze(value) {
      if (value && (state.actions.length || state.dirty.size || state.extraPlatformSaveRequest ||
          state.wakeupDrafts.size ||
          [...(state.shadow?.querySelectorAll(".api-key-form input,.token-form textarea") ?? [])].some(input => input.value))) return false;
      state.frozen = value;
      if (state.root) state.root.inert = value;
      return true;
    },
    destroy() {
      statistics.close();
      themeObserver.disconnect();
      themeQuery?.removeEventListener("change", syncTheme);
      hideAccountTooltip();
      state.mountObserver?.disconnect();
      state.mountObserver = null;
      if (state.mountCheckFrame != null) {
        window.cancelAnimationFrame(state.mountCheckFrame);
        state.mountCheckFrame = null;
      }
      clearConversationTooltipTimer();
      if (state.conversationRenderFrame != null) {
        window.cancelAnimationFrame(state.conversationRenderFrame);
        state.conversationRenderFrame = null;
      }
      window.removeEventListener("resize", state.resizeHandler);
      document.removeEventListener("pointerdown", state.documentPointerHandler, true);
      document.querySelectorAll("[data-codex-token-usage], [data-codex-token-usage-footer]")
        .forEach((node) => node.remove());
      state.conversationTooltip?.remove();
      state.conversationTooltipBridge?.remove();
      state.conversationTooltip = null;
      state.conversationTooltipBridge = null;
      state.conversationTooltipTimer = null;
      state.conversationTooltipPendingLine = null;
      state.conversationTooltipPendingPointer = null;
      state.conversationTooltipTarget = null;
      state.conversationTooltipPointer = null;
      state.conversationTurnNodes.clear();
      state.conversationUsageLines.clear();
      document.getElementById(GLOBAL_STYLE_ID)?.remove();
      state.root?.remove();
      delete window[GLOBAL_KEY];
    },
  };
  return VERSION;
}

export { installQuotaWidget };
