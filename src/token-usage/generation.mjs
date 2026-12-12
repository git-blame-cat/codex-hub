import { nonNegativeNumberOrNull, positiveNumber, nonEmptyString } from "./contract.mjs";

function normalizeNetworkLatency(value) {
  if (!value || typeof value !== "object") return null;
  const status = ["stable", "fluctuating", "reconnecting", "reconnected"]
    .includes(value.status)
    ? value.status
    : null;
  const latencyMs = nonNegativeNumberOrNull(value.latencyMs);
  const sampledAt = positiveNumber(value.sampledAt) || null;
  const connectionId = nonEmptyString(value.connectionId);
  if (!status || !sampledAt || !connectionId) return null;
  return { status, latencyMs, sampledAt, connectionId };
}

function calculateOutputSpeed(turn) {
  const durationMs = positiveNumber(turn.outputGenerationDurationMs);
  const tokens = positiveNumber(turn.outputGenerationTokens);
  return durationMs > 0 && tokens > 0 ? tokens / (durationMs / 1_000) : null;
}

export { normalizeNetworkLatency, calculateOutputSpeed };

// 每次用量事件封闭一条响应。只在账目内保留计时所需字段，不保存消息或参数内容。
export function recordOutputItem(turn, record) {
  const p = record.payload;
  const item = p.item;
  if (record.type === "event_msg" && p.type === "item_completed" &&
      ["AgentMessage", "agent_message"].includes(item?.type)) {
    const parts = turn.pendingOutput ??= [];
    let text = item.id && parts.find(part => part.kind === "message" && part.id === item.id);
    if (!text) {
      text = { kind: "message", id: item.id };
      parts.push(text);
    }
    text.start = positiveNumber(p.started_at_ms ?? item.started_at_ms);
    text.end = positiveNumber(p.completed_at_ms ?? item.completed_at_ms);
    text.tokens = positiveNumber(p.content_token_count ?? item.content_token_count);
    return;
  }
  if (record.type !== "response_item") return;
  if (p.type === "message" && p.role !== "assistant") return;
  if (p.type === "reasoning" || p.type === "configuration_update" || typeof p.type !== "string" || p.type.endsWith("_output")) return;
  const parts = turn.pendingOutput ??= [];
  if (p.id && parts.some(part => part.id === p.id)) return;
  // 这里用输出项 id。call_id 对应的是后续本地执行，不能用于生成计时。
  parts.push({ kind: p.type, id: p.id, end: Date.parse(record.timestamp) });
}

export function finishOutput(turn, usage) {
  const parts = turn.pendingOutput ?? [];
  delete turn.pendingOutput;
  const { output_tokens: output, reasoning_output_tokens: reasoning } = usage;
  // 沿用旧版综合速率的首 Token 处理，缺少推理读数时只采用正文。
  const tokens = Number.isSafeInteger(output) && Number.isSafeInteger(reasoning) && reasoning >= 0
    ? output - reasoning - 1 : 0;
  return { parts, tokens };
}

function mergedDuration(parts) {
  let duration = 0, end = 0;
  for (const part of [...parts].sort((a, b) => a.start - b.start)) {
    duration += Math.max(0, part.end - Math.max(end, part.start));
    end = Math.max(end, part.end);
  }
  return duration;
}

function measureOutput({ parts, tokens }, starts) {
  const text = [];
  const intervals = [];
  let hasTools = false;
  for (const part of parts) {
    if (part.kind === "message") {
      if (part.start && part.end > part.start) {
        intervals.push(part);
        if (part.end - part.start >= 500 && part.tokens > 0) text.push(part);
      }
    } else {
      const row = starts.get(part.id);
      if (row && row.kind === part.kind && part.end > row.start) {
        intervals.push({ start: row.start, end: part.end });
        hasTools = true;
      }
    }
  }
  // 只有所有输出段都能计时才用整条响应的非推理用量。文字与工具不能重复相加。
  if (hasTools && intervals.length === parts.length && tokens > 0) {
    const duration = mergedDuration(intervals);
    if (duration >= 500) return { tokens, duration, tools: true };
  }
  if (text.length) return {
    tokens: text.reduce((sum, part) => sum + part.tokens, 0),
    duration: mergedDuration(text),
    tools: false,
  };
  return null;
}

export function updateOutputSpeed(turn, rows) {
  const starts = new Map(rows.map(row => [row.item, row]));
  turn.outputGenerationTokens = 0;
  turn.outputGenerationDurationMs = 0;
  turn.outputIncludesTools = false;
  function add(sample) {
    if (!sample) return;
    turn.outputGenerationTokens += sample.tokens;
    turn.outputGenerationDurationMs += sample.duration;
    turn.outputIncludesTools ||= sample.tools;
  }
  for (const detail of turn.generationDetails) {
    const sample = measureOutput(detail.timing, starts);
    detail.outputSpeed = sample ? sample.tokens * 1000 / sample.duration : null;
    add(sample);
  }
  // 用量未落盘时先显示已完成的文字段，收到用量后由该响应的正式计时替换。
  if (turn.pendingOutput) add(measureOutput({ parts: turn.pendingOutput, tokens: 0 }, starts));
  turn.outputSpeed = calculateOutputSpeed(turn);
}
