import { randomUUID } from "node:crypto";
import { CdpClient, pages } from "../cdp-client.mjs";
import { createWidgetSession } from "./widget-session.mjs";
import { readVisibleHostTask } from "./active-task.mjs";
import { APP_DISPLAY_VERSION } from "./contract.mjs";
import { inspect } from "../instances/desktop.mjs";
import { profileFor } from "../instances/local.mjs";

const widgetKey = "window.__codexHubWidget";
const currentTask = "(" + readVisibleHostTask.toString() + ")()?.threadId ?? null";

export class Pages {
  connections = new Map();
  constructor(panel) { this.panel = panel; }

  async attach(entry, preset) {
    const profile = await profileFor(entry.id);
    if (!(await inspect(profile, entry))?.attached) return;
    const targets = await pages(entry.port);
    const usage = await this.panel.usage.attach(entry.id, entry.boot, preset);
    for (const target of targets) {
      const key = entry.boot + "/" + target.id;
      let page = this.connections.get(key);
      if (page?.cdp.isConnected) continue;
      if (page) this.closePage(page);
      const cdp = new CdpClient(target.webSocketDebuggerUrl);
      const panel = this.panel;
      page = {
        key, cdp, entry, usage, profile, id: randomUUID(), platformId: entry.id,
        accounts: panel.accounts,
        appDisplayVersion: APP_DISPLAY_VERSION, tokenUsageManager: usage,
        get widget() { return panel.widget; },
        get models() { return panel.modelView; },
        get instances() { return panel.choices; },
        get notice() { return panel.message(entry.id); },
        get safeRestart() { return { phase: panel.restarting === entry.id ? "restarting" : "idle" }; },
        get appUpdate() { return panel.updater.view; },
      };
      this.connections.set(key, page);
      try {
        await cdp.connect();
        if (!(await inspect(profile, entry))?.attached) throw new Error("调试端口归属已变化");
        const { frameTree } = await cdp.request("Page.getFrameTree");
        const frame = frameTree.frame;
        if (!/^app:\/\/-\/index\.html(?:[?#]|$)/.test(frame.url)) throw new Error("目标页面不受支持");
        cdp.onEvent = (method, params) => {
          if (page.stopped) return;
          // 宿主支持目标事件时及时附着新窗口。页面数据仍走各自的绑定与上下文。
          if ((method === "Target.targetCreated" || method === "Target.targetInfoChanged") &&
              params.targetInfo?.type === "page" && params.targetInfo.url?.startsWith("app://-/index.html") &&
              !this.connections.has(entry.boot + "/" + params.targetInfo.targetId)) {
            clearTimeout(this.discoverTimer);
            this.discoverTimer = setTimeout(() => void panel.discover(), 300);
          }
          const ctx = params.context;
          if (method === "Runtime.executionContextCreated" && ctx?.auxData?.isDefault && ctx.auxData.frameId === frame.id) {
            if (page.contextId && page.contextId !== ctx.id) return this.closePage(page);
            page.contextId = ctx.id;
            cdp.context = ctx.uniqueId;
          }
          if (method === "Runtime.executionContextsCleared" ||
              (method === "Runtime.executionContextDestroyed" && params.executionContextId === page.contextId)) {
            this.closePage(page);
            return;
          }
          if (method === "Runtime.bindingCalled" && params.name === "__codexHubWake" &&
              params.executionContextId === page.contextId && params.payload === "pending") this.drain(page);
        };
        await cdp.request("Runtime.enable");
        if (!cdp.context || !page.contextId || page.stopped) throw new Error("页面上下文不可用");
        await cdp.request("Runtime.addBinding", { name: "__codexHubWake", executionContextId: page.contextId })
          .catch(() => { page.fallback = setInterval(() => this.drain(page), 2000); });
        if (![...this.connections.values()].some(p => p !== page && p.entry.boot === entry.boot && p.observing)) {
          await cdp.request("Target.setDiscoverTargets", { discover: true })
            .then(() => { page.observing = true; }).catch(() => {});
        }
        page.session = createWidgetSession(page);
        await page.session.requestWidgetUpdate();
        await cdp.evaluate(widgetKey + "?.freeze(false)");
        this.drain(page);
      } catch {
        this.closePage(page);
      }
    }
  }

  update() {
    for (const page of this.connections.values()) {
      if (!page.session || page.stopped) continue;
      page.session.markWidgetDataDirty();
      void page.session.requestWidgetUpdate().catch(() => this.closePage(page));
    }
  }

  drain(page) {
    if (this.panel.paused || page.stopped || !page.session) return;
    if (page.draining) { page.again = true; return; }
    page.draining = this.receive(page).catch(() => this.closePage(page)).finally(() => {
      page.draining = null;
      if (page.again) { page.again = false; this.drain(page); }
    });
  }

  async receive(page) {
    while (!this.panel.paused && !page.stopped) {
      const action = await page.cdp.evaluate(this.panel.widget.widgetClaimActionExpression());
      if (!action) return;
      if (!/^[\da-f-]{36}$/.test(action.id) || typeof action.type !== "string") throw new Error("页面操作格式错误");
      if (!(await inspect(page.profile, page.entry))?.attached || page.stopped || this.panel.paused) return;
      const key = page.key + "/" + action.id;
      if (action.type === "statistics") {
        const result = await this.panel.usage.statistics(page.usage, action);
        if (page.stopped) return;
        await page.cdp.evaluate(widgetKey + "?.statistics?.(" + JSON.stringify(action.id) + "," + JSON.stringify(result) + ")");
      } else await this.panel.handle(page, action, key);
      if (page.stopped) return;
      await page.cdp.evaluate(widgetKey + ".ack(" + JSON.stringify(action.id) + ")");
    }
  }

  async health() {
    await Promise.all([...this.connections.values()].map(async page => {
      if (!page.session) return;
      try {
        if (!page.cdp.isConnected) return this.closePage(page);
        page.thread = await page.cdp.evaluate(currentTask);
        this.drain(page);
        await page.session.requestWidgetUpdate();
      } catch { this.closePage(page); }
    }));
    for (const id of this.panel.usage.sources.keys()) {
      const threads = [...this.connections.values()].filter(p => p.entry.id === id && p.thread).map(p => p.thread);
      this.panel.usage.select(id, [...new Set(threads)].sort());
    }
  }

  async freeze(value) {
    const answers = await Promise.all([...this.connections.values()].map(async page => {
      if (!page.session || page.draining) return false;
      await page.session.whenIdle();
      return page.cdp.evaluate(widgetKey + "?.freeze(" + value + ")").catch(() => false);
    }));
    return answers.every(Boolean);
  }

  closePage(page) {
    page.stopped = true;
    clearInterval(page.fallback);
    page.cdp.onEvent = null;
    page.cdp.close();
    if (this.connections.get(page.key) === page) this.connections.delete(page.key);
  }

  async close(replace) {
    clearTimeout(this.discoverTimer);
    await Promise.all([...this.connections.values()].map(async page => {
      if (!replace && page.session) await page.cdp.evaluate(widgetKey + "?.destroy?.()").catch(() => {});
      this.closePage(page);
    }));
  }
}
