import { open, stat } from "node:fs/promises";
import { basename } from "node:path";
import { READ_CHUNK_BYTES, MAX_ROLLOUT_METADATA_BYTES, positiveInteger, nonEmptyString } from "./contract.mjs";

async function readRolloutSessionMetadata(path) {
  let info;
  try {
    info = await stat(path);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  const length = Math.min(info.size, MAX_ROLLOUT_METADATA_BYTES);
  if (length <= 0) return null;
  const handle = await open(path, "r");
  let content = "";
  try {
    let offset = 0;
    while (offset < length) {
      const chunkLength = Math.min(READ_CHUNK_BYTES, length - offset);
      const buffer = Buffer.allocUnsafe(chunkLength);
      const result = await handle.read(buffer, 0, chunkLength, offset);
      if (result.bytesRead === 0) break;
      offset += result.bytesRead;
      content += buffer.subarray(0, result.bytesRead).toString("utf8");
      const newline = content.indexOf("\n");
      if (newline >= 0) {
        content = content.slice(0, newline).replace(/\r$/, "");
        break;
      }
    }
  } finally {
    await handle.close();
  }
  if (!content) return null;
  let record;
  try {
    record = JSON.parse(content);
  } catch {
    return null;
  }
  if (record?.type !== "session_meta" || !record.payload) return null;
  const payload = record.payload;
  const threadId = nonEmptyString(payload.id) ?? threadIdFromRolloutPath(path);
  if (!threadId) return null;
  const spawn = payload.source?.subagent?.thread_spawn;
  const isSubagent = payload.thread_source === "subagent" && Boolean(spawn);
  const parentThreadId = isSubagent ? nonEmptyString(spawn.parent_thread_id) : null;
  const rootThreadId = isSubagent
    ? nonEmptyString(payload.session_id) ?? parentThreadId ?? threadId
    : threadId;
  return {
    threadId,
    started: Date.parse(payload.timestamp ?? record.timestamp),
    fork: payload.forked_from_id ?? payload.forked_from_thread_id ?? null,
    rootThreadId,
    isSubagent,
    parentThreadId: parentThreadId ?? "",
    agentPath: isSubagent ? String(spawn.agent_path ?? "") : "",
    agentNickname: isSubagent ? String(spawn.agent_nickname ?? "") : "",
    agentDepth: isSubagent ? Math.max(1, positiveInteger(spawn.depth)) : 0,
  };
}

function threadIdFromRolloutPath(path) {
  const match = basename(path).match(/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/i);
  return match?.[1] ?? null;
}

export { readRolloutSessionMetadata };
