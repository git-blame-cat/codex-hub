import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { join } from "node:path";
import { profileFor } from "../instances/local.mjs";
import { hasUsableCredentials } from "../account-manager/accounts.mjs";
import { readJson, writeJson, runtimeArgs, desktopEnvironment } from "../platform.mjs";
import { CACHE_VERSION } from "../token-usage/contract.mjs";
import { TOKEN_USAGE_PROCESS_PROTOCOL_VERSION as protocol } from "../token-usage/process-contract.mjs";

export class Usage {
  sources = new Map();

  constructor(changed) { this.changed = changed; }

  send(body) {
    if (this.child?.stdin.writable) this.child.stdin.write(JSON.stringify({ ...body, protocol }) + "\n");
  }

  start() {
    if (this.child || this.stopped || this.retry || !this.sources.size) return;
    const child = this.child = spawn(process.execPath, [...runtimeArgs, "--usage"], { windowsHide: true, env: { ...desktopEnvironment({}), CODEX_HOME: process.env.CODEX_HOME, CODEX_SQLITE_HOME: process.env.CODEX_SQLITE_HOME }, stdio: ["pipe", "pipe", "ignore"] });
    child.on("error", () => {});
    child.stdin.on("error", () => {});
    const lines = createInterface({ input: child.stdout });
    lines.on("line", line => {
      if (this.child !== child) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      const source = this.sources.get(msg.id);
      if (!source || msg.protocol !== protocol || source.boot !== msg.boot || msg.seq <= source.seq) return;
      source.seq = msg.seq;
      if (msg.request) {
        source.requests.get(msg.request)?.(msg.result);
        return;
      }
      if (msg.capacities) {
        source.capacities = msg.capacities;
        source.rate = msg.rate;
        this.changed();
        return;
      }
      if (msg.ids) {
        const previous = new Map(source.view.turns.map(turn => [turn.turnId, turn]));
        for (const turn of msg.updates) previous.set(turn.turnId, turn);
        source.view = { turns: msg.ids.map(id => previous.get(id)).filter(Boolean), status: msg.status,
          error: msg.error, updatedAt: Date.now() };
        const snapshot = source.view;
        source.write = source.write.then(() => writeJson(source.file, snapshot)).catch(() => {});
        this.failures = 0;
      } else source.view = { ...source.view, status: "error", error: msg.error };
      this.changed();
    });
    child.once("close", () => {
      if (this.child !== child) return;
      this.child = null;
      for (const source of this.sources.values()) this.cancelRequests(source);
      if (this.stopped || !this.sources.size) return;
      for (const source of this.sources.values()) source.view = { ...source.view, status: "error", error: "统计离线，正在恢复" };
      this.changed();
      this.failures = (this.failures || 0) + 1;
      this.retry = setTimeout(() => { this.retry = null; this.start(); }, Math.min(60000, 1000 * 2 ** this.failures));
    });
    for (const source of this.sources.values()) this.subscribe(source);
  }

  subscribe(source) {
    const { id, boot, preset, thread } = source;
    source.seq = 0;
    this.send({ id, boot, preset, op: "open" });
    if (source.quota) this.send({ id, boot, op: "quota", data: source.quota });
    if (thread) this.send({ id, boot, thread, op: "select" });
  }

  async attach(id, boot, preset) {
    if (this.sources.get(id)?.boot === boot) return this.sources.get(id);
    await this.detach(id);
    const profile = await profileFor(id);
    const file = join(profile.usage, `snapshot-${CACHE_VERSION}.json`);
    const view = await readJson(file).catch(() => null) ?? { turns: [], status: "loading", error: null };
    const source = { id, boot, file, preset, view, requests: new Map(), write: Promise.resolve(), getViewModel() { return this.view; },
      getTurnStateViewModel() { return null; } };
    this.sources.set(id, source);
    if (this.child) this.subscribe(source);
    else this.start();
    return source;
  }

  async detach(id) {
    const source = this.sources.get(id);
    if (!source) return;
    this.sources.delete(id);
    this.cancelRequests(source);
    this.send({ id, boot: source.boot, op: "close" });
    await source.write;
  }

  select(id, thread) {
    const source = this.sources.get(id);
    if (!source || JSON.stringify(source.thread) === JSON.stringify(thread)) return;
    source.thread = thread;
    this.send({ id, boot: source.boot, op: "select", thread });
  }

  syncQuota(accounts) {
    const source = this.sources.get("official");
    if (!source || !accounts.ready) return;
    const store = accounts.manager.store;
    if (source.index === store.index && source.accountError === accounts.error) return;
    source.index = store.index;
    source.accountError = accounts.error;
    const current = store.get(store.index.currentAccountId);
    const owner = accounts.origin === "官方配置" && !accounts.error && current?.authMode === "oauth" &&
      !current.quotaError && hasUsableCredentials(current) ? current.id : null;
    // 统计进程只接收本地账号标识和额度，不传邮箱、凭据或订阅详情。
    const data = { owner, accounts: store.list().filter(a => a.authMode === "oauth").map(a => ({
      id: a.id, plan: a.planType ?? "", at: Math.round(a.quotaUpdatedAt * 1000),
      windows: (a.quota?.windows ?? []).map(({ windowDurationMins, remainingPercent, resetsAt }) =>
        ({ windowDurationMins, remainingPercent, resetsAt })),
    })) };
    const key = JSON.stringify(data);
    if (source.quotaKey === key) return;
    source.quotaKey = key;
    source.quota = data;
    this.send({ id: source.id, boot: source.boot, op: "quota", data });
  }

  cancelRequests(source) {
    for (const finish of source.requests.values()) finish({ error: "统计连接已断开，请稍后刷新" });
  }

  statistics(source, { id: request, preset, from, to, remove }) {
    if (source !== this.sources.get(source.id) || !this.child?.stdin.writable) {
      return { error: "统计暂时离线，请稍后刷新" };
    }
    return new Promise(resolve => {
      const finish = result => {
        clearTimeout(timeout);
        source.requests.delete(request);
        resolve({ ...result, warning: source.view.error });
      };
      const timeout = setTimeout(() => finish({ error: "统计查询超时，请稍后刷新" }), 10000);
      source.requests.set(request, finish);
      this.send({ id: source.id, boot: source.boot, op: "statistics", request, query: { preset, from, to, remove } });
    });
  }

  async close() {
    this.stopped = true;
    clearTimeout(this.retry);
    if (this.child) {
      const closed = once(this.child, "close").catch(() => {});
      this.child.stdin.end();
      await closed;
    }
    await Promise.all([...this.sources.values()].map(item => item.write));
  }
}
