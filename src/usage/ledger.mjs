import { DatabaseSync } from "node:sqlite";
import { existsSync, renameSync } from "node:fs";
import { open, readdir, lstat } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { setImmediate as yieldIO } from "node:timers/promises";
import { readJson, writeJson } from "../platform.mjs";
import { hash } from "../instances/local.mjs";
import { ToolStarts } from "./tool-starts.mjs";
import { updateOutputSpeed } from "../token-usage/generation.mjs";
import { processRolloutRecord } from "../token-usage/rollout-records.mjs";
import { readRolloutSessionMetadata } from "../token-usage/rollout-files.mjs";
import { applySubagentMetadata } from "../token-usage/subagents.mjs";
import { calculateTurnCost } from "../token-usage/turns.mjs";
import { buildUsageViewModel } from "../token-usage/display.mjs";
import { CACHE_VERSION, MAX_VIEW_TURNS } from "../token-usage/contract.mjs";

async function discover(root, depth = 0, paths = []) {
  let entries;
  try { entries = await readdir(root, { withFileTypes: true }); }
  catch (error) { if (error.code === "ENOENT") return paths; throw error; }
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (depth < 3 && entry.isDirectory() && /^\d+$/.test(entry.name)) {
      await discover(path, depth + 1, paths);
    } else if (entry.isFile() && /^rollout-.*\.jsonl$/.test(entry.name)) paths.push(path);
  }
  return paths;
}

export class Ledger {
  changedFrom = Infinity;

  constructor(profile, pricing, preset) {
    this.profile = profile;
    this.pricing = pricing;
    this.preset = preset;
    this.root = join(profile.home, "sessions");
    const file = join(profile.usage, "ledger-" + CACHE_VERSION + ".sqlite");
    // 37 版的响应价格不变。保留已移走日志的账目，可读日志沿用原有重建流程补齐点数记录。
    const previous = join(profile.usage, "ledger-37.sqlite");
    if (CACHE_VERSION === 38 && !existsSync(file) && existsSync(previous)) {
      const temporary = file + "." + process.pid;
      const source = new DatabaseSync(previous, { readOnly: true });
      try { source.prepare("VACUUM INTO ?").run(temporary); }
      finally { source.close(); }
      renameSync(temporary, file);
    }
    this.db = new DatabaseSync(file);
    this.db.exec("CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY, state TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS turns(id TEXT PRIMARY KEY, path TEXT, value TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS responses(id TEXT PRIMARY KEY, turn_id TEXT, path TEXT," +
      " at INTEGER, model TEXT, input INTEGER, cached INTEGER, output INTEGER, tokens INTEGER," +
      " covered INTEGER, amount REAL, minimum REAL);" +
      "CREATE INDEX IF NOT EXISTS response_time ON responses(at);" +
      "CREATE TABLE IF NOT EXISTS credit_spend(path TEXT, at INTEGER, PRIMARY KEY(at,path))");
    this.creditSpend = this.db.prepare("INSERT OR IGNORE INTO credit_spend VALUES (?,?)");
    this.toolStarts = new ToolStarts(profile, this.db);
    this.turns = new Map(this.db.prepare("SELECT id,value FROM turns").all().map(row => [row.id, JSON.parse(row.value)]));
    this.metadata = new Map();
    this.pending = new Map();
    for (const row of this.db.prepare("SELECT state FROM files").all()) {
      const file = JSON.parse(row.state);
      this.metadata.set(file.threadId, file.meta);
      if (file.incomplete) this.warning = "部分用量待核对";
      if (file.pending?.length) this.pending.set(file.path, file.pending);
    }
  }

  async scan(paths) {
    const baseline = join(this.profile.dir, "usage-start.json");
    if (!this.since) {
      this.since = await readJson(baseline);
      if (!this.since) {
        this.since = Date.now();
        await writeJson(baseline, this.since);
      }
    }
    const files = paths?.length ? paths : (await discover(this.root)).sort().reverse();
    let failed = false;
    if (!paths?.length) {
      this.visible = new Set(files.filter(path => this.threads?.some(id => path.endsWith(id + ".jsonl"))));
      if (this.visible.size) files.sort((a, b) => Number(this.visible.has(b)) - Number(this.visible.has(a)));
    }
    // 日志可能晚于响应写入，单独补齐计时，不重读文件、不重复入账。
    let changed = false;
    for (const id of this.toolStarts.refresh(this.since)) {
      const previous = this.turns.get(id);
      if (!previous?.generationDetails.length) continue;
      const turn = structuredClone(previous);
      this.measure(turn);
      this.db.prepare("UPDATE turns SET value=? WHERE id=?").run(JSON.stringify(turn), id);
      this.turns.set(id, turn);
      changed = true;
    }
    for (const path of files) {
      if (this.closed) return false;
      if (relative(this.root, resolve(path)).startsWith("..")) continue;
      try { changed = await this.consume(path) || changed; }
      catch (error) {
        if (error.code !== "ENOENT") failed = true;
      }
      await yieldIO();
    }
    if (failed || !paths?.length) {
      changed ||= this.failed !== failed;
      this.failed = failed;
    }
    return changed;
  }

  measure(turn) {
    updateOutputSpeed(turn, this.toolStarts.read.all(turn.threadId, turn.turnId));
  }

  async consume(path) {
    const info = await lstat(path);
    // 旧对话续聊也会更新文件，只跳过接入后完全没有变化的日志。
    if (!info.isFile() || info.mtimeMs < this.since) return false;
    const saved = this.db.prepare("SELECT state FROM files WHERE path=?").get(path);
    let state = saved && JSON.parse(saved.state);
    let reconcile = false;
    // 兼容进程与桌面各自落盘。迟到的元数据到达后按原文件重建，避免把缺失当成零。
    for (const id of this.pending.get(path) ?? []) {
      if (await readJson(join(this.profile.usage, id + ".json"))) { reconcile = true; break; }
    }
    const replaced = state && (reconcile || (this.profile.id === "official" && state.creditBalance === undefined) ||
      state.ino !== info.ino || state.offset > info.size ||
      (state.offset === info.size && state.mtime !== info.mtimeMs));
    if (!state || replaced) {
      const meta = await readRolloutSessionMetadata(path);
      if (!meta || !Number.isFinite(meta.started)) return false;
      meta.showCumulative = meta.started >= this.since;
      state = { path, meta, threadId: meta.threadId, ino: info.ino, offset: 0, creditBalance: null };
    }
    if (!replaced && state.offset === info.size) return false;
    const file = await open(path, "r");
    let changed = false;
    try {
      // 只提交换行符以前的完整记录。半行不进缓存，下次从已提交的位置继续读。
      let size = 1024 * 1024;
      let reset = replaced;
      while (!this.closed && state.offset < info.size) {
        const buffer = Buffer.allocUnsafe(Math.min(size, info.size - state.offset));
        const { bytesRead } = await file.read(buffer, 0, buffer.length, state.offset);
        const end = buffer.subarray(0, bytesRead).lastIndexOf(10) + 1;
        if (!end) {
          if (bytesRead < size || !bytesRead) break;
          if (size >= 128 * 1024 * 1024) throw new Error("用量记录过大");
          size *= 2;
          continue;
        }
        const records = [];
        for (const line of buffer.toString("utf8", 0, end).split("\n")) {
          if (!line.trim()) continue;
          let record;
          try { record = JSON.parse(line); } catch { state.incomplete = true; continue; }
          // 按记录时间划界。旧会话保留接入后的每一轮，不回算之前的响应。
          if (!state.meta.showCumulative && Date.parse(record.timestamp) < this.since) continue;
          if (record.type === "token_usage_record" && record.payload?.response_id && this.profile.id !== "official") {
            record.observation = await readJson(join(this.profile.usage, hash(String(record.payload.response_id).trim()) + ".json"));
          }
          records.push(record);
        }
        if (this.closed) break;
        state.offset += end;
        state.mtime = info.mtimeMs;
        this.commit(records, state, reset);
        changed = true;
        reset = false;
        size = 1024 * 1024;
        await yieldIO();
      }
      if (reset && !this.closed) { this.commit([], state, true); changed = true; }
    } finally { await file.close(); }
    return changed;
  }

  commit(records, state, reset) {
    const db = this.db;
    let changedFrom = reset ? 0 : Infinity;
    const changes = new Map();
    const removed = new Set();
    db.exec("BEGIN IMMEDIATE");
    try {
      if (reset) {
        for (const row of db.prepare("SELECT id FROM turns WHERE path=?").all(state.path)) removed.add(row.id);
        db.prepare("DELETE FROM turns WHERE path=?").run(state.path);
        db.prepare("DELETE FROM responses WHERE path=?").run(state.path);
        db.prepare("DELETE FROM credit_spend WHERE path=?").run(state.path);
      }
      const claim = db.prepare("INSERT OR IGNORE INTO responses(id,turn_id,path) VALUES (?,?,?)");
      const detail = db.prepare("UPDATE responses SET at=?,model=?,input=?,cached=?,output=?,tokens=?,covered=?,amount=?,minimum=? WHERE id=?");
      for (const record of records) {
        const p = record.payload;
        if (!p || record.type === "session_meta") continue;
        const timestamp = Date.parse(record.timestamp);
        if (!Number.isFinite(timestamp)) { state.incomplete = true; continue; }
        // 分叉可能携带父会话的流水，不让副本抢占原响应。
        if (timestamp < state.meta.started || (p.thread_id && p.thread_id !== state.threadId)) continue;
        // 点数余额按原始精度比较，只记扣点时刻，不将余额换算成模型价格。
        if (this.profile.id === "official" && record.type === "event_msg" && p.type === "token_count") {
          const limits = p.rate_limits;
          const balance = Number(limits?.credits?.balance ?? NaN);
          const exhausted = limits?.primary?.used_percent >= 100 || limits?.secondary?.used_percent >= 100;
          if (exhausted && state.creditBalance > balance) {
            this.creditSpend.run(state.path, timestamp);
            changedFrom = Math.min(changedFrom, timestamp);
          }
          state.creditBalance = Number.isFinite(balance) ? balance : null;
        }
        const id = p.turn_id || p.internal_chat_message_metadata_passthrough?.turn_id || state.currentTurnId;
        if (!id || typeof id !== "string") continue;
        const previous = !removed.has(id) && this.turns.get(id);
        if (previous && previous.threadId !== state.threadId) {
          if (!state.meta.fork && record.type === "token_usage_record") state.incomplete = true;
          continue;
        }
        if (previous && !changes.has(id)) changes.set(id, structuredClone(previous));
        let response;
        if (record.type === "token_usage_record") {
          if (!p.response_id || !p.usage || !p.turn_id) { state.incomplete = true; continue; }
          response = hash(String(p.response_id).trim());
          if (p.usage.total_tokens == null && Number.isSafeInteger(p.usage.input_tokens) &&
              Number.isSafeInteger(p.usage.output_tokens)) p.usage.total_tokens = p.usage.input_tokens + p.usage.output_tokens;
          if (!claim.run(response, id, state.path).changes) {
            const prior = db.prepare("SELECT turn_id FROM responses WHERE id=?").get(response);
            if (prior.turn_id !== id) state.incomplete = true;
            const turn = changes.get(id);
            if (turn) delete turn.pendingOutput;
            continue;
          }
          if (record.observation?.model) p.model = record.observation.model;
          if (!record.observation && this.profile.id !== "official") {
            state.pending = [...(state.pending ?? []), response].slice(-64);
          }
        }
        state.currentTurnId = id;
        processRolloutRecord(record, state, changes);
        const turn = changes.get(id);
        if (turn && response) {
          const obs = record.observation;
          const { input_tokens: input, output_tokens: output, cached_input_tokens: cached } = p.usage;
          const valid = value => Number.isSafeInteger(value) && value >= 0;
          const verifiedInput = valid(input) && (this.profile.id === "official" ||
            (obs?.present?.input && obs.input === input));
          const verifiedOutput = valid(output) && (this.profile.id === "official" ||
            (obs?.present?.output && obs.output === output));
          const covered = verifiedInput && valid(cached) && cached <= input &&
            (this.profile.id === "official" || (obs?.present?.cached && obs.cached === cached));
          if (covered) {
            turn.coveredInput = (turn.coveredInput ?? 0) + input;
            turn.coveredCache = (turn.coveredCache ?? 0) + cached;
          } else turn.missingCache = true;
          const written = p.usage.cache_write_input_tokens ?? 0;
          const verified = verifiedInput && verifiedOutput && valid(written) && written + (cached ?? 0) <= input;
          if (!verified) turn.unverified = true;
          // 与响应去重、游标同一事务。保存原币金额，查询时再换汇。
          const model = turn.generationDetails.at(-1)?.model || "";
          changedFrom = Math.min(changedFrom, timestamp);
          const cost = verified && covered && this.canPrice(model) ? this.pricing.calculate(model, p.usage) : null;
          const amount = cost?.available ? cost.total : null;
          const minimum = cost?.currency === "CNY" ? this.pricing.toViewModel(cost).rangeCny.min : amount;
          detail.run(timestamp, model, valid(input) ? input : 0, covered ? cached : 0, valid(output) ? output : 0,
            valid(p.usage.total_tokens) ? p.usage.total_tokens : 0, covered ? input : 0, amount, minimum, response);
        }
      }
      const save = db.prepare("INSERT OR REPLACE INTO turns VALUES (?,?,?)");
      for (const [id, turn] of changes) {
        this.measure(turn);
        save.run(id, state.path, JSON.stringify(turn));
      }
      db.prepare("INSERT OR REPLACE INTO files VALUES (?,?)").run(state.path, JSON.stringify(state));
      db.exec("COMMIT");
      this.changedFrom = Math.min(this.changedFrom, changedFrom);
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    for (const id of removed) this.turns.delete(id);
    for (const [id, turn] of changes) this.turns.set(id, turn);
    this.metadata.set(state.threadId, state.meta);
    if (state.pending?.length) this.pending.set(state.path, state.pending);
    else this.pending.delete(state.path);
    if (state.incomplete) this.warning = "部分用量待核对";
  }

  canPrice(model) {
    if (this.profile.id !== "official" && this.preset !== "deepseek") return false;
    return /^deepseek-/.test(model) === (this.preset === "deepseek");
  }

  view(thread) {
    applySubagentMetadata({ turns: this.turns, rolloutMetadataByThread: this.metadata, loggedSubagentModelTransitions: new Set() });
    return buildUsageViewModel({
      pricingManager: this.pricing, turns: this.turns, rolloutMetadataByThread: this.metadata,
      maxViewTurns: MAX_VIEW_TURNS, viewThreadId: thread, initializing: false, error: this.failed ? "部分文件读取失败，已保留原账目" : this.warning ?? (this.pending.size ? "部分响应缺少上游读数，暂不计价" : null),
      getCachedTurnCost: turn => {
        if (turn.missingCache || turn.unverified) return null;
        // 不按裸模型名称套用其他平台的价格。
        if (turn.segments.some(segment => !this.canPrice(segment.model))) return null;
        return calculateTurnCost(turn, this.pricing);
      },
    });
  }

  close() {
    this.closed = true;
    this.db.close();
  }
}
