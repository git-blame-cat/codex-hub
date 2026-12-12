import { join } from "node:path";
import { isSea } from "node:sea";
import pkg from "../../package.json" with { type: "json" };
import { acquire, dataRoot, readJson, writeJson } from "../platform.mjs";
import { fetchRelease, prepare, newer, collectVersions } from "./release.mjs";

export class Updater {
  constructor(panel) {
    this.panel = panel;
    this.file = join(dataRoot, isSea() ? "update.json" : "development-update.json");
    this.view = { dev: !isSea(), enabled: isSea(), message: "" };
  }

  async load() {
    const saved = await readJson(this.file).catch(() => ({ enabled: false, message: "设置不可读，更新已暂停" }));
    if (saved) Object.assign(this.view, { enabled: isSea() && saved.enabled === true,
      message: saved.message, failed: saved.failed, notes: saved.notes, checked: saved.checked });
    // 不跨启动显示上次的查询结果，尤其是从旧的独立渠道留下的错误。
    if (/^(已是当前版本$|可更新至 |更新清单不可用或签名无效)/.test(this.view.message)) this.view.message = "";
  }

  start() {
    if (!isSea()) return;
    this.timer = setInterval(() => void this.check(), 6 * 3600000);
    if (Date.now() - (this.view.checked || 0) > 6 * 3600000) void this.check();
    void collectVersions().catch(() => {});
  }

  publish(message) {
    this.view.message = message;
    this.panel.changed();
    const { enabled, failed, notes, checked } = this.view;
    this.save = (this.save ?? Promise.resolve()).then(() =>
      writeJson(this.file, { enabled, message, failed, notes, checked })).catch(() => {
        this.view.enabled = false;
        this.view.message = "更新设置写入失败，已暂停自动安装";
        this.panel.changed();
      });
    return this.save;
  }

  async toggle(enabled) {
    if (!isSea()) return;
    this.view.enabled = enabled;
    if (!enabled) {
      this.deferred = false;
      this.controller?.abort();
    }
    await this.publish(enabled ? "已开启静默更新" : "已关闭自动更新");
    if (enabled) void this.check();
  }

  async check(manual = false) {
    if (manual && this.checking) await this.checking;
    if (this.closed || this.panel.paused || this.checking || this.installing || !manual && !this.view.enabled) return;
    if (manual) {
      // 用户正在重新确认目标版本，不让上次查询排队的安装抢先启动。
      clearTimeout(this.scheduled);
      this.deferred = false;
    }
    this.checking = this.checkRelease(manual).finally(() => { this.checking = null; });
    return this.checking;
  }

  async checkRelease(manual) {
    try {
      this.release = await fetchRelease();
      if (this.closed) return;
      const version = this.release?.manifest.version ?? null;
      const notes = this.release?.notes ?? "";
      const available = newer(version, pkg.version);
      Object.assign(this.view, { version, notes, checked: Date.now(), available, openNotes: manual && available });
      await this.publish("");
      if (!manual && available && this.view.enabled && this.view.failed !== version) this.request(false);
    } catch {
      if (this.closed) return;
      this.release = null;
      Object.assign(this.view, { available: false, version: null, notes: null, openNotes: false });
      this.view.message = "暂时无法从 GitHub 检查更新，请稍后重试";
      this.panel.changed();
    }
  }

  request(manual = true) {
    if (!isSea() || !this.view.available) return;
    this.manual = manual;
    clearTimeout(this.scheduled);
    this.scheduled = setTimeout(() => void this.install(manual), 500);
  }

  async install(manual) {
    if (!isSea() || this.panel.paused || this.closed || this.checking || this.installing || !this.release || !this.view.available ||
        !manual && (!this.view.enabled || this.view.failed === this.view.version)) return;
    const unlock = acquire(join(dataRoot, "update.lock"));
    if (!unlock) return;
    this.installing = true;
    this.deferred = false;
    this.controller = new AbortController();
    try {
      const file = await prepare(this.release, this.controller.signal);
      if (this.closed || !manual && !this.view.enabled) return;
      if (!await this.panel.freeze()) {
        this.deferred = true;
        await this.publish("待编辑和当前面板操作完成后更新");
        return;
      }
      await this.panel.handoff(file, this.release.manifest.version);
    } catch {
      if (!this.closed && !this.controller.signal.aborted) {
        this.view.failed = this.view.version;
        await this.publish("更新失败，已保留当前版本");
      }
      if (!this.closed && this.panel.paused) await this.panel.resume();
    } finally { this.installing = false; unlock(); }
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.scheduled);
    this.controller?.abort();
  }
}
