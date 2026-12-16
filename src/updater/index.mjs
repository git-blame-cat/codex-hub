import { join } from "node:path";
import { isSea } from "node:sea";
import pkg from "../../package.json" with { type: "json" };
import { acquire, dataRoot, readJson, writeJson } from "../platform.mjs";
import { fetchRelease, prepare, executable, newer, collectVersions } from "./release.mjs";

const checkFailed = "暂时无法从 GitHub 检查更新，请稍后重试";

export class Updater {
  constructor(panel) {
    this.panel = panel;
    this.view = { dev: !isSea(), message: "" };
  }

  async load() {
    if (!isSea()) return;
    const file = join(dataRoot, "update.json");
    const saved = await readJson(file).catch(() => null);
    // 仅保留回退提示，不恢复旧版的自动安装选项、查询结果或待安装任务。
    if (saved?.message === "新版未能接管，已恢复上一个可用版本") this.view.message = saved.message;
    if (saved?.enabled || saved?.message) await writeJson(file, { failed: saved.failed }).catch(() => {});
  }

  start() {
    if (!isSea()) return;
    void this.check();
    this.timer = setInterval(() => void this.check(), 6 * 3600000);
    void collectVersions().catch(() => {});
  }

  async check(manual = false) {
    if (manual && this.checking) await this.checking;
    if (this.closed || this.panel.paused || this.checking || this.pending) return;
    this.checking = this.checkRelease(manual).finally(() => { this.checking = null; });
    return this.checking;
  }

  async checkRelease(manual) {
    try {
      const release = await fetchRelease();
      if (this.closed) return;
      this.release = release;
      const version = release?.manifest.version ?? null;
      Object.assign(this.view, { version, available: newer(version, pkg.version) });
      if (manual || this.view.message === checkFailed) this.view.message = "";
    } catch {
      if (this.closed || !manual) return;
      this.view.message = checkFailed;
    }
    this.panel.changed();
  }

  async request(version) {
    if (!isSea() || this.closed || this.pending) return;
    if (this.checking) await this.checking;
    if (this.closed || this.pending || this.panel.paused) return;
    // 只允许点击时显示的版本，后台检查不能创建或更换安装任务。
    if (!this.view.available || !version || version !== this.release?.manifest.version) {
      this.view.message = "可用版本已变化，请重新点击版本号";
      this.panel.changed();
      return;
    }
    this.pending = this.release;
    Object.assign(this.view, { installing: true, progress: { phase: "checking" }, message: "" });
    this.panel.changed();
    this.resumePending();
  }

  resumePending() {
    if (!this.pending || this.scheduled || this.installing || this.closed) return;
    // 等页面确认点击事件、窗口扫描结束后再尝试交接。
    this.scheduled = setTimeout(() => {
      this.scheduled = null;
      void this.install();
    }, 500);
  }

  async install() {
    const release = this.pending;
    if (!release || this.closed || this.installing || this.panel.paused) return;
    const { version } = release.manifest;
    this.installing = true;
    this.controller = new AbortController();
    let unlock;
    try {
      unlock = acquire(join(dataRoot, "update.lock"));
      if (!unlock) throw new Error("正在交接面板");
      const report = progress => {
        if (this.closed) return;
        this.view.progress = progress;
        this.panel.changed();
      };
      const file = this.prepared ? null : await prepare(release, this.controller.signal, report);
      if (this.closed) return;
      // 冻结后面板停止推送，先让原窗口显示安装提示。
      report({ phase: "installing" });
      if (!await this.panel.freeze()) {
        this.prepared = true;
        this.view.progress = { phase: "waiting" };
        return;
      }
      // 待操作完成后复核已下载文件，不反复下载或请求发布接口。
      const verified = file ?? await executable(version, release.digest);
      if (!this.closed) await this.panel.handoff(verified, version);
    } catch {
      this.pending = null;
      this.prepared = null;
      Object.assign(this.view, { installing: false, progress: null, message: "更新失败，已保留当前版本，点击版本号重试" });
      if (!this.closed && this.panel.paused) await this.panel.resume();
    } finally {
      this.installing = false;
      unlock?.();
      if (!this.closed) this.panel.changed();
    }
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.scheduled);
    this.controller?.abort();
  }
}
