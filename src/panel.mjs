import { DatabaseSync } from "node:sqlite";
import { join, dirname } from "node:path";
import { isSea } from "node:sea";
import * as widget from "./widget.mjs";
import { loadDevWidget } from "./dev-runtime.mjs";
import { hasUsableCredentials } from "./account-manager/accounts.mjs";
import { Accounts } from "./accounts/schedule.mjs";
import { ExtraModelManager } from "./extra-model-manager.mjs";
import { Usage } from "./usage/client.mjs";
import { Instances } from "./instances/manager.mjs";
import { cleanRemovedPlatform, pendingPlatformCleanups } from "./instances/cache.mjs";
import { Pages } from "./panel/pages.mjs";
import { Updater } from "./updater/index.mjs";
import { dataRoot, readJson, writeJson } from "./platform.mjs";
import { legacyRunning, showLaunchError } from "./instances/desktop.mjs";
import { hash } from "./instances/local.mjs";

export class Panel {
  widget = widget;
  instanceStates = new Map();
  paused = false;
  operations = 0;
  models = new ExtraModelManager({ dataDir: dataRoot });
  instances = new Instances(this.models);
  pages = new Pages(this);
  usage = new Usage(() => this.changed());
  accounts = new Accounts(() => this.changed());
  updater = new Updater(this);
  balanceFile = join(dataRoot, "balance.json");

  // 平台名单以已保存的配置为准，慢于删除操作的窗口扫描只能补充运行状态。
  get choices() {
    return this.instances.platforms.map(({ id, name, enabled }) => {
      const status = this.instanceStates.get(id);
      return { id, name, enabled, running: status?.running ?? false, state: status?.state ?? "未启动" };
    });
  }

  message(id) {
    if (this.legacy) return "旧版仍在运行，已暂停官方窗口和账号接入";
    if (this.notice) return this.notice;
    const usage = this.usage.sources.get(id)?.view;
    const warning = usage?.error ? usage.error +
      (usage.updatedAt && usage.status === "error" ? " · 快照 " + new Date(usage.updatedAt).toLocaleString("zh-CN") : "") : "";
    if (id !== "official") return warning;
    if (this.accounts.error) return this.accounts.error;
    if (warning) return warning;
    // 首次导入记录会跨启动保留，非活动和重复账号属于正常跳过项。
    const counts = this.accounts.summary;
    const issues = [];
    if (counts?.incomplete) issues.push(counts.incomplete + " 个账号凭据不全");
    if (counts?.damaged) issues.push(counts.damaged + " 个账号无法读取");
    return issues.length ? "导入旧版账号时有 " + issues.join("，") + "，原数据已保留" : "";
  }

  changed() {
    if (!this.paused && this.modelView) {
      this.usage.syncQuota(this.accounts);
      this.pages.update();
    }
  }

  async start(explicit, expectedPages) {
    this.actions = new DatabaseSync(join(dataRoot, "actions.sqlite"));
    this.actions.exec("CREATE TABLE IF NOT EXISTS actions(id TEXT PRIMARY KEY, result TEXT, created INTEGER);");
    await this.models.initialize();
    this.pendingCleanups = new Set();
    if (!this.models.readOnly) {
      try { this.pendingCleanups = await pendingPlatformCleanups(this.models.settings.platforms); }
      catch { this.notice = "无法读取平台清理记录，请检查目录权限"; }
    }
    const cache = await readJson(this.balanceFile).catch(() => null);
    const deep = this.models.settings.platforms.find(item => item.preset === "deepseek");
    if (deep?.apiKey && cache?.key === hash(deep.apiKey)) {
      this.models.deepSeekBalance = cache.balance;
      this.models.deepSeekBalanceUpdatedAt = cache.updatedAt;
    }
    this.modelView = this.models.getViewModel();
    this.models.onChange(view => { this.modelView = view; this.changed(); });
    await this.updater.load();
    await this.discover();
    // 开发版接管失败时由旧进程恢复，不让缺少原窗口的新面板启动账号调度。
    if (expectedPages.some(key => !this.pages.connections.has(key))) {
      throw new Error("新面板未能接入原有窗口");
    }
    if (explicit) void this.openFromLauncher();
    else this.followStartup("official");
    void this.accounts.connect();
    void this.balance();
    this.started = true;
    this.updater.start();
    this.health = setInterval(() => void this.discover(), 15000);
    this.balanceTimer = setInterval(() => void this.balance(), 300000);
  }

  // 首次启动与再次点击共用入口。等待用户确认不占用启动器的交接或控制连接。
  async openFromLauncher() {
    if (this.instances.opening.has("official") || this.restarting === "official") return;
    try {
      await this.instances.open("official", { fromLauncher: true });
      this.followStartup("official");
    } catch {
      const message = "未能打开官方窗口。请检查 Codex 是否已安装、窗口是否已变化，然后重新打开 Codex Hub。";
      console.error(message);
      if (isSea()) await showLaunchError(message);
    }
  }

  followStartup(id) {
    this.startupTimers ??= new Map();
    clearTimeout(this.startupTimers.get(id));
    const retry = delays => {
      if (!delays.length || this.closed) return;
      this.startupTimers.set(id, setTimeout(async () => {
        await this.discover();
        if (![...this.pages.connections.values()].some(p => p.entry.id === id)) retry(delays);
      }, delays.shift()));
    };
    retry([350, 800, 1700, 3200]);
  }

  discover() {
    if (this.paused) return;
    if (this.discovery) return this.discovery;
    this.discovery = this.scan().catch(() => {
      this.notice = "部分窗口暂不可用，未重新启动桌面";
      this.changed();
    }).finally(() => { this.discovery = null; });
    return this.discovery;
  }

  async scan() {
    const legacy = await legacyRunning();
    if (legacy !== this.legacy) {
      this.legacy = legacy;
      if (legacy) this.notice = "旧版仍在运行，已暂停官方窗口和账号接入";
      else if (this.notice?.startsWith("旧版仍")) this.notice = null;
    }
    const scanned = await this.instances.list();
    const configured = new Set(this.instances.platforms.map(item => item.id));
    const list = scanned.filter(item => configured.has(item.id));
    if (legacy) {
      const official = list.find(item => item.id === "official");
      official.entry = null;
      official.state = "请先退出旧版";
    }
    this.accounts.wakeup.checkClock();
    if (!this.lastCleanup || Date.now() - this.lastCleanup > 86400000) {
      const boots = new Set(list.map(item => item.entry?.boot));
      if (!list.some(item => item.state === "启动中或归属待确认")) {
        const old = this.actions.prepare("SELECT id FROM actions WHERE created < ?").all(Date.now() - 30 * 86400000);
        const discard = this.actions.prepare("DELETE FROM actions WHERE id=?");
        for (const { id } of old) if (!boots.has(id.split("/")[0])) discard.run(id);
        this.lastCleanup = Date.now();
      }
    }
    if (this.paused) return;
    this.instanceStates = new Map(list.map(({ id, entry, state }) => [id, {
      running: !!entry,
      state: id === "official" && entry && state === "官方原生" ? this.accounts.origin ?? "配置未核实" : state,
    }]));
    for (const page of this.pages.connections.values()) {
      if (!list.some(item => item.entry?.attached && item.entry.boot === page.entry.boot)) this.pages.closePage(page);
    }
    for (const id of this.usage.sources.keys()) {
      if (!list.some(item => item.id === id && item.entry)) await this.usage.detach(id);
    }
    await Promise.allSettled(list.filter(item => item.entry?.attached).map(item =>
      this.pages.attach(item.entry, this.models.settings.platforms.find(p => p.id === item.id)?.preset)));
    await this.pages.health();
    // 旧版兼容进程退出后由面板续办删除。没有待办时不检查任何实例目录。
    if (this.started && !this.paused) {
      for (const key of this.pendingCleanups) {
        try {
          if (!await cleanRemovedPlatform(key)) continue;
        } catch {
          this.notice = "已删除平台的缓存未清理完，剩余文件已保留，下次启动面板时再试";
        }
        this.pendingCleanups.delete(key);
      }
    }
    this.changed();
    this.updater.resumePending();
  }

  async balance(force = false) {
    if (this.paused || this.balanceTask) return this.balanceTask;
    const p = this.models.settings.platforms.find(item => item.preset === "deepseek");
    if (!p?.apiKey || (!force && (!p.enabled || Date.now() - this.models.deepSeekBalanceUpdatedAt < 300000))) return;
    this.balanceTask = this.instances.pendingDisable(p.id).then(blocked => {
      if (blocked || this.paused || this.closed || !this.models.settings.platforms.includes(p)) return null;
      return this.models.refreshDeepSeekBalance();
    }).then(result => {
      if (!result) return;
      const view = result.deepSeekBalance;
      if (view.updatedAt && !view.error) return writeJson(this.balanceFile, { key: hash(p.apiKey), balance: view.balance, updatedAt: view.updatedAt });
    }).catch(() => {}).finally(() => { this.balanceTask = null; });
    return this.balanceTask;
  }

  async handle(page, action, key) {
    if (this.paused) return;
    this.operations++;
    this.notice = null;
    const once = !["panel-open", "app-update-check", "extra-deepseek-refresh-balance", "instance-open"].includes(action.type);
    let claimed = false;
    try {
      if (once) {
        const claim = this.actions.prepare("INSERT OR IGNORE INTO actions VALUES (?,NULL,?)").run(key, Date.now());
        if (!claim.changes) {
          const prior = this.actions.prepare("SELECT result FROM actions WHERE id=?").get(key);
          if (!prior?.result || prior.result === "failed") this.notice = "上次操作未确认，未自动重发";
          return;
        }
        claimed = true;
      }
      const result = this.dispatch(page, action);
      this.changed();
      await result;
      if (claimed) this.actions.prepare("UPDATE actions SET result='done' WHERE id=?").run(key);
    } catch (error) {
      if (claimed) this.actions.prepare("UPDATE actions SET result='failed' WHERE id=?").run(key);
      const message = String(error.message || "操作失败").slice(0, 200);
      if (action.type.startsWith("extra-")) this.models.setError(message);
      else this.notice = message;
    } finally { this.operations--; this.changed(); }
  }

  async dispatch(page, a) {
    const entry = page.entry;
    const id = entry.id;
    if (["extra-model-detect", "extra-platform-models-refresh"].includes(a.type) &&
        a.platform?.id && await this.instances.pendingDisable(a.platform.id)) {
      throw new Error("停用尚待确认，暂不发送请求");
    }
    switch (a.type) {
      case "panel-open":
        void this.balance();
        if (id === "official" && !this.legacy && !this.restarting) void this.accounts.refresh(true);
        return;
      case "instance-open":
        if (!this.choices.some(item => item.id === a.platformId)) throw new Error("平台不存在");
        await this.instances.open(a.platformId);
        this.followStartup(a.platformId);
        return;
      case "app-update-check": return this.updater.check(true);
      case "app-update-install": return this.updater.request(a.version);
      case "extra-platform-models-refresh": return this.models.refreshPresetModels(a.platform, a.id);
      case "extra-model-detect": this.models.beginModelDetection(a.platform, a.modelId, { requestId: a.requestId }); return;
      case "extra-deepseek-refresh-balance": return this.balance(true);
      case "extra-platform-save":
      case "extra-platform-remove":
        if (a.type === "extra-platform-save") await this.models.savePlatform(a.platform, { requestId: a.requestId });
        else {
          await this.models.removePlatform(a.platformId, a.revision);
          this.pendingCleanups.add(hash(a.platformId.trim()));
        }
        void this.balance();
        void this.discover();
        return;
      case "safe-restart": return this.restart(page);
    }
    if (id !== "official") throw new Error("请在官方窗口管理登录账号");
    if (!this.accounts.ready) {
      throw new Error("账号管理暂不可用，请稍后重新打开浮窗");
    }
    if (this.restarting || await legacyRunning()) throw new Error("请等待账号交接或先退出旧版");
    const manager = this.accounts.manager;
    switch (a.type) {
      case "wakeup-save": return this.accounts.wakeup.save(a.accountId, a);
      case "wakeup-now": return this.accounts.wakeup.trigger(a.accountId);
      case "oauth-add": manager.beginOAuthLogin(); return;
      case "oauth-cancel": return manager.cancelOAuthLogin();
      case "token-add": return manager.importTokenInput(a.token);
      case "api-key-add": return manager.addApiKey(a.apiKey, a.name);
      case "account-transfer": return manager.exportAccounts(a, "file");
      case "account-transfer-copy": return manager.exportAccounts(a, "clipboard");
      case "restore-transferred": return manager.restoreTransferredAccount(a.accountId);
      case "remove-account": return manager.removeAccount(a.accountId);
      case "switch-account": {
        const target = manager.store.get(a.accountId);
        if (!hasUsableCredentials(target) || manager.backend !== "file") {
          throw new Error("目标账号或存储后端不可切换，请在官方窗口处理");
        }
        if (a.accountId === manager.store.index.currentAccountId) return;
        return this.restart(page, a.accountId);
      }
      default: throw new Error("不支持此操作");
    }
  }

  async restart(page, targetAccount) {
    if (this.restarting || this.operations !== 1 || this.accounts.wakeup.jobs.size || this.accounts.manager.oauthPromise || this.accounts.wakeup.checkPromise) {
      throw new Error("仍有操作未完成，请稍后重试");
    }
    this.restarting = page.entry.id;
    const accounts = this.accounts;
    accounts.paused = accounts.wakeup.paused = true;
    accounts.wakeup.schedule();
    try {
      await accounts.task;
      if (accounts.ready) await accounts.manager.syncCurrentAccountFromOfficialCredentials();
      const task = await page.cdp.evaluate("location.href");
      if (!task?.startsWith("app://-/index.html")) throw new Error("当前页面无法核实");
      const reopen = beforeOpen => this.instances.restart(page.entry.id, page.entry.boot, page.thread, beforeOpen);
      if (targetAccount) await accounts.manager.switchAccount(targetAccount, reopen);
      else await reopen();
    } finally {
      this.restarting = null;
      accounts.paused = accounts.wakeup.paused = false;
      accounts.wakeup.schedule();
      this.followStartup(page.entry.id);
    }
  }

  get busy() {
    return !!(this.operations || this.accounts.busy || this.instances.opening.size || this.balanceTask ||
      this.models.probes?.size || this.discovery || this.restarting ||
      [...this.pages.connections.values()].some(page => page.draining));
  }

  async freeze() {
    if (this.closed || this.paused || this.legacy || !this.started || this.busy) return false;
    this.paused = this.accounts.paused = this.accounts.wakeup.paused = true;
    this.accounts.wakeup.schedule();
    const frozen = await this.pages.freeze(true).catch(() => false);
    if (!frozen || this.operations || this.accounts.busy || this.closed) {
      await this.resume();
      return false;
    }
    return true;
  }

  async resume() {
    if (this.closed) return;
    await this.pages.freeze(false).catch(() => {});
    this.paused = this.accounts.paused = this.accounts.wakeup.paused = false;
    this.accounts.wakeup.schedule();
    this.changed();
  }

  async reload() {
    if (isSea() || !await this.freeze()) return false;
    try {
      const next = await loadDevWidget(dirname(dirname(process.argv[1])));
      for (const page of this.pages.connections.values()) {
        await page.cdp.evaluate("window.__codexHubWidget?.destroy();window.__codexQuotaWidget?.destroy()");
        page.session.reset();
      }
      this.widget = next;
      return true;
    } finally { await this.resume(); }
  }

  async close(replace) {
    this.paused = true;
    this.closed = true;
    for (const timer of this.startupTimers?.values() ?? []) clearTimeout(timer);
    clearInterval(this.balanceTimer);
    clearInterval(this.health);
    this.updater.close();
    this.accounts.close();
    this.models.close();
    await this.discovery;
    await this.pages.close(replace);
    await this.usage.close();
    await this.accounts.manager.store.writeQueue;
    this.actions.close();
  }
}
