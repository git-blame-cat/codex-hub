import { HOP_BY_HOP_HEADERS } from "./contract.mjs";

async function forwardUpstreamError(upstream, response, protocol) {
  const status = upstream.statusCode ?? 502;
  const retry = upstream.headers["retry-after"];
  if (retry && /^\d{1,8}$/.test(retry)) response.setHeader("retry-after", retry);
  upstream.destroy();
  writeError(response, status >= 400 ? status : 502, protocol + " 上游返回 HTTP " + status);
}

function normalizedHeaders(headers, replaceBody) {
  const result = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (value == null || HOP_BY_HOP_HEADERS.has(name.toLowerCase())) continue;
    if (replaceBody && name.toLowerCase() === "content-length") continue;
    result[name] = value;
  }
  if (replaceBody) delete result["transfer-encoding"];
  return result;
}

function forwardClientCancellation(response, upstream) {
  response.once("close", () => {
    if (!response.writableFinished) upstream.destroy();
  });
}


async function readBodyText(stream) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    if ((size += chunk.length) > 128 * 1024 * 1024) throw new Error("响应过大");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function extractErrorMessage() { return "供应商返回错误"; }

function writeSse(response, event, data) {
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function writeError(response, statusCode, message) {
  if (response.destroyed || response.headersSent || response.writableEnded) {
    response.destroy();
    return;
  }
  response.writeHead(statusCode, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify({ error: { message: statusCode === 502 ? "上游请求或协议转换失败" : message } }));
}

function pipeSseBlocks(upstream, { onBlock, onEnd, onError }) {
  let pending = "";
  upstream.setEncoding("utf8");
  upstream.on("data", (chunk) => {
    pending += chunk;
    const blocks = pending.split(/\r?\n\r?\n/);
    pending = blocks.pop() ?? "";
    for (const block of blocks) onBlock(block);
  });
  upstream.once("end", () => {
    if (pending.trim()) onBlock(pending);
    onEnd();
  });
  upstream.once("error", onError);
}

export { writeError, forwardUpstreamError, normalizedHeaders, forwardClientCancellation, readBodyText, extractErrorMessage, writeSse, pipeSseBlocks };
