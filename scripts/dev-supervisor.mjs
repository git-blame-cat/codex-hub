import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { watch } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// 只在保存事件后读取源码。合并编辑器的临时文件、原子替换和同内容写入。
async function revisions(root) {
  const panel = createHash("sha256"), widget = createHash("sha256");
  panel.update(await readFile(join(root, "package.json")));
  const src = join(root, "src");
  const files = await readdir(src, { recursive: true, withFileTypes: true });
  const paths = files.filter(file => file.isFile() && /\.(mjs|json)$/.test(file.name))
    .map(file => join(file.parentPath, file.name)).sort();
  for (const path of paths) {
    const name = path.slice(src.length + 1);
    const hash = /^widget(?:\.mjs$|[\\/])/.test(name) ? widget : panel;
    hash.update(name).update("\0").update(await readFile(path)).update("\0");
  }
  return { panel: panel.digest("hex"), widget: widget.digest("hex") };
}

// 每个子进程一次只接收一个交接指令。开发版从不通过本地公共接口请求替换其他面板。
async function reply(child, expected, command) {
  if (!child.connected) throw new Error("开发面板连接已断开");
  const controller = new AbortController();
  // 旧进程释放锁时必须等它明确答复，避免迟到的响应被当成下一次交接的结果。
  const timeout = expected === "ready" || expected === "prepared" || command?.op === "activate"
    ? setTimeout(() => controller.abort(), 60000) : null;
  try {
    const options = { signal: controller.signal };
    const response = Promise.race([
      once(child, "message", options),
      once(child, "disconnect", options).then(() => { throw new Error("开发面板已退出"); }),
    ]);
    if (command) child.send(command);
    const [result] = await response;
    if (result.error) throw new Error(result.error);
    if (result.phase !== expected) throw new Error("开发面板交接阶段不匹配");
    return result;
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

export async function supervise(entry, role) {
  const root = dirname(dirname(entry));
  let active, candidate, loaded, timer, changing = false, revision = 0, stopped = false;
  const watchers = [];

  function launch(option) {
    const child = fork(entry, [option], { windowsHide: true, stdio: ["ignore", "inherit", "inherit", "ipc"] });
    child.on("error", error => console.error("[开发版]", error.message));
    child.once("exit", code => {
      if (child === active) {
        process.exitCode = code ?? 1;
        stop();
      }
    });
    return child;
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
    if (candidate?.connected) candidate.disconnect();
    if (active?.connected) active.disconnect();
  }

  async function replace(next, ticket) {
    candidate = launch("--dev-candidate");
    let frozen = false, released = false;
    try {
      await reply(candidate, "ready");
      while (!stopped && ticket === revision) {
        const state = await reply(active, "freeze", { op: "freeze" });
        if (state.busy) { await delay(1200); continue; }
        frozen = true;
        await reply(candidate, "prepared", { op: "check", targets: state.targets, running: state.running });
        if (ticket !== revision || stopped) return;
        await reply(active, "released", { op: "release", resetWidget: next.widget !== loaded.widget });
        released = true;
        await reply(candidate, "active", { op: "activate" });
        const previous = active;
        active = candidate;
        candidate = null;
        loaded = next;
        if (previous.connected) previous.disconnect();
        console.log("[开发版] 已接入新的面板进程");
        return;
      }
    } finally {
      if (candidate) {
        const discarded = candidate;
        candidate = null;
        // 仅回收本次尚未接管的候选。若已交出锁，必须等候选退出，才能恢复旧面板。
        if (discarded.pid && discarded.exitCode == null && !discarded.signalCode) {
          const exited = new Promise(resolve => discarded.once("exit", resolve));
          const timeout = setTimeout(() => discarded.kill("SIGKILL"), 3000);
          if (discarded.connected) discarded.disconnect();
          try { await exited; } finally { clearTimeout(timeout); }
        }
        if (frozen && !stopped) await reply(active, "active", { op: released ? "activate" : "resume" });
      }
    }
  }

  async function reload() {
    if (changing || stopped || !loaded) return;
    const ticket = revision;
    changing = true;
    try {
      const next = await revisions(root);
      if (ticket !== revision || stopped) return;
      if (next.panel !== loaded.panel) {
        await replace(next, ticket);
      } else if (next.widget !== loaded.widget) {
        while (!stopped && ticket === revision) {
          if ((await reply(active, "widget", { op: "widget" })).busy) { await delay(1200); continue; }
          loaded = next;
          console.log("[开发版] 已更新页面组件");
          break;
        }
      }
    } catch (error) {
      if (!stopped) console.error("[开发版] 重载失败，下一次保存后重试", error.message);
    } finally {
      changing = false;
      if (!stopped && ticket !== revision) schedule();
    }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => void reload(), 500);
  }
  function changed() {
    revision++;
    schedule();
  }

  // 监听父目录，package.json 被编辑器替换后仍能收到后续更新。
  watchers.push(watch(join(root, "src"), { recursive: true }, (event, name) => {
    if (!name || event === "rename" || /\.(mjs|json)$/.test(name)) changed();
  }));
  watchers.push(watch(root, (_, name) => { if (!name || name === "package.json") changed(); }));
  for (const watcher of watchers) watcher.on("error", error => console.error("[开发版] 源码监听失败", error.message));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, stop);
  const initial = await revisions(root);
  if (stopped) return;
  active = launch(role);
  try {
    await reply(active, "active");
    loaded = initial;
    if (revision) schedule();
  } catch (error) {
    stop();
    throw error;
  }
}
