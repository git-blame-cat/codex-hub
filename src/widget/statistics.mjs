// 统计弹窗与满额表格沿用 antigravity-quota-injector 0.1.236 的 usage-stats.js。
// 面板按函数源码注入，所有页面依赖都必须在工厂内部声明或显式传入。
export function createStatistics({ state: widget, enqueue, escapeHtml, formatPlan, dismissPanel }) {
  const state = {
    get accounts() { return (widget.data.accounts ?? []).filter(a => a.authMode === 'oauth'); },
    usageStats: {
      open: false,
      tab: 'history',
      currency: 'cny',
      metric: 'cost',
      historyAccount: '',
      historyWindow: 'all',
      historyOnlyActual: false,
      historySortKey: '',
      historySortDir: 'desc',
      historyLoading: false,
      historyRequestId: '',
      historyData: null,
      historyError: '',
      usagePreset: '7d',
      customStartDate: '',
      customEndDate: '',
      usageLoading: false,
      usageRequestId: '',
      usageData: null,
      usageError: '',
      historyCardsHeight: 0,
      dialogWidth: 0,
      dialogHeight: 0,
      dialogOffsetX: 0,
      dialogOffsetY: 0,
    },
    usageStatsDrag: null,
    modalSlimScrollState: null,
  };

  const official = () => widget.data.platformId === 'official';
  const poolKey = 'Codex';
  const winKey = minutes => minutes === 300 ? '5h' : minutes === 10_079 || minutes === 10_080 ? 'weekly' : String(minutes);
  const winName = key => key === '5h' ? '5h' : key === 'weekly' ? '周' :
    key % 1440 === 0 ? `${key / 1440}d` : key % 60 === 0 ? `${key / 60}h` : `${Number(key)}m`;
  const fullName = key => winName(key) + (key === 'weekly' ? '满额' : ' 满额');
  const hit = row => row?.covered ? row.cached / row.covered : 0;

  // 账号 ID 只在本机用于筛选。同一邮箱的不同账号各自保留额度记录。
  function capacity(cap, rate) {
    const { current, base, previousFull } = cap;
    const live = base && base.start === current?.start;
    const source = previousFull ? 'drift-est' : base?.actual ? (live ? 'current-actual' : 'last-actual') :
      live ? 'current-est' : 'last-est';
    return {
      status: !base ? 'none' : base.actual ? 'actual' : 'est',
      source, window: winKey(cap.minutes), poolKey,
      fullCny: base ? base.full * rate : 0, fullUsd: base?.full, fullTokens: base?.fullTokens,
      cacheHitRate: hit(base ?? current), measuredAt: base?.at,
      currentUsed: current && {
        tokens: current.tokens, usd: current.unpriced ? null : current.amount,
        cny: current.unpriced ? null : current.amount * rate, deltaFrac: current.drop / 100,
      },
      currentLiveEst: current?.full ? { cny: current.full * rate } : null,
      driftFromActual: previousFull ? { prevCny: previousFull * rate, pctChange: base.full / previousFull - 1 } : null,
    };
  }

  function historyData({ capacities, rows, exchange }) {
    const accounts = new Map(state.accounts.map(a => [a.id, a]));
    const identify = row => ({
      accountId: row.id, email: accounts.get(row.id).email || '',
      planName: formatPlan(row.plan || accounts.get(row.id).planType || ''),
    });
    const summaries = capacities.filter(c => accounts.has(c.id) && (c.base || c.current?.tokens))
      .map(c => ({ ...identify(c), ...capacity(c, exchange.rate) }));
    const records = rows.filter(r => accounts.has(r.id)).map(r => ({
      ...identify(r), id: `${r.minutes}:${r.start}`, poolKey, window: winKey(r.minutes),
      isActive: Boolean(r.active), mode: r.actual ? 'actual' : 'est',
      startTs: r.start, endTs: r.at, startFrac: r.initial / 100, endFrac: r.remaining / 100, deltaFrac: r.drop / 100,
      usedUsd: r.amount, usedCny: r.amount * exchange.rate, usedTokens: r.tokens,
      fullUsd: r.full, fullCny: r.full * exchange.rate, fullTokens: r.fullTokens, cacheHitRate: hit(r),
    }));
    return { summaries, records };
  }

  function usageData({ total, exchange, currency, threads, turns, series, models, totalDbFiles }) {
    const usd = currency === 'USD' ? 1 : 1 / exchange.rate;
    const cny = currency === 'CNY' ? 1 : exchange.rate;
    const values = row => ({
      usd: row.amount * usd, cny: row.amount * cny, totalTokens: row.tokens, calls: row.calls,
      minimum: row.minimum < row.amount ? { usd: row.minimum * usd, cny: row.minimum * cny } : null,
      priced: !row.calls || row.calls > row.unpriced, cacheHitRate: hit(row),
    });
    return {
      exchangeRate: exchange, totalDbFiles,
      summary: {
        ...values(total), inputTokens: total.input, outputTokens: total.output,
        cachedInputTokens: total.cached, uncachedInputTokens: total.covered - total.cached,
        conversations: threads, turns,
      },
      series: series.map(row => ({ ...values(row), label: row.label })),
      byModel: models.sort((a, b) => b.amount - a.amount || b.tokens - a.tokens).map(row => ({
        ...values(row), model: row.model,
        shareUsd: total.amount ? row.amount / total.amount : 0,
        shareTokens: total.tokens ? row.tokens / total.tokens : 0,
      })),
    };
  }

  function requestUsageStatsHistory(remove) {
    request('history', { preset: 'history', remove });
  }

  function requestUsageStatsTimeRange() {
    const us = state.usageStats;
    request('usage', { preset: us.usagePreset, from: us.customStartDate, to: us.customEndDate });
  }

  function request(tab, query) {
    const us = state.usageStats;
    const id = enqueue({ type: 'statistics', ...query });
    us[tab + 'RequestId'] = id;
    us[tab + 'Loading'] = Boolean(id);
    us[tab + 'Error'] = id ? '' : '后台守护进程未连接，请确认 Codex Hub 运行正常';
    renderUsageStatsModal();
  }

  function receive(id, result) {
    const us = state.usageStats;
    if (!us.open || !id) return;
    const tab = id === us.historyRequestId ? 'history' : id === us.usageRequestId ? 'usage' : null;
    if (!tab) return;
    us[tab + 'RequestId'] = '';
    us[tab + 'Loading'] = false;
    us[tab + 'Error'] = result.error || '';
    us[tab + 'Data'] = result.error ? null : tab === 'history' ? historyData(result) : usageData(result);
    us[tab + 'Warning'] = result.warning || '';
    if (us.tab === tab) renderUsageStatsModal();
  }

  function bind(wrap) {
    wrap.addEventListener('click', ev => {
      const trigger = ev.target.closest('[data-aq-open-history], [data-aq-usage-stats-open]');
      if (!trigger) return;
      ev.preventDefault();
      ev.stopPropagation();
      hideQuotaCapTooltip();
      dismissPanel();
      openUsageStatsModal({ tab: official() ? 'history' : 'usage', accountId: trigger.dataset.aqOpenHistory || '' });
    });
    wrap.addEventListener('pointerover', ev => {
      const cell = ev.target.closest('[data-aq-qcap-pool]');
      if (!cell || cell.contains(ev.relatedTarget)) return;
      hideQuotaCapTooltip();
      state.qcapTooltipTimer = setTimeout(() => {
        state.qcapTooltipTimer = null;
        showQuotaCapTooltip(cell);
      }, 40);
    });
    wrap.addEventListener('pointerout', ev => {
      const cell = ev.target.closest('[data-aq-qcap-pool]');
      if (cell && !cell.contains(ev.relatedTarget)) hideQuotaCapTooltip();
    });
    wrap.addEventListener('scroll', hideQuotaCapTooltip, true);
  }

  function cleanupSlimScroll(stateKey) {
    state[stateKey]?.cleanup?.();
    state[stateKey] = null;
  }

  function createSlimScrollController(eventRoot, { getThumbHost, resolveMeta, ignoreSelector }) {
    if (!eventRoot?.isConnected) return null;
    const entries = new Map();

    const flashThumb = (el, axis = 'y') => {
      const thumbHost = getThumbHost?.();
      if (!thumbHost?.isConnected || !el?.isConnected) return;
      const meta = resolveMeta(el);
      if (!meta) return;
      const isHoriz = axis === 'x';
      const maxScroll = isHoriz ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight;
      const clientDim = isHoriz ? el.clientWidth : el.clientHeight;
      const scrollDim = isHoriz ? el.scrollWidth : el.scrollHeight;
      if (maxScroll <= 1 || clientDim <= 0) return;

      const entryKey = `${meta.key}:${axis}`;
      let entry = entries.get(entryKey);
      if (!entry) {
        const thumbEl = document.createElement('div');
        thumbEl.className = `aq-slim-scrollbar-thumb${isHoriz ? ' is-horiz' : ''}`;
        thumbEl.setAttribute('data-aq-slim-thumb', entryKey);
        thumbEl.setAttribute('aria-hidden', 'true');
        thumbHost.appendChild(thumbEl);
        entry = { thumbEl, hideTimer: 0 };
        entries.set(entryKey, entry);
      } else if (entry.thumbEl.parentElement !== thumbHost) {
        thumbHost.appendChild(entry.thumbEl);
      }

      const hostRect = thumbHost.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();

      if (isHoriz) {
        const fullTrackW = Math.max(24, clientDim - 6);
        const thumbW = Math.max(20, Math.round((clientDim / scrollDim) * fullTrackW));
        const rawLeft = elRect.left + 3 + (el.scrollLeft / maxScroll) * Math.max(0, fullTrackW - thumbW);
        const topPx = Math.round(elRect.bottom - hostRect.top - (meta.insetBottom ?? 2) - 3);
        entry.thumbEl.style.left = `${Math.round(rawLeft - hostRect.left)}px`;
        entry.thumbEl.style.width = `${Math.round(thumbW)}px`;
        entry.thumbEl.style.height = '';
        entry.thumbEl.style.transform = `translateY(${topPx}px)`;
      } else {
        let clipTop = elRect.top + 3;
        let clipBottom = elRect.bottom - 3;
        if (meta.clipSelector) {
          const clipEl = eventRoot.querySelector(meta.clipSelector) || document.querySelector(meta.clipSelector);
          if (clipEl?.isConnected) {
            const cRect = clipEl.getBoundingClientRect();
            clipTop = Math.max(clipTop, cRect.top + 2);
            clipBottom = Math.min(clipBottom, cRect.bottom - 2);
          }
        }
        const visibleH = clipBottom - clipTop;
        if (visibleH < 24) {
          entry.thumbEl.classList.remove('is-visible');
          return;
        }
        const fullTrackH = Math.max(24, clientDim - 6);
        const thumbH = Math.max(20, Math.round((clientDim / scrollDim) * fullTrackH));
        const rawTop = elRect.top + 3 + (el.scrollTop / maxScroll) * Math.max(0, fullTrackH - thumbH);
        const clampedTop = Math.max(clipTop, Math.min(clipBottom - thumbH, rawTop));
        const finalH = Math.max(12, Math.min(thumbH, clipBottom - clampedTop));
        const leftPx = Math.round(elRect.right - hostRect.left - (meta.insetRight ?? 4));
        entry.thumbEl.style.left = `${leftPx}px`;
        entry.thumbEl.style.width = '';
        entry.thumbEl.style.height = `${Math.round(finalH)}px`;
        entry.thumbEl.style.transform = `translateY(${Math.round(clampedTop - hostRect.top)}px)`;
      }

      entry.thumbEl.classList.add('is-visible');
      if (entry.hideTimer) clearTimeout(entry.hideTimer);
      entry.hideTimer = setTimeout(() => {
        entry.hideTimer = 0;
        entry.thumbEl?.classList?.remove('is-visible');
      }, 650);
    };

    const onWheel = (ev) => {
      if (!state.usageStats.open || !eventRoot.isConnected) return;
      if (ev.ctrlKey || ev.metaKey) return;
      const t = ev.target;
      if (ignoreSelector && t?.closest?.(ignoreSelector)) return;

      const scaleY = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? eventRoot.clientHeight || 400 : 1;
      const scaleX = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? eventRoot.clientWidth || 400 : 1;
      let remY = (ev.deltaY || 0) * scaleY;
      let remX = (ev.deltaX || 0) * scaleX;
      if (!remY && !remX) return;

      const chain = [];
      const seenEls = new Set();
      let cur = t?.nodeType === 1 ? t : t?.parentElement;
      while (cur && cur !== eventRoot.parentElement) {
        const meta = resolveMeta(cur);
        if (meta) {
          const targetEl = meta.targetEl || cur;
          if (targetEl && !seenEls.has(targetEl)) {
            seenEls.add(targetEl);
            chain.push({ el: targetEl, meta });
          }
        }
        cur = cur.parentElement;
      }
      if (chain.length === 0) return;

      let anyHandled = false;
      state.suppressSlimScrollUntil = performance.now() + 60;
      const scrollAxis = (el, axis, delta) => {
        const isX = axis === 'x';
        const clientDim = isX ? el.clientWidth : el.clientHeight;
        const scrollDim = isX ? el.scrollWidth : el.scrollHeight;
        if (clientDim <= 0 || scrollDim <= clientDim + 1) return { active: false, consumed: 0 };
        const prop = isX ? 'scrollLeft' : 'scrollTop';
        const prev = el[prop];
        const next = Math.max(0, Math.min(scrollDim - clientDim, prev + delta));
        const consumed = next - prev;
        if (Math.abs(consumed) > 0.05) {
          el[prop] = next;
          flashThumb(el, axis);
        }
        return { active: true, consumed };
      };

      if (Math.abs(remY) >= 0.5) {
        for (const { el, meta } of chain) {
          const axis = meta.allowY ? 'y' : meta.wheelYToX && meta.allowX && !remX ? 'x' : null;
          if (!axis) continue;
          const r = scrollAxis(el, axis, remY);
          if (!r.active) continue;
          anyHandled = true;
          remY -= r.consumed;
          if (meta.contain || Math.abs(remY) < 0.5) break;
        }
      }

      if (Math.abs(remX) >= 0.5) {
        for (const { el, meta } of chain) {
          if (!meta.allowX) continue;
          const r = scrollAxis(el, 'x', remX);
          if (!r.active) continue;
          anyHandled = true;
          remX -= r.consumed;
          if (meta.contain || Math.abs(remX) < 0.5) break;
        }
      }

      if (anyHandled) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    };

    const onScroll = (ev) => {
      if (performance.now() < state.suppressSlimScrollUntil || !state.usageStats.open) return;
      const el = ev.target;
      const meta = resolveMeta(el);
      if (!meta) return;
      if (meta.allowY && el.scrollHeight > el.clientHeight + 1) flashThumb(el, 'y');
      if (meta.allowX && el.scrollWidth > el.clientWidth + 1) flashThumb(el, 'x');
    };

    eventRoot.addEventListener('wheel', onWheel, { passive: false });
    eventRoot.addEventListener('scroll', onScroll, true);

    return {
      root: eventRoot,
      cleanup: () => {
        try {
          eventRoot.removeEventListener('wheel', onWheel);
          eventRoot.removeEventListener('scroll', onScroll, true);
        } catch {}
        for (const entry of entries.values()) {
          if (entry.hideTimer) clearTimeout(entry.hideTimer);
          entry.thumbEl?.remove();
        }
        entries.clear();
      },
    };
  }

  function mountSlimScroll(stateKey, root, opts) {
    if (!root?.isConnected || state[stateKey]?.root === root) return;
    cleanupSlimScroll(stateKey);
    state[stateKey] = createSlimScrollController(root, opts);
  }

  function formatCompactMoney(val, currency = 'cny') {
    if (val == null) return '未定价';
    const num = Number(val);
    const sym = currency === 'usd' ? '$' : '¥';
    if (!Number.isFinite(num) || num <= 0) return `${sym}0`;
    if (num >= 1000) return `${sym}${Math.round(num)}`;
    if (num >= 100) return `${sym}${num.toFixed(0)}`;
    if (num >= 10) return `${sym}${num.toFixed(1).replace(/\.0$/, '')}`;
    if (num >= 1) return `${sym}${num.toFixed(2).replace(/0$/, '').replace(/\.$/, '')}`;
    return `${sym}${num.toFixed(2)}`;
  }

  function formatCompactTokensShort(val) {
    const num = Number(val);
    if (!Number.isFinite(num) || num <= 0) return '0';
    if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(2).replace(/\.?0+$/, '')}B`;
    if (num >= 100_000_000) return `${Math.round(num / 1_000_000)}M`;
    if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
    if (num >= 1_000) return `${Math.round(num / 1_000)}K`;
    return `${Math.round(num)}`;
  }

  function formatShortDateTime(tsMs) {
    const n = Number(tsMs);
    if (!Number.isFinite(n) || n <= 0) return '';
    const d = new Date(n);
    const pad = (v) => String(v).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function hideQuotaCapTooltip() {
    if (state.qcapTooltipTimer) {
      clearTimeout(state.qcapTooltipTimer);
      state.qcapTooltipTimer = null;
    }
    const pop = widget.shadow?.getElementById('aq-qcap-tooltip');
    pop?.remove();
  }

  function renderQuotaCapPopoverHtml(cap, poolLabel, winLabel) {
    const title = `${poolLabel} · ${winLabel} 满额`;
    if (!cap || cap.status === 'none') {
      const used = cap?.currentUsed;
      const usedRow =
        used && used.tokens > 0
          ? `<div class="aq-qcap-pop-row"><span class="aq-qcap-pop-lbl">本周期已用</span><span class="aq-qcap-pop-val">${escapeHtml(formatCompactMoney(used.cny, 'cny'))}<span class="aq-qcap-pop-sub">${escapeHtml(formatCompactTokensShort(used.tokens))}</span></span></div>`
          : '';
      return `
        <div class="aq-qcap-pop-hdr">
          <span class="aq-qcap-pop-title">${escapeHtml(title)}</span>
          <span class="aq-us-badge is-tracking">待统计</span>
        </div>
        ${usedRow ? `<div class="aq-qcap-pop-rows" style="margin-bottom:5px">${usedRow}</div>` : ''}
        <div class="aq-qcap-pop-note">计入的套餐消耗达到 ${winLabel === '周' ? '5%' : '10%'} 后推算满额，不计入混用点数的区间。</div>
        <div class="aq-qcap-pop-foot">点击查看账户历史额度</div>
      `;
    }

    const isActual = cap.status === 'actual';
    const isDrift = cap.source === 'drift-est';
    const badgeCls = isDrift ? 'is-drift' : isActual ? 'is-actual' : 'is-est';
    const badgeText = isDrift
      ? '疑似调额'
      : cap.source === 'current-actual'
        ? '本周期实测'
        : isActual
          ? '最近实测'
          : cap.source === 'current-est'
            ? '本周期推算'
            : '历史推算';

    const rows = [];
    rows.push(
      `<div class="aq-qcap-pop-row"><span class="aq-qcap-pop-lbl">官方满额</span><span class="aq-qcap-pop-val"><strong>${escapeHtml(formatCompactMoney(cap.fullCny, 'cny'))}</strong><span class="aq-qcap-pop-sub">${escapeHtml(formatCompactMoney(cap.fullUsd, 'usd'))}</span></span></div>`
    );
    rows.push(
      `<div class="aq-qcap-pop-row"><span class="aq-qcap-pop-lbl">参考 Token</span><span class="aq-qcap-pop-val">${escapeHtml(formatCompactTokensShort(cap.fullTokens))}</span></div>`
    );
    if (cap.currentUsed && cap.currentUsed.tokens > 0) {
      const pctNote =
        Number(cap.currentUsed.deltaFrac) >= 0.005
          ? ` (${Math.round(cap.currentUsed.deltaFrac * 100)}%)`
          : '';
      rows.push(
        `<div class="aq-qcap-pop-row"><span class="aq-qcap-pop-lbl">本周期已用</span><span class="aq-qcap-pop-val">${escapeHtml(formatCompactMoney(cap.currentUsed.cny, 'cny'))}<span class="aq-qcap-pop-sub">${escapeHtml(formatCompactTokensShort(cap.currentUsed.tokens))}${pctNote}</span></span></div>`
      );
    }
    if (Number(cap.cacheHitRate) > 0) {
      rows.push(
        `<div class="aq-qcap-pop-row"><span class="aq-qcap-pop-lbl">缓存命中率</span><span class="aq-qcap-pop-val">${(cap.cacheHitRate * 100).toFixed(1)}%</span></div>`
      );
    }
    if (cap.source === 'last-actual' && cap.currentLiveEst) {
      rows.push(
        `<div class="aq-qcap-pop-row"><span class="aq-qcap-pop-lbl">当前实时推算</span><span class="aq-qcap-pop-val">${escapeHtml(formatCompactMoney(cap.currentLiveEst.cny, 'cny'))}</span></div>`
      );
    }
    if (isDrift && cap.driftFromActual) {
      const pctChg = Math.round((Number(cap.driftFromActual.pctChange) || 0) * 100);
      const sign = pctChg >= 0 ? '+' : '';
      rows.push(
        `<div class="aq-qcap-pop-row"><span class="aq-qcap-pop-lbl">上次实测</span><span class="aq-qcap-pop-val">${escapeHtml(formatCompactMoney(cap.driftFromActual.prevCny, 'cny'))}<span class="aq-qcap-pop-sub">${sign}${pctChg}%</span></span></div>`
      );
    }
    if (cap.measuredAt) {
      rows.push(
        `<div class="aq-qcap-pop-row"><span class="aq-qcap-pop-lbl">${isActual ? '实测时间' : '更新时间'}</span><span class="aq-qcap-pop-val">${escapeHtml(formatShortDateTime(cap.measuredAt))}</span></div>`
      );
    }

    return `
      <div class="aq-qcap-pop-hdr">
        <span class="aq-qcap-pop-title">${escapeHtml(title)}</span>
        <span class="aq-us-badge ${badgeCls}">${badgeText}</span>
      </div>
      <div class="aq-qcap-pop-rows">${rows.join('')}</div>
      <div class="aq-qcap-pop-foot">点击查看账户历史额度</div>
    `;
  }

  function showQuotaCapTooltip(cellEl) {
    if (!cellEl || !cellEl.isConnected) return;
    const account = state.accounts.find(a => a.id === cellEl.dataset.aqOpenHistory);
    const win = cellEl.dataset.aqQcapWin;
    const match = account?.capacities?.find(c => winKey(c.minutes) === win);
    const cap = match && capacity(match, account.quotaRate);
    const pop = document.createElement('div');
    pop.id = 'aq-qcap-tooltip';
    pop.popover = 'manual';
    widget.shadow.appendChild(pop);
    pop.showPopover();
    pop.innerHTML = renderQuotaCapPopoverHtml(cap, poolKey, winName(win));

    const rect = cellEl.getBoundingClientRect();
    const popW = pop.offsetWidth || 242;
    const popH = pop.offsetHeight || 130;
    const centerLeft = rect.left + rect.width / 2 - popW / 2;
    const left = Math.max(10, Math.min(centerLeft, window.innerWidth - popW - 10));
    const preferTop = rect.top - popH - 8;
    const top = preferTop >= 10 ? preferTop : Math.min(window.innerHeight - popH - 10, rect.bottom + 8);
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(Math.max(8, top))}px`;
    pop.setAttribute('data-visible', '1');
  }



  function renderCapacity(account) {
    if (account.authMode !== 'oauth' || !account.windows?.length) return '';
    const accountId = account.id;
    const poolLabel = poolKey;
    const minutes = [...new Set(account.windows.map(w => w.windowDurationMins))]
      .filter(m => Number.isSafeInteger(m) && m > 0).sort((a, b) => a - b);
    if (!minutes.length) return '';
    const renderCell = (cap, winKey) => {
      const attrs = `data-aq-open-history="${escapeHtml(accountId)}" data-aq-qcap-pool="${escapeHtml(poolKey)}" data-aq-qcap-label="${escapeHtml(poolLabel)}" data-aq-qcap-win="${escapeHtml(winKey)}"`;
      if (!cap || cap.status === 'none') {
        return `<span class="aq-qcap-cell" ${attrs}><span class="aq-qcap-none">—</span></span>`;
      }
      const isActual = cap.status === 'actual';
      const isDrift = cap.source === 'drift-est';
      const dot = isActual ? '<span class="aq-qcap-dot" aria-hidden="true"></span>' : '';
      const mCls = isDrift ? ' is-drift' : isActual ? '' : ' is-est';
      return `<span class="aq-qcap-cell" ${attrs}>${dot}<span class="aq-qcap-m${mCls}">${escapeHtml(formatCompactMoney(cap.fullCny, 'cny'))}</span></span>`;
    };
    const headings = minutes.map(m => `<th>${fullName(winKey(m))}</th>`).join('');
    const cells = minutes.map(m => {
      const cap = account.capacities?.find(c => c.minutes === m);
      return `<td>${renderCell(cap && capacity(cap, account.quotaRate), winKey(m))}</td>`;
    }).join('');
    return `
      <div class="aq-qcap-sec">
        <table class="aq-qcap-table">
          <thead><tr><th>模型</th>${headings}</tr></thead>
          <tbody><tr><td title="${poolKey}">${poolLabel}</td>${cells}</tr></tbody>
        </table>
      </div>
    `;
  }

  function cleanupUsageStatsDrag() {
    const d = state.usageStatsDrag;
    if (!d) return;
    state.usageStatsDrag = null;
    widget.root?.classList.remove('aq-us-resizing');
    try {
      window.removeEventListener('pointermove', d.onMove, true);
      window.removeEventListener('pointerup', d.onUp, true);
      window.removeEventListener('pointercancel', d.onUp, true);
    } catch {}
    d.resizerEl?.classList?.remove('is-resizing');
  }

  function closeUsageStatsModal() {
    cleanupUsageStatsDrag();
    cleanupSlimScroll('modalSlimScrollState');
    hideQuotaCapTooltip();
    const us = state.usageStats;
    us.open = false;
    us.historyRequestId = us.usageRequestId = '';
    us.historyData = us.usageData = null;
    const overlay = widget.shadow?.getElementById('aq-usage-stats-modal');
    overlay?.close();
    overlay?.remove();
  }

  function openUsageStatsModal({ tab, accountId }) {
    const us = state.usageStats;
    us.open = true;
    us.tab = tab;
    us.historyAccount = accountId;
    if (!us.customStartDate || !us.customEndDate) {
      const now = new Date();
      const weekAgo = new Date(now.getTime() - 6 * 24 * 3600 * 1000);
      const toYmd = (d) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      us.customStartDate = toYmd(weekAgo);
      us.customEndDate = toYmd(now);
    }

    let overlay = widget.shadow.getElementById('aq-usage-stats-modal');
    if (!overlay) {
      overlay = document.createElement('dialog');
      overlay.id = 'aq-usage-stats-modal';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.setAttribute('aria-label', '额度与消耗统计');
      overlay.addEventListener('pointerdown', (ev) => {
        ev.stopPropagation();
        const tblResizer = ev.target?.closest?.('[data-aq-us-tbl-top-resizer]');
        const dlgResizer = ev.target?.closest?.('[data-aq-us-dlg-resize]');
        const hdrEl = ev.target?.closest?.('.aq-us-hdr, .aq-us-toolbar');
        const interactive = ev.target?.closest?.('button, input, select, a, [data-aq-us-tab]');
        if (!tblResizer && !dlgResizer && !(hdrEl && !interactive)) return;

        const dialog = overlay.querySelector('.aq-us-dialog');
        if (!dialog) return;
        cleanupUsageStatsDrag();
        ev.preventDefault();

        const startX = ev.clientX;
        const startY = ev.clientY;
        const dRect = dialog.getBoundingClientRect();
        const beginDrag = (resizerEl, onMove, markBodyResizing = false) => {
          if (markBodyResizing) widget.root?.classList.add('aq-us-resizing');
          resizerEl?.classList?.add('is-resizing');
          const onUp = () => cleanupUsageStatsDrag();
          state.usageStatsDrag = { resizerEl, onMove, onUp };
          window.addEventListener('pointermove', onMove, true);
          window.addEventListener('pointerup', onUp, true);
          window.addEventListener('pointercancel', onUp, true);
        };

        if (tblResizer) {
          const bodyEl = overlay.querySelector('.aq-us-body');
          const toolbarEl = overlay.querySelector('.aq-us-toolbar');
          const cardsEl = overlay.querySelector('.aq-us-grid-cards');
          if (!cardsEl || !bodyEl) return;
          const startH = Math.round(cardsEl.getBoundingClientRect().height);
          const bodyCS = getComputedStyle(bodyEl);
          const padY = (parseFloat(bodyCS.paddingTop) || 0) + (parseFloat(bodyCS.paddingBottom) || 0);
          const bodyInnerH = Math.round(bodyEl.clientHeight - padY);
          const toolbarH = Math.round(toolbarEl?.getBoundingClientRect().height || 0);
          const maxCardsH = Math.max(168, bodyInnerH - toolbarH - 24 - 156);
          beginDrag(
            tblResizer,
            (me) => {
              const nextH = Math.max(168, Math.min(maxCardsH, Math.round(startH + (me.clientY - startY))));
              us.historyCardsHeight = nextH;
              syncUsageStatsCardsLayout(overlay);
            },
            true
          );
          return;
        }

        if (dlgResizer) {
          const dir = dlgResizer.getAttribute('data-aq-us-dlg-resize') || 'se';
          const hasN = dir.includes('n');
          const hasS = dir.includes('s');
          const hasW = dir.includes('w');
          const hasE = dir.includes('e');
          const startW = Math.round(dRect.width);
          const startH = Math.round(dRect.height);
          const startOx = us.dialogOffsetX || 0;
          const startOy = us.dialogOffsetY || 0;
          beginDrag(
            dlgResizer,
            (me) => {
              const dx = me.clientX - startX;
              const dy = me.clientY - startY;
              const maxW = Math.max(460, window.innerWidth - 24);
              const maxH = Math.max(300, window.innerHeight - 24);
              let nextW = startW;
              let nextH = startH;
              if (hasE) nextW = Math.max(460, Math.min(maxW, Math.round(startW + dx)));
              else if (hasW) nextW = Math.max(460, Math.min(maxW, Math.round(startW - dx)));
              if (hasS) nextH = Math.max(300, Math.min(maxH, Math.round(startH + dy)));
              else if (hasN) nextH = Math.max(300, Math.min(maxH, Math.round(startH - dy)));

              const dw = nextW - startW;
              const dh = nextH - startH;
              const nx = Math.round(startOx + ((hasE ? dw : 0) - (hasW ? dw : 0)) / 2);
              const ny = Math.round(startOy + ((hasS ? dh : 0) - (hasN ? dh : 0)) / 2);

              us.dialogWidth = nextW;
              us.dialogHeight = nextH;
              us.dialogOffsetX = nx;
              us.dialogOffsetY = ny;
              dialog.style.width = `${nextW}px`;
              dialog.style.height = `${nextH}px`;
              dialog.style.maxHeight = `${maxH}px`;
              dialog.style.transform = nx || ny ? `translate3d(${nx}px, ${ny}px, 0)` : '';
              syncUsageStatsCardsLayout(overlay);
            },
            true
          );
          return;
        }

        if (hdrEl && !interactive) {
          const startOx = us.dialogOffsetX || 0;
          const startOy = us.dialogOffsetY || 0;
          beginDrag(null, (me) => {
            const dx = me.clientX - startX;
            const dy = me.clientY - startY;
            const maxOx = Math.max(0, Math.round((window.innerWidth - dRect.width) / 2));
            const maxOy = Math.max(0, Math.round((window.innerHeight - dRect.height) / 2));
            const nx = Math.max(-maxOx, Math.min(maxOx, Math.round(startOx + dx)));
            const ny = Math.max(-maxOy, Math.min(maxOy, Math.round(startOy + dy)));
            us.dialogOffsetX = nx;
            us.dialogOffsetY = ny;
            dialog.style.transform = `translate3d(${nx}px, ${ny}px, 0)`;
          });
        }
      });
      overlay.addEventListener('dblclick', (ev) => {
        if (ev.target?.closest?.('[data-aq-us-tbl-top-resizer]')) {
          ev.stopPropagation();
          us.historyCardsHeight = 0;
          renderUsageStatsModal();
          return;
        }
        const dlgResizer = ev.target?.closest?.('[data-aq-us-dlg-resize]');
        if (dlgResizer) {
          ev.stopPropagation();
          us.dialogWidth = 0;
          us.dialogHeight = 0;
          us.dialogOffsetX = 0;
          us.dialogOffsetY = 0;
          renderUsageStatsModal();
          return;
        }
        const hdrEl = ev.target?.closest?.('.aq-us-hdr');
        if (hdrEl && !ev.target?.closest?.('button, input, select, a, [data-aq-us-tab]')) {
          us.dialogOffsetX = 0;
          us.dialogOffsetY = 0;
          renderUsageStatsModal();
        }
      });
      overlay.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (ev.target === overlay || ev.target?.closest?.('[data-aq-us-close]')) {
          closeUsageStatsModal();
          return;
        }
        const tabBtn = ev.target?.closest?.('[data-aq-us-tab]');
        if (tabBtn) {
          const nextTab = tabBtn.getAttribute('data-aq-us-tab') || 'history';
          if (us.tab !== nextTab) {
            us.tab = nextTab;
            if (nextTab === 'history') requestUsageStatsHistory();
            else requestUsageStatsTimeRange();
          }
          return;
        }
        const curBtn = ev.target?.closest?.('[data-aq-us-currency]');
        if (curBtn) {
          us.currency = us.currency === 'usd' ? 'cny' : 'usd';
          renderUsageStatsModal();
          return;
        }
        if (ev.target?.closest?.('[data-aq-us-refresh]')) {
          if (us.tab === 'history') requestUsageStatsHistory();
          else requestUsageStatsTimeRange();
          return;
        }
        const winBtn = ev.target?.closest?.('[data-aq-us-win]');
        if (winBtn) {
          const nextWin = winBtn.getAttribute('data-aq-us-win') || 'all';
          if (us.historyWindow !== nextWin) {
            us.historyWindow = nextWin;
            if (us.historyData) renderUsageStatsModal();
            else requestUsageStatsHistory();
          }
          return;
        }
        const modeBtn = ev.target?.closest?.('[data-aq-us-mode]');
        if (modeBtn) {
          const nextOnlyActual = modeBtn.getAttribute('data-aq-us-mode') === 'actual';
          if (Boolean(us.historyOnlyActual) !== nextOnlyActual) {
            us.historyOnlyActual = nextOnlyActual;
            renderUsageStatsModal();
          }
          return;
        }
        const sortTh = ev.target?.closest?.('[data-aq-us-sort]');
        if (sortTh) {
          const key = sortTh.getAttribute('data-aq-us-sort') || '';
          if (key) {
            const defDir = key === 'account' || key === 'pool' || key === 'mode' ? 'asc' : 'desc';
            const oppDir = defDir === 'desc' ? 'asc' : 'desc';
            if (us.historySortKey !== key) {
              us.historySortKey = key;
              us.historySortDir = defDir;
            } else if (us.historySortDir === defDir) {
              us.historySortDir = oppDir;
            } else {
              us.historySortKey = '';
              us.historySortDir = 'desc';
            }
            renderUsageStatsModal();
          }
          return;
        }
        const pickEmailEl = ev.target?.closest?.('[data-aq-us-pick-email]');
        if (pickEmailEl) {
          const picked = String(pickEmailEl.getAttribute('data-aq-us-pick-email') || '').trim();
          us.historyAccount = us.historyAccount === picked ? '' : picked;
          if (us.historyData) renderUsageStatsModal();
          else requestUsageStatsHistory();
          return;
        }
        const presetBtn = ev.target?.closest?.('[data-aq-us-preset]');
        if (presetBtn) {
          const nextPreset = presetBtn.getAttribute('data-aq-us-preset') || '7d';
          if (us.usagePreset !== nextPreset) {
            us.usagePreset = nextPreset;
            requestUsageStatsTimeRange();
          }
          return;
        }
        const metricBtn = ev.target?.closest?.('[data-aq-us-metric]');
        if (metricBtn) {
          const nextMetric = metricBtn.getAttribute('data-aq-us-metric') || 'cost';
          if (us.metric !== nextMetric) {
            us.metric = nextMetric;
            renderUsageStatsModal();
          }
          return;
        }
        const delBtn = ev.target?.closest?.('[data-aq-us-del-id]');
        if (delBtn) {
          const id = delBtn.getAttribute('data-aq-us-del-id') || '';
          const recEmail = delBtn.getAttribute('data-aq-us-del-email') || '';
          if (id && recEmail) {
            const [minutes, start] = id.split(':').map(Number);
            requestUsageStatsHistory({ account: recEmail, minutes, start });
          }
        }
      });
      overlay.addEventListener('change', (ev) => {
        ev.stopPropagation();
        if (ev.target?.matches?.('[data-aq-us-email-select]')) {
          us.historyAccount = String(ev.target.value || '').trim();
          if (us.historyData) renderUsageStatsModal();
          else requestUsageStatsHistory();
        } else if (ev.target?.matches?.('[data-aq-us-date-start]')) {
          us.customStartDate = String(ev.target.value || '');
          if (us.usagePreset === 'custom') requestUsageStatsTimeRange();
        } else if (ev.target?.matches?.('[data-aq-us-date-end]')) {
          us.customEndDate = String(ev.target.value || '');
          if (us.usagePreset === 'custom') requestUsageStatsTimeRange();
        }
      });
      overlay.addEventListener('keydown', (ev) => {
        ev.stopPropagation();
        if (ev.key === 'Escape') {
          ev.preventDefault();
          closeUsageStatsModal();
        }
      });
      overlay.addEventListener('cancel', ev => {
        ev.preventDefault();
        closeUsageStatsModal();
      });
      widget.shadow.appendChild(overlay);
      overlay.showModal();
    }
    mountSlimScroll('modalSlimScrollState', overlay, {
      getThumbHost: () => overlay.querySelector('.aq-us-dialog'),
      ignoreSelector: 'select, textarea, input[type="date"], [data-aq-scroll-native]',
      resolveMeta: (el) => {
        if (!el?.classList) return null;
        if (el.classList.contains('aq-us-grid-cards')) {
          const hasHoriz = el.scrollWidth > el.clientWidth + 1;
          const hasVert = el.scrollHeight > el.clientHeight + 2;
          return { key: 'us-cards', allowX: true, allowY: !hasHoriz && hasVert, wheelYToX: hasHoriz, insetRight: 2, insetBottom: 1 };
        }
        if (el.classList.contains('aq-us-table-wrap')) {
          return { key: 'us-tbl', allowX: true, allowY: true, insetRight: 3, insetBottom: 2 };
        }
        if (el.classList.contains('aq-us-body') && !el.querySelector('[data-aq-us-history-sec]')) {
          return { key: 'us-body', allowY: true, insetRight: 3 };
        }
        return null;
      },
    });

    if (us.tab === 'history') requestUsageStatsHistory();
    else requestUsageStatsTimeRange();
  }

  function renderUsageStatsHistoryTabHtml(us) {
    const data = us.historyData;
    const cur = us.currency;
    const moneyOf = (cny, usd) => formatCompactMoney(cur === 'usd' ? usd : cny, cur);

    const acctMap = new Map(state.accounts.map(a => [a.id, a.email]));
    const emailOptions = [
      `<option value=""${!us.historyAccount ? ' selected' : ''}>全部账号 (${acctMap.size})</option>`,
      ...[...acctMap.entries()].map(
        ([norm, display]) =>
          `<option value="${escapeHtml(norm)}"${us.historyAccount === norm ? ' selected' : ''}>${escapeHtml(display)}</option>`
      ),
    ].join('');

    const winPills = [
      ['all', '全部窗口'],
      ['5h', '5h 额度'],
      ['weekly', '周额度'],
      ...[...new Set([...(data?.summaries ?? []), ...(data?.records ?? [])].map(r => r.window))]
        .filter(win => win !== '5h' && win !== 'weekly').map(win => [win, winName(win) + '额度']),
    ]
      .map(
        ([val, lbl]) =>
          `<button type="button" class="aq-us-pill${us.historyWindow === val ? ' is-active' : ''}" data-aq-us-win="${val}">${lbl}</button>`
      )
      .join('');
    const modePills = [
      ['all', '全部类型'],
      ['actual', '只看实测'],
    ]
      .map(
        ([val, lbl]) =>
          `<button type="button" class="aq-us-pill${(val === 'actual') === Boolean(us.historyOnlyActual) ? ' is-active' : ''}" data-aq-us-mode="${val}">${lbl}</button>`
      )
      .join('');

    const toolbarHtml = `
      <div class="aq-us-toolbar">
        <div class="aq-us-filter-group">
          <select class="aq-us-select" data-aq-us-email-select="1" aria-label="按账号筛选">${emailOptions}</select>
          <div class="aq-us-pills">${winPills}</div>
          <div class="aq-us-pills">${modePills}</div>
        </div>
        <span class="aq-us-sec-sub"><span class="aq-qcap-dot"></span>满额按计入用量和对应降幅推算，排除混用点数的区间</span>
      </div>
    `;

    if (us.historyLoading && !data) {
      return `${toolbarHtml}<div class="aq-us-empty">正在加载账户额度历史…</div>`;
    }
    if (us.historyError) {
      return `${toolbarHtml}<div class="aq-us-empty">${escapeHtml(us.historyError)}</div>`;
    }

    const summaries = Array.isArray(data?.summaries) ? data.summaries : [];
    const rawRecords = Array.isArray(data?.records) ? data.records : [];
    const filteredRecords = rawRecords.filter((r) => {
      if (!r) return false;
      if (us.historyAccount && r.accountId !== us.historyAccount) {
        return false;
      }
      if (us.historyWindow !== 'all' && r.window !== us.historyWindow) return false;
      if (us.historyOnlyActual && r.mode !== 'actual') return false;
      return true;
    });
    const activeId = state.accounts.find(a => a.current)?.id;
    const isCurActiveRow = r => Boolean(r?.isActive && activeId && r.accountId === activeId);
    const sortKey = us.historySortKey || '';
    const sortDir = us.historySortDir === 'asc' ? 'asc' : 'desc';
    const records = sortKey
      ? [...filteredRecords].sort((a, b) => {
          let cmp = 0;
          if (sortKey === 'time') {
            cmp = (Number(a.endTs || a.startTs) || 0) - (Number(b.endTs || b.startTs) || 0);
          } else if (sortKey === 'account') {
            cmp = String(a.email || '').localeCompare(String(b.email || ''));
          } else if (sortKey === 'pool') {
            const la = `${a.poolKey} ${a.window === '5h' ? '0' : '1'}`;
            const lb = `${b.poolKey} ${b.window === '5h' ? '0' : '1'}`;
            cmp = la.localeCompare(lb);
          } else if (sortKey === 'mode') {
            const rank = (r) =>
              r.mode === 'actual' ? 0 : isCurActiveRow(r) ? 1 : r.isActive ? 2 : r.mode === 'est' ? 3 : 4;
            cmp = rank(a) - rank(b);
          } else if (sortKey === 'delta') {
            cmp = (Number(a.deltaFrac) || 0) - (Number(b.deltaFrac) || 0);
          } else if (sortKey === 'used') {
            cmp = (Number(a.usedUsd) || 0) - (Number(b.usedUsd) || 0);
          } else if (sortKey === 'fullUsd') {
            cmp = (Number(a.fullUsd) || 0) - (Number(b.fullUsd) || 0);
          } else if (sortKey === 'fullTokens') {
            cmp = (Number(a.fullTokens) || 0) - (Number(b.fullTokens) || 0);
          } else if (sortKey === 'cache') {
            cmp = (Number(a.cacheHitRate) || 0) - (Number(b.cacheHitRate) || 0);
          }
          if (cmp === 0) {
            cmp = (Number(b.endTs || b.startTs) || 0) - (Number(a.endTs || a.startTs) || 0);
            return cmp;
          }
          return sortDir === 'asc' ? cmp : -cmp;
        })
      : [...filteredRecords].sort((a, b) => {
          const ca = isCurActiveRow(a);
          const cb = isCurActiveRow(b);
          if (ca !== cb) return ca ? -1 : 1;
          return (Number(b.endTs || b.startTs) || 0) - (Number(a.endTs || a.startTs) || 0);
        });
    const savedOrder = new Map();
    (Array.isArray(state.accounts) ? state.accounts : []).forEach((a, idx) => {
      const n = a.id;
      if (n && !savedOrder.has(n)) savedOrder.set(n, idx);
    });

    // Group summaries by Account -> Model Pool -> [5h, weekly]
    const accountGroups = new Map();
    for (let i = 0; i < summaries.length; i++) {
      const s = summaries[i];
      const norm = s.accountId;
      if (!norm) continue;
      let ag = accountGroups.get(norm);
      if (!ag) {
        ag = {
          accountId: norm,
          email: s.email || norm,
          planName: s.planName || '',
          isCurrent: Boolean(activeId && norm === activeId),
          pools: new Map(),
        };
        accountGroups.set(norm, ag);
      }
      if (!ag.planName && s.planName) ag.planName = s.planName;
      let pg = ag.pools.get(s.poolKey);
      if (!pg) {
        pg = {
          poolKey: s.poolKey,
          groupName: s.groupName || '',
          items: [],
          latestTs: 0,
        };
        ag.pools.set(s.poolKey, pg);
      }
      pg.items.push(s);
      if (Number(s.measuredAt) > pg.latestTs) pg.latestTs = Number(s.measuredAt);
    }

    const sortedAcctCards = [...accountGroups.values()].sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      const oa = savedOrder.has(a.accountId) ? savedOrder.get(a.accountId) : 9999;
      const ob = savedOrder.has(b.accountId) ? savedOrder.get(b.accountId) : 9999;
      if (oa !== ob) return oa - ob;
      return a.email.localeCompare(b.email);
    });

    const cardsPaneH = us.historyCardsHeight > 0 ? Math.round(us.historyCardsHeight) : 0;
    const cardsStyleAttr = cardsPaneH > 0 ? ` style="height:${cardsPaneH}px;max-height:${cardsPaneH}px"` : '';
    const summaryCardsHtml =
      sortedAcctCards.length > 0
        ? `<div class="aq-us-grid-cards"${cardsStyleAttr}>${sortedAcctCards
            .map((ag) => {
              const poolBlocks = [...ag.pools.values()]
                .map((pg) => {
                  const orderedWins = pg.items
                    .slice()
                    .sort((a, b) => (a.window === '5h' ? 0 : 1) - (b.window === '5h' ? 0 : 1));
                  const winBoxes = orderedWins
                    .map((s) => {
                      const winLbl = fullName(s.window);
                      const isActual = s.status === 'actual';
                      const isDrift = s.source === 'drift-est';
                      const badgeCls = isDrift
                        ? 'is-drift'
                        : isActual
                          ? 'is-actual'
                          : s.status === 'est'
                            ? 'is-est'
                            : 'is-tracking';
                      const badgeText = isDrift
                        ? '疑似调额'
                        : isActual
                          ? '实测'
                          : s.status === 'est'
                            ? '推算'
                            : '追踪中';
                      const mainMoney = s.status === 'none' ? '—' : moneyOf(s.fullCny, s.fullUsd);
                      const mainTok =
                        s.status === 'none'
                          ? `待消耗 ≥${s.window === 'weekly' ? '5%' : '10%'}`
                          : `参考 ${formatCompactTokensShort(s.fullTokens)}`;
                      const subBits = [];
                      if (s.currentUsed && s.currentUsed.tokens > 0) {
                        subBits.push(`已用 ${moneyOf(s.currentUsed.cny, s.currentUsed.usd)}`);
                      } else {
                        subBits.push('本周期暂无计入用量');
                      }
                      if (Number(s.cacheHitRate) > 0) {
                        subBits.push(`缓存 ${(s.cacheHitRate * 100).toFixed(0)}%`);
                      }
                      return `
                        <div class="aq-us-win-box">
                          <div class="aq-us-card-top">
                            <span>${winLbl}</span>
                            <span class="aq-us-badge ${badgeCls}">${badgeText}</span>
                          </div>
                          <div class="aq-us-cap-hero">
                            <span class="aq-us-cap-money">${escapeHtml(mainMoney)}</span>
                            <span class="aq-us-cap-tok">${escapeHtml(mainTok)}</span>
                          </div>
                          <div class="aq-us-kpi-sub">${escapeHtml(subBits.join(' · '))}</div>
                        </div>
                      `;
                    })
                    .join('');
                  const tsText = pg.latestTs > 0 ? `更新 ${formatShortDateTime(pg.latestTs)}` : '';
                  return `
                    <div class="aq-us-pool-blk">
                      <div class="aq-us-pool-hdr">
                        <span class="aq-us-pool-name">${escapeHtml(pg.poolKey)}</span>
                        ${tsText ? `<span class="aq-us-kpi-sub">${escapeHtml(tsText)}</span>` : ''}
                      </div>
                      <div class="aq-us-win-grid${orderedWins.length === 1 ? ' is-one' : ''}">${winBoxes}</div>
                    </div>
                  `;
                })
                .join('');
              const isPicked = Boolean(us.historyAccount && us.historyAccount === ag.accountId);
              const pickHint = isPicked ? '点击恢复查看全部账号' : '点击仅查看该账号记录';
              return `
                <div class="aq-us-acct-card${ag.isCurrent ? ' is-current' : ''}${isPicked ? ' is-picked' : ''}">
                  <div class="aq-us-acct-hdr" data-aq-us-pick-email="${escapeHtml(ag.accountId)}" title="${pickHint}">
                    <span class="aq-us-acct-id">
                      <span class="aq-us-acct-dot" aria-hidden="true"></span>
                      <span class="aq-us-acct-email" title="${escapeHtml(ag.email)}">${escapeHtml(ag.email)}</span>
                    </span>
                    <span class="aq-us-acct-tags">
                      ${ag.planName ? `<span class="aq-qp-badge">${escapeHtml(ag.planName)}</span>` : ''}
                      ${isPicked ? '<span class="aq-us-picked-tag">已筛选</span>' : ''}
                      ${ag.isCurrent ? '<span class="aq-us-cur-tag">当前</span>' : ''}
                    </span>
                  </div>
                  <div class="aq-us-acct-body">${poolBlocks}</div>
                </div>
              `;
            })
            .join('')}</div>`
        : '';

    const hasDeletable = records.some((r) => !r.isActive);
    const renderSortTh = (key, label, isNum = false) => {
      const isSorted = sortKey === key;
      const cls = `is-sortable${isNum ? ' is-num' : ''}${isSorted ? ' is-sorted' : ''}`;
      const ind = isSorted ? `<span class="aq-us-sort-ind" aria-hidden="true">${sortDir === 'asc' ? '▲' : '▼'}</span>` : '';
      const ariaSort = isSorted ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none';
      return `<th class="${cls}" data-aq-us-sort="${key}" aria-sort="${ariaSort}" title="点击按${label}排序">${label}${ind}</th>`;
    };
    const tableBodyHtml =
      records.length > 0
        ? `
          <div class="aq-us-table-wrap is-history-wrap" data-aq-us-history-wrap="1">
            <table class="aq-us-table">
              <thead>
                <tr>
                  ${renderSortTh('time', '周期时间')}
                  ${renderSortTh('account', '账号 / 套餐')}
                  ${renderSortTh('pool', '池 / 窗口')}
                  ${renderSortTh('mode', '类型')}
                  ${renderSortTh('delta', '消耗区间')}
                  ${renderSortTh('used', '计入用量', true)}
                  ${renderSortTh('fullUsd', '满额金额', true)}
                  ${renderSortTh('fullTokens', '参考 Token', true)}
                  ${renderSortTh('cache', '缓存', true)}
                  ${hasDeletable ? '<th style="width:24px;padding:4px 6px 4px 2px"></th>' : ''}
                </tr>
              </thead>
              <tbody>
                ${records
                  .map((r) => {
                    const isActual = r.mode === 'actual';
                    const isTrack = r.mode === 'tracking';
                    const isCurActive = isCurActiveRow(r);
                    const badgeCls = isActual
                      ? 'is-actual'
                      : r.isActive
                        ? isCurActive && !isTrack
                          ? 'is-est'
                          : 'is-tracking'
                        : isTrack
                          ? 'is-tracking'
                          : 'is-est';
                    const badgeText = isActual
                      ? '实测'
                      : r.isActive
                        ? isCurActive
                          ? isTrack
                            ? '进行中'
                            : '进行中·推算'
                          : isTrack
                            ? '未重置'
                            : '未重置·推算'
                        : '推算';
                    // 首尾读数可能包含断档和点数混用，单独标明公式实际采用的降幅。
                    const spanStr = `${Math.round(r.startFrac * 100)}% → ${Math.round(r.endFrac * 100)}%`;
                    const counted = Math.round(r.deltaFrac * 100);
                    const coverage = counted === Math.round((r.startFrac - r.endFrac) * 100) ? '' : `<br><small>计入 ${counted}%</small>`;
                    const usedStr = `${moneyOf(r.usedCny, r.usedUsd)} · ${formatCompactTokensShort(r.usedTokens)}`;
                    const fullMoneyStr = r.fullUsd > 0 ? moneyOf(r.fullCny, r.fullUsd) : '—';
                    const fullTokStr = r.fullTokens > 0 ? formatCompactTokensShort(r.fullTokens) : '—';
                    const cacheStr = Number(r.cacheHitRate) > 0 ? `${(r.cacheHitRate * 100).toFixed(0)}%` : '—';
                    const delTdHtml = hasDeletable
                      ? `<td style="width:24px;padding:4px 6px 4px 2px;text-align:center">${
                          r.isActive
                            ? ''
                            : `<button type="button" class="aq-us-del-btn" data-aq-us-del-id="${escapeHtml(r.id)}" data-aq-us-del-email="${escapeHtml(r.accountId)}" title="删除此条记录" aria-label="删除">×</button>`
                        }</td>`
                      : '';
                    return `
                      <tr>
                        <td>${escapeHtml(formatShortDateTime(r.endTs || r.startTs))}</td>
                        <td class="aq-us-tbl-email" title="${escapeHtml(r.email)}">${escapeHtml(r.email.length > 22 ? `${r.email.slice(0, 21)}…` : r.email)}${r.planName ? ` <span class="aq-qp-badge">${escapeHtml(r.planName)}</span>` : ''}</td>
                        <td>${escapeHtml(r.poolKey)} · ${winName(r.window)}</td>
                        <td><span class="aq-us-badge ${badgeCls}">${badgeText}</span></td>
                        <td>${escapeHtml(spanStr)}${coverage}</td>
                        <td class="is-num">${escapeHtml(usedStr)}</td>
                        <td class="is-num" style="font-weight:600">${escapeHtml(fullMoneyStr)}</td>
                        <td class="is-num" style="opacity:0.75">${escapeHtml(fullTokStr)}</td>
                        <td class="is-num">${cacheStr}</td>
                        ${delTdHtml}
                      </tr>
                    `;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>
        `
        : (us.historyOnlyActual || us.historyAccount || us.historyWindow !== 'all') && rawRecords.length > 0
          ? `<div class="aq-us-empty">当前筛选条件下暂无${us.historyOnlyActual ? ' 100%→0% 实测' : ''}周期记录，可调整筛选条件查看。</div>`
          : `<div class="aq-us-empty">
            暂无账户额度周期记录。<br/>
            计入的套餐消耗达到 <strong>5h 10% / 周 5%</strong> 后推算满额。完整记录 <strong>100% 至 0%</strong> 的套餐用量才标为实测，混用点数的区间不计入。
          </div>`;

    return `
      ${toolbarHtml}
      ${summaryCardsHtml}
      <div class="aq-us-sec is-history-sec" data-aq-us-history-sec="1">
        ${sortedAcctCards.length > 0 ? '<div class="aq-us-tbl-top-resizer" data-aq-us-tbl-top-resizer="1" title="拖动调整上方账号卡片与历史列表高度比例，双击恢复默认"></div>' : ''}
        <div class="aq-us-sec-hdr">
          <span>周期历史记录</span>
          <span class="aq-us-sec-sub">共 ${records.length} 条</span>
        </div>
        ${tableBodyHtml}
      </div>
    `;
  }

  function renderUsageStatsTimeRangeTabHtml(us) {
    const data = us.usageData;
    const cur = us.currency;
    const isTokMetric = us.metric === 'tokens';
    const moneyOf = (row, key = cur) => {
      if (!row.priced) return '未定价';
      const high = formatCompactMoney(row[key], key);
      const low = row.minimum && formatCompactMoney(row.minimum[key], key);
      return low && low !== high ? low + ' – ' + high : high;
    };

    const presets = [
      ['5h', '近 5h'],
      ['today', '今日'],
      ['7d', '近 7 天'],
      ['30d', '近 30 天'],
      ['all', '全部'],
      ['custom', '自定义'],
    ]
      .map(
        ([val, lbl]) =>
          `<button type="button" class="aq-us-pill${us.usagePreset === val ? ' is-active' : ''}" data-aq-us-preset="${val}">${lbl}</button>`
      )
      .join('');

    const customInputs =
      us.usagePreset === 'custom'
        ? `<input type="date" class="aq-us-date" data-aq-us-date-start="1" value="${escapeHtml(us.customStartDate)}" /><span>至</span><input type="date" class="aq-us-date" data-aq-us-date-end="1" value="${escapeHtml(us.customEndDate)}" />`
        : '';

    const metricPills = `
      <div class="aq-us-pills">
        <button type="button" class="aq-us-pill${!isTokMetric ? ' is-active' : ''}" data-aq-us-metric="cost">按金额</button>
        <button type="button" class="aq-us-pill${isTokMetric ? ' is-active' : ''}" data-aq-us-metric="tokens">按 Token</button>
      </div>
    `;

    const toolbarHtml = `
      <div class="aq-us-toolbar">
        <div class="aq-us-filter-group">
          <div class="aq-us-pills">${presets}</div>
          ${customInputs}
        </div>
        ${metricPills}
      </div>
    `;

    if (us.usageLoading && !data) {
      return `${toolbarHtml}<div class="aq-us-empty">正在汇总本机历史对话数据（首次扫描约需 2~3 秒，后续毫秒级缓存）…</div>`;
    }
    if (us.usageError) {
      return `${toolbarHtml}<div class="aq-us-empty">${escapeHtml(us.usageError)}</div>`;
    }
    if (!data || !data.summary) {
      return `${toolbarHtml}<div class="aq-us-empty">暂无统计数据</div>`;
    }

    const s = data.summary;
    const rateNote = data.exchangeRate?.rate ? `汇率 ${Number(data.exchangeRate.rate).toFixed(2)}` : '';
    const kpiHtml = `
      <div class="aq-us-grid-4">
        <div class="aq-us-card">
          <div class="aq-us-card-top"><span>总消耗金额</span><span>${escapeHtml(rateNote)}</span></div>
          <div class="aq-us-kpi-val">${escapeHtml(moneyOf(s))}</div>
          <div class="aq-us-kpi-sub">折合 ${escapeHtml(moneyOf(s, cur === 'usd' ? 'cny' : 'usd'))} · 跨全部账号</div>
        </div>
        <div class="aq-us-card">
          <div class="aq-us-card-top"><span>总 Token 消耗</span></div>
          <div class="aq-us-kpi-val">${escapeHtml(formatCompactTokensShort(s.totalTokens))}</div>
          <div class="aq-us-kpi-sub">输入 ${escapeHtml(formatCompactTokensShort(s.inputTokens))} · 输出 ${escapeHtml(formatCompactTokensShort(s.outputTokens))}</div>
        </div>
        <div class="aq-us-card">
          <div class="aq-us-card-top"><span>平均缓存命中率</span></div>
          <div class="aq-us-kpi-val">${(Number(s.cacheHitRate || 0) * 100).toFixed(1)}%</div>
          <div class="aq-us-kpi-sub">缓存读 ${escapeHtml(formatCompactTokensShort(s.cachedInputTokens))} · 新输入 ${escapeHtml(formatCompactTokensShort(s.uncachedInputTokens))}</div>
        </div>
        <div class="aq-us-card">
          <div class="aq-us-card-top"><span>活跃对话 / 轮次</span></div>
          <div class="aq-us-kpi-val">${s.conversations} / ${s.turns}</div>
          <div class="aq-us-kpi-sub">模型调用 ${s.calls} 次 · 共扫描 ${data.totalDbFiles || 0} 个会话库</div>
        </div>
      </div>
    `;

    const series = Array.isArray(data.series) ? data.series : [];
    const maxVal = series.reduce((m, b) => {
      const v = isTokMetric ? Number(b.totalTokens) || 0 : cur === 'usd' ? Number(b.usd) || 0 : Number(b.cny) || 0;
      return v > m ? v : m;
    }, 0);
    const labelStep = series.length > 18 ? Math.ceil(series.length / 8) : series.length > 10 ? 2 : 1;

    const chartHtml = `
      <div class="aq-us-sec">
        <div class="aq-us-sec-hdr">
          <span>时段消耗趋势（${isTokMetric ? 'Token' : cur === 'usd' ? '美元' : '人民币'}）</span>
          <span class="aq-us-sec-sub">峰值 ${escapeHtml(isTokMetric ? formatCompactTokensShort(maxVal) : formatCompactMoney(maxVal, cur))}</span>
        </div>
        <div class="aq-us-chart">
          ${
            series.length > 0
              ? `
                <div class="aq-us-bars">
                  ${series
                    .map((b) => {
                      const v = isTokMetric
                        ? Number(b.totalTokens) || 0
                        : cur === 'usd'
                          ? Number(b.usd) || 0
                          : Number(b.cny) || 0;
                      const hPct = maxVal > 0 && v > 0 ? Math.max(4, Math.round((v / maxVal) * 100)) : 2;
                      const tip = `${b.label} · 金额 ${moneyOf(b)} · Token ${formatCompactTokensShort(b.totalTokens)} · ${b.calls} 次调用`;
                      return `<div class="aq-us-bar-col" title="${escapeHtml(tip)}"><div class="aq-us-bar-fill${v <= 0 ? ' is-zero' : ''}" style="height:${hPct}%"></div></div>`;
                    })
                    .join('')}
                </div>
                <div class="aq-us-axis">
                  ${series
                    .map((b, idx) => {
                      const show = idx === 0 || idx === series.length - 1 || idx % labelStep === 0;
                      return `<span class="aq-us-axis-lbl">${show ? escapeHtml(b.label) : ''}</span>`;
                    })
                    .join('')}
                </div>
              `
              : '<div class="aq-us-empty">该时间段暂无消耗记录</div>'
          }
        </div>
      </div>
    `;

    const models = Array.isArray(data.byModel) ? data.byModel : [];
    const modelTableHtml = `
      <div class="aq-us-sec">
        <div class="aq-us-sec-hdr">
          <span>按模型消耗分布</span>
          <span class="aq-us-sec-sub">${models.length} 个模型</span>
        </div>
        ${
          models.length > 0
            ? `
              <div class="aq-us-table-wrap">
                <table class="aq-us-table">
                  <thead>
                    <tr>
                      <th>模型</th>
                      <th>占比</th>
                      <th class="is-num">金额</th>
                      <th class="is-num">总 Token</th>
                      <th class="is-num">缓存命中</th>
                      <th class="is-num">调用</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${models
                      .map((m) => {
                        const share = Math.round(((isTokMetric ? m.shareTokens : m.shareUsd) || 0) * 100);
                        return `
                          <tr>
                            <td style="font-weight:550">${escapeHtml(m.label || m.model)}</td>
                            <td>
                              <span class="aq-us-share">
                                <span class="aq-us-share-track"><span class="aq-us-share-bar" style="width:${Math.max(2, share)}%"></span></span>
                                <span style="width:28px;text-align:right">${share}%</span>
                              </span>
                            </td>
                            <td class="is-num" style="font-weight:600">${m.priced === false ? '未定价' : escapeHtml(moneyOf(m))}</td>
                            <td class="is-num">${escapeHtml(formatCompactTokensShort(m.totalTokens))}</td>
                            <td class="is-num">${(Number(m.cacheHitRate || 0) * 100).toFixed(0)}%</td>
                            <td class="is-num">${m.calls}</td>
                          </tr>
                        `;
                      })
                      .join('')}
                  </tbody>
                </table>
              </div>
            `
            : '<div class="aq-us-empty">该时间段暂无模型调用记录</div>'
        }
      </div>
    `;

    return `${toolbarHtml}${kpiHtml}${chartHtml}${modelTableHtml}`;
  }

  function syncUsageStatsCardsLayout(overlay) {
    const grid = overlay?.querySelector?.('.aq-us-grid-cards');
    const body = overlay?.querySelector?.('.aq-us-body');
    if (!grid || !body) return;
    const cards = [...grid.querySelectorAll('.aq-us-acct-card')];
    if (cards.length === 0) return;
    const toolbarH = Math.round(overlay.querySelector('.aq-us-toolbar')?.getBoundingClientRect().height || 0);
    const bodyCS = getComputedStyle(body);
    const padY = (parseFloat(bodyCS.paddingTop) || 0) + (parseFloat(bodyCS.paddingBottom) || 0);
    const padX = (parseFloat(bodyCS.paddingLeft) || 0) + (parseFloat(bodyCS.paddingRight) || 0);
    const availW = Math.max(320, Math.round(body.clientWidth - padX));
    const bodyInnerH = Math.max(200, Math.round(body.clientHeight - padY));
    const maxManualCardsH = Math.max(168, bodyInnerH - toolbarH - 24 - 156);
    const maxAutoCardsH = Math.max(168, bodyInnerH - toolbarH - 24 - 255);
    const manualH = state.usageStats.historyCardsHeight;
    const availH = manualH > 0 ? Math.max(168, Math.min(maxManualCardsH, Math.round(manualH))) : maxAutoCardsH;
    const cardW = Math.min(418, availW);
    const gap = 10;
    const rowH = cards.reduce((m, c) => Math.max(m, Math.round(c.getBoundingClientRect().height || 0)), 164);
    const rowsFit = availH >= 3 * rowH + 2 * gap + 4 ? 3 : availH >= 2 * rowH + gap + 4 ? 2 : 1;
    const colsFit = Math.max(1, Math.floor((availW + gap) / (cardW + gap)));
    const cols = Math.max(colsFit, Math.ceil(cards.length / rowsFit));
    grid.style.gridTemplateColumns = `repeat(${cols}, ${cardW}px)`;
    if (manualH > 0) {
      grid.style.height = `${availH}px`;
      grid.style.maxHeight = `${availH}px`;
    } else {
      grid.style.height = '';
      grid.style.maxHeight = `${maxAutoCardsH}px`;
    }
  }

  function renderUsageStatsModal() {
    const overlay = widget.shadow.getElementById('aq-usage-stats-modal');
    if (!overlay || !state.usageStats.open) return;
    const prevBodyScroll = overlay.querySelector('.aq-us-body')?.scrollTop || 0;
    const prevCardsScrollX = overlay.querySelector('.aq-us-grid-cards')?.scrollLeft || 0;
    const prevCardsScrollY = overlay.querySelector('.aq-us-grid-cards')?.scrollTop || 0;
    const prevTableScroll = overlay.querySelector('[data-aq-us-history-wrap]')?.scrollTop || 0;
    const us = state.usageStats;
    const bodyHtml =
      us.tab === 'history' ? renderUsageStatsHistoryTabHtml(us) : renderUsageStatsTimeRangeTabHtml(us);
    const loading = us.tab === 'history' ? us.historyLoading : us.usageLoading;
    const dlgStyles = [];
    if (us.dialogWidth > 0) dlgStyles.push(`width:${Math.round(us.dialogWidth)}px`);
    if (us.dialogHeight > 0) {
      dlgStyles.push(`height:${Math.round(us.dialogHeight)}px`);
      dlgStyles.push(`max-height:${Math.max(320, window.innerHeight - 24)}px`);
    }
    if (us.dialogOffsetX || us.dialogOffsetY) {
      dlgStyles.push(`transform:translate3d(${Math.round(us.dialogOffsetX || 0)}px, ${Math.round(us.dialogOffsetY || 0)}px, 0)`);
    }
    const dlgStyleAttr = dlgStyles.length > 0 ? ` style="${dlgStyles.join(';')}"` : '';

    overlay.innerHTML = `
      <div class="aq-us-dialog"${dlgStyleAttr}>
        <div class="aq-us-hdr" title="按住可拖动弹窗位置，双击归位">
          <div class="aq-us-hdr-left">
            <span class="aq-us-title">额度与消耗统计</span>
            <div class="aq-us-tabs">
              ${official() ? `<button type="button" class="aq-us-tab${us.tab === 'history' ? ' is-active' : ''}" data-aq-us-tab="history">账户历史额度</button>` : ''}
              <button type="button" class="aq-us-tab${us.tab === 'usage' ? ' is-active' : ''}" data-aq-us-tab="usage">按时段总消耗</button>
            </div>
          </div>
          <div class="aq-us-hdr-right">
            <button type="button" class="aq-us-icon-btn" data-aq-us-currency="1" title="切换显示币种">${us.currency === 'usd' ? '$ 美元' : '¥ 人民币'}</button>
            <button type="button" class="aq-us-icon-btn" data-aq-us-refresh="1" title="刷新数据" ${loading ? 'disabled' : ''}>${loading ? '刷新中…' : '刷新'}</button>
            <button type="button" class="aq-us-icon-btn aq-us-close" data-aq-us-close="1" title="关闭" aria-label="关闭">×</button>
          </div>
        </div>
        <div class="aq-us-body">${us[us.tab + 'Warning'] ? `<span class="aq-us-sec-sub" role="status">${escapeHtml(us[us.tab + 'Warning'])}</span>` : ''}${bodyHtml}</div>
        <div class="aq-us-dlg-resizer is-n" data-aq-us-dlg-resize="n"></div>
        <div class="aq-us-dlg-resizer is-s" data-aq-us-dlg-resize="s"></div>
        <div class="aq-us-dlg-resizer is-w" data-aq-us-dlg-resize="w"></div>
        <div class="aq-us-dlg-resizer is-e" data-aq-us-dlg-resize="e"></div>
        <div class="aq-us-dlg-resizer is-nw" data-aq-us-dlg-resize="nw"></div>
        <div class="aq-us-dlg-resizer is-ne" data-aq-us-dlg-resize="ne"></div>
        <div class="aq-us-dlg-resizer is-sw" data-aq-us-dlg-resize="sw"></div>
        <div class="aq-us-dlg-resizer is-se" data-aq-us-dlg-resize="se"></div>
      </div>
    `;
    syncUsageStatsCardsLayout(overlay);
    const nextBody = overlay.querySelector('.aq-us-body');
    if (nextBody && prevBodyScroll > 0) nextBody.scrollTop = prevBodyScroll;
    const nextCards = overlay.querySelector('.aq-us-grid-cards');
    if (nextCards) {
      if (prevCardsScrollX > 0) nextCards.scrollLeft = prevCardsScrollX;
      if (prevCardsScrollY > 0) nextCards.scrollTop = prevCardsScrollY;
    }
    const nextWrap = overlay.querySelector('[data-aq-us-history-wrap]');
    if (nextWrap && prevTableScroll > 0) nextWrap.scrollTop = prevTableScroll;
  }

  return { renderCapacity, bind, receive, hideQuotaCapTooltip, close: closeUsageStatsModal };
}
