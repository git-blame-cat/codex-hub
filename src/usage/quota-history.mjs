import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

const RESET_TOLERANCE = 10 * 60000;
const MAX_SAMPLE_GAP = 5 * 60000;

// 额度与订阅接口对同一套餐的命名不同。只在比较时归一，保留原始快照和未知套餐的区别。
function planKey(plan) {
  const raw = String(plan ?? "").trim().toLowerCase();
  const matched = /^(?:chatgpt)?(plus|pro|team|business|enterprise|free)(?:plan)?$/.exec(raw.replace(/[_\s-]/g, ""));
  return matched?.[1] ?? raw;
}

// 仅在连续确认同一官方登录的区间内关联本机响应。百分比未变时保留上次下降的
// 起点，避免整数舍入吞掉小额请求。区间按 (from, to] 查询，晚到的日志可重新归账。
function observe(previous, sample, ownerSince) {
  const { at, remaining, reset, plan } = sample;
  if (previous && at <= (previous.pending?.at ?? previous.at)) return null;
  const waiting = previous?.remaining === 100;
  const rollover = previous && !waiting && (at >= previous.reset || remaining > previous.remaining);
  if (!previous || planKey(previous.plan) !== planKey(plan) || rollover) {
    return { ...sample, start: at, initial: remaining, baseline: at, intervals: [] };
  }
  if (!waiting && Math.abs(reset - previous.reset) > RESET_TOLERANCE) {
    // 重置时间偶尔跳动，连续两次一致才切换。保留首次新周期读数。
    if (!previous.pending || Math.abs(previous.pending.reset - reset) > RESET_TOLERANCE) {
      return { ...previous, pending: sample };
    }
    const first = observe(null, previous.pending, ownerSince);
    return observe(first, sample, ownerSince) ?? first;
  }
  const cycle = { ...previous, ...sample, pending: null };
  if (previous.at < ownerSince || at - previous.at > MAX_SAMPLE_GAP) {
    if (!waiting && previous.remaining > 0) cycle.interrupted = true;
    cycle.baseline = at;
  } else if (remaining < previous.remaining) {
    cycle.intervals.push([previous.baseline, at, previous.remaining - remaining]);
    cycle.baseline = at;
  }
  return cycle;
}

// 同一账号共用各窗口的耗尽时段。即使某条历史被隐藏，也不能把这段用量算回套餐。
function exhaustedPeriods(cycles) {
  const next = new Map(), periods = [];
  for (const { minutes, start, reset, remaining, intervals, initial, baseline } of cycles) {
    const end = Math.min(reset, next.get(minutes) ?? Infinity);
    next.set(minutes, start);
    if (remaining !== 0) continue;
    const from = initial === 0 ? start : intervals.at(-1)?.[1] ?? baseline;
    periods.push({ from, end });
  }
  return periods;
}

function measure(cycle, read) {
  const { id, minutes, plan, start, at, initial, remaining, reset } = cycle;
  const row = { id, minutes, plan, start, at, initial, remaining, reset,
    amount: 0, tokens: 0, covered: 0, cached: 0, drop: 0, calls: 0, unpriced: 0 };
  for (const [from, to, drop] of cycle.intervals) {
    const usage = read(from, to);
    if (!usage) continue;
    for (const key of ["amount", "tokens", "covered", "cached", "calls", "unpriced"]) row[key] += usage[key];
    row.drop += drop;
  }
  const threshold = minutes === 10_079 || minutes === 10_080 ? 5 : 10;
  if (row.drop >= threshold && row.amount > 0 && row.tokens > 0 && !row.unpriced) {
    row.full = row.amount * 100 / row.drop;
    row.fullTokens = Math.round(row.tokens * 100 / row.drop);
    row.actual = row.drop === 100 && !cycle.interrupted;
  }
  // 已确认归属、尚未引起百分比变化的用量只展示，不纳入满额推算的分子。
  if (cycle.baseline < at) row.pendingUsage = read(cycle.baseline, at);
  return row;
}

function reference(current, history) {
  const live = current.active && current.full ? current : null;
  const actual = history.find(row => row.actual);
  if (actual && !live?.actual) {
    const diverged = live && ((live.drop >= 15 && Math.abs(live.full / actual.full - 1) > 0.25) ||
      (live.remaining > 5 && live.amount > actual.full * 1.15));
    return diverged ? { base: live, previousFull: actual.full } : { base: actual };
  }
  return { base: live ?? history.find(row => row.full) };
}

export class QuotaHistory {
  cache = new Map();
  lastSample = 0;

  constructor(ledger) {
    this.ledger = ledger;
    // 点数和套餐混用时无法拆分官方降幅，整段不参与推算。
    this.read = ledger.db.prepare("SELECT count(*) calls, count(*)-count(amount) unpriced, total(amount) amount," +
      " total(tokens) tokens, total(covered) covered, total(cached) cached FROM responses WHERE at>:start AND at<=:end" +
      " HAVING count(*)>0 AND NOT EXISTS (SELECT 1 FROM credit_spend WHERE at>:start AND at<=:end)");
    this.db = new DatabaseSync(join(ledger.profile.usage, "quota-history-1.sqlite"));
    this.db.exec("CREATE TABLE IF NOT EXISTS cycles(account TEXT, minutes INTEGER, start INTEGER, value TEXT," +
      " PRIMARY KEY(account, minutes, start))");
    // 删除仅影响历史展示和满额参考，保留原始观测与响应账目。
    this.db.exec("CREATE TABLE IF NOT EXISTS dismissed_v1(account TEXT, minutes INTEGER, start INTEGER," +
      " PRIMARY KEY(account, minutes, start))");
    this.select = this.db.prepare("SELECT value, d.start IS NOT NULL AS dismissed FROM cycles LEFT JOIN dismissed_v1 d USING(account,minutes,start)" +
      " WHERE cycles.account=? ORDER BY cycles.start DESC");
    this.latest = this.db.prepare("SELECT value FROM cycles WHERE account=? AND minutes=? ORDER BY start DESC LIMIT 1");
    this.save = this.db.prepare("INSERT OR REPLACE INTO cycles VALUES (?,?,?,?)");
    this.prune = this.db.prepare("DELETE FROM cycles WHERE account=? AND minutes=? AND start < " +
      "(SELECT start FROM cycles WHERE account=? AND minutes=? ORDER BY start DESC LIMIT 1 OFFSET 119)");
    this.accounts = [];
  }

  update({ accounts, owner }) {
    if (owner !== this.owner) {
      this.owner = owner;
      this.ownerSince = Date.now();
    }
    this.accounts = accounts;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const { id, at, plan, windows } of accounts) {
        for (const { windowDurationMins: minutes, remainingPercent: remaining, resetsAt } of windows) {
          const reset = resetsAt * 1000;
          if (!(at > 0 && reset > at && Number.isSafeInteger(minutes) && minutes > 0 &&
              Number.isFinite(remaining) && remaining >= 0 && remaining <= 100)) continue;
          this.lastSample = Math.max(this.lastSample, at);
          const saved = this.latest.get(id, minutes);
          const previous = saved && JSON.parse(saved.value);
          const sample = { id, minutes, plan, at, remaining, reset };
          const cycle = observe(previous, sample, owner === id ? this.ownerSince : Infinity);
          if (!cycle) continue;
          this.save.run(id, minutes, cycle.start, JSON.stringify(cycle));
          if (previous && previous.start !== cycle.start) this.prune.run(id, minutes, id, minutes);
        }
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  dismiss({ account, minutes, start }) {
    if (!Number.isSafeInteger(minutes) || !Number.isSafeInteger(start) ||
        !this.accounts.some(item => item.id === account)) throw new Error("无效的额度记录");
    const row = this.view().rows.find(item => item.id === account && item.minutes === minutes && item.start === start);
    if (row && !row.active) {
      this.db.prepare("INSERT OR IGNORE INTO dismissed_v1 VALUES (?,?,?)").run(account, minutes, start);
    }
  }

  view() {
    const rows = [], capacities = [], cache = new Map();
    const now = Date.now();
    for (const { id, plan, windows } of this.accounts) {
      const cycles = this.select.all(id).map(item => ({ ...JSON.parse(item.value), dismissed: item.dismissed }));
      const exhausted = exhaustedPeriods(cycles);
      // 历史和当前待结算用量共用同一套套餐判定。
      const planUsage = (from, to) => {
        if (exhausted.some(period => from < period.end && to > period.from)) return null;
        const key = from + ":" + to;
        // 只缓存与账号无关的响应账目。迟到的响应和扣点记录都会触发重算。
        const usage = to < this.ledger.changedFrom && this.cache.has(key)
          ? this.cache.get(key) : this.read.get({ start: from, end: to });
        cache.set(key, usage);
        return usage;
      };
      const history = cycles.filter(cycle => !cycle.dismissed).map(cycle => measure(cycle, planUsage));
      for (const window of windows) {
        const minutes = window.windowDurationMins;
        const key = planKey(plan);
        const matching = history.filter(row => row.minutes === minutes && planKey(row.plan) === key);
        const current = matching[0];
        if (!current) continue;
        current.active = current.reset > now;
        const cap = { id, minutes, current: current.active ? current : null, ...reference(current, matching) };
        if (cap.current && current.pendingUsage?.calls) {
          cap.current = { ...current };
          for (const key of ["amount", "tokens", "covered", "cached", "calls", "unpriced"]) {
            cap.current[key] += current.pendingUsage[key];
          }
        }
        capacities.push(cap);
      }
      rows.push(...history.filter(row => row.full));
    }
    this.cache = cache;
    this.ledger.changedFrom = Infinity;
    return { rows: rows.sort((a, b) => b.at - a.at), capacities };
  }

  close() { this.db.close(); }
}
