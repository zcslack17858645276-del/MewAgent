#!/usr/bin/env node
// MCP HTTP fixture（测试用，不联网、不依赖外部进程）：同时提供
//   1) Streamable HTTP：POST /mcp（默认 JSON 响应，--sse-response 时用 SSE 单事件响应）
//   2) 旧式 SSE：GET /sse 先发 `event: endpoint`，再把响应推回同一条 SSE 流（POST /messages）
// 只实现 0.3 用到的方法：initialize / ping / notifications/* / tools/list / tools/call。
// 约定与故障开关见 docs/v0.3/testing.md 附录 B。
//
// 直接运行：
//   node tests/fixtures/mcp-http-server.mjs --port 0 [--fault=401|slow|abort|badjson] [--slow-ms=9000]
// 作为模块（测试里推荐，省掉子进程与端口竞态）：
//   import { startFakeMcpServer } from "./mcp-http-server.mjs";
//   const srv = await startFakeMcpServer({ fault: "401" });
//   await fetch(srv.url, { method: "POST", ... }); await srv.close();
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

const SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache, no-transform",
  connection: "keep-alive",
};

const SERVER_INFO = { name: "mewagent-fake-mcp-http", version: "0.3.0" };
const PROTOCOL_VERSION = "2025-06-18";

const TOOLS = [
  {
    name: "echo",
    description: "回显输入的文本（远程链路冒烟用）",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    },
  },
  {
    name: "add",
    description: "两个数字相加（校验 JSON 参数透传）",
    inputSchema: {
      type: "object",
      properties: { a: { type: "number" }, b: { type: "number" } },
      required: ["a", "b"],
    },
  },
];

/**
 * @typedef {object} FakeMcpServerOptions
 * @property {string} [host]
 * @property {number} [port]
 * @property {"none"|"401"|"slow"|"abort"|"badjson"} [fault]
 * @property {number} [slowMs]
 * @property {boolean} [quiet]
 * @property {boolean} [sseResponse]
 */

/**
 * @typedef {object} FakeMcpServer
 * @property {string} host
 * @property {number} port
 * @property {string} url       Streamable HTTP 端点（POST /mcp）
 * @property {string} sseUrl    旧式 SSE 端点（GET /sse）
 * @property {() => Promise<void>} close
 */

/**
 * @param {FakeMcpServerOptions} [options]
 * @returns {Promise<FakeMcpServer>}
 */
export function startFakeMcpServer(options = {}) {
  const host = options.host ?? "127.0.0.1";
  const fault = options.fault ?? "none";
  const slowMs = options.slowMs ?? 9000;
  const quiet = options.quiet ?? true;
  const sseResponse = options.sseResponse ?? false;

  /** @type {Map<string, import("node:http").ServerResponse>} */
  const sseStreams = new Map();
  /** @type {Set<import("node:net").Socket>} */
  const sockets = new Set();
  /** @type {string | null} */
  let sessionId = null;

  const server = createServer((req, res) => {
    handleRequest(req, res).catch((error) => {
      if (!res.headersSent) {
        res.writeHead(500, JSON_HEADERS);
      }
      res.end(JSON.stringify({ error: `fixture 内部错误：${String(error)}` }));
    });
  });

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  function closeStreams() {
    for (const stream of sseStreams.values()) {
      stream.end();
    }
    sseStreams.clear();
  }

  /** @param {() => void} done */
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, host, () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      const base = `http://${host}:${port}`;
      /** @type {FakeMcpServer} */
      const handle = {
        host,
        port,
        url: `${base}/mcp`,
        sseUrl: `${base}/sse`,
        async close() {
          closeStreams();
          for (const socket of sockets) {
            socket.destroy();
          }
          sockets.clear();
          await new Promise((done) => server.close(() => done()));
        },
      };
      if (!quiet) {
        process.stdout.write(`[fake-mcp] listening on ${handle.url}\n`);
        process.stdout.write(`[fake-mcp] sse on ${handle.sseUrl}\n`);
      }
      resolve(handle);
    });
  });

  /** @param {import("node:http").IncomingMessage} req @param {import("node:http").ServerResponse} res */
  async function handleRequest(req, res) {
    const url = new URL(req.url ?? "/", `http://${host}`);
    if (req.method === "GET" && url.pathname === "/health") {
      sendJson(res, 200, { ok: true, fault, sseResponse });
      return;
    }
    if (req.method === "GET" && url.pathname === "/sse") {
      openSseStream(res);
      return;
    }
    if (req.method === "POST" && url.pathname === "/messages") {
      await handleSseMessage(req, res, url);
      return;
    }
    if (url.pathname === "/mcp") {
      if (req.method === "POST") {
        await handleMcpPost(req, res);
        return;
      }
      if (req.method === "DELETE") {
        sessionId = null;
        sendJson(res, 200, {});
        return;
      }
      if (req.method === "GET") {
        openSseStream(res);
        return;
      }
    }
    sendJson(res, 404, { error: `未知路径：${req.method} ${url.pathname}` });
  }

  /**
   * 统一故障注入。返回 true 表示请求已被处理（调用方直接 return）。
   * @param {import("node:http").IncomingMessage} req
   * @param {import("node:http").ServerResponse} res
   */
  async function applyFault(req, res) {
    if (fault === "401") {
      res.writeHead(401, {
        ...JSON_HEADERS,
        "www-authenticate": 'Bearer realm="fake-mcp", error="invalid_token"',
      });
      res.end(JSON.stringify({ error: "invalid_token", error_description: "fixture 401" }));
      return true;
    }
    if (fault === "abort") {
      req.socket.destroy();
      return true;
    }
    if (fault === "badjson") {
      res.writeHead(200, JSON_HEADERS);
      res.end('{ "jsonrpc": "2.0", "id": 1, "result": ');
      return true;
    }
    if (fault === "slow") {
      await delay(slowMs);
    }
    return false;
  }

  /** @param {import("node:http").IncomingMessage} req @param {import("node:http").ServerResponse} res */
  async function handleMcpPost(req, res) {
    const body = await readBody(req);
    if (body === null) {
      sendJson(res, 413, { error: "请求体过大" });
      return;
    }
    if (await applyFault(req, res)) return;

    /** @type {unknown} */
    let message;
    try {
      message = JSON.parse(body);
    } catch {
      sendJson(res, 400, parseError());
      return;
    }

    if (Array.isArray(message)) {
      const results = [];
      for (const item of message) {
        const result = await dispatch(item);
        if (result !== null) results.push(result);
      }
      sendJson(res, results.length === 0 ? 202 : 200, results, sessionId);
      return;
    }
    if (message === null || typeof message !== "object") {
      sendJson(res, 400, parseError());
      return;
    }
    const id = /** @type {{ id?: unknown }} */ (message).id;
    if (id === undefined) {
      sendEmpty(res, 202, sessionId);
      return;
    }
    const payload = await dispatch(message);
    if (sseResponse) {
      res.writeHead(200, { ...SSE_HEADERS, ...sessionHeader() });
      res.end(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
      return;
    }
    sendJson(res, 200, payload, sessionId);
  }

  /** @param {import("node:http").IncomingMessage} req @param {import("node:http").ServerResponse} res @param {URL} url */
  async function handleSseMessage(req, res, url) {
    const target = url.searchParams.get("sessionId") ?? "";
    const body = await readBody(req);
    if (body === null) {
      sendJson(res, 413, { error: "请求体过大" });
      return;
    }
    if (await applyFault(req, res)) return;

    /** @type {unknown} */
    let message;
    try {
      message = JSON.parse(body);
    } catch {
      sendJson(res, 400, parseError());
      return;
    }
    const id = message !== null && typeof message === "object" ? /** @type {{ id?: unknown }} */ (message).id : undefined;
    if (id === undefined) {
      sendEmpty(res, 202, null);
      return;
    }
    const payload = await dispatch(message);
    const stream = sseStreams.get(target);
    if (stream === undefined) {
      sendJson(res, 404, { error: `SSE 会话不存在：${target}` });
      return;
    }
    stream.write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
    sendEmpty(res, 202, null);
  }

  /** @param {import("node:http").ServerResponse} res */
  function openSseStream(res) {
    const id = randomUUID();
    res.writeHead(200, SSE_HEADERS);
    res.write("event: ping\ndata: {}\n\n");
    res.write(`event: endpoint\ndata: /messages?sessionId=${id}\n\n`);
    sseStreams.set(id, res);
    res.on("close", () => {
      sseStreams.delete(id);
    });
  }

  /**
   * 处理一条 JSON-RPC 消息，notification 返回 null。
   * @param {unknown} raw
   * @returns {Promise<Record<string, unknown> | null>}
   */
  async function dispatch(raw) {
    if (raw === null || typeof raw !== "object") {
      return rpcError(null, -32600, "invalid request");
    }
    const request = /** @type {{ id?: unknown; method?: unknown; params?: unknown }} */ (raw);
    const id = request.id ?? null;
    const method = typeof request.method === "string" ? request.method : "";
    if (id === null && method.startsWith("notifications/")) return null;
    if (method === "initialize") {
      if (sessionId === null) sessionId = randomUUID();
      const params = /** @type {{ protocolVersion?: unknown }} */ (request.params ?? {});
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      };
    }
    if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
    if (method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
    if (method === "tools/call") {
      const params = /** @type {{ name?: unknown; arguments?: unknown }} */ (request.params ?? {});
      const name = typeof params.name === "string" ? params.name : "";
      const args =
        params.arguments !== null && typeof params.arguments === "object" ? /** @type {Record<string, unknown>} */ (params.arguments) : {};
      if (name === "echo") {
        return {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: String(args["text"] ?? "") }] },
        };
      }
      if (name === "add") {
        const a = Number(args["a"] ?? 0);
        const b = Number(args["b"] ?? 0);
        if (Number.isNaN(a) || Number.isNaN(b)) {
          return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "Error: a/b 必须是数字" }], isError: true } };
        }
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: String(a + b) }] } };
      }
      return {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: `Error: 未知工具 ${name}` }], isError: true },
      };
    }
    if (method.startsWith("notifications/")) return null;
    return rpcError(id, -32601, `未实现方法：${method}`);
  }

  function sessionHeader() {
    return sessionId === null ? {} : { "mcp-session-id": sessionId };
  }
}

/** @param {import("node:http").IncomingMessage} req @returns {Promise<string | null>} */
async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** @param {import("node:http").ServerResponse} res @param {number} status @param {unknown} body @param {string | null} [sessionId] */
function sendJson(res, status, body, sessionId = null) {
  res.writeHead(status, {
    ...JSON_HEADERS,
    ...(sessionId === null ? {} : { "mcp-session-id": sessionId }),
  });
  res.end(JSON.stringify(body));
}

/** @param {import("node:http").ServerResponse} res @param {number} status @param {string | null} [sessionId] */
function sendEmpty(res, status, sessionId = null) {
  res.writeHead(status, {
    ...(sessionId === null ? {} : { "mcp-session-id": sessionId }),
  });
  res.end();
}

function parseError() {
  return { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } };
}

/** @param {unknown} id @param {number} code @param {string} message */
function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

/** @param {number} ms */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---- CLI 入口：被直接执行时才启动（被 import 时不启动）----
const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  const args = process.argv.slice(2);
  /** @param {string} name @param {string} [fallback] */
  const argValue = (name, fallback) => {
    const index = args.indexOf(name);
    if (index === -1) return fallback;
    return args[index + 1];
  };
  const port = Number(argValue("--port", "0"));
  const host = argValue("--host", "127.0.0.1") ?? "127.0.0.1";
  const fault = /** @type {"none"|"401"|"slow"|"abort"|"badjson"} */ (argValue("--fault", "none") ?? "none");
  const slowMs = Number(argValue("--slow-ms", "9000"));
  const quiet = args.includes("--quiet");
  const sseResponse = args.includes("--sse-response");

  const server = await startFakeMcpServer({ host, port, fault, slowMs, quiet, sseResponse });
  if (!quiet) {
    process.stdout.write(`[fake-mcp] 端口 ${server.port}（fault=${fault}）\n`);
  }
  const shutdown = async () => {
    await server.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}
