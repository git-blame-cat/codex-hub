import { randomUUID, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { fetchDeepSeekBalance } from "./deepseek-balance.mjs";
import modelTemplate from "./deepseek-model.json" with { type: "json" };
import {
  canonicalDeepSeekModelIds,
  DEEPSEEK_CANONICAL_MODEL_ID,
  DEEPSEEK_FLASH_MODEL_IDS,
  DEEPSEEK_PRO_MODEL_ID,
  deepSeekModelProfile,
} from "./deepseek-model-profile.mjs";
import {
  MODEL_CAPABILITY_PROBE_VERSION,
  probeModelCompatibility,
} from "./model-capability-probe.mjs";
import { defaultAccountDataDir, readLegacyFile, writeJson } from "./platform.mjs";
import { legacyRunning } from "./instances/desktop.mjs";
import { queuePlatformCleanup } from "./instances/cache.mjs";

const STORE_VERSION = 17;
const SETTINGS_FILE = "extra-model-settings.json";
const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEEPSEEK_PRESET_ID = "d33f5ee0-0000-4000-8000-000000000001";
const DEEPSEEK_PRESET_NAME = "DeepSeek";
const DEEPSEEK_PRESET_BASE_URL = "https://api.deepseek.com/";
const DEEPSEEK_PRESET_MODELS = [DEEPSEEK_CANONICAL_MODEL_ID, DEEPSEEK_PRO_MODEL_ID];
const REASONING_EFFORTS = ["none", "low", "medium", "high", "xhigh", "max"];
const REASONING_DESCRIPTIONS = {
  none: "No additional reasoning",
  low: "Fast responses with lighter reasoning",
  medium: "Balanced reasoning for everyday tasks",
  high: "Deeper reasoning for complex problems",
  xhigh: "Extra-high reasoning depth for harder problems",
  max: "Maximum reasoning depth for the hardest problems",
};

export class ExtraModelManager {
  constructor({
    dataDir = defaultAccountDataDir(),
    fetchImpl = fetch,
    probeModel = probeModelCompatibility,
    now = Date.now,
  } = {}) {
    this.dataDir = dataDir;
    this.settingsPath = join(dataDir, SETTINGS_FILE);
    this.settings = { generation: 0, platforms: [] };
    this.message = null;
    this.messageState = null;
    this.modelDiscovery = null;
    this.modelDiscoveryRevision = 0;
    this.operation = null;
    this.modelDetections = new Map();
    this.settingsWrite = Promise.resolve();
    this.platformSave = null;
    this.deepSeekBalance = null;
    this.deepSeekBalanceUpdatedAt = null;
    this.deepSeekBalanceError = null;
    this.deepSeekBalanceRefreshing = false;
    this.deepSeekBalanceRequestGeneration = 0;
    this.deepSeekBalanceController = null;
    this.changeListeners = new Set();
    this.fetchImpl = fetchImpl;
    this.probeModel = probeModel;
    this.now = now;
  }

  async initialize() {
    try {
      const saved = JSON.parse(await readFile(this.settingsPath, "utf8"));
      if (!saved) throw new Error("模型设置为空");
      this.settings = normalizeSettings(saved);
    } catch (error) {
      this.settings = normalizeSettings(null);
      if (error.code !== "ENOENT") {
        this.readOnly = true;
        this.setError("模型管理配置不可读或版本不兼容，已禁止覆盖");
      } else if (this.dataDir === defaultAccountDataDir()) {
        await this.#importLegacyPlatforms();
      }
    }
    return this.getViewModel();
  }

  // 面板持锁时才初始化。只在本版文件不存在时导入，避免恢复已删除的平台和已清空的 Key。
  async #importLegacyPlatforms() {
    let raw;
    try {
      raw = await readLegacyFile(SETTINGS_FILE);
    } catch (error) {
      if (error.code !== "ENOENT") this.setError("旧版平台配置不可读，未导入。请检查文件权限后重新接入面板");
      return;
    }
    try {
      const old = JSON.parse(raw);
      if (old?.version !== 16 || !Array.isArray(old.platforms)) {
        this.setError("仅支持导入 0.x 的第 16 版平台配置，已保留旧文件");
        return;
      }
      // 复用正常加载时的地址、模型和检测指纹校验。兼容进程还会核对磁盘上的平台版本。
      const next = normalizeSettings({ ...old, version: STORE_VERSION });
      for (const platform of next.platforms) platform.revision = 1;
      if (await legacyRunning()) {
        this.setError("旧版仍在运行，退出旧版后请重新接入面板");
        return;
      }
      await this.#persist(next);
      this.settings = next;
    } catch {
      // JSON 解析错误可能包含配置原文，不能直接展示。
      this.setError("旧版平台配置校验或保存失败，未导入。旧文件已保留");
    }
  }

  getViewModel() {
    return {
      supported: ["darwin", "win32"].includes(process.platform),
      settingsPath: this.settingsPath,
      platforms: this.settings.platforms.map((platform) => ({
        ...platform,
        models: platform.models.map(model => ({ ...cloneModel(model),
          lastDetection: this.settings.detectionReports?.find(report =>
            report.platformId === platform.id && report.probeVersion === MODEL_CAPABILITY_PROBE_VERSION &&
            report.targetFingerprint === compatibilityTargetFingerprint(platform, model)) ?? null,
        })),
      })),
      message: this.message,
      messageState: this.messageState,
      modelDiscovery: this.modelDiscovery
        ? {
            ...this.modelDiscovery,
            models: this.modelDiscovery.models.map(cloneModel),
          }
        : null,
      operation: this.operation ? { ...this.operation } : null,
      modelDetections: [...this.modelDetections.values()],
      platformSave: this.platformSave,
      deepSeekBalance: {
        balance: this.deepSeekBalance,
        updatedAt: this.deepSeekBalanceUpdatedAt,
        error: this.deepSeekBalanceError,
        refreshing: this.deepSeekBalanceRefreshing,
      },
    };
  }

  onChange(listener) {
    if (typeof listener !== "function") return () => {};
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  async refreshPresetModels(input, requestId) {
    const platform = normalizeDeepSeekPreset({ ...input, enabled: false });
    if (!platform.apiKey) throw new Error("读取 DeepSeek 模型前必须填写 API Key");
    const saved = this.settings.platforms.find(p => p.id === platform.id);
    if (saved?.revision !== input.revision) throw new Error("该平台已变更，请重新载入后再读取模型");
    this.discoveryController?.abort();
    const controller = this.discoveryController = new AbortController();
    const refreshed = await this.#refreshDeepSeekModels(platform, controller.signal);
    if (controller.signal.aborted || this.settings.platforms.find(p => p.id === platform.id)?.revision !== saved.revision) {
      this.#setOperation(null);
      return this.getViewModel();
    }
    this.modelDiscoveryRevision += 1;
    this.modelDiscovery = {
      requestId,
      revision: this.modelDiscoveryRevision,
      platformId: DEEPSEEK_PRESET_ID,
      models: refreshed.models,
      modelsUpdatedAt: refreshed.modelsUpdatedAt,
    };
    this.message = `已从 DeepSeek 读取 ${refreshed.models.length} 个可用模型，尚未保存`;
    this.messageState = "success";
    this.#setOperation(null);
    return this.getViewModel();
  }

  savePlatform(input, options = {}) {
    return this.#withSettingsWrite(() => this.#savePlatform(input, options));
  }

  async #savePlatform(input, { requestId = null } = {}) {
    const existing = this.settings.platforms.find(item => item.id === input?.id);
    const clearing = existing?.apiKey && typeof input.apiKey === "string" && !input.apiKey.trim();
    const platform = normalizePlatformInput(clearing ? { ...input, enabled: false } : input);
    const currentIndex = platform.id
      ? this.settings.platforms.findIndex((item) => item.id === platform.id)
      : -1;
    if (platform.id && currentIndex < 0) throw new Error("要修改的平台已不存在，请刷新后重试");
    const previous = this.settings.platforms[currentIndex];
    if (previous && input.revision !== previous.revision) throw new Error("该平台已由其他窗口更新，请保留草稿并重新加载");
    if (previous && previous.baseUrl !== platform.baseUrl && new URL(previous.baseUrl).origin !== new URL(platform.baseUrl).origin) {
      throw new Error("更换供应商地址请新建平台，以免沿用原会话");
    }
    const normalized = {
      ...platform, revision: (previous?.revision ?? 0) + 1,
      id: platform.id || randomUUID(),
    };
    const candidatePlatforms = this.settings.platforms.map((item) => clonePlatform(item));
    if (currentIndex >= 0) candidatePlatforms[currentIndex] = normalized;
    else candidatePlatforms.push(normalized);

    normalized.models = normalized.models.map(model => {
      if (model.compatibility.status === "verified" &&
        !isCurrentDetection(model.compatibility, compatibilityTargetFingerprint(normalized, model))) {
        return { ...model, compatibility: normalizeCompatibility({ ...model.compatibility,
          status: "pending", checkedAt: null, probeVersion: 0, targetFingerprint: null, capabilities: null, supportsImage: false,
          codexConformance: "inconclusive" }) };
      }
      return model;
    });
    if (previous && (!normalized.enabled || !normalized.apiKey)) await this.onDisable?.(previous.id);
    await this.#replaceSettings(candidatePlatforms, currentIndex < 0 ? normalized : null);
    this.platformSave = { requestId, platformId: normalized.id };
    this.message = normalized.enabled
      ? `${normalized.name} 配置已保存，下次打开该平台生效，保存不会执行检测`
      : `${normalized.name} 已保存为停用状态`;
    this.messageState = "success";
    this.#setOperation(null);
    return this.getViewModel();
  }

  beginModelDetection(input, modelId, { requestId = randomUUID() } = {}) {
    const task = this.#prepareModelDetection(input, modelId, requestId);
    const promise = this.#runModelDetection(task);
    this.probeTasks ??= new Set();
    this.probeTasks.add(promise);
    promise.finally(() => this.probeTasks.delete(promise));
    return promise;
  }

  detectModel(input, modelId, options = {}) {
    return this.beginModelDetection(input, modelId, options);
  }

  #prepareModelDetection(input, modelId, requestId) {
    const platform = normalizePlatformInput({ ...input, enabled: false,
      models: (input?.models ?? []).filter(model => model.id === modelId) });
    const model = platform.models.find(item => item.id === modelId);
    if (!model) throw new Error("要检测的模型不存在");
    if (!platform.apiKey) throw new Error("检测前必须填写 API Key");
    const targetFingerprint = compatibilityTargetFingerprint(platform, model);
    const key = JSON.stringify([platform.id, modelId]);
    if (this.modelDetections.get(key)?.status === "loading") throw new Error("该模型正在检测");
    const startRevision = this.settings.platforms.find(p => p.id === platform.id)?.revision;
    if (platform.id && (startRevision == null || input.revision !== startRevision)) {
      throw new Error("该平台已变更，请重新载入后再检测");
    }
    const controller = new AbortController();
    this.probes ??= new Map();
    this.probes.set(key, controller);
    const detection = { requestId, platformId: platform.id, modelId, status: "loading", operation: null };
    this.modelDetections.set(key, detection);
    let stage = "starting";
    const progress = detail => {
      if (this.modelDetections.get(key) !== detection) return;
      stage = detail?.stage ?? stage;
      detection.operation = { state: "loading", phase: "detecting", platformId: platform.id,
        modelId, current: 1, total: 1, message: `正在检测 ${model.displayName}`,
        detail: detail?.message, step: detail?.current, steps: detail?.total,
        probeStage: stage, retry: detail?.retry === true };
      this.#notifyChange();
    };
    progress();
    return {
      platform, modelId, model, targetFingerprint, key, startRevision,
      controller, detection, requestId, progress, getStage: () => stage,
    };
  }

  async #runModelDetection({
    platform, modelId, model, targetFingerprint, key, startRevision,
    controller, detection, requestId, progress, getStage,
  }) {
    let requestCount = 0;
    let result;
    try {
      const detected = await this.probeModel({ baseUrl: platform.baseUrl, apiKey: platform.apiKey,
        modelId, fetchImpl: (url, init = {}) => this.fetchImpl(url, {
          ...init, redirect: "error", signal: AbortSignal.any([controller.signal, init.signal].filter(Boolean)),
        }), now: this.now, onProgress: progress,
        onDiagnostic: event => {
          if (event.event === "request-start") requestCount += 1;

        } });
      const reasoningEfforts = normalizeDetectedReasoningEfforts(detected.reasoningEfforts);
      result = { status: "passed", message: "检测完成，结果已填入；点击保存后应用",
        model: { ...model, reasoningEfforts,
          defaultReasoningEffort: selectDetectedDefaultReasoningEffort(reasoningEfforts, model.defaultReasoningEffort),
          compatibility: normalizeCompatibility({ ...detected, targetFingerprint }) } };
    } catch (error) {
      result = { status: "failed", message: redactSecret(error.message, platform.apiKey) };
    }
    if (this.probes.get(key) === controller) this.probes.delete(key);
    if (this.modelDetections.get(key) !== detection) return this.getViewModel();
    if (controller.signal.aborted || this.settings.platforms.find(p => p.id === platform.id)?.revision !== startRevision) {
      this.modelDetections.delete(key);
      this.#notifyChange();
      return this.getViewModel();
    }
    const compatibility = result.model?.compatibility;
    const report = { platformId: platform.id, modelId, targetFingerprint, requestId,
      probeVersion: MODEL_CAPABILITY_PROBE_VERSION, requestCount,
      status: result.status, message: result.message, stage: getStage(), checkedAt: this.now(),
      warnings: compatibility?.warnings ?? [],
      image: compatibility ? { status: compatibility.imageStatus, supportsImage: compatibility.supportsImage,
        protocol: compatibility.routes?.imageInput ?? compatibility.protocol, detail: compatibility.imageDetail } : null };

    try {
      await this.#withSettingsWrite(async () => {
        if (this.modelDetections.get(key) !== detection) return;
        if (this.settings.platforms.find(p => p.id === platform.id)?.revision !== startRevision) {
          this.modelDetections.delete(key);
          this.#notifyChange();
          return;
        }
        if (!report.platformId) {
          const matches = this.settings.platforms.filter(item => item.models.some(candidate =>
            candidate.id === modelId && compatibilityTargetFingerprint(item, candidate) === targetFingerprint));
          if (matches.length === 1) report.platformId = matches[0].id;
        }
        const next = { ...this.settings, detectionReports: [
          ...(this.settings.detectionReports ?? []).filter(item =>
            !(item.platformId === report.platformId && item.modelId === modelId)), report,
        ].slice(-100) };
        await this.#persist(next);
        this.settings = next;
      });
    } catch (error) {
      result = { status: "failed", message: `检测结果保存失败：${redactSecret(error.message, platform.apiKey)}` };

    }
    if (this.modelDetections.get(key) === detection) {
      this.modelDetections.set(key, { ...report, ...result, requestId, operation: null });
      this.#notifyChange();
    }
    return this.getViewModel();
  }

  async refreshDeepSeekBalance() {
    const platform = this.settings.platforms.find((item) => item.preset === "deepseek");
    if (!platform?.apiKey) throw new Error("请先填写并保存 DeepSeek API Key");
    const generation = ++this.deepSeekBalanceRequestGeneration;
    this.deepSeekBalanceController?.abort();
    const controller = new AbortController();
    this.deepSeekBalanceController = controller;
    this.deepSeekBalanceRefreshing = true;
    this.deepSeekBalanceError = null;
    this.#notifyChange();
    try {
      const balance = await fetchDeepSeekBalance({
        apiKey: platform.apiKey,
        fetchImpl: this.fetchImpl,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
      });
      if (generation !== this.deepSeekBalanceRequestGeneration) return this.getViewModel();
      this.deepSeekBalance = balance;
      this.deepSeekBalanceUpdatedAt = this.now();
      this.deepSeekBalanceError = null;
    } catch (error) {
      if (generation !== this.deepSeekBalanceRequestGeneration || error?.name === "AbortError") {
        return this.getViewModel();
      }
      this.deepSeekBalanceError = redactSecret(error.message, platform.apiKey);
      throw new Error(this.deepSeekBalanceError);
    } finally {
      if (generation === this.deepSeekBalanceRequestGeneration) {
        this.deepSeekBalanceRefreshing = false;
        this.deepSeekBalanceController = null;
        this.#notifyChange();
      }
    }
    return this.getViewModel();
  }

  removePlatform(id, revision) {
    return this.#withSettingsWrite(() => this.#removePlatform(id, revision));
  }

  async #removePlatform(id, revision) {
    const platformId = String(id ?? "").trim();
    const removed = this.settings.platforms.find((item) => item.id === platformId);
    if (!removed) throw new Error("要删除的平台已不存在，请刷新后重试");
    if (removed.preset === "deepseek") throw new Error("DeepSeek 预设不能删除，可以将其停用并清空 Key");
    if (removed.revision !== revision) throw new Error("平台已更新，请重新加载");
    // 先记下删除意图，登记失败时不改变平台状态。清理方以已落盘的配置为准。
    await queuePlatformCleanup(this.dataDir, removed).catch(() => {
      throw new Error("无法登记缓存清理，平台未删除，请检查磁盘空间和目录权限");
    });
    await this.onDisable?.(removed.id);
    await this.#replaceSettings(this.settings.platforms.filter((item) => item.id !== platformId));
    for (const [key, report] of this.modelDetections) if (report.platformId === platformId) this.modelDetections.delete(key);
    this.message = `${removed.name} 及其 API Key 已从本地文件删除`;
    this.messageState = "success";
    this.#setOperation(null);
    return this.getViewModel();
  }

  setError(message) {
    this.message = String(message ?? "模型管理操作失败");
    this.messageState = "error";
    this.#setOperation(null);
  }

  cancelPlatform(id) {
    for (const [key, controller] of this.probes ?? []) if (JSON.parse(key)[0] === id) controller.abort();
    if (id === DEEPSEEK_PRESET_ID) {
      this.discoveryController?.abort();
      this.#clearDeepSeekBalance();
    }
  }

  close() {
    this.deepSeekBalanceRequestGeneration += 1;
    this.deepSeekBalanceController?.abort();
    this.deepSeekBalanceController = null;
    for (const controller of this.probes?.values() ?? []) controller.abort();
    this.discoveryController?.abort();
    this.changeListeners.clear();
  }

  #withSettingsWrite(action) {
    if (this.readOnly) throw new Error("配置损坏，禁止覆盖");
    const task = this.settingsWrite.then(action);
    this.settingsWrite = task.catch(() => {});
    return task;
  }

  async #replaceSettings(platforms, assignedPlatform = null) {
    this.#setOperation({
      state: "loading",
      phase: "saving",
      message: "正在保存模型配置",
    });
    const previous = this.settings;
    const next = {
      ...previous,
      generation: previous.generation + 1,
      platforms,
      detectionReports: (previous.detectionReports ?? []).filter(report =>
        !report.platformId || platforms.some(p => p.id === report.platformId)).map(report =>
        assignedPlatform && !report.platformId && assignedPlatform.models.some(model =>
          compatibilityTargetFingerprint(assignedPlatform, model) === report.targetFingerprint)
          ? { ...report, platformId: assignedPlatform.id } : report),
    };
    await this.#persist(next);
    this.settings = next;
    const previousKey = previous.platforms.find((item) => item.preset === "deepseek")?.apiKey ?? "";
    const nextKey = next.platforms.find((item) => item.preset === "deepseek")?.apiKey ?? "";
    if (previousKey !== nextKey) this.#clearDeepSeekBalance();
  }

  async #refreshDeepSeekModels(platform, signal) {
    this.#setOperation({
      state: "loading",
      phase: "models",
      platformId: platform.id,
      message: "正在读取 DeepSeek 可用模型",
    });
    const url = new URL("models", DEEPSEEK_PRESET_BASE_URL);
    let response;
    try {
      response = await this.fetchImpl(url, {
        method: "GET", redirect: "error",
        headers: { Authorization: `Bearer ${platform.apiKey}` },
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      });
    } catch (error) {
      throw new Error(`DeepSeek 模型列表读取失败：${redactSecret(error.message, platform.apiKey)}`);
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = payload?.error?.message ?? payload?.message ?? `HTTP ${response.status}`;
      throw new Error(`DeepSeek 模型列表读取失败：${redactSecret(detail, platform.apiKey)}`);
    }
    const ids = canonicalDeepSeekModelIds((Array.isArray(payload?.data) ? payload.data : [])
      .map((item) => String(item?.id ?? "").trim())
      .filter(Boolean));
    if (ids.length === 0) throw new Error("DeepSeek 模型列表为空，未找到当前 Key 可用的模型");
    const previous = new Map(platform.models.map((model) => [model.id, model]));
    const previousCanonical = deepSeekCanonicalPrevious(previous);
    return {
      ...platform,
      models: ids.map((id) => deepSeekPresetModel(
        id,
        previous.get(id) ?? (id === DEEPSEEK_CANONICAL_MODEL_ID ? previousCanonical : null),
      )),
      modelsUpdatedAt: this.now(),
    };
  }

  #setOperation(operation) {
    this.operation = operation ? { ...operation } : null;
    this.#notifyChange();
  }

  #notifyChange() {
    for (const listener of this.changeListeners) {
      try {
        listener(this.getViewModel());
      } catch {
        // 状态观察者不能中断模型检测。
      }
    }
  }

  #clearDeepSeekBalance() {
    this.deepSeekBalanceRequestGeneration += 1;
    this.deepSeekBalanceController?.abort();
    this.deepSeekBalanceController = null;
    this.deepSeekBalance = null;
    this.deepSeekBalanceUpdatedAt = null;
    this.deepSeekBalanceError = null;
    this.deepSeekBalanceRefreshing = false;
  }

  async #persist(settings = this.settings) {
    await writeJson(this.settingsPath, {
      version: STORE_VERSION,
      generation: settings.generation,
      platforms: settings.platforms,
      detectionReports: settings.detectionReports ?? [],
    });
  }
}

function normalizeSettings(value) {
  if (value && (value.version !== STORE_VERSION || !Array.isArray(value.platforms))) throw new Error("模型设置版本不兼容");
  const savedPlatforms = Array.isArray(value?.platforms)
    ? value.platforms.map((platform) => normalizePlatformInput(platform, { requireId: true }))
    : [];
  const savedPreset = savedPlatforms.find((platform) => platform.preset === "deepseek" || platform.id === DEEPSEEK_PRESET_ID);
  const platforms = [
    normalizeDeepSeekPreset(savedPreset),
    ...savedPlatforms.filter((platform) => platform !== savedPreset),
  ];
  if (new Set(platforms.map(p => p.id.replaceAll("-", "").toLowerCase())).size !== platforms.length) {
    throw new Error("供应商标识重复");
  }
  for (const platform of platforms) {
    platform.revision = value?.platforms?.find(item => item.id === platform.id)?.revision ?? 0;
    for (const model of platform.models) {
      if (model.compatibility.status === "verified" &&
          !isCurrentDetection(model.compatibility, compatibilityTargetFingerprint(platform, model))) {
        model.compatibility = normalizeCompatibility({ status: "pending" });
      }
    }
  }
  return {
    generation: Number.isInteger(value?.generation) && value.generation >= 0
      ? value.generation
      : 0,
    platforms,
    detectionReports: Array.isArray(value?.detectionReports) ? value.detectionReports.filter(report =>
      report && ["passed", "failed"].includes(report.status) && typeof report.targetFingerprint === "string") : [],
  };
}

function normalizePlatformInput(value, { requireId = false } = {}) {
  if (value?.preset === "deepseek" || value?.id === DEEPSEEK_PRESET_ID) {
    return normalizeDeepSeekPreset(value);
  }
  const id = String(value?.id ?? "").trim();
  if (requireId && !id) throw new Error("平台 ID 为空");
  if (id && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error("平台 ID 格式不正确");
  }
  const name = requiredText(value?.name, "平台名称");
  const baseUrl = normalizeBaseUrl(value?.baseUrl);
  const apiKey = String(value?.apiKey ?? "").trim();
  const enabled = Boolean(value?.enabled);
  const models = Array.isArray(value?.models)
    ? value.models.map(normalizeModelInput)
    : [];
  if (enabled && !apiKey) throw new Error("启用平台前必须填写 API Key");
  if (models.length === 0) throw new Error("每个平台至少需要添加一个模型");
  if (enabled && !models.some(model => model.selected)) throw new Error("启用平台前至少选择一个模型");
  if (new Set(models.map(m => m.id)).size !== models.length) throw new Error("同一平台不能重复添加模型 ID");
  return { id, name, baseUrl, apiKey, enabled, models };
}

function normalizeDeepSeekPreset(value = null) {
  const apiKey = String(value?.apiKey ?? "").trim();
  const enabled = Boolean(value?.enabled);
  if (enabled && !apiKey) throw new Error("启用 DeepSeek 前必须填写 API Key");
  const sourceModels = Array.isArray(value?.models) && value.models.length
    ? value.models
    : DEEPSEEK_PRESET_MODELS.map((id) => ({ id }));
  const previous = new Map(sourceModels.map((model) => [String(model?.id ?? "").trim(), model]));
  const previousCanonical = deepSeekCanonicalPrevious(previous);
  const models = canonicalDeepSeekModelIds(sourceModels.map((model) => model?.id))
    .map((id) => deepSeekPresetModel(
      id,
      previous.get(id) ?? (id === DEEPSEEK_CANONICAL_MODEL_ID ? previousCanonical : null),
    ));
  if (enabled && !models.some((model) => model.selected !== false)) {
    throw new Error("启用 DeepSeek 前至少选择一个模型");
  }
  return {
    id: DEEPSEEK_PRESET_ID,
    preset: "deepseek",
    name: DEEPSEEK_PRESET_NAME,
    baseUrl: DEEPSEEK_PRESET_BASE_URL,
    apiKey,
    enabled,
    models,
    modelsUpdatedAt: Number.isFinite(Number(value?.modelsUpdatedAt))
      ? Number(value.modelsUpdatedAt)
      : null,
  };
}

function deepSeekCanonicalPrevious(previous) {
  const candidates = DEEPSEEK_FLASH_MODEL_IDS
    .map((modelId) => previous.get(modelId))
    .filter(Boolean);
  if (candidates.length === 0) return null;
  const preferred = previous.get(DEEPSEEK_CANONICAL_MODEL_ID) ?? candidates[0];
  return {
    ...preferred,
    id: DEEPSEEK_CANONICAL_MODEL_ID,
    selected: candidates.some((model) => model.selected !== false),
  };
}

function deepSeekPresetModel(idValue, previous = null) {
  const id = requiredText(idValue, "DeepSeek 模型 ID");
  const profile = deepSeekModelProfile(id);
  const hasDetectedReasoning = Array.isArray(previous?.reasoningEfforts);
  const model = normalizeModelInput({
    id,
    displayName: profile?.displayName ?? previous?.displayName ?? id,
    contextWindow: previous?.contextWindow || profile?.contextWindow || DEFAULT_CONTEXT_WINDOW,
    compatibility: previous?.compatibility,
    reasoningEfforts: hasDetectedReasoning
      ? previous.reasoningEfforts
      : ["low", "high", "max"],
    defaultReasoningEffort: hasDetectedReasoning
      ? previous.defaultReasoningEffort
      : "high",
    selected: previous?.selected !== false,
  });
  return profile
    ? {
        ...model,
        releaseName: profile.releaseName,
        documentedSupportsImage: profile.supportsImage,
        canonical: profile.canonical,
      }
    : model;
}

function normalizeModelInput(value) {
  const id = requiredText(value?.id, "模型 ID");
  const displayName = String(value?.displayName ?? "").trim() || id;
  const contextWindow = value?.contextWindow == null || value.contextWindow === ""
    ? DEFAULT_CONTEXT_WINDOW
    : positiveInteger(value.contextWindow);
  if (!contextWindow) throw new Error(`${id} 的上下文窗口必须是正整数`);
  const rawReasoningEfforts = Array.isArray(value?.reasoningEfforts)
    ? value.reasoningEfforts.map((effort) => String(effort ?? "").trim()).filter(Boolean)
    : [];
  const unsupportedEffort = rawReasoningEfforts.find(
    (effort) => !REASONING_EFFORTS.includes(effort),
  );
  if (unsupportedEffort) throw new Error(`${id} 的推理强度不受支持：${unsupportedEffort}`);
  const reasoningEfforts = [...new Set(rawReasoningEfforts)];
  let defaultReasoningEffort = String(value?.defaultReasoningEffort ?? "").trim();
  if (reasoningEfforts.length === 0) defaultReasoningEffort = "";
  else if (!defaultReasoningEffort) [defaultReasoningEffort] = reasoningEfforts;
  if (defaultReasoningEffort && !reasoningEfforts.includes(defaultReasoningEffort)) {
    throw new Error(`${id} 的默认推理强度必须包含在已启用档位中`);
  }
  return {
    id,
    displayName,
    contextWindow,
    selected: value?.selected !== false,
    compatibility: normalizeCompatibility(value?.compatibility, value),
    reasoningEfforts,
    defaultReasoningEffort,
  };
}

function normalizeBaseUrl(value) {
  const raw = requiredText(value, "API Base URL");
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("API Base URL 格式不正确");
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error("API Base URL 仅支持 http 或 https");
  }
  if (url.username || url.password) throw new Error("地址不能包含凭据");
  if (url.search || url.hash) throw new Error("API Base URL 不能包含查询参数或片段");
  if (/\/(responses|chat\/completions)\/?$/i.test(url.pathname)) {
    throw new Error("API Base URL 请填写接口前缀，例如 https://example.com/v1，不要填写 /responses");
  }
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/`;
  return url.toString();
}

export function createCatalogModel(platform, model, priority) {
  const contextWindow = model.contextWindow;
  const currentProbe = model.compatibility?.status === "manual" ||
    model.compatibility?.probeVersion === MODEL_CAPABILITY_PROBE_VERSION &&
    model.compatibility?.status === "verified";
  const currentImageStatus = currentProbe
    ? model.compatibility.imageStatus
    : null;
  const supportsImage = currentProbe
    ? currentImageStatus === "supported"
    : model.documentedSupportsImage === true || Boolean(model.supportsImage);
  const hostedWebSearch = currentProbe &&
    model.compatibility?.capabilities?.hostedTools?.web_search === "native";
  const catalog = {
    ...modelTemplate,
    slug: model.id,
    display_name: model.displayName,
    description: `${model.releaseName || model.displayName} · ${platform.name} ${model.compatibility?.protocol === "chat" ? "Chat 兼容" : "Responses API"}`,
    context_window: contextWindow,
    max_context_window: contextWindow,
    auto_compact_token_limit: Math.max(1, Math.floor(contextWindow * 0.9)),
    input_modalities: supportsImage ? ["text", "image"] : ["text"],
    supports_image_detail_original: supportsImage,
    supported_reasoning_levels: model.reasoningEfforts.map((effort) => ({
      effort,
      description: REASONING_DESCRIPTIONS[effort],
    })),
    // 没有配置档位时保留目录所需的结构值，兼容进程不向平台发送 effort。
    default_reasoning_level: model.defaultReasoningEffort || "low",
    default_reasoning_summary: "none",
    supports_reasoning_summaries: false,
    supports_search_tool: hostedWebSearch,
    supports_parallel_tool_calls:
      model.compatibility?.capabilities?.parallelTools === "native",
    visibility: "list",
    supported_in_api: true,
    upgrade: null,
    priority,
  };
  if (!hostedWebSearch) delete catalog.web_search_tool_type;
  return catalog;
}

function requiredText(value, label) {
  const text = String(value ?? "").trim();
  if (!text) throw new Error(`${label}不能为空`);
  return text;
}

function positiveInteger(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function normalizeDetectedReasoningEfforts(value) {
  if (!Array.isArray(value)) return [];
  return REASONING_EFFORTS.filter((effort) => value.includes(effort) && effort !== "none");
}

function selectDetectedDefaultReasoningEffort(efforts, previous) {
  if (efforts.length === 0) return "";
  if (efforts.includes(previous)) return previous;
  if (efforts.includes("high")) return "high";
  return efforts[0];
}

function redactSecret(value, secret) {
  const text = String(value ?? "未知错误");
  return secret ? text.replaceAll(secret, "[REDACTED]") : text;
}

function cloneModel(model) {
  return {
    ...model,
    compatibility: model.compatibility ? {
      ...model.compatibility,
      routes: model.compatibility.routes ? { ...model.compatibility.routes } : null,
      capabilities: cloneCapabilities(model.compatibility.capabilities),
    } : null,
    reasoningEfforts: [...(model.reasoningEfforts ?? [])],
  };
}

function normalizeCompatibility(value, legacyModel = null) {
  let status = ["pending", "legacy", "verified", "manual"].includes(value?.status)
    ? value.status
    : legacyModel && (Object.hasOwn(legacyModel, "supportsImage") || Object.hasOwn(legacyModel, "chatCompatibility"))
      ? "legacy"
      : "pending";
  const legacyProtocol = legacyModel?.chatCompatibility ? "chat" : "responses";
  const protocol = ["responses", "chat"].includes(value?.protocol)
    ? value.protocol
    : status === "legacy" ? legacyProtocol : null;
  const historyMode = ["responses-full", "reasoning-text-only", "chat"].includes(value?.historyMode)
    ? value.historyMode
    : protocol === "chat" ? "chat" : status === "legacy" ? "responses-full" : null;
  let supportsImage = typeof value?.supportsImage === "boolean"
    ? value.supportsImage
    : status === "legacy" ? Boolean(legacyModel?.supportsImage) : null;
  let imageStatus = ["supported", "unsupported", "inconclusive"].includes(value?.imageStatus)
    ? value.imageStatus
    : supportsImage === true ? "supported" : supportsImage === false ? "unsupported" : "inconclusive";
  let imageDetail = typeof value?.imageDetail === "string" ? value.imageDetail : null;
  let probeVersion = Number.isInteger(value?.probeVersion) ? value.probeVersion : 0;
  if (probeVersion === 4) {
    if (imageStatus === "inconclusive" && /图片请求已被接受/.test(imageDetail ?? "")) {
      imageStatus = "unsupported";
      supportsImage = false;
      imageDetail = "图片请求已成功，但模型未识别图片内容";
    }
    if (["supported", "unsupported"].includes(imageStatus)) {
      probeVersion = 5;
    }
  }
  if (imageStatus === "supported") supportsImage = true;
  else if (imageStatus === "unsupported") supportsImage = false;
  else if (imageStatus === "inconclusive") supportsImage = null;
  const toolContinuation = value?.toolContinuation === true
    ? true
    : value?.toolContinuation === false ? false : null;
  const checkedAt = Number.isFinite(Number(value?.checkedAt)) ? Number(value.checkedAt) : null;
  const targetFingerprint = typeof value?.targetFingerprint === "string"
    ? value.targetFingerprint
    : null;
  const routes = protocol ? {
    default: protocol,
    imageInput: ["responses", "chat"].includes(value?.routes?.imageInput)
      ? value.routes.imageInput
      : protocol,
  } : null;
  const capabilities = normalizeCapabilities(value?.capabilities, {
    protocol,
    historyMode,
    imageStatus,
    legacyVerified: probeVersion > 0,
  });
  const codexConformance = ["passed", "failed", "inconclusive"].includes(value?.codexConformance)
    ? value.codexConformance
    : "inconclusive";
  const verifiedShape = ["responses", "chat"].includes(protocol)
    && routes?.default === protocol
    && ["responses", "chat"].includes(routes?.imageInput)
    && toolContinuation === true
    && checkedAt != null
    && probeVersion > 0
    && targetFingerprint
    && codexConformance === "passed"
    && capabilities.streaming === "native"
    && capabilities.functionTools === "native"
    && ["native", "bridged"].includes(capabilities.customTools)
    && ["native", "bridged"].includes(capabilities.namespaceTools)
    && Array.isArray(capabilities.nativeCustomTools);
  if (status === "verified" &&
    (!verifiedShape || probeVersion !== MODEL_CAPABILITY_PROBE_VERSION)) {
    status = "pending";
  }
  return {
    status,
    protocol,
    routes,
    historyMode,
    toolContinuation,
    supportsImage,
    imageStatus,
    imageDetail,
    warnings: Array.isArray(value?.warnings) ? value.warnings.filter(item => typeof item === "string") : [],
    capabilities,
    codexConformance,
    checkedAt,
    probeVersion,
    targetFingerprint,
  };
}

function normalizeCapabilities(value, {
  protocol,
  historyMode,
  imageStatus,
  legacyVerified = false,
} = {}) {
  const capability = (candidate, fallback = "inconclusive") =>
    ["native", "bridged", "unsupported", "inconclusive"].includes(candidate)
      ? candidate
      : fallback;
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const sourceTransport = source.transport && typeof source.transport === "object"
    ? source.transport
    : {};
  const sourceHosted = source.hostedTools && typeof source.hostedTools === "object"
    ? source.hostedTools
    : {};
  const hostedTools = {};
  for (const [type, state] of Object.entries(sourceHosted)) {
    if (/^[a-z][a-z0-9_.-]{0,63}$/i.test(type)) hostedTools[type] = capability(state);
  }
  if (!Object.hasOwn(hostedTools, "web_search")) hostedTools.web_search = "inconclusive";
  const legacyFunction = legacyVerified ? "native" : "inconclusive";
  const nativeCustomTools = Array.isArray(source.nativeCustomTools)
    ? [...new Set(source.nativeCustomTools.filter((name) =>
        name === "*" || /^[a-zA-Z0-9_.-]{1,64}$/.test(name)))]
    : [];
  return {
    transport: {
      responses: capability(sourceTransport.responses,
        legacyVerified && protocol === "responses" ? "native" : "inconclusive"),
      chat: capability(sourceTransport.chat,
        legacyVerified && protocol === "chat" ? "native" : "inconclusive"),
    },
    streaming: capability(source.streaming),
    functionTools: capability(source.functionTools, legacyFunction),
    customTools: capability(source.customTools),
    namespaceTools: capability(source.namespaceTools),
    nativeCustomTools,
    parallelTools: capability(source.parallelTools),
    toolChoice: capability(source.toolChoice),
    reasoning: capability(source.reasoning),
    reasoningToolChoice: source.reasoningToolChoice === "auto-only"
      ? "auto-only"
      : capability(source.reasoningToolChoice),
    reasoningHistory: capability(source.reasoningHistory,
      historyMode === "responses-full" && legacyVerified ? "native" :
        historyMode && legacyVerified ? "bridged" : "inconclusive"),
    imageInput: capability(source.imageInput,
      imageStatus === "supported" ? "native" :
        imageStatus === "unsupported" ? "unsupported" : "inconclusive"),
    hostedTools,
  };
}

function cloneCapabilities(value) {
  if (!value || typeof value !== "object") return value ?? null;
  return {
    ...value,
    transport: value.transport ? { ...value.transport } : null,
    hostedTools: value.hostedTools ? { ...value.hostedTools } : {},
    nativeCustomTools: Array.isArray(value.nativeCustomTools)
      ? [...value.nativeCustomTools]
      : [],
  };
}

function compatibilityTargetFingerprint(platform, model) {
  return createHash("sha256")
    .update(platform.baseUrl)
    .update("\0")
    .update(platform.apiKey)
    .update("\0")
    .update(model.id)
    .digest("hex");
}

function isCurrentDetection(compatibility, targetFingerprint) {
  return compatibility?.status === "verified"
    && compatibility.probeVersion === MODEL_CAPABILITY_PROBE_VERSION
    && compatibility.targetFingerprint === targetFingerprint;
}

function clonePlatform(platform) {
  return { ...platform, models: platform.models.map(cloneModel) };
}
