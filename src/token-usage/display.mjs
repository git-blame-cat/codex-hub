import { projectToolExecutions } from "../tool-executions.mjs";
import { TOKEN_FIELDS, toCamelCase, positiveNumber, positiveInteger, nonEmptyString } from "./contract.mjs";
import { emptyTurn, turnBelongsToThread, mergeUsageSegment } from "./turns.mjs";
import { normalizeNetworkLatency, calculateOutputSpeed } from "./generation.mjs";

function buildDisplayTurns(turns, summaryGroups) {
  const subagentGroups = new Map();
  for (const turn of turns) {
    if (!turn.isSubagent) continue;
    const key = `${turn.threadId}\u0000${turn.parentTurnId || ""}`;
    const group = subagentGroups.get(key) ?? [];
    group.push(turn);
    subagentGroups.set(key, group);
  }
  const summaries = [...subagentGroups.values()].map((group) => {
    const summary = summarizeSubagentTurns(group, { includeDetails: false });
    summaryGroups.set(summary.turnId, group);
    return summary;
  });
  return [...turns, ...summaries];
}

function publicGenerationDetails(details, ledger) {
  return (Array.isArray(details) ? details : []).map((detail) => {
    const {
      requestId: _requestId,
      responseId: _responseId,
      timing: _timing,
      ...publicDetail
    } = detail;
    const executions = projectToolExecutions(ledger, detail.responseId);
    return executions ? { ...publicDetail, toolExecutions: executions } : publicDetail;
  });
}

function lightweightPublicTurn(turn) {
  return {
    turnId: turn.turnId,
    threadId: turn.threadId,
    isSubagent: Boolean(turn.isSubagent),
    isSubagentSummary: Boolean(turn.isSubagentSummary),
    rootThreadId: turn.rootThreadId,
    parentThreadId: turn.parentThreadId,
    parentTurnId: turn.parentTurnId,
    agentPath: turn.agentPath,
    agentNickname: turn.agentNickname,
    agentDepth: positiveInteger(turn.agentDepth),
    completed: Boolean(turn.completed),
    status: turn.status,
    inputTokens: positiveNumber(turn.inputTokens),
    cachedInputTokens: positiveNumber(turn.cachedInputTokens),
    coveredInput: turn.coveredInput,
    coveredCache: turn.coveredCache,
    missingCache: turn.missingCache,
    unverified: turn.unverified,
    cacheWriteInputTokens: positiveNumber(turn.cacheWriteInputTokens),
    outputTokens: positiveNumber(turn.outputTokens),
    reasoningOutputTokens: positiveNumber(turn.reasoningOutputTokens),
    totalTokens: positiveNumber(turn.totalTokens),
    cumulativeTotalTokens: positiveNumber(turn.cumulativeTotalTokens),
    modelContextWindow: positiveNumber(turn.modelContextWindow),
    model: turn.model,
    firstTokenLatencyMs: positiveNumber(turn.firstTokenLatencyMs) || null,
    durationMs: positiveNumber(turn.durationMs) || null,
    outputSpeed: positiveNumber(turn.outputSpeed) || null,
    outputIncludesTools: turn.outputIncludesTools,
    networkLatencySupported: Boolean(turn.networkLatencySupported),
    networkConnectionId: turn.networkConnectionId,
    networkLatency: normalizeNetworkLatency(turn.networkLatency),
    generationDetails: [],
    detailsAvailable: false,
    startedAt: positiveNumber(turn.startedAt),
    updatedAt: positiveNumber(turn.updatedAt),
  };
}

function summarizeSubagentTurns(turns, { includeDetails = true } = {}) {
  const ordered = [...turns].sort((left, right) =>
    positiveNumber(left.startedAt) - positiveNumber(right.startedAt) ||
    positiveNumber(left.updatedAt) - positiveNumber(right.updatedAt));
  const first = ordered[0];
  const summary = emptyTurn(
    `subagent:${first.threadId}:${first.parentTurnId || "unassigned"}`,
    first.threadId,
    "subagent",
  );
  summary.taskKey = summary.turnId;
  summary.isSubagent = true;
  summary.isSubagentSummary = true;
  summary.rootThreadId = first.rootThreadId;
  summary.parentThreadId = first.parentThreadId;
  summary.parentTurnId = first.parentTurnId;
  summary.agentPath = first.agentPath;
  summary.agentNickname = first.agentNickname;
  summary.agentDepth = first.agentDepth;
  summary.startedAt = ordered
    .map((turn) => positiveNumber(turn.startedAt) || positiveNumber(turn.updatedAt))
    .filter(Boolean)
    .sort((left, right) => left - right)[0] ?? 0;
  summary.updatedAt = Math.max(...ordered.map((turn) => positiveNumber(turn.updatedAt)), 0);
  summary.completed = ordered.every((turn) => turn.completed);
  summary.status = summary.completed
    ? ordered.some((turn) => turn.status === "failed")
      ? "failed"
      : ordered.some((turn) => turn.status === "interrupted")
        ? "interrupted"
        : "completed"
    : null;
  for (const turn of ordered) {
    if (includeDetails) {
      summary.toolExecutionLedger.calls.push(...(turn.toolExecutionLedger?.calls ?? []));
      summary.toolExecutionLedger.items.push(...(turn.toolExecutionLedger?.items ?? []));
    }
    for (const field of TOKEN_FIELDS) {
      const publicField = toCamelCase(field);
      summary[publicField] += positiveNumber(turn[publicField]);
    }
    for (const segment of turn.segments) mergeUsageSegment(summary.segments, segment);
    summary.costRevision += positiveInteger(turn.costRevision);
    summary.missingCache ||= !!turn.missingCache;
    summary.unverified ||= !!turn.unverified;
    summary.coveredInput = (summary.coveredInput ?? 0) + (turn.coveredInput ?? 0);
    summary.coveredCache = (summary.coveredCache ?? 0) + (turn.coveredCache ?? 0);
    summary.modelContextWindow = Math.max(
      summary.modelContextWindow,
      positiveNumber(turn.modelContextWindow),
    );
  }
  summary.cumulativeTotalTokens = ordered.at(-1).cumulativeTotalTokens;
  const models = [...new Set(ordered.map((turn) => nonEmptyString(turn.model)).filter(Boolean))];
  summary.model = models.length === 1 ? models[0] : models.length > 1 ? "multiple" : "";
  summary.modelSource = "subagent";
  summary.firstTokenLatencyTotalMs = ordered.reduce(
    (total, turn) => total + positiveNumber(turn.firstTokenLatencyTotalMs),
    0,
  );
  summary.firstTokenLatencySamples = ordered.reduce(
    (total, turn) => total + positiveInteger(turn.firstTokenLatencySamples),
    0,
  );
  summary.firstTokenLatencyMs = summary.firstTokenLatencySamples > 0
    ? summary.firstTokenLatencyTotalMs / summary.firstTokenLatencySamples
    : null;
  if (includeDetails) {
    summary.generationDetails = ordered.flatMap((turn) =>
      Array.isArray(turn.generationDetails) ? turn.generationDetails : [])
      .map((detail, index) => ({
        ...detail,
        sequence: index + 1,
      }));
  }
  summary.outputGenerationDurationMs = ordered.reduce(
    (total, turn) => total + positiveNumber(turn.outputGenerationDurationMs),
    0,
  );
  summary.outputGenerationTokens = ordered.reduce(
    (total, turn) => total + positiveNumber(turn.outputGenerationTokens),
    0,
  );
  summary.outputSpeed = calculateOutputSpeed(summary);
  summary.outputIncludesTools = ordered.some(turn => turn.outputIncludesTools);
  summary.networkLatencySupported = ordered.some((turn) => turn.networkLatencySupported);
  const latestNetworkLatency = ordered
    .map((turn) => normalizeNetworkLatency(turn.networkLatency))
    .filter(Boolean)
    .sort((left, right) => left.sampledAt - right.sampledAt)
    .at(-1) ?? null;
  summary.networkLatency = latestNetworkLatency;
  summary.networkConnectionId = latestNetworkLatency?.connectionId ?? null;
  return summary;
}

function cumulativeCostFields({ totalCny, minimumCny, pendingTurns }) {
  return {
    cumulativeAvailable: pendingTurns === 0,
    cumulativeCny: totalCny,
    cumulativePendingTurns: pendingTurns,
    cumulativeRangeCny: minimumCny < totalCny ? { min: minimumCny, max: totalCny } : null,
  };
}

function buildUsageViewModel({ turns, pricingManager, rolloutMetadataByThread, maxViewTurns, viewThreadId = null, initializing, error, getCachedTurnCost }) {
    const cumulativeCosts = new Map();
    const summaryGroups = new Map();
    const orderedTurns = buildDisplayTurns([...turns.values()], summaryGroups)
      // 有的旧记录只有耗时或速度。缺少用量不能抹掉这些实测值。
      .filter((turn) => turn.totalTokens > 0 || turn.firstTokenLatencyMs > 0 ||
        turn.outputSpeed > 0 || turn.durationMs > 0 ||
        (["event", "subagent"].includes(turn.source) && turn.updatedAt > 0))
      .sort((left, right) => left.updatedAt - right.updatedAt);
    // Cost totals still traverse the complete working set, but heavyweight
    // generation/tool projections are created only for rows the widget can
    // actually expose.
    const detailedTurns = new Set([
      ...orderedTurns.filter((turn) => turn.completed).slice(-maxViewTurns),
      ...orderedTurns.filter((turn) => !turn.completed).slice(-maxViewTurns),
    ]);
    const visibleTurns = new Set(detailedTurns);
    if (viewThreadId) {
      for (const turn of orderedTurns) {
        const selected = Array.isArray(viewThreadId) ? viewThreadId : [viewThreadId];
        if (selected.some(id => turnBelongsToThread(turn, id))) visibleTurns.add(turn);
      }
    }
    const mappedTurns = [];
    for (const turn of orderedTurns) {
      const hasUsage = turn.totalTokens > 0;
      const rawCost = hasUsage ? getCachedTurnCost(turn) : null;
      const cost = pricingManager.toViewModel(rawCost);
      if (rolloutMetadataByThread.get(turn.threadId)?.showCumulative) {
        const taskCost = cumulativeCosts.get(turn.taskKey) ?? {
          totalCny: 0,
          minimumCny: 0,
          pendingTurns: 0,
        };
        if (hasUsage && cost.available) {
          taskCost.totalCny += positiveNumber(cost.totalCny);
          taskCost.minimumCny += positiveNumber(cost.rangeCny?.min ?? cost.totalCny);
        } else if (hasUsage || turn.completed) {
          taskCost.pendingTurns += 1;
        }
        cumulativeCosts.set(turn.taskKey, taskCost);
        Object.assign(cost, cumulativeCostFields(taskCost));
      }
      if (!visibleTurns.has(turn)) continue;
      const includeDetails = detailedTurns.has(turn) && !turn.detailsCompacted;
      const visibleTurn = turn.isSubagentSummary
        ? summarizeSubagentTurns(summaryGroups.get(turn.turnId) ?? [], { includeDetails })
        : turn;
      let publicTurn;
      if (includeDetails) {
        const {
          taskKey: _taskKey,
          pendingOutput: _pendingOutput,
          source: _source,
          modelSource: _modelSource,
          segments: _segments,
          rolloutPath: _rolloutPath,
          toolExecutionLedger: _toolExecutionLedger,
          firstTokenLatencyTotalMs: _firstTokenLatencyTotalMs,
          firstTokenLatencySamples: _firstTokenLatencySamples,
          outputGenerationDurationMs: _outputGenerationDurationMs,
          outputGenerationTokens: _outputGenerationTokens,
          detailsCompacted: _detailsCompacted,
          costRevision: _costRevision,
          ...detailedPublicTurn
        } = visibleTurn;
        publicTurn = {
          ...detailedPublicTurn,
          detailsAvailable: true,
          generationDetails: publicGenerationDetails(
            detailedPublicTurn.generationDetails,
            visibleTurn.toolExecutionLedger,
          ),
        };
      } else {
        publicTurn = lightweightPublicTurn(visibleTurn);
      }
      mappedTurns.push({ ...publicTurn, cost });
    }
    const subagentRootByThread = new Map();
    for (const metadata of rolloutMetadataByThread.values()) {
      if (metadata.isSubagent && metadata.threadId && metadata.rootThreadId) {
        subagentRootByThread.set(metadata.threadId, metadata.rootThreadId);
      }
    }
    for (const turn of turns.values()) {
      if (turn.isSubagent && turn.threadId && turn.rootThreadId) {
        subagentRootByThread.set(turn.threadId, turn.rootThreadId);
      }
    }
    const subagentCumulativeByRoot = new Map();
    for (const [threadId, rootThreadId] of subagentRootByThread) {
      const subagentCost = cumulativeCosts.get(threadId);
      if (!subagentCost) continue;
      const rootCost = subagentCumulativeByRoot.get(rootThreadId) ?? {
        totalCny: 0,
        minimumCny: 0,
        pendingTurns: 0,
      };
      rootCost.totalCny += positiveNumber(subagentCost.totalCny);
      rootCost.minimumCny += positiveNumber(subagentCost.minimumCny);
      rootCost.pendingTurns += positiveInteger(subagentCost.pendingTurns);
      subagentCumulativeByRoot.set(rootThreadId, rootCost);
    }
    for (const turn of mappedTurns) {
      if (turn.cost.cumulativeAvailable == null) continue;
      let cumulativeCost = null;
      if (turn.isSubagentSummary) {
        cumulativeCost = cumulativeCosts.get(turn.threadId) ?? null;
      } else if (!turn.isSubagent) {
        const subagentCost = subagentCumulativeByRoot.get(turn.rootThreadId || turn.threadId);
        if (subagentCost) {
          cumulativeCost = {
            totalCny: positiveNumber(turn.cost.cumulativeCny) +
              positiveNumber(subagentCost.totalCny),
            minimumCny: positiveNumber(turn.cost.cumulativeRangeCny?.min ?? turn.cost.cumulativeCny) +
              positiveNumber(subagentCost.minimumCny),
            pendingTurns: positiveInteger(turn.cost.cumulativePendingTurns) +
              positiveInteger(subagentCost.pendingTurns),
          };
        }
      }
      if (!cumulativeCost) continue;
      Object.assign(turn.cost, cumulativeCostFields(cumulativeCost));
    }
    return {
      status: initializing ? "loading" : error ? "error" : "ready",
      error: error,
      turns: mappedTurns,
    };
  }

export { buildUsageViewModel };
