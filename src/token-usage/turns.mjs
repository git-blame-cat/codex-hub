import { createToolExecutionLedger } from "../tool-executions.mjs";
import { resolveContextTier, accumulateTokenCost } from "../token-pricing.mjs";
import { TOKEN_FIELDS, toCamelCase, positiveInteger, nonEmptyString, positiveNumber, MODEL_SOURCE_PRIORITY } from "./contract.mjs";

function emptyTurn(turnId, threadId, source, rolloutPath = "") {
  return {
    turnId,
    threadId,
    taskKey: threadId,
    source,
    rolloutPath,
    isSubagent: false,
    isSubagentSummary: false,
    rootThreadId: threadId,
    parentThreadId: "",
    parentTurnId: "",
    agentPath: "",
    agentNickname: "",
    agentDepth: 0,
    completed: false,
    status: null,
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 0,
    cumulativeTotalTokens: 0,
    modelContextWindow: 0,
    model: "",
    modelSource: "",
    firstTokenLatencyMs: null,
    firstTokenLatencyTotalMs: 0,
    firstTokenLatencySamples: 0,
    outputSpeed: null,
    outputGenerationDurationMs: 0,
    outputGenerationTokens: 0,
    networkLatencySupported: false,
    networkConnectionId: null,
    networkLatency: null,
    generationDetails: [],
    toolExecutionLedger: createToolExecutionLedger(),
    detailsCompacted: false,
    costRevision: 0,
    segments: [],
    startedAt: 0,
    updatedAt: 0,
  };
}

function turnBelongsToThread(turn, threadId) {
  const normalizedThreadId = nonEmptyString(threadId);
  if (!turn || !normalizedThreadId) return false;
  return turn.threadId === normalizedThreadId ||
    turn.rootThreadId === normalizedThreadId ||
    turn.parentThreadId === normalizedThreadId;
}

function addUsage(turn, usage, model, modelSource = turn.modelSource) {
  const normalizedUsage = Object.fromEntries(
    TOKEN_FIELDS.map((field) => [field, positiveNumber(usage?.[field])]),
  );
  for (const field of TOKEN_FIELDS) turn[toCamelCase(field)] += normalizedUsage[field];
  const segmentModel = model || "";
  const segmentSource = modelSource || "";
  const rawInput = positiveNumber(normalizedUsage.input_tokens);
  const contextTier = resolveContextTier(segmentModel || turn.model, rawInput);
  const lastSegment = turn.segments.at(-1);
  if (
    lastSegment &&
    lastSegment.model === segmentModel &&
    lastSegment.modelSource === segmentSource &&
    (lastSegment.contextTier ?? "short") === contextTier
  ) {
    for (const field of TOKEN_FIELDS) {
      lastSegment.usage[field] = positiveNumber(lastSegment.usage[field]) + normalizedUsage[field];
    }
  } else {
    turn.segments.push({
      model: segmentModel,
      modelSource: segmentSource,
      contextTier,
      usage: normalizedUsage,
    });
  }
  turn.costRevision = positiveInteger(turn.costRevision) + 1;
}

function fillUnknownSegmentModels(turn, model, modelSource) {
  const nextModel = nonEmptyString(model);
  if (!nextModel) return;
  if (turn.segments.some((segment) => segment.modelSource === "rerouted")) return;
  let changed = false;
  for (const segment of turn.segments) {
    if (segment.model) continue;
    segment.model = nextModel;
    segment.modelSource = modelSource || segment.modelSource || "thread";
    changed = true;
  }
  if (changed) turn.costRevision = positiveInteger(turn.costRevision) + 1;
}

function setTurnModel(turn, model, source = "thread") {
  const nextModel = nonEmptyString(model);
  if (!nextModel) return false;
  const currentSource = turn.modelSource || (turn.model ? "thread" : "");
  const currentPriority = MODEL_SOURCE_PRIORITY[currentSource] ?? 0;
  const nextPriority = MODEL_SOURCE_PRIORITY[source] ?? 0;
  if (turn.model && nextPriority < currentPriority) return false;
  if (turn.model === nextModel && currentSource === source) return false;
  turn.model = nextModel;
  turn.modelSource = source;
  turn.costRevision = positiveInteger(turn.costRevision) + 1;
  return true;
}

function calculateTurnCost(turn, pricingManager) {
  let cost = null;
  const tiers = new Map();
  const hasReroute = turn.segments.some((segment) => segment.modelSource === "rerouted");
  for (const segment of turn.segments) {
    const segmentModel = segment.model || (hasReroute ? "" : turn.model);
    const segmentCost = pricingManager.calculate(segmentModel, segment.usage, {
      contextTier: segment.contextTier,
    });
    cost = accumulateTokenCost(cost, segmentCost);
    if (!segmentCost.available) continue;
    const tierKey = JSON.stringify([
      segmentCost.normalizedModel,
      segmentCost.provider,
      segmentCost.currency,
      segmentCost.contextTier,
      segmentCost.rates,
    ]);
    tiers.set(tierKey, accumulateTokenCost(tiers.get(tierKey), segmentCost));
  }
  if (cost?.available) cost.tiers = [...tiers.values()];
  return cost;
}

function normalizeRolloutUsage(value) {
  if (!value || typeof value !== "object") return null;
  return Object.fromEntries(TOKEN_FIELDS.map((field) => [field, positiveNumber(value[field])]));
}

function mergeUsageSegment(segments, segment) {
  const model = String(segment?.model ?? "");
  const modelSource = String(segment?.modelSource ?? (model ? "thread" : ""));
  const usage = normalizeRolloutUsage(segment?.usage) ?? normalizeRolloutUsage({});
  const rawInput = positiveNumber(usage.input_tokens);
  const contextTier = segment?.contextTier || resolveContextTier(model, rawInput);
  const last = segments.at(-1);
  if (
    last &&
    last.model === model &&
    last.modelSource === modelSource &&
    (last.contextTier ?? "short") === contextTier
  ) {
    for (const field of TOKEN_FIELDS) {
      last.usage[field] = positiveNumber(last.usage[field]) + usage[field];
    }
    return;
  }
  segments.push({ model, modelSource, contextTier, usage });
}

export { calculateTurnCost, mergeUsageSegment, emptyTurn, turnBelongsToThread, normalizeRolloutUsage, addUsage, fillUnknownSegmentModels, setTurnModel };
