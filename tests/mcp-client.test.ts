import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  MCP_CALL_TIMEOUT_MS,
  MCP_CONNECT_TIMEOUT_MS,
  connectMcpServers,
  type McpClientManager,
} from "../src/mcp/client.js";
import type { McpConfigFile, McpServerConfig } from "../src/mcp/config.js";

const FIXTURE_PATH = fileURLToPath(new URL("./fixtures/mcp-echo-server.mjs", import.meta.url));

const managers: McpClientManager[] = [];

function fixtureServer(mode?: string): McpServerConfig {
  return {
    command: process.execPath,
    args: [FIXTURE_PATH],
    env: mode === undefined ? {} : { MCP_FIXTURE_MODE: mode },
  };
}

function config(servers: Readonly<Record<string, McpServerConfig>>): McpConfigFile {
  return { servers };
}

async function connect(
  servers: Readonly<Record<string, McpServerConfig>>,
  options: { connectTimeoutMs?: number; callTimeoutMs?: number } = {},
): Promise<McpClientManager> {
  const manager = await connectMcpServers(config(servers), options);
  managers.push(manager);
  return manager;
}

afterEach(async () => {
  for (const manager of managers.splice(0)) {
    await manager.close();
  }
});

test("默认超时常量与 plan D9 一致：连接 5s、调用 60s", () => {
  assert.equal(MCP_CONNECT_TIMEOUT_MS, 5_000);
  assert.equal(MCP_CALL_TIMEOUT_MS, 60_000);
});

test("连接 fixture：状态 connected 并列出 4 个工具", async () => {
  const manager = await connect({ echo: fixtureServer() });
  assert.equal(manager.servers.length, 1);
  const server = manager.servers[0];
  assert.ok(server);
  assert.equal(server.name, "echo");
  assert.equal(server.status, "connected");
  assert.equal(server.error, undefined);
  const names = server.tools.map((tool) => tool.name).sort();
  assert.deepEqual(names, ["big", "echo", "fail", "slow"]);
  const echo = server.tools.find((tool) => tool.name === "echo");
  assert.ok(echo);
  assert.equal(echo.readOnlyHint, false);
  assert.deepEqual((echo.inputSchema as { properties?: unknown }).properties, {
    text: { type: "string" },
  });
});

test("callTool echo 返回文本内容", async () => {
  const manager = await connect({ echo: fixtureServer() });
  const result = await manager.callTool("echo", "echo", { text: "你好，MCP" });
  assert.equal(result.isError, false);
  assert.deepEqual(result.content, [{ type: "text", text: "你好，MCP" }]);
});

test("callTool fail 返回 isError:true 且不抛错", async () => {
  const manager = await connect({ echo: fixtureServer() });
  const result = await manager.callTool("echo", "fail");
  assert.equal(result.isError, true);
  assert.deepEqual(result.content, [{ type: "text", text: "fixture failure" }]);
});

test("callTool big 原样返回 40KB 文本（截断归 V2-4-3 适配器）", async () => {
  const manager = await connect({ echo: fixtureServer() });
  const result = await manager.callTool("echo", "big");
  const first = result.content[0];
  assert.ok(first && first.type === "text");
  assert.equal(first.text.length, 40_000);
});

test("未知工具返回可读错误", async () => {
  const manager = await connect({ echo: fixtureServer() });
  await assert.rejects(manager.callTool("echo", "nope"), /未知工具|nope/);
});

test("调用不存在的 server 返回可读错误", async () => {
  const manager = await connect({ echo: fixtureServer() });
  await assert.rejects(manager.callTool("missing", "echo"), /不在配置中/);
});

test("crash 模式 server 标记 failed，其它 server 不受影响", async () => {
  const manager = await connect({ bad: fixtureServer("crash"), good: fixtureServer() });
  const bad = manager.servers.find((server) => server.name === "bad");
  const good = manager.servers.find((server) => server.name === "good");
  assert.ok(bad);
  assert.ok(good);
  assert.equal(bad.status, "failed");
  assert.ok((bad.error ?? "").length > 0);
  assert.equal(good.status, "connected");
  const result = await manager.callTool("good", "echo", { text: "ok" });
  assert.deepEqual(result.content, [{ type: "text", text: "ok" }]);
  await assert.rejects(manager.callTool("bad", "echo"), /不可用/);
});

test("hang 模式 server 在连接超时后标记 failed 且不挂死", async () => {
  const startedAt = Date.now();
  const manager = await connect(
    { hang: fixtureServer("hang"), good: fixtureServer() },
    { connectTimeoutMs: 300 },
  );
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 5_000, `连接不应挂死（实际 ${elapsed}ms）`);
  const hang = manager.servers.find((server) => server.name === "hang");
  const good = manager.servers.find((server) => server.name === "good");
  assert.ok(hang);
  assert.ok(good);
  assert.equal(hang.status, "failed");
  assert.match(hang.error ?? "", /超时/);
  assert.equal(good.status, "connected");
});

test("callTool 超时：在设定的调用超时内返回错误，不挂死", async () => {
  const manager = await connect({ echo: fixtureServer() }, { callTimeoutMs: 80 });
  const startedAt = Date.now();
  await assert.rejects(manager.callTool("echo", "slow", { ms: 400 }), /超时/);
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 3_000, `调用超时应快速返回（实际 ${elapsed}ms）`);
});

test("close 可重复调用且不抛错", async () => {
  const manager = await connect({ echo: fixtureServer() });
  await manager.close();
  await manager.close();
});

test("空配置返回空的 server 列表", async () => {
  const manager = await connect({});
  assert.deepEqual(manager.servers, []);
  await manager.close();
});
