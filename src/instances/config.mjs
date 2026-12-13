import { join } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { access } from "node:fs/promises";
import pkg from "../../package.json" with { type: "json" };
import { atomicWrite } from "../account-manager/contract.mjs";
import { resolveCodexCliExecutable, readJson } from "../platform.mjs";
import { customProviderId } from "../providers/model.mjs";

// 使用桌面随附的 CLI 读取本机状态。进程在返回前退出，不发起对话。
async function readDesktopState(executable, cwd, env, login) {
  const cli = await resolveCodexCliExecutable(executable);
  const proc = spawn(cli, ["app-server"], { cwd, env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  const closed = once(proc, "close").catch(() => {});
  const timer = setTimeout(() => proc.kill("SIGKILL"), 15000);
  const lines = createInterface({ input: proc.stdout });
  const send = obj => proc.stdin.write(JSON.stringify(obj) + "\n");
  proc.stdin.on("error", () => {});
  try {
    await once(proc, "spawn");
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "codex_hub", version: pkg.version },
      capabilities: { experimentalApi: true } } });
    let config;
    for await (const line of lines) {
      const msg = JSON.parse(line);
      if (msg.error) throw new Error("官方客户端拒绝读取配置");
      if (msg.id === 1) {
        send({ method: "initialized", params: {} });
        send(login
          ? { id: 2, method: "getAuthStatus", params: { includeToken: true, refreshToken: false } }
          : { id: 2, method: "config/read", params: { cwd, includeLayers: false } });
      } else if (msg.id === 2) {
        if (login) return msg.result;
        config = msg.result.config;
        send({ id: 3, method: "configRequirements/read", params: {} });
      } else if (msg.id === 3 && config && msg.result) {
        return { config, policy: msg.result.requirements ?? {} };
      }
    }
    throw new Error("无法确认官方配置");
  } finally {
    lines.close();
    proc.stdin.end();
    if (proc.pid) await closed;
    clearTimeout(timer);
  }
}

export const effectiveConfig = (executable, cwd, env) => readDesktopState(executable, cwd, env, false);
export const officialLoginStatus = (cwd, env) => readDesktopState(null, cwd, env, true);

export async function configure(executable, profile, platform, port, env) {
  // 专用目录不能复用官方登录或从文件注入另一路模型地址。
  const login = await readJson(join(profile.home, "auth.json"));
  const envFile = await access(join(profile.home, ".env")).then(() => true, error => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
  if (envFile || login?.tokens || login?.OPENAI_API_KEY || login?.personal_access_token) {
    throw new Error("专用目录中发现额外凭据或环境配置，已停止启动");
  }
  const name = customProviderId(profile.id);
  const origin = "http://127.0.0.1:" + port;
  const model = platform.models.find(item => item.selected !== false).id;
  await atomicWrite(join(profile.home, "config.toml"), [
    'model_provider = "' + name + '"',
    "model = " + JSON.stringify(model),
    'cli_auth_credentials_store = "file"',
    // 第三方兼容服务仅监听 Windows 本机回环，不切换用户的官方 WSL 设置。
    ...(process.platform === "win32" ? ["[desktop]", "runCodexInWindowsSubsystemForLinux = false"] : []),
    "[model_providers." + name + "]",
    "name = " + JSON.stringify(platform.name),
    'base_url = "' + origin + '/v1/"',
    'model_catalog_url = "' + origin + '/catalog"',
    'env_key = "CODEX_HUB_LOCAL_ACCESS_TOKEN"',
    'wire_api = "responses"',
    "requires_openai_auth = false",
    "supports_websockets = false",
    "request_max_retries = 0",
    "stream_max_retries = 0",
    "[shell_environment_policy.filters]",
    'CODEX_HUB_LOCAL_ACCESS_TOKEN = "exclude"', "",
  ].join("\n"));
  const { config, policy } = await effectiveConfig(executable, profile.home, env);
  const provider = config.model_providers?.[name];
  const forced = policy.modelProvider ?? policy.model_provider;
  const allowed = policy.allowedModelProviders ?? policy.allowed_model_providers;
  const managed = policy.modelProviders ?? policy.model_providers;
  if (config.model_provider !== name || config.model !== model || config.cli_auth_credentials_store !== "file" ||
      (process.platform === "win32" && config.desktop?.runCodexInWindowsSubsystemForLinux === true) ||
      config.forced_login_method || (forced && forced !== name) || (allowed && !allowed.includes(name)) ||
      managed?.[name] || provider?.base_url !== origin + "/v1/" ||
      provider.model_catalog_url !== origin + "/catalog" || provider.env_key !== "CODEX_HUB_LOCAL_ACCESS_TOKEN" ||
      provider.requires_openai_auth || provider.supports_websockets || provider.wire_api !== "responses" ||
      provider.request_max_retries !== 0 || provider.stream_max_retries !== 0 ||
      provider.experimental_bearer_token || provider.auth || Object.keys(provider.env_http_headers ?? {}).length || Object.keys(provider.query_params ?? {}).length ||
      Object.keys(provider.http_headers ?? {}).some(key => /^(authorization|host|cookie)$/i.test(key))) {
    throw new Error("供应商配置与生效策略不一致，已取消打开");
  }
}
