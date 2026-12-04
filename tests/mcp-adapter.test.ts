import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  MCP_OUTPUT_TRUNCATED_NOTE,
  MCP_TOOL_NAME_MAX_LENGTH,
  MCP_TOOL_OUTPUT_MAX_BYTES,
  adaptMcpTools,
  renderMcpContent,
  sanitizeMcpNameSegment,
  toMcpToolName,
  type McpToolSource,
} from "../src/mcp/adapter.js";
import { connectMcpServers, type McpClientManager, type McpContentBlock } from "../src/mcp/client.js";
import type { McpConfigFile, McpServerConfig } from "../src/mcp/config.js";
import type { McpServerState, McpToolInfo } from "../src/mcp/client.js";
import type { ToolRunContext } from "../src/types.js";

const FIXTURE_PATH = fileURLToPath(new URL("./fixtures/mcp-echo-server.mjs", import.meta.url));
const CTX: ToolRunContext = { workspace: "/tmp" };

const managers: McpClientManager[] = [];

afterEach(async () => {
  for (const manager of managers.splice(0)) {
    await manager.close();
  }
});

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

function toolInfo(name: string, overrides: Partial<McpToolInfo> = {}): McpToolInfo {
  return {
    name,
    description: `工具 ${name}`,
    inputSchema: { type: "object", properties: {} },
    readOnlyHint: false,
    ...overrides,
  };
}

function serverState(name: string, tools: McpToolInfo[], status: McpServerState["status"] = "connected"): McpServerState {
  return { name, status, tools };
}

function fakeSource(
  servers: readonly McpServerState[],
  handler?: (
    server: string,
    tool: string,
    args: Record<string, unknown>,
  ) => { readonly content: readonly McpContentBlock[]; readonly isError: boolean } | Promise<{ readonly content: readonly McpContentBlock[]; readonly isError: boolean }>,
): McpToolSource & { readonly calls: readonly { server: string; tool: string; args: Record<string, unknown> }[] } {
  const calls: { server: string; tool: string; args: Record<string, unknown> }[] = [];
  return {
    servers,
    calls,
    async callTool(server, tool, args = {}) {
      calls.push({ server, tool, args });
      if (handler === undefined) {
        return { content: [{ type: "text", text: `${server}/${tool}` }], isError: false };
      }
      return handler(server, tool, args);
    },
  };
}

test("命名：前缀 `mcp__<server>__<tool>`，非法字符替换为下划线", () => {
  assert.equal(toMcpToolName("echo", "echo"), "mcp__echo__echo");
  assert.equal(toMcpToolName("my.server", "read file"), "mcp__my_server__read_file");
  assert.equal(sanitizeMcpNameSegment("a/b:c"), "a_b_c");
  assert.equal(sanitizeMcpNameSegment(""), "_");
});

test("命名：超过 64 字符时截断并追加 4 位哈希，结果稳定且可区分", () => {
  const first = toMcpToolName("s".repeat(80), "t".repeat(80));
  const second = toMcpToolName("s".repeat(80), "t".repeat(80));
  const other = toMcpToolName("s".repeat(80), `${"t".repeat(79)}u`);
  assert.equal(first, second);
  assert.ok(first.length <= MCP_TOOL_NAME_MAX_LENGTH);
  assert.match(first, /^mcp__s+/);
  assert.notEqual(first, other);
});

test("adapt：只注册 connected server 的工具，schema/description 映射正确", () => {
  const schema = { type: "object", properties: { path: { type: "string" } }, required: ["path"] };
  const source = fakeSource([
    serverState("fs", [toolInfo("read_file", { description: "读取文件", inputSchema: schema })]),
    serverState("dead", [toolInfo("ignored")], "failed"),
  ]);
  const adapted = adaptMcpTools(source);
  assert.equal(adapted.tools.length, 1);
  const tool = adapted.tools[0];
  assert.ok(tool);
  assert.equal(tool.name, "mcp__fs__read_file");
  assert.ok(tool.description.includes("读取文件"));
  assert.ok(tool.description.includes("MCP server fs"));
  assert.deepEqual(tool.parameters, schema);
  assert.equal(tool.readOnly, false);
  assert.equal(adapted.skipped.length, 0);
});

test("readOnlyHint 默认不绕过 gate，仅当 trustReadOnly 返回 true 才标记只读", () => {
  const source = fakeSource([
    serverState("fs", [
      toolInfo("read_file", { readOnlyHint: true }),
      toolInfo("write_file", { readOnlyHint: false }),
    ]),
  ]);
  const byDefault = adaptMcpTools(source);
  assert.deepEqual(
    byDefault.tools.map((tool) => tool.readOnly),
    [false, false],
  );
  const trusted = adaptMcpTools({ ...source, callTool: source.callTool }, { trustReadOnly: (name) => name === "fs" });
  assert.deepEqual(
    trusted.tools.map((tool) => tool.readOnly),
    [true, false],
  );
  assert.ok(trusted.tools[0]?.description.includes("只读提示"));
});

test("规范化后重名的工具生成唯一名字", () => {
  const source = fakeSource([serverState("s", [toolInfo("a.b"), toolInfo("a_b")])]);
  const adapted = adaptMcpTools(source);
  assert.equal(adapted.tools.length, 2);
  const names = adapted.tools.map((tool) => tool.name);
  assert.equal(new Set(names).size, 2);
  for (const name of names) {
    assert.match(name, /^mcp__s__a_b/);
    assert.ok(name.length <= MCP_TOOL_NAME_MAX_LENGTH);
  }
});

test("空工具名跳过并记录原因", () => {
  const source = fakeSource([serverState("s", [toolInfo("  ")])]);
  const adapted = adaptMcpTools(source);
  assert.equal(adapted.tools.length, 0);
  assert.equal(adapted.skipped.length, 1);
  assert.ok(adapted.skipped[0]?.reason.includes("空"));
});

test("run：多个 text 块按换行拼接，并透传参数", async () => {
  const source = fakeSource([serverState("s", [toolInfo("echo")])], () => ({
    content: [
      { type: "text", text: "line1" },
      { type: "text", text: "line2" },
    ],
    isError: false,
  }));
  const adapted = adaptMcpTools(source);
  const tool = adapted.tools[0];
  assert.ok(tool);
  const result = await tool.run({ text: "hi" }, CTX);
  assert.deepEqual(result, { ok: true, output: "line1\nline2" });
  assert.deepEqual(source.calls, [{ server: "s", tool: "echo", args: { text: "hi" } }]);
});

test("run：image 与未知内容块给占位，不展开 base64", async () => {
  const source = fakeSource([serverState("s", [toolInfo("mixed")])], () => ({
    content: [
      { type: "text", text: "说明" },
      { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
      { type: "other", typeName: "audio" },
    ],
    isError: false,
  }));
  const tool = adaptMcpTools(source).tools[0];
  assert.ok(tool);
  const result = await tool.run({}, CTX);
  assert.equal(result.ok, true);
  assert.ok(result.output.includes("说明"));
  assert.ok(result.output.includes("[图片：image/png"));
  assert.ok(result.output.includes("[内容块：audio]"));
  assert.ok(!result.output.includes("iVBORw0KGgo="));
});

test("run：isError → ok:false，输出带 Error 前缀与下一步", async () => {
  const source = fakeSource([serverState("s", [toolInfo("fail")])], () => ({
    content: [{ type: "text", text: "fixture failure" }],
    isError: true,
  }));
  const tool = adaptMcpTools(source).tools[0];
  assert.ok(tool);
  const result = await tool.run({}, CTX);
  assert.equal(result.ok, false);
  assert.ok(result.output.startsWith("Error: MCP 工具 mcp__s__fail"));
  assert.ok(result.output.includes("fixture failure"));
  assert.ok(result.output.includes("下一步"));
});

test("run：callTool 抛错 → ok:false，错误可读", async () => {
  const source = fakeSource([serverState("s", [toolInfo("boom")])], () => {
    throw new Error("server 已断开");
  });
  const tool = adaptMcpTools(source).tools[0];
  assert.ok(tool);
  const result = await tool.run({}, CTX);
  assert.equal(result.ok, false);
  assert.ok(result.output.includes("调用失败"));
  assert.ok(result.output.includes("server 已断开"));
  assert.ok(result.output.includes("下一步"));
});

test("run：超大输出截断到 30KB 并加标记", async () => {
  const source = fakeSource([serverState("s", [toolInfo("big")])], () => ({
    content: [{ type: "text", text: "x".repeat(40_000) }],
    isError: false,
  }));
  const tool = adaptMcpTools(source).tools[0];
  assert.ok(tool);
  const result = await tool.run({}, CTX);
  assert.equal(result.ok, true);
  assert.ok(result.output.endsWith(MCP_OUTPUT_TRUNCATED_NOTE));
  const payload = result.output.slice(0, -MCP_OUTPUT_TRUNCATED_NOTE.length).trimEnd();
  assert.ok(Buffer.byteLength(payload, "utf8") <= MCP_TOOL_OUTPUT_MAX_BYTES);
  assert.ok(payload.length > 29_000);
});

test("run：无内容 → 可读提示", async () => {
  const source = fakeSource([serverState("s", [toolInfo("empty")])], () => ({ content: [], isError: false }));
  const tool = adaptMcpTools(source).tools[0];
  assert.ok(tool);
  const result = await tool.run({}, CTX);
  assert.equal(result.ok, true);
  assert.equal(result.output, "（MCP 工具未返回文本内容）");
});

test("renderMcpContent：text 过滤空串、顺序保持", () => {
  assert.equal(
    renderMcpContent([
      { type: "text", text: "a" },
      { type: "text", text: "" },
      { type: "text", text: "b" },
    ]),
    "a\nb",
  );
});

test("真实 fixture 集成：adapt 后可调用 echo/big/fail", async () => {
  const manager = await connectMcpServers(config({ echo: fixtureServer() }), {
    connectTimeoutMs: 5_000,
    callTimeoutMs: 5_000,
  });
  managers.push(manager);
  const adapted = adaptMcpTools(manager);
  const names = adapted.tools.map((tool) => tool.name).sort();
  assert.deepEqual(names, ["mcp__echo__big", "mcp__echo__echo", "mcp__echo__fail", "mcp__echo__slow"]);

  const echo = adapted.tools.find((tool) => tool.name === "mcp__echo__echo");
  assert.ok(echo);
  assert.deepEqual(await echo.run({ text: "hello MCP" }, CTX), { ok: true, output: "hello MCP" });

  const big = adapted.tools.find((tool) => tool.name === "mcp__echo__big");
  assert.ok(big);
  const bigResult = await big.run({}, CTX);
  assert.equal(bigResult.ok, true);
  assert.ok(bigResult.output.includes("输出已截断"));

  const fail = adapted.tools.find((tool) => tool.name === "mcp__echo__fail");
  assert.ok(fail);
  const failResult = await fail.run({}, CTX);
  assert.equal(failResult.ok, false);
  assert.ok(failResult.output.includes("fixture failure"));
});
