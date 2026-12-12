import { createServer, createConnection } from "node:net";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { unlink } from "node:fs/promises";
import { privateDir, dataRoot, officialHome, readJson, writeJson } from "../platform.mjs";

export const hash = value => createHash("sha256").update(value).digest("hex");
const windows = process.platform === "win32";
export const socketRoot = windows ? join(dataRoot, "ipc") : "/private/tmp/codex-hub-" + process.getuid();
export const panelSocket = join(socketRoot, "panel.sock");

export async function profileFor(id) {
  if (id !== "official" && !/^[0-9a-f-]{36}$/i.test(id)) throw new Error("平台身份无效");
  const base = await privateDir(join(dataRoot, "instances"));
  const dir = await privateDir(join(base, hash(id)));
  const official = id === "official";
  return {
    id, dir, file: join(dir, "runtime.json"), lock: join(dir, "owner.lock"),
    socket: join(socketRoot, hash(id) + ".sock"),
    home: official ? officialHome : await privateDir(join(dir, "codex")),
    sqlite: official ? process.env.CODEX_SQLITE_HOME || officialHome : await privateDir(join(dir, "sqlite")),
    desktop: official ? null : await privateDir(join(dir, "desktop")),
    usage: await privateDir(join(dir, "usage")),
  };
}

export async function listen(server, options) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options, () => {
      server.off("error", reject);
      resolve(server.address());
    });
  });
}

export async function freePort() {
  const server = createServer();
  const address = await listen(server, { host: "127.0.0.1", port: 0 });
  await new Promise(resolve => server.close(resolve));
  return address.port;
}

// 只有占有对应进程锁的服务端能清除遗留套接字。
export async function serve(socket, handler) {
  await privateDir(socketRoot);
  // Windows 管道没有文件权限。随机端点和访问令牌只保存在当前用户的私有目录里。
  const endpoint = windows ? { name: "\\\\.\\pipe\\codex-hub-" + randomUUID(), token: randomBytes(32).toString("hex") } : null;
  if (!windows) await unlink(socket).catch(error => { if (error.code !== "ENOENT") throw error; });
  const server = createServer(connection => {
    connection.on("error", () => {});
    connection.setTimeout(15000, () => connection.destroy());
    let line = "";
    connection.setEncoding("utf8").on("data", async chunk => {
      line += chunk;
      if (line.length > 4096) return connection.destroy();
      if (!line.includes("\n")) return;
      connection.pause();
      try {
        const body = JSON.parse(line);
        if (windows && body.token !== endpoint.token) return connection.destroy();
        const value = await handler(windows ? body.request : body);
        connection.end(JSON.stringify(value), () => connection.destroy());
      } catch { connection.end('{"ok":false}', () => connection.destroy()); }
    });
  });
  await listen(server, endpoint?.name ?? socket);
  if (windows) {
    try { await writeJson(socket, endpoint); }
    catch (error) { server.close(); throw error; }
  }
  return server;
}

export async function query(path, body) {
  if (windows) {
    const endpoint = await readJson(path);
    if (!/^\\\\\.\\pipe\\(?:codex-hub|cqi)-[0-9a-f-]{36}$/.test(endpoint?.name) || !/^[0-9a-f]{64}$/.test(endpoint?.token)) {
      throw new Error("本地控制管道不可用");
    }
    body = { token: endpoint.token, request: body };
    path = endpoint.name;
  }
  return new Promise((resolve, reject) => {
    const client = createConnection(path);
    let output = "";
    client.setTimeout(15000, () => client.destroy(new Error("控制请求超时")));
    client.once("connect", () => client.write(JSON.stringify(body) + "\n"));
    client.setEncoding("utf8").on("data", chunk => {
      output += chunk;
      if (output.length > 32768) client.destroy(new Error("控制响应过大"));
    });
    client.once("error", reject);
    client.once("end", () => {
      try { resolve(JSON.parse(output)); } catch (error) { reject(error); }
    });
  });
}
