import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { hash, listen } from "../instances/local.mjs";
import { writeJson } from "../platform.mjs";
import { createCatalogModel } from "../extra-model-manager.mjs";
import { applyResponsesCapabilityPolicy, prepareResponsesToolRequest } from "../responses-tool-adapter.mjs";
import { isForcedToolChoice, shouldUseChatCompatibility } from "../chat-compat-proxy/policy.mjs";
import { prepareChatRequest } from "../chat-compat-proxy/request.mjs";
import { forwardChatRequest } from "../chat-compat-proxy/chat-transport.mjs";
import { forwardResponsesToolRequest } from "../chat-compat-proxy/responses-bridge.mjs";
import { createToolCallHistory, restoreToolCalls } from "../chat-compat-proxy/history.mjs";
import { writeError } from "../chat-compat-proxy/transport.mjs";
import { MAX_REQUEST_BYTES, REQUEST_DECODERS, safeTokenEqual, httpError } from "./contract.mjs";
import { prepareCustomRequest } from "./request.mjs";
import { platformModels } from "./model.mjs";

async function readBody(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) throw httpError(415, "需要 JSON");
  const encoding = (req.headers["content-encoding"] || "identity").toLowerCase();
  const decode = REQUEST_DECODERS.get(encoding);
  if (!decode && encoding !== "identity") throw httpError(415, "不支持该压缩格式");
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if ((size += chunk.length) > MAX_REQUEST_BYTES) throw httpError(413, "请求过大");
    chunks.push(chunk);
  }
  let raw = Buffer.concat(chunks);
  if (decode) raw = await decode(raw, { maxOutputLength: MAX_REQUEST_BYTES });
  return JSON.parse(raw.toString("utf8"));
}

export async function serveModels(platform, profile, reserved) {
  const token = randomBytes(32).toString("base64url");
  const models = platformModels(platform);
  if (!platform.enabled || !platform.apiKey || !models.size) throw new Error("请先配置并启用模型");
  const catalog = JSON.stringify({ models: platform.models.filter(m => m.selected !== false)
    .map((model, index) => createCatalogModel(platform, model, index)) });
  const calls = createToolCallHistory().forPlatform(platform.id);
  const active = new Set();
  let ready = false;
  const server = createServer((req, res) => {
    void dispatch(req, res).catch(error => {
      req.resume();
      const status = error.code === "ERR_BUFFER_TOO_LARGE" ? 413 : error.statusCode || 400;
      writeError(res, status, error.statusCode ? error.message : "模型请求或工具历史无效");
    });
  });
  const blocked = [];
  let port;
  try {
    do {
      port = (await listen(server, { host: "127.0.0.1", port: 0 })).port;
      if (!reserved.includes(port)) break;
      await new Promise(resolve => server.close(resolve));
      blocked.push(port);
      if (blocked.length > 10) throw new Error("兼容端口冲突");
    } while (true);
  } catch (error) { server.close(); throw error; }

  async function dispatch(req, res) {
    if (req.headers.origin || req.headers.host !== "127.0.0.1:" + port) throw httpError(403, "拒绝非本机客户端");
    if (req.url === "/catalog" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      return res.end(catalog);
    }
    if (req.url !== "/v1/responses") throw httpError(404, "不支持的接口");
    if (req.method !== "POST") throw httpError(405, "需要 POST");
    if (!safeTokenEqual(req.headers.authorization, "Bearer " + token)) throw httpError(401, "本机授权无效");
    if (!ready) throw httpError(503, "平台当前不可用");
    const raw = await readBody(req);
    const model = models.get(raw?.model);
    if (!model) throw httpError(400, "模型不属于当前平台或未启用");
    const body = prepareCustomRequest(raw, model);
    const forced = isForcedToolChoice(body.tool_choice);
    const ignoredToolTypes = applyResponsesCapabilityPolicy(body, model);
    if (forced && !isForcedToolChoice(body.tool_choice)) throw httpError(400, "该模型无法强制使用指定工具");
    const chat = shouldUseChatCompatibility(model, body);
    const prepared = chat ? prepareChatRequest(body, calls, model) :
      prepareResponsesToolRequest({ ...body, input: restoreToolCalls(body, calls) }, {
        inheritedTools: calls.getTools(body.previous_response_id),
        nativeCustomTools: model.capabilities?.customTools === "native" ? ["*"] : model.capabilities?.nativeCustomTools,
        nativeNamespaceTools: model.capabilities?.namespaceTools === "native", ignoredToolTypes,
      });
    if (forced && !isForcedToolChoice((prepared.chat ?? prepared.body).tool_choice)) {
      throw httpError(400, "转换后无法保留强制工具选择");
    }
    if (!ready || res.destroyed) throw httpError(503, "平台已停用");
    const target = new URL(chat ? "chat/completions" : "responses", platform.baseUrl);
    const headers = { authorization: "Bearer " + platform.apiKey, "accept-encoding": "identity" };
    const history = {
      remember(result, tools) {
        calls.remember(result, tools);
        if (!result?.id) return;
        const u = result.usage;
        const present = u?.[Symbol.for("codexHub.presence")] ?? {
          input: u?.input_tokens != null, output: u?.output_tokens != null,
          cached: u?.input_tokens_details?.cached_tokens != null,
          reasoning: u?.output_tokens_details?.reasoning_tokens != null,
        };
        // 与桌面落盘记录按响应摘要核对，不保存请求或工具正文。
        void writeJson(join(profile.usage, hash(String(result.id).trim()) + ".json"), {
          model: result.model || model.id, time: Date.now(), present,
          input: Number(u?.input_tokens), output: Number(u?.output_tokens),
          cached: Number(u?.input_tokens_details?.cached_tokens),
        }).catch(() => {});
      },
    };
    active.add(res);
    res.once("close", () => active.delete(res));
    const forward = chat ? forwardChatRequest : forwardResponsesToolRequest;
    forward(headers, res, target, prepared, history);
  }

  return {
    port, token, get busy() { return active.size; },
    enable() { ready = true; },
    disable() {
      ready = false;
      for (const response of active) response.destroy();
    },
    close() {
      this.disable();
      server.close();
      server.closeAllConnections();
    },
  };
}
