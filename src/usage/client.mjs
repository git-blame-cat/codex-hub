import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { join } from "node:path";
import { profileFor } from "../instances/local.mjs";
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
    if (thread) this.send({ id, boot, thread, op: "select" });
  }

  async attach(id, boot, preset) {
    if (this.sources.get(id)?.boot === boot) return this.sources.get(id);
    await this.detach(id);
    const profile = await profileFor(id);
    const file = join(profile.usage, `snapshot-${CACHE_VERSION}.json`);
    const view = await readJson(file).catch(() => null) ?? { turns: [], status: "loading", error: null };
    const source = { id, boot, file, preset, view, write: Promise.resolve(), getViewModel() { return this.view; },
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
    this.send({ id, boot: source.boot, op: "close" });
    await source.write;
  }

  select(id, thread) {
    const source = this.sources.get(id);
    if (!source || JSON.stringify(source.thread) === JSON.stringify(thread)) return;
    source.thread = thread;
    this.send({ id, boot: source.boot, op: "select", thread });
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
