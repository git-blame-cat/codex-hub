import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

// 只读取客户端流式输出的起点。日志会轮转，已读到的时间随用量账目保存。
export class ToolStarts {
  constructor(profile, db) {
    this.path = join(profile.sqlite, "logs_2.sqlite");
    this.db = db;
    this.cursor = 0;
    db.exec("CREATE TABLE IF NOT EXISTS tool_starts(" +
      "thread TEXT, turn TEXT, item TEXT, kind TEXT, start INTEGER, PRIMARY KEY(thread,turn,item))");
    this.read = db.prepare("SELECT item,kind,start FROM tool_starts WHERE thread=? AND turn=?");
  }

  refresh(since) {
    const changed = new Set();
    let logs;
    try {
      logs = new DatabaseSync(this.path, { readOnly: true });
      const last = logs.prepare("SELECT max(id) AS id FROM logs").get().id ?? 0;
      if (last < this.cursor) this.cursor = 0;
      if (last === this.cursor) return changed;
      // 按自增 ID 读取增量，避免按时间回扫整个数据库。只提取标识和毫秒时间。
      const rows = logs.prepare(
        "SELECT thread_id, ts * 1000 + ts_nanos / 1000000 AS start, feedback_log_body AS body " +
        "FROM logs NOT INDEXED WHERE id > ? AND id <= ? AND ts >= ? AND thread_id IS NOT NULL " +
        "AND target='codex_core::stream_events_utils' AND level='DEBUG' " +
        "AND instr(feedback_log_body, 'Output item item_type=') > 0 " +
        "AND (instr(feedback_log_body, 'function_call') OR instr(feedback_log_body, 'custom_tool_call')) " +
        "AND instr(feedback_log_body, 'handle_output_item_done') = 0 ORDER BY id"
      ).all(this.cursor, last, Math.floor(since / 1000));
      if (!rows.length) {
        this.cursor = last;
        return changed;
      }
      const save = this.db.prepare("INSERT OR IGNORE INTO tool_starts VALUES (?,?,?,?,?)");
      this.db.exec("BEGIN IMMEDIATE");
      try {
        for (const { thread_id, start, body } of rows) {
          const item = /Output item item_type="?(custom_tool_call|function_call)"?\s+item_id="?([\w.:-]+)/.exec(body);
          const turn = /\bturn_id="?([\w-]+)/.exec(body)?.[1];
          if (!item || !turn || !Number.isSafeInteger(start)) continue;
          if (save.run(thread_id, turn, item[2], item[1], start).changes) changed.add(turn);
        }
        this.db.exec("COMMIT");
        this.cursor = last;
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
    } catch {
      changed.clear();
      // 部分客户端没有该库，或日志格式改变。不能因辅助计时影响用量入账。
    } finally { logs?.close(); }
    return changed;
  }
}
