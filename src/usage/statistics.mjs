const HOUR = 3600000;
const DAY = 24 * HOUR;

function localDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return year >= 1970 && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}

function timeRange({ preset, from, to }, now, since) {
  const end = now + 1;
  if (preset === "all") return [since, end];
  if (preset === "5h") return [end - 5 * HOUR, end];
  if (preset === "custom") {
    const first = localDate(from), last = localDate(to);
    if (!first || !last || first > last || first > now) return null;
    return [+first, Math.min(end, last.setDate(last.getDate() + 1))];
  }
  if (!["today", "7d", "30d"].includes(preset)) return null;
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  midnight.setDate(midnight.getDate() - (preset === "7d" ? 6 : preset === "30d" ? 29 : 0));
  return [+midnight, end];
}

function totals() {
  return { calls: 0, tokens: 0, input: 0, output: 0, cached: 0, covered: 0, amount: 0, minimum: 0, unpriced: 0 };
}

function add(target, row) {
  target.calls++;
  for (const key of ["tokens", "input", "output", "cached", "covered"]) target[key] += row[key];
  if (row.amount == null) target.unpriced++;
  else {
    target.amount += row.amount;
    target.minimum += row.minimum;
  }
}

// 与统计弹窗的刻度一致。首尾按所选范围截断，日、周、月按本地日历推进。
function buckets(start, end, preset) {
  const span = end - start;
  const step = preset === "5h" ? HOUR / 2 : span <= 48 * HOUR ? HOUR : 0;
  const monthly = span > 180 * DAY;
  const pad = n => String(n).padStart(2, "0");
  const result = [];
  const cursor = new Date(start);
  if (step) {
    cursor.setTime(start - (cursor.getMinutes() * 60000 + cursor.getSeconds() * 1000 + cursor.getMilliseconds()) % step);
  } else {
    cursor.setHours(0, 0, 0, 0);
    if (monthly) cursor.setDate(1);
  }
  while (+cursor < end) {
    const at = +cursor;
    const date = `${cursor.getMonth() + 1}/${cursor.getDate()}`;
    let label = date;
    if (step) {
      const hour = pad(cursor.getHours());
      label = span > DAY ? `${date} ${hour}h` : `${hour}:${pad(cursor.getMinutes())}`;
      cursor.setTime(at + step);
    } else if (monthly) {
      label = `${cursor.getFullYear()}/${pad(cursor.getMonth() + 1)}`;
      cursor.setMonth(cursor.getMonth() + 1);
    } else cursor.setDate(cursor.getDate() + (span > 45 * DAY ? 7 : 1));
    result.push({ label, at: Math.max(at, start), end: Math.min(+cursor, end), ...totals() });
  }
  return result;
}

export function timeStatistics(ledger, query) {
  const now = Date.now();
  const range = timeRange(query, now, ledger.since);
  if (!range) return { error: "请选择有效的起止日期" };
  const end = range[1];
  const start = query.preset === "all" ? ledger.db.prepare("SELECT min(at) AS first FROM responses WHERE at>=?")
    .get(ledger.since).first ?? timeRange({ preset: "7d" }, now)[0] : range[0];
  const series = buckets(start, end, query.preset);
  const total = totals(), models = new Map(), turns = new Set(), threads = new Set();
  const rows = ledger.db.prepare("SELECT turn_id,at,model,input,cached,output,tokens,covered,amount,minimum " +
    "FROM responses WHERE at>=? AND at<? ORDER BY at");
  let index = 0;
  for (const row of rows.iterate(start, end)) {
    while (series[index].end <= row.at) index++;
    const model = row.model || "未知模型";
    if (!models.has(model)) models.set(model, { model, ...totals() });
    add(total, row);
    add(series[index], row);
    add(models.get(model), row);
    turns.add(row.turn_id);
    const thread = ledger.turns.get(row.turn_id)?.threadId;
    if (thread) threads.add(thread);
  }
  return { start, end, since: ledger.since, total, series, models: [...models.values()], totalDbFiles: ledger.metadata.size,
    turns: turns.size, threads: threads.size, currency: ledger.profile.id === "official" ? "USD" : "CNY" };
}
