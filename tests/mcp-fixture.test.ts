import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startFakeMcpServer } from "./fixtures/mcp-http-server.mjs";

const FIXTURE_PATH = fileURLToPath(new URL("./fixtures/mcp-http-server.mjs", import.meta.url));
const PROTOCOL_VERSION = "2025-06-18";

interface RpcPayload {
  jsonrpc?: string;
  id?: unknown;
  result?: unknown;
  error?: unknown;
}

async function postJson(url: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(body),
  });
}

function initialize(id: number): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    method: "initialize",
    params: {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "mewagent-test", version: "0.0.0" },
    },
  };
}

interface SseEvent {
  event: string;
  data: string;
}

/** 从 ReadableStream 里按空行切出 SSE 事件；带 2s 超时，避免测试挂死。 */
function createSseReader(stream: ReadableStream<Uint8Array>): () => Promise<SseEvent> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  return async () => {
    while (true) {
      const boundary = buffer.indexOf("\n\n");
      if (boundary !== -1) {
        const raw = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        let event = "message";
        const data: string[] = [];
        for (const line of raw.split("\n")) {
          if (line.startsWith("event:")) event = line.slice("event:".length).trim();
          else if (line.startsWith("data:")) data.push(line.slice("data:".length).trim());
        }
        return { event, data: data.join("\n") };
      }
      const next = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("SSE 读取超时")), 2000)),
      ]);
      if (next.done === true) throw new Error("SSE 流提前结束");
      buffer += decoder.decode(next.value, { stream: true });
    }
  };
}

test("Streamable HTTP：initialize 后 tools/list 与 tools/call 全链路", async () => {
  const server = await startFakeMcpServer();
  try {
    const initResponse = await postJson(server.url, initialize(1));
    assert.equal(initResponse.status, 200);
    assert.ok(initResponse.headers.get("mcp-session-id"), "initialize 应返回 mcp-session-id");
    const initBody = (await initResponse.json()) as RpcPayload;
    assert.deepEqual(initBody.result, {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: { name: "mewagent-fake-mcp-http", version: "0.3.0" },
    });

    const notified = await postJson(server.url, { jsonrpc: "2.0", method: "notifications/initialized" });
    assert.equal(notified.status, 202, "notification 应返回 202 且无 body");

    const listResponse = await postJson(server.url, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    const listBody = (await listResponse.json()) as { result: { tools: { name: string }[] } };
    assert.deepEqual(
      listBody.result.tools.map((tool) => tool.name),
      ["echo", "add"],
    );

    const echoResponse = await postJson(server.url, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "echo", arguments: { text: "你好" } },
    });
    const echoBody = (await echoResponse.json()) as { result: { content: { type: string; text: string }[] } };
    assert.equal(echoBody.result.content[0]?.text, "你好");

    const addResponse = await postJson(server.url, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "add", arguments: { a: 3, b: 4 } },
    });
    const addBody = (await addResponse.json()) as { result: { content: { text: string }[] } };
    assert.equal(addBody.result.content[0]?.text, "7");
  } finally {
    await server.close();
  }
});

test("SSE：endpoint 事件 → POST /messages → 同一条流收到响应", async () => {
  const server = await startFakeMcpServer();
  const controller = new AbortController();
  try {
    const response = await fetch(server.sseUrl, {
      headers: { accept: "text/event-stream" },
      signal: controller.signal,
    });
    assert.equal(response.status, 200);
    assert.ok(response.body);
    const nextEvent = createSseReader(response.body);

    const first = await nextEvent();
    assert.equal(first.event, "ping");
    const endpoint = await nextEvent();
    assert.equal(endpoint.event, "endpoint");
    assert.match(endpoint.data, /^\/messages\?sessionId=[0-9a-f-]{36}$/);

    const postResponse = await postJson(`${server.url.replace(/\/mcp$/, "")}${endpoint.data}`, {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/list",
    });
    assert.equal(postResponse.status, 202);

    const message = await nextEvent();
    assert.equal(message.event, "message");
    const payload = JSON.parse(message.data) as { id: number; result: { tools: { name: string }[] } };
    assert.equal(payload.id, 7);
    assert.deepEqual(
      payload.result.tools.map((tool) => tool.name),
      ["echo", "add"],
    );
  } finally {
    controller.abort();
    await server.close();
  }
});

test("故障注入：401 / badjson / abort / slow", async (context) => {
  await context.test("401 返回带 WWW-Authenticate 的错误体", async () => {
    const server = await startFakeMcpServer({ fault: "401" });
    try {
      const response = await postJson(server.url, initialize(1));
      assert.equal(response.status, 401);
      assert.match(response.headers.get("www-authenticate") ?? "", /Bearer/);
      assert.match(await response.text(), /invalid_token/);
    } finally {
      await server.close();
    }
  });

  await context.test("badjson 返回 200 但 body 不是合法 JSON", async () => {
    const server = await startFakeMcpServer({ fault: "badjson" });
    try {
      const response = await postJson(server.url, initialize(1));
      assert.equal(response.status, 200);
      const raw = await response.text();
      assert.throws(() => JSON.parse(raw) as unknown);
    } finally {
      await server.close();
    }
  });

  await context.test("abort 直接断开连接", async () => {
    const server = await startFakeMcpServer({ fault: "abort" });
    try {
      await assert.rejects(postJson(server.url, initialize(1)));
    } finally {
      await server.close();
    }
  });

  await context.test("slow 延迟到指定毫秒后才响应", async () => {
    const server = await startFakeMcpServer({ fault: "slow", slowMs: 300 });
    try {
      const startedAt = Date.now();
      const response = await postJson(server.url, initialize(1));
      const elapsed = Date.now() - startedAt;
      assert.equal(response.status, 200);
      assert.ok(elapsed >= 250, `应至少延迟 250ms，实际 ${elapsed}ms`);
    } finally {
      await server.close();
    }
  });
});

test("启动/关停 10 次：无 MaxListeners 警告、端口可复用", async () => {
  const warnings: string[] = [];
  const onWarning = (warning: Error): void => {
    warnings.push(warning.message);
  };
  process.on("warning", onWarning);
  try {
    for (let index = 0; index < 10; index += 1) {
      const server = await startFakeMcpServer();
      const health = await fetch(`${server.url.replace(/\/mcp$/, "")}/health`);
      assert.equal(health.status, 200);
      await server.close();
    }
  } finally {
    process.off("warning", onWarning);
  }
  assert.deepEqual(
    warnings.filter((message) => message.includes("MaxListeners")),
    [],
  );
});

test("真实 MCP SDK 客户端可握手（Streamable HTTP + 旧式 SSE）", async () => {
  // 目的：夹具不能只和自己的手写 JSON-RPC 自洽，必须能被 0.3 实际要用的 SDK transport 握手，
  // 否则 V3-3-x 才发现要改夹具，代价更大。
  const httpServer = await startFakeMcpServer();
  const httpClient = new Client({ name: "fixture-probe", version: "0.0.0" }, { capabilities: {} });
  try {
    await httpClient.connect(new StreamableHTTPClientTransport(new URL(httpServer.url)));
    const tools = await httpClient.listTools();
    assert.deepEqual(
      tools.tools.map((tool) => tool.name),
      ["echo", "add"],
    );
    const echo = await httpClient.callTool({ name: "echo", arguments: { text: "sdk" } });
    assert.deepEqual(echo.content, [{ type: "text", text: "sdk" }]);
  } finally {
    await httpClient.close();
    await httpServer.close();
  }

  const sseServer = await startFakeMcpServer();
  const sseClient = new Client({ name: "fixture-probe", version: "0.0.0" }, { capabilities: {} });
  try {
    await sseClient.connect(new SSEClientTransport(new URL(sseServer.sseUrl)));
    const tools = await sseClient.listTools();
    assert.deepEqual(
      tools.tools.map((tool) => tool.name),
      ["echo", "add"],
    );
  } finally {
    await sseClient.close();
    await sseServer.close();
  }
});

test("CLI：--port 0 启动并打印真实端口，进程可被终止", async () => {
  const child = spawn(process.execPath, [FIXTURE_PATH, "--port", "0"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const url = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CLI 启动超时")), 5000);
      let buffer = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        buffer += chunk;
        const match = /listening on (http:\/\/\S+)/.exec(buffer);
        if (match?.[1] !== undefined) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      child.once("error", reject);
    });
    const health = await fetch(`${url.replace(/\/mcp$/, "")}/health`);
    assert.equal(health.status, 200);
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  } finally {
    child.kill();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000);
      if (child.exitCode !== null) {
        clearTimeout(timer);
        resolve();
        return;
      }
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
});
