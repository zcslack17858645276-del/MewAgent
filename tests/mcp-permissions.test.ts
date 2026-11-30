// V2-4-4：MCP 权限与 UI 集成测试（P0 A）。
//
// 覆盖：
// - MCP 工具默认非只读，调用会触发 Gate 的人工审批；
// - headless 模式默认拒绝非只读 MCP 工具；
// - trustReadOnly 只对声明 readOnlyHint 的工具生效（默认关）；
// - 坏配置 / 单 server 失败时只降级提示，本地 6 工具仍可用；
// - TUI 启动时 header 收到 MCP 状态行与 MCP 工具名；
// - runtime.close 幂等（退出不留子进程的基础保证）。

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";

import { main } from "../src/index.js";
import { loadMcpRuntime } from "../src/mcp/runtime.js";
import { createPermissionGate } from "../src/safety/permissions.js";
import { createDefaultRegistry } from "../src/tools/index.js";
import type { ToolCall } from "../src/types.js";
import type { StartTuiOptions } from "../src/ui/start-tui.js";

const FIXTURE_PATH = fileURLToPath(new URL("./fixtures/mcp-echo-server.mjs", import.meta.url));
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "mewagent-mcp-perm-"));
  tempDirs.push(dir);
  return dir;
}

function writeMcpConfig(workspace: string, servers: Record<string, unknown>): string {
  const dir = path.join(workspace, ".mewcode");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "mcp.json");
  writeFileSync(file, JSON.stringify({ servers }, null, 2), "utf8");
  return file;
}

function writeRawMcpConfig(workspace: string, raw: string): string {
  const dir = path.join(workspace, ".mewcode");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "mcp.json");
  writeFileSync(file, raw, "utf8");
  return file;
}

/** 用测试 fixture 起一个真实 stdio server（不联网、不依赖 npx）。 */
function fixtureServer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { command: process.execPath, args: [FIXTURE_PATH], env: {}, ...overrides };
}

function toolCall(name: string, args: Record<string, unknown> = {}): ToolCall {
  return {
    id: `call_${name.replace(/[^A-Za-z0-9_]/g, "_")}`,
    name,
    arguments: JSON.stringify(args),
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("runtime：连接 fixture server 生成 header 状态，MCP 工具默认非只读", async () => {
  const workspace = makeTempDir();
  writeMcpConfig(workspace, { echo: fixtureServer() });

  const runtime = await loadMcpRuntime({ workspace, env: {} });
  try {
    assert.equal(runtime.kind, "loaded");
    assert.ok(runtime.notice !== undefined);
    assert.match(runtime.notice, /MCP/);
    assert.match(runtime.notice, /echo（4 工具）/);
    assert.equal(runtime.servers.length, 1);
    assert.equal(runtime.servers[0]?.status, "connected");
    assert.equal(runtime.servers[0]?.toolCount, 4);

    const echo = runtime.tools.find((tool) => tool.name === "mcp__echo__echo");
    assert.ok(echo !== undefined);
    assert.equal(echo.readOnly, false, "trustReadOnly 默认关：未配置可信只读时不标只读");
    assert.equal(createDefaultRegistry(runtime.tools).names().length, 10);
  } finally {
    await runtime.close();
  }
});

test("trustReadOnly 开启但工具未声明 readOnlyHint 时仍为非只读", async () => {
  const workspace = makeTempDir();
  writeMcpConfig(workspace, { echo: fixtureServer({ trustReadOnly: true }) });

  const runtime = await loadMcpRuntime({ workspace, env: {} });
  try {
    // 配置可信只读只对「server 声明了 readOnlyHint 的工具」生效；fixture 未声明，所以仍非只读。
    assert.ok(runtime.tools.length > 0);
    for (const tool of runtime.tools) {
      assert.equal(tool.readOnly, false, `${tool.name} 不应被标为只读`);
    }
  } finally {
    await runtime.close();
  }
});

test("集成：MCP 工具调用触发 Gate，默认询问并按 y/n 放行或拒绝", async () => {
  const workspace = makeTempDir();
  writeMcpConfig(workspace, { echo: fixtureServer() });
  const runtime = await loadMcpRuntime({ workspace, env: {} });

  try {
    const registry = createDefaultRegistry(runtime.tools);
    const asked: string[] = [];
    const allowingGate = createPermissionGate({
      tools: registry,
      workspace,
      mode: "interactive",
      ask: async (request) => {
        asked.push(`${request.toolName}|readOnly=${String(request.readOnly)}`);
        return "y";
      },
    });

    const allowed = await allowingGate.gate(toolCall("mcp__echo__echo", { text: "hi" }));
    assert.equal(allowed.allow, true, "经过审批后应放行");
    assert.deepEqual(asked, ["mcp__echo__echo|readOnly=false"]);

    const denyingGate = createPermissionGate({
      tools: registry,
      workspace,
      mode: "interactive",
      ask: async () => "n",
    });
    const denied = await denyingGate.gate(toolCall("mcp__echo__echo", { text: "hi" }));
    assert.equal(denied.allow, false);
    assert.match(denied.reason ?? "", /拒绝/);
  } finally {
    await runtime.close();
  }
});

test("headless 模式默认拒绝 MCP 工具（非只读）", async () => {
  const workspace = makeTempDir();
  writeMcpConfig(workspace, { echo: fixtureServer() });
  const runtime = await loadMcpRuntime({ workspace, env: {} });

  try {
    const registry = createDefaultRegistry(runtime.tools);
    const gate = createPermissionGate({ tools: registry, workspace, mode: "headless" });
    const result = await gate.gate(toolCall("mcp__echo__echo", { text: "hi" }));
    assert.equal(result.allow, false);
    assert.match(result.reason ?? "", /headless/);
    assert.match(result.reason ?? "", /只读/);
  } finally {
    await runtime.close();
  }
});

test("坏配置：MCP 状态可见、工具为空，本地 6 工具仍可用", async () => {
  const workspace = makeTempDir();
  writeRawMcpConfig(workspace, "{ 这不是合法 JSON");

  const runtime = await loadMcpRuntime({ workspace, env: {} });
  try {
    assert.equal(runtime.kind, "invalid");
    assert.ok(runtime.notice !== undefined);
    assert.match(runtime.notice, /MCP 配置无效/);
    assert.match(runtime.notice, /本地工具不受影响/);
    assert.equal(runtime.tools.length, 0);
    assert.equal(createDefaultRegistry(runtime.tools).names().length, 6);
  } finally {
    await runtime.close();
  }
});

test("server 启动失败：状态中标记 failed，不影响本地工具与其他 server", async () => {
  const workspace = makeTempDir();
  writeMcpConfig(workspace, {
    good: fixtureServer(),
    bad: fixtureServer({ env: { MCP_FIXTURE_MODE: "crash" } }),
  });

  const runtime = await loadMcpRuntime({ workspace, env: {}, connectTimeoutMs: 2_000 });
  try {
    assert.equal(runtime.kind, "loaded");
    const failed = runtime.servers.find((server) => server.name === "bad");
    assert.equal(failed?.status, "failed");
    assert.match(runtime.notice ?? "", /连接失败/);
    assert.match(runtime.notice ?? "", /本地工具不受影响/);

    // 只有 good server 的工具被注册，本地 6 个工具照常存在。
    assert.ok(runtime.tools.length > 0);
    for (const tool of runtime.tools) {
      assert.ok(tool.name.startsWith("mcp__good__"), `${tool.name} 应来自 good server`);
    }
    assert.equal(createDefaultRegistry(runtime.tools).names().length, 6 + runtime.tools.length);
  } finally {
    await runtime.close();
  }
});

test("MEWCODE_MCP=0：不连接任何 server，也不显示 MCP 状态", async () => {
  const workspace = makeTempDir();
  writeMcpConfig(workspace, { echo: fixtureServer() });

  const runtime = await loadMcpRuntime({ workspace, env: { MEWCODE_MCP: "0" } });
  try {
    assert.equal(runtime.kind, "disabled");
    assert.equal(runtime.notice, undefined);
    assert.equal(runtime.tools.length, 0);
    assert.equal(createDefaultRegistry(runtime.tools).names().length, 6);
  } finally {
    await runtime.close();
  }
});

test("未配置 mcp.json：静默降级，不显示状态行", async () => {
  const workspace = makeTempDir();
  const runtime = await loadMcpRuntime({ workspace, env: {} });
  try {
    assert.equal(runtime.kind, "missing");
    assert.equal(runtime.notice, undefined);
    assert.equal(runtime.tools.length, 0);
  } finally {
    await runtime.close();
  }
});

test("runtime.close 幂等：重复调用不抛错", async () => {
  const workspace = makeTempDir();
  writeMcpConfig(workspace, { echo: fixtureServer() });
  const runtime = await loadMcpRuntime({ workspace, env: {} });
  await runtime.close();
  await runtime.close();
  assert.equal(runtime.kind, "loaded");
});

test("TUI 启动：header 收到 MCP 状态行与 MCP 工具名", async () => {
  const workspace = makeTempDir();
  writeMcpConfig(workspace, { echo: fixtureServer() });
  const home = makeTempDir();

  let captured: StartTuiOptions | undefined;
  const code = await main(["--mock", "--workspace", workspace], {
    env: { MEWCODE_HOME: home },
    cwd: workspace,
    stdinIsTTY: true,
    stdoutIsTTY: true,
    loadDotEnv: () => {
      // 测试不读真实 .env。
    },
    write: () => {
      // 丢弃 stdout。
    },
    writeError: () => {
      // 丢弃 stderr。
    },
    startTui: async (options) => {
      captured = options;
    },
  });

  assert.equal(code, 0);
  assert.ok(captured !== undefined);
  assert.ok(captured.mcpNotice !== undefined);
  assert.match(captured.mcpNotice, /MCP/);
  assert.ok(captured.toolNames.includes("mcp__echo__echo"));
  assert.ok(captured.toolNames.includes("read_file"));
});
