import { unwatchFile, watch, watchFile } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { once } from "node:events";
import { Ledger } from "./ledger.mjs";
import { TokenPricingManager } from "../token-pricing.mjs";
import { TOKEN_USAGE_PROCESS_PROTOCOL_VERSION as protocol } from "../token-usage/process-contract.mjs";
import { hash, profileFor } from "../instances/local.mjs";

export async function runUsage() {
  console.log = console.warn = console.error;
  const pricing = new TokenPricingManager();
  const sources = new Map();
  let output = Promise.resolve();
  const send = data => {
    output = output.then(async () => {
      if (!process.stdout.write(JSON.stringify({ protocol, ...data }) + "\n")) await once(process.stdout, "drain");
    });
    return output;
  };
  await pricing.initialize();
  pricing.onChange(() => { for (const source of sources.values()) source.schedule(null, true); });
  async function register({ id, boot, preset }) {
    const profile = await profileFor(id);
    const ledger = new Ledger(profile, pricing, preset);
    const paths = new Set();
    const visibleFiles = new Map();
    let timer, watcher, all = true, force = true, active, stopped = false, thread;
    let signatures = new Map(), seq = 0;
    async function flush() {
      if (active || stopped) return;
      const selected = all ? [] : [...paths];
      const redraw = force;
      all = force = false;
      paths.clear();
      active = (async () => {
        try {
          const changed = await ledger.scan(selected);
          if (stopped) return;
          // macOS 的目录事件可能等到文件关闭才到达。只对可见对话跟踪追加写入。
          if (!selected.length) {
            for (const [path, listener] of visibleFiles) {
              if (ledger.visible.has(path)) continue;
              unwatchFile(path, listener);
              visibleFiles.delete(path);
            }
            for (const path of ledger.visible) {
              if (visibleFiles.has(path)) continue;
              const listener = () => schedule(path);
              watchFile(path, { interval: 1000, persistent: false }, listener);
              visibleFiles.set(path, listener);
            }
          }
          if (!changed && !redraw) return;
          const view = ledger.view(thread);
          const next = new Map();
          const updates = [];
          for (const turn of view.turns) {
            const digest = hash(JSON.stringify(turn));
            next.set(turn.turnId, digest);
            if (signatures.get(turn.turnId) !== digest) updates.push(turn);
          }
          signatures = next;
          await send({ id, boot, seq: ++seq, status: view.status, error: view.error, ids: [...next.keys()], updates });
        } catch { if (!stopped) await send({ id, boot, seq: ++seq, error: "统计读取失败，保留上次快照" }); }
      })().finally(() => {
        active = null;
        if (!stopped && (force || all || paths.size)) schedule();
      });
      return active;
    }
    function schedule(path, redraw = false) {
      if (stopped) return;
      if (path) paths.add(path);
      else all = true;
      if (redraw) force = true;
      if (!timer && !active) timer = setTimeout(() => { timer = null; void flush(); }, 120);
    }
    const root = join(profile.home, "sessions");
    const attach = () => {
      if (watcher) return;
      try {
        watcher = watch(root, { recursive: true }, (_, name) => {
          if (name && /^(\d+[\\/]){0,3}rollout-[\w.-]+\.jsonl$/.test(name)) schedule(join(root, name));
          else schedule();
        });
        watcher.on("error", () => { watcher?.close(); watcher = null; });
      } catch { /* 目录在第一条会话后创建 */ }
    };
    attach();
    const discover = setInterval(() => { attach(); schedule(null, true); void pricing.refreshExchangeRate(); }, 60000);
    const firstSession = setInterval(() => {
      if (!watcher) attach();
      if (watcher) { clearInterval(firstSession); schedule(null, true); }
    }, 2500);
    sources.set(id, { boot, schedule, select(value) { thread = value; ledger.threads = value; schedule(null, true); },
      async close() {
        stopped = true;
        clearInterval(discover);
        clearInterval(firstSession);
        clearTimeout(timer);
        watcher?.close();
        for (const [path, listener] of visibleFiles) unwatchFile(path, listener);
        await active;
        ledger.close();
      } });
    schedule();
  }
  const input = createInterface({ input: process.stdin });
  for await (const line of input) {
    const msg = JSON.parse(line);
    if (msg.protocol !== protocol) continue;
    const source = sources.get(msg.id);
    try {
      if (msg.op === "open" && source?.boot !== msg.boot) {
        if (source) await source.close();
        sources.delete(msg.id);
        await register(msg);
      } else if (source?.boot === msg.boot) {
        if (msg.op === "select") source.select(msg.thread);
        if (msg.op === "close") { await source.close(); sources.delete(msg.id); }
      }
    } catch { await send({ id: msg.id, boot: msg.boot, seq: 1, error: "统计目录不可用" }); }
  }
  await Promise.all([...sources.values()].map(item => item.close()));
  await output;
}
