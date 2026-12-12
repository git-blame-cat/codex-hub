import { recordToolExecution, simplifyToolExecutionRecord } from "../tool-executions.mjs";
import { positiveNumber, nonEmptyString, parseTimestamp } from "./contract.mjs";
import { finishOutput, recordOutputItem } from "./generation.mjs";
import { emptyTurn, addUsage, fillUnknownSegmentModels, setTurnModel, normalizeRolloutUsage } from "./turns.mjs";

function processRolloutRecord(record, state, turns) {
    const execution = record.toolExecution ?? (record.type === "tool_execution_record"
      ? record.payload
      : simplifyToolExecutionRecord(record, state.currentTurnId));
    if (execution && (!execution.threadId || execution.threadId === state.threadId)) {
      const turn = turns.get(execution.turnId) ??
        emptyTurn(execution.turnId, state.threadId, "rollout", state.path);
      if (turn.threadId === state.threadId) {
        recordToolExecution(turn.toolExecutionLedger, execution);
        if (!turn.rolloutPath) turn.rolloutPath = state.path;
        turns.set(turn.turnId, turn);
      }
    }
    if (record.type === "turn_context" && record.payload?.turn_id) {
      state.currentTurnId = String(record.payload.turn_id);
      const existing = turns.get(state.currentTurnId);
      const turn = existing ?? emptyTurn(state.currentTurnId, state.threadId, "rollout", state.path);
      const model = nonEmptyString(record.payload.model);
      if (!turn.startedAt) turn.startedAt = parseTimestamp(record.timestamp);
      if (model) state.threadModel = model;
      setTurnModel(turn, model, "turn-context");
      fillUnknownSegmentModels(turn, model, "turn-context");
      if (turn.source === "rollout") turn.updatedAt = parseTimestamp(record.timestamp);
      turns.set(turn.turnId, turn);
    }
    if (record.type === "response_item") {
      const turnId = record.payload?.internal_chat_message_metadata_passthrough?.turn_id;
      if (turnId) state.currentTurnId = String(turnId);
    }
    const active = turns.get(state.currentTurnId);
    if (active) recordOutputItem(active, record);
    if (record.type === "token_usage_record") {
      const turnId = nonEmptyString(record.payload?.turn_id);
      const responseId = nonEmptyString(record.payload?.response_id);
      const usage = normalizeRolloutUsage(record.payload?.usage);
      if (!turnId || !responseId || !usage) return;
      state.currentTurnId = turnId;
      const existing = turns.get(turnId);
      const turn = existing ?? emptyTurn(turnId, state.threadId, "rollout", state.path);
      // 响应摘要已在同一笔账目事务中占用，累计值不再参与入账。
      if (!turn.rolloutPath) turn.rolloutPath = state.path;
      const model = nonEmptyString(record.payload.model) ?? (turn.model || state.threadModel);
      if (model) {
        setTurnModel(turn, model, turn.modelSource || "thread-settings");
        fillUnknownSegmentModels(turn, model, turn.modelSource || "thread-settings");
      }
      addUsage(turn, usage, model, "usage");
      turn.generationDetails.push({
        sequence: turn.generationDetails.length + 1, responseId, model,
        timing: finishOutput(turn, record.payload.usage),
        inputTokens: usage.input_tokens, outputTokens: usage.output_tokens,
        totalTokens: usage.total_tokens, cachedInputTokens: usage.cached_input_tokens,
      });
      // 只有从第一轮开始跟踪的会话才显示客户端的会话累计值。
      if (state.meta.showCumulative) {
        turn.cumulativeTotalTokens = positiveNumber(record.payload.thread_token_usage?.total_tokens);
      }
      if (!turn.startedAt) turn.startedAt = parseTimestamp(record.timestamp);
      turn.updatedAt = Math.max(
        positiveNumber(turn.updatedAt),
        parseTimestamp(record.timestamp),
      );
      turns.set(turnId, turn);
      return;
    }
    if (record.type !== "event_msg") return;

    if (record.payload?.type === "thread_settings_applied") {
      const model = nonEmptyString(record.payload.model) ??
        nonEmptyString(record.payload.thread_settings?.model);
      if (!model) return;
      state.threadModel = model;
      const currentTurn = state.currentTurnId ? turns.get(state.currentTurnId) : null;
      if (currentTurn && !currentTurn.completed) {
        setTurnModel(currentTurn, model, "thread-settings");
        fillUnknownSegmentModels(currentTurn, model, "thread-settings");
      }
      return;
    }

    if (record.payload?.type === "task_started") {
      const turnId = nonEmptyString(record.payload.turn_id);
      if (!turnId) return;
      state.currentTurnId = turnId;
      const turn = turns.get(turnId) ?? emptyTurn(
        turnId,
        state.threadId,
        "rollout",
        state.path,
      );
      if (!turn.startedAt) turn.startedAt = parseTimestamp(record.timestamp);
      const model = nonEmptyString(record.payload.model) ?? state.threadModel;
      setTurnModel(turn, model, "thread-settings");
      fillUnknownSegmentModels(turn, model, "thread-settings");
      turns.set(turnId, turn);
      return;
    }

    if (record.payload?.type === "turn_aborted") {
      const turnId = nonEmptyString(record.payload.turn_id) ?? state.currentTurnId;
      if (!turnId) return;
      state.currentTurnId = turnId;
      const turn = turns.get(turnId);
      if (!turn) return;
      if (turn.source === "event") {
        turn.status = record.payload.reason === "interrupted" ? "interrupted" : "failed";
        turn.completed = true;
        turn.updatedAt = parseTimestamp(record.timestamp);
        return;
      }
      turn.completed = true;
      turn.status = record.payload.reason === "interrupted" ? "interrupted" : "failed";
      turn.updatedAt = parseTimestamp(record.timestamp);
      return;
    }

    if (!state.currentTurnId) return;

    if (record.payload?.type === "token_count") {
      // 累计值只作上下文参考，不能与逐响应流水相加。
      const turn = turns.get(state.currentTurnId);
      if (turn) turn.modelContextWindow = positiveNumber(record.payload.info?.model_context_window);
      return;
    }
    if (record.payload?.type === "task_complete") {
      const turn = turns.get(state.currentTurnId);
      if (!turn) return;
      turn.completed = true;
      turn.status = "completed";
      turn.firstTokenLatencyMs = positiveNumber(record.payload.time_to_first_token_ms) || null;
      turn.firstTokenLatencyTotalMs = turn.firstTokenLatencyMs ?? 0;
      turn.firstTokenLatencySamples = turn.firstTokenLatencyMs ? 1 : 0;
      turn.durationMs = positiveNumber(record.payload.duration_ms) || null;
      turn.updatedAt = parseTimestamp(record.timestamp);
    }
  }

export { processRolloutRecord };
