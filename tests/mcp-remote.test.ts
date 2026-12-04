import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MCP_REMOTE_ATTEMPTS,
  MCP_REMOTE_CONNECT_TIMEOUT_MS,
  connectMcpServers,
  type McpClientManager,
} from "../src/mcp/client.js";
import type { McpServerConfig } from "../src/mcp/config.js";
import { startFakeMcpServer } from "./fixtures/mcp-http-server.mjs";

/**
 * V3-3-2：远程端到端与失败隔离。
 * 用真实 SDK transport 打本地假 server（不联网、不起子进程），覆盖
 * Streamable HTTP / 旧式 SSE 全链路，以及 401、慢响应、断流三类故障的隔离性。
 */

function remote(url: string, extra: Partial<McpServerConfig> = {}): McpServerConfig {
  return { kind: "remote", url, headers: {}, ...extra } as McpServerConfig;
}

async function connect(
  servers: Readonly<Record<string, McpServerConfig>>,
  options = {},
): Promise<McpClientManager> {
  return connectMcpServers({ servers }, options);
}

test("Streamable HTTP 全链路：握手 → listTools → callTool", async () => {
  const server = await startFakeMcpServer();
  try {
    const manager = await connect({ remote: remote(server.url) });
    try {
      const state = manager.servers[0];
      assert.ok(state);
      assert.equal(state.status, "connected");
      assert.deepEqual(
        state.tools.map((tool) => tool.name).sort(),
        ["add", "echo"],
      );

      const echoed = await manager.callTool("remote", "echo", { text: "远程链路" });
      assert.equal(echoed.isError, false);
      const block = echoed.content[0];
      assert.ok(block);
      assert.equal(block.type, "text");
      assert.equal(block.type === "text" ? block.text : "", "远程链路");

      const sum = await manager.callTool("remote", "add", { a: 1, b: 2 });
      assert.equal(sum.content[0]?.type === "text" ? sum.content[0].text : "", "3");
    } finally {
      await manager.close();
    }
  } finally {
    await server.close();
  }
});

test("旧式 SSE 全链路：/sse 握手 → listTools → callTool", async () => {
  const server = await startFakeMcpServer();
  try {
    // sseUrl 以 /sse 结尾，按 V3-3-1 的推断规则应选 SSEClientTransport。
    const manager = await connect({ remote: remote(server.sseUrl) });
    try {
      const state = manager.servers[0];
      assert.ok(state);
      assert.equal(state.status, "connected");
      assert.equal(state.tools.length, 2);
      const echoed = await manager.callTool("remote", "echo", { text: "sse ok" });
      assert.equal(echoed.content[0]?.type === "text" ? echoed.content[0].text : "", "sse ok");
    } finally {
      await manager.close();
    }
  } finally {
    await server.close();
  }
});

test("401 只让该 server 不可用，其余 server 与调用不受影响", async () => {
  const good = await startFakeMcpServer();
  const unauthorized = await startFakeMcpServer({ fault: "401" });
  try {
    const manager = await connect({
      good: remote(good.url),
      unauthorized: remote(unauthorized.url),
    });
    try {
      const byName = new Map(manager.servers.map((server) => [server.name, server]));
      assert.equal(byName.get("good")?.status, "connected");
      const failed = byName.get("unauthorized");
      assert.equal(failed?.status, "failed");
      assert.match(failed?.error ?? "", /401|invalid_token/);

      await assert.rejects(() => manager.callTool("unauthorized", "echo", { text: "x" }), /不可用/);
      const echoed = await manager.callTool("good", "echo", { text: "仍然可用" });
      assert.equal(echoed.content[0]?.type === "text" ? echoed.content[0].text : "", "仍然可用");
    } finally {
      await manager.close();
    }
  } finally {
    await good.close();
    await unauthorized.close();
  }
});

test("慢响应按连接超时失败，且不拖慢其它 server", async () => {
  assert.equal(MCP_REMOTE_CONNECT_TIMEOUT_MS, 8_000);
  assert.equal(MCP_REMOTE_ATTEMPTS, 2);
  const fast = await startFakeMcpServer();
  // 夹具默认 9s 慢响应会等比拖长测试；这里把超时压到 400ms 验证同一段逻辑，
  // 8s 默认值由上一条断言固定。
  const slow = await startFakeMcpServer({ fault: "slow", slowMs: 1_200 });
  try {
    const startedAt = Date.now();
    const manager = await connect(
      { fast: remote(fast.url), slow: remote(slow.url) },
      { connectTimeoutMs: 400 },
    );
    const elapsed = Date.now() - startedAt;
    try {
      const byName = new Map(manager.servers.map((server) => [server.name, server]));
      assert.equal(byName.get("fast")?.status, "connected");
      const failed = byName.get("slow");
      assert.equal(failed?.status, "failed");
      assert.match(failed?.error ?? "", /连接 MCP server "slow" 超时（400ms）/);
      // 两次尝试 × 400ms，远小于 8s（若超时没生效会等到 1.2s 以上）。
      assert.ok(elapsed < 3_000, `耗时 ${elapsed}ms 超出预期`);
      await manager.callTool("fast", "echo", { text: "ok" });
    } finally {
      await manager.close();
    }
  } finally {
    await fast.close();
    await slow.close();
  }
});

test("断流（socket 被断开）只让该 server 失败，错误可读", async () => {
  const good = await startFakeMcpServer();
  const broken = await startFakeMcpServer({ fault: "abort" });
  try {
    const manager = await connect({ good: remote(good.url), broken: remote(broken.url) });
    try {
      const byName = new Map(manager.servers.map((server) => [server.name, server]));
      assert.equal(byName.get("good")?.status, "connected");
      const failed = byName.get("broken");
      assert.equal(failed?.status, "failed");
      assert.ok((failed?.error ?? "").length > 0, "失败必须带原因");
      await manager.callTool("good", "add", { a: 2, b: 3 });
    } finally {
      await manager.close();
    }
  } finally {
    await good.close();
    await broken.close();
  }
});

test("关闭后不残留句柄：manager.close 与 server.close 都能及时结束", async () => {
  const server = await startFakeMcpServer();
  const manager = await connect({ remote: remote(server.sseUrl) });
  const startedAt = Date.now();
  await manager.close();
  await server.close();
  assert.ok(Date.now() - startedAt < 3_000);
});
