import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { captureTui, reply, turnOptions } from "./tui-fixture.js";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import {
  MCP_CALL_TIMEOUT_MS,
  MCP_CONNECT_TIMEOUT_MS,
  MCP_REMOTE_ATTEMPTS,
  connectMcpServers,
  createServerTransport,
  resolveCallTimeoutMs,
  type McpClientManager,
} from "../src/mcp/client.js";
import type { McpConfigFile, McpServerConfig } from "../src/mcp/config.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";

const FIXTURE_PATH = fileURLToPath(new URL("./fixtures/mcp-echo-server.mjs", import.meta.url));

const managers: McpClientManager[] = [];

function fixtureServer(mode?: string): McpServerConfig {
  return {
    kind: "stdio",
    command: process.execPath,
    args: [FIXTURE_PATH],
    env: mode === undefined ? {} : { MCP_FIXTURE_MODE: mode },
  };
}

function config(servers: Readonly<Record<string, McpServerConfig>>): McpConfigFile {
  return { servers };
}

/** 连接必定失败的假 transport：验证重试次数与失败隔离，不触网。 */
function failingTransport(): Transport {
  return {
    async start(): Promise<void> {
      throw new Error("模拟连接失败");
    },
    async send(): Promise<void> {
      throw new Error("不应发送消息");
    },
    async close(): Promise<void> {
      // 无需清理。
    },
  } as unknown as Transport;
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

test("V3-3-1 调用超时：远程 timeoutMs 覆盖默认，stdio 与注入仍按优先级", () => {
  const remote = {
    kind: "remote",
    url: "https://example.com/mcp",
    headers: {},
    timeoutMs: 1_500,
  } satisfies McpServerConfig;
  assert.equal(resolveCallTimeoutMs(remote), 1_500);
  assert.equal(resolveCallTimeoutMs(remote, { callTimeoutMs: 2_500 }), 2_500);
  const remoteDefault = {
    kind: "remote",
    url: "https://example.com/mcp",
    headers: {},
  } satisfies McpServerConfig;
  assert.equal(resolveCallTimeoutMs(remoteDefault), MCP_CALL_TIMEOUT_MS);
  assert.equal(resolveCallTimeoutMs(fixtureServer()), MCP_CALL_TIMEOUT_MS);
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

test("V3-3-1 远程连接失败会重试一次，且不影响其它 server", async () => {
  let remoteAttempts = 0;
  let stdioAttempts = 0;
  const manager = await connectMcpServers(
    config({
      remote: { kind: "remote", url: "https://example.com/mcp", headers: {} },
      local: fixtureServer(),
    }),
    {
      transportFactory: (serverConfig) => {
        if (serverConfig.kind === "remote") {
          remoteAttempts += 1;
          return failingTransport();
        }
        stdioAttempts += 1;
        return createServerTransport(serverConfig);
      },
    },
  );
  managers.push(manager);
  assert.equal(remoteAttempts, MCP_REMOTE_ATTEMPTS);
  assert.equal(stdioAttempts, 1);
  const remote = manager.servers.find((server) => server.name === "remote");
  const local = manager.servers.find((server) => server.name === "local");
  assert.equal(remote?.status, "failed");
  assert.match(remote?.error ?? "", /模拟连接失败/);
  assert.equal(local?.status, "connected");
});

test("V3-3-1 stdio 连接失败不重试（保持 v0.2 行为）", async () => {
  let attempts = 0;
  const manager = await connectMcpServers(config({ broken: fixtureServer() }), {
    transportFactory: () => {
      attempts += 1;
      return failingTransport();
    },
  });
  managers.push(manager);
  assert.equal(attempts, 1);
  assert.equal(manager.servers[0]?.status, "failed");
});

test("V3-3-1 远程连接被拒绝时错误带底层原因", async () => {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });

  const manager = await connectMcpServers(
    {
      servers: {
        dead: { kind: "remote", url: `http://127.0.0.1:${port}/mcp`, headers: {} },
      },
    },
    { connectTimeoutMs: 2_000 },
  );
  managers.push(manager);
  const dead = manager.servers[0];
  assert.equal(dead?.status, "failed");
  assert.match(dead?.error ?? "", /ECONNREFUSED|fetch failed/);
});
test("tools/list 以返回的游标取第二页，模型声明和 /mcp 共享完整列表", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "mewagent-pages-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, ".mewcode"));
  writeFileSync(path.join(root, ".mewcode", "mcp.json"), JSON.stringify(config({
    paged: fixtureServer("pages"), bad: fixtureServer("pages-error"), normal: fixtureServer(),
  })));
  let request = "";
  const tui = await captureTui(t, async (_url, init) => { request = init.body; return reply(); }, root);
  const report = await tui.slash?.("/mcp", []);
  assert.match(report?.text ?? "", /paged .*2 个工具.*echo.*big/);
  assert.match(report?.text ?? "", /invalid second page/);
  await tui.runTurn([{ role: "user", content: "列出" }], turnOptions());
  for (const name of ["mcp__paged__echo", "mcp__paged__big", "mcp__normal__echo", "read_file"]) {
    assert.ok(request.includes('"name":"' + name + '"'), name);
  }
  assert.ok(!request.includes("mcp__bad__"));
});

for (const [mode, reason] of [["pages-loop", /游标/], ["pages-error", /second page/], ["pages-timeout", /超时/]] as const) {
  test("分页失败不注册部分工具且其他服务仍可用：" + mode, async () => {
    const manager = await connect({ bad: fixtureServer(mode), good: fixtureServer() }, { callTimeoutMs: 500 });
    const [bad, good] = manager.servers;
    assert.equal(bad?.status, "failed");
    assert.match(bad.error ?? "", reason);
    assert.deepEqual(bad.tools, []);
    assert.equal(good?.tools.length, 4);
    assert.equal((await manager.callTool("good", "echo", { text: "ok" })).isError, false);
  });
}

test("分页重名只停用异常服务，不泄漏部分工具", async () => {
  const manager = await connect({ dup: fixtureServer("pages-duplicate"), normal: fixtureServer() });
  const [bad, good] = manager.servers;
  assert.equal(bad?.status, "failed");
  assert.match(bad.error ?? "", /工具名重复/);
  assert.deepEqual(bad.tools, []);
  assert.equal(good?.status, "connected");
});

test("取完后页仍按 SDK 校验前页工具的结构化输出和执行方式", async () => {
  const manager = await connect({ schema: fixtureServer("pages-schema") });
  assert.deepEqual(manager.servers[0]?.tools.map((item) => item.name), ["echo", "slow", "big"]);
  await assert.rejects(manager.callTool("schema", "echo", { text: "no schema" }), /structured content/);
  await assert.rejects(manager.callTool("schema", "slow", { ms: 0 }), /task-based execution/);
});
