import { hasUsableCredentials } from "../account-manager/accounts.mjs";
import { AccountManager } from "../account-manager.mjs";
import { AccountWakeupManager } from "../account-wakeup.mjs";
import { openAccounts } from "./login.mjs";
import { effectiveConfig } from "../instances/config.mjs";
import { desktopEnvironment, legacyRunning, officialHome, resolveCodexExecutable, readJson } from "../platform.mjs";
import { join } from "node:path";

export class Accounts {
  constructor(changed) {
    this.changed = changed;
    this.retry = new Map();
    this.manager = new AccountManager();
    this.manager.onChange = changed;
    this.manager.beforeSync = async () => {
      if (await legacyRunning()) throw new Error("旧版正在运行，已暂停账号同步");
    };
    this.wakeup = new AccountWakeupManager(this.manager, changed);
  }

  async connect() {
    this.error = null;
    this.changed();
    try {
      const store = await openAccounts();
      await store.initialize();
      this.manager.store = store;
      this.wakeup.store = store;
      this.summary = await readJson(join(store.dataDir, "import.json"));
      this.changed();
      const { config, policy } = await effectiveConfig(await resolveCodexExecutable(), officialHome, desktopEnvironment());
      this.origin = (config.model_provider && config.model_provider !== "openai") ||
        config.openai_base_url || config.model_providers?.openai || policy.modelProvider || process.env.OPENAI_BASE_URL
        ? "外部配置" : "官方配置";
      this.manager.backend = config.cli_auth_credentials_store ?? "file";
      store.beforeRenew = async account => {
        await this.manager.syncCurrentAccountFromOfficialCredentials();
        if (store.index.currentAccountId === account.id) throw new Error("当前账号由官方客户端续期");
      };
      await this.manager.syncCurrentAccountFromOfficialCredentials();
      this.manager.startOfficialCredentialWatch(() => { this.changed(); this.wakeup.schedule(); void this.refresh(); });
      await this.wakeup.start();
      this.ready = true;
      this.timer = setInterval(() => void this.refresh(), 30_000);
    } catch (error) {
      this.error = "账号管理暂不可用，" + (error.message.includes("旧") ? "请核对旧版退出及账号库状态" : "请检查官方登录与凭据存储");
    } finally { this.changed(); }
    if (this.ready) void this.refresh();
  }

  get busy() {
    return !!(this.connecting || this.task || this.manager.refreshLocks.size || this.manager.oauthPromise ||
      this.manager.officialSyncPromise || this.wakeup.jobs.size || this.wakeup.checkPromise);
  }

  refresh(manual = false) {
    if (this.task) return this.task;
    if (!this.ready || this.paused) return;
    this.task = this.refreshDue(manual).catch(() => {
      this.error = "暂时无法刷新，已保留上次额度";
    }).finally(() => {
      this.task = null;
      this.changed();
    });
    return this.task;
  }

  async refreshDue(manual) {
    await this.manager.syncCurrentAccountFromOfficialCredentials();
    this.error = null;
    const store = this.manager.store;
    const due = store.list().filter(account => {
      if (account.authMode !== "oauth" || !hasUsableCredentials(account)) return false;
      const interval = account.id === store.index.currentAccountId ? 60_000 : 600_000;
      return manual || Date.now() >= Math.max(this.retry.get(account.id)?.after ?? 0, (account.quotaUpdatedAt ?? 0) * 1000 + interval);
    });
    // 对同一个账号只保留一个查询，其他账号限流，避免所有窗口同时触发。
    const consume = async () => {
      while (due.length && !this.paused) {
        const { id } = due.shift();
        try {
          await this.manager.refreshAccount(id, { forceSubscription: manual });
          this.retry.delete(id);
        } catch {
          const wait = Math.min((this.retry.get(id)?.wait ?? 30000) * 2, 1800000);
          this.retry.set(id, { wait, after: Date.now() + wait });
        }
        this.changed();
      }
    };
    await Promise.all([consume(), consume()]);
  }

  close() {
    this.paused = true;
    clearInterval(this.timer);
    this.wakeup.close();
    this.manager.close();
  }
}
