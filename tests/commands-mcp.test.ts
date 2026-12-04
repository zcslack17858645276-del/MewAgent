// V3-3-3：`/mcp` 命令的展示与执行测试。
//
// 只测纯函数（不启动 MCP server）：快照 → 文本，以及 executeSlash 的接线与未接线提示。

import test from "node:test";
import assert from "node:assert/strict";

import {
  createSlashContext,
  executeSlash,
  formatMcpReport,
} from "../src/ui/commands.js";
import type {
  CostSnapshot,
  McpServerSummary,
  McpSnapshot,
  SlashContext,
} from "../src/ui/commands.js";

const CONFIG_PATH = "/ws/.mewcode/mcp.json";

const COST: CostSnapshot = {
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
  estimatedTurns: 0,
};

function contextWithMcp(mcp: (() => McpSnapshot) | undefined): SlashContext {
  return {
    currentModel: "deepseek-chat",
    switchModel: () => ({ ok: true, model: "deepseek-chat" }),
    clearSession: () => ({ id: "s1", title: "t" }),
    cost: () => COST,
    ...(mcp === undefined ? {} : { mcp }),
  };
}

function snapshot(overrides: Partial<McpSnapshot> = {}): McpSnapshot {
  return { kind: "loaded", configPath: CONFIG_PATH, servers: [], ...overrides };
}

function server(overrides: Partial<McpServerSummary> = {}): McpServerSummary {
  return { name: "echo", transport: "stdio", status: "connected", toolCount: 2, ...overrides };
}

test("formatMcpReport：已关闭时说明开关与恢复方式", () => {
  const text = formatMcpReport(snapshot({ kind: "disabled" }));
  assert.match(text, /已关闭（MEWCODE_MCP=0）/);
  assert.ok(text.includes(CONFIG_PATH), text);
  assert.match(text, /删除 MEWCODE_MCP/);
});

test("formatMcpReport：未配置时指向 mcp.example.json", () => {
  const text = formatMcpReport(snapshot({ kind: "missing" }));
  assert.match(text, /未配置/);
  assert.ok(text.includes(CONFIG_PATH), text);
  assert.match(text, /mcp\.example\.json/);
});

test("formatMcpReport：配置无效时保留原因", () => {
  const text = formatMcpReport(
    snapshot({ kind: "invalid", notice: "MCP 配置无效：/ws/.mewcode/mcp.json（坏 JSON）" }),
  );
  assert.match(text, /配置无效/);
  assert.match(text, /坏 JSON/);
});

test("formatMcpReport：已配置但没有 server 时给出下一步", () => {
  const text = formatMcpReport(snapshot({ kind: "empty" }));
  assert.match(text, /没有 server/);
  assert.match(text, /至少添加一个/);
});

test("formatMcpReport：列出 server、传输方式、工具与失败原因", () => {
  const text = formatMcpReport(
    snapshot({
      servers: [
        server({ name: "fs", transport: "stdio", toolCount: 2, toolNames: ["read_file", "write_file"] }),
        server({
          name: "remote",
          transport: "http",
          status: "failed",
          toolCount: 0,
          error: "连接超时（8000ms）",
        }),
        server({ name: "sse-tools", transport: "sse", toolCount: 1, toolNames: ["search"] }),
      ],
    }),
  );

  assert.match(text, /2 个 server 已连接 \/ 3 个工具/);
  assert.ok(text.includes("- fs [stdio] 2 个工具：read_file、write_file"), text);
  assert.ok(text.includes("- remote [HTTP] 失败：连接超时（8000ms）"), text);
  assert.ok(text.includes("- sse-tools [SSE] 1 个工具：search"), text);
});

test("formatMcpReport：headers 只显示变量名或 ***，绝不显示真实值", () => {
  const text = formatMcpReport(
    snapshot({
      servers: [
        server({
          name: "remote",
          transport: "http",
          headerMasks: ["Authorization=${GITHUB_TOKEN}", "X-Api-Version=***"],
        }),
      ],
    }),
  );

  assert.match(text, /remote 凭据：Authorization=\$\{GITHUB_TOKEN\}、X-Api-Version=\*\*\*（值不显示）/);
  assert.ok(!text.includes("ghp_"), text);
});

test("formatMcpReport：全部失败时明确本地工具不受影响", () => {
  const text = formatMcpReport(
    snapshot({ servers: [server({ name: "dead", status: "failed", toolCount: 0, error: "ECONNREFUSED" })] }),
  );
  assert.match(text, /没有可用的 server/);
  assert.match(text, /本地工具不受影响/);
  assert.ok(text.includes("dead [stdio] 失败：ECONNREFUSED"), text);
});

test("executeSlash /mcp：带参数给用法，不带参数渲染快照", () => {
  const wired = contextWithMcp(() => snapshot({ servers: [server()] }));

  const usage = executeSlash({ kind: "mcp", args: ["filesystem"] }, wired);
  assert.equal(usage.kind, "message");
  if (usage.kind === "message") {
    assert.match(usage.text, /用法：\/mcp/);
  }

  const report = executeSlash({ kind: "mcp", args: [] }, wired);
  assert.equal(report.kind, "message");
  if (report.kind === "message") {
    assert.match(report.text, /MCP：1 个 server 已连接/);
  }
});

test("executeSlash /mcp：未接线时给出明确提示而不是崩", () => {
  const outcome = executeSlash({ kind: "mcp", args: [] }, contextWithMcp(undefined));
  assert.equal(outcome.kind, "message");
  if (outcome.kind === "message") {
    assert.match(outcome.text, /当前环境不支持 \/mcp/);
  }
});

test("createSlashContext：mcp 快照透传", () => {
  const controller = {
    currentModel: "deepseek-chat",
    client: { chat: async () => ({ content: "", toolCalls: [], finishReason: "stop" }) },
    switchModel: () => ({ ok: true as const, model: "deepseek-chat" }),
  };
  const expected = snapshot({ servers: [server()] });
  const context = createSlashContext(
    controller,
    () => ({ id: "s1", title: "t" }),
    () => COST,
    { mcp: () => expected },
  );
  assert.deepEqual(context.mcp?.(), expected);
});
