// V2-4-1 MCP 配置：路径解析、MEWCODE_MCP 开关、JSON 结构与字段校验。
//
// 不连接任何 MCP server、不启动子进程：只测 .mewcode/mcp.json 的加载与校验。

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

import {
  MCP_CONFIG_RELATIVE_PATH,
  isMcpDisabled,
  loadMcpConfig,
  parseMcpConfigFile,
  resolveMcpConfigPath,
} from "../src/mcp/config.js";
import type { McpConfigFile, McpConfigLoadResult } from "../src/mcp/config.js";

const roots: string[] = [];

function makeWorkspace(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "mewagent-mcp-config-"));
  roots.push(dir);
  return dir;
}

function writeMcpConfig(workspace: string, content: string): string {
  const filePath = path.join(workspace, MCP_CONFIG_RELATIVE_PATH);
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, "utf8");
  return filePath;
}

function expectLoaded(result: McpConfigLoadResult): McpConfigFile {
  if (result.kind !== "loaded") {
    throw new Error(`期望 loaded，实际 ${result.kind}`);
  }
  return result.config;
}

function expectInvalid(result: McpConfigLoadResult): string {
  if (result.kind !== "invalid") {
    throw new Error(`期望 invalid，实际 ${result.kind}`);
  }
  return result.error;
}

test.after(() => {
  for (const dir of roots) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveMcpConfigPath：相对工作区解析到 .mewcode/mcp.json", () => {
  const workspace = makeWorkspace();
  assert.equal(resolveMcpConfigPath(workspace), path.join(workspace, MCP_CONFIG_RELATIVE_PATH));
  assert.equal(MCP_CONFIG_RELATIVE_PATH, path.join(".mewcode", "mcp.json"));
});

test("isMcpDisabled：0/false/off/no 视为关闭（大小写与空白不敏感）", () => {
  assert.equal(isMcpDisabled({}), false);
  assert.equal(isMcpDisabled({ MEWCODE_MCP: "" }), false);
  assert.equal(isMcpDisabled({ MEWCODE_MCP: "1" }), false);
  assert.equal(isMcpDisabled({ MEWCODE_MCP: "0" }), true);
  assert.equal(isMcpDisabled({ MEWCODE_MCP: "false" }), true);
  assert.equal(isMcpDisabled({ MEWCODE_MCP: " OFF " }), true);
  assert.equal(isMcpDisabled({ MEWCODE_MCP: "No" }), true);
});

test("没有 mcp.json 时返回 missing（不视为错误）", () => {
  const workspace = makeWorkspace();
  const result = loadMcpConfig(workspace, {});
  assert.equal(result.kind, "missing");
  if (result.kind === "missing") {
    assert.equal(result.path, resolveMcpConfigPath(workspace));
  }
});

test("合法配置：归一化 args/env，保留 trustReadOnly", () => {
  const workspace = makeWorkspace();
  writeMcpConfig(
    workspace,
    JSON.stringify({
      servers: {
        filesystem: {
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-filesystem", "C:\\work"],
          env: { MCP_LOG_LEVEL: "info" },
          trustReadOnly: true,
        },
        minimal: { command: "node" },
      },
    }),
  );

  const config = expectLoaded(loadMcpConfig(workspace, {}));
  assert.deepEqual(config.servers["minimal"], { command: "node", args: [], env: {} });
  const filesystem = config.servers["filesystem"];
  assert.ok(filesystem);
  assert.deepEqual(filesystem.args, ["-y", "@modelcontextprotocol/server-filesystem", "C:\\work"]);
  assert.deepEqual(filesystem.env, { MCP_LOG_LEVEL: "info" });
  assert.equal(filesystem.trustReadOnly, true);
});

test("空 servers 对象视为合法（MCP 开启但没有 server）", () => {
  const workspace = makeWorkspace();
  writeMcpConfig(workspace, JSON.stringify({ servers: {} }));
  const config = expectLoaded(loadMcpConfig(workspace, {}));
  assert.deepEqual(config.servers, {});
});

test("未知字段忽略（顶层与 server 内均允许前向兼容）", () => {
  const workspace = makeWorkspace();
  writeMcpConfig(
    workspace,
    JSON.stringify({ version: 1, servers: { fs: { command: "node", extra: true } } }),
  );
  const config = expectLoaded(loadMcpConfig(workspace, {}));
  assert.deepEqual(config.servers["fs"], { command: "node", args: [], env: {} });
});

test("JSON 非合法时报错清晰", () => {
  const workspace = makeWorkspace();
  writeMcpConfig(workspace, "{ not json");
  const error = expectInvalid(loadMcpConfig(workspace, {}));
  assert.match(error, /不是合法 JSON/);
});

test("顶层不是对象时报错清晰", () => {
  const workspace = makeWorkspace();
  writeMcpConfig(workspace, "[]");
  const error = expectInvalid(loadMcpConfig(workspace, {}));
  assert.match(error, /顶层必须是 JSON 对象/);
});

test("缺少 servers 时报错清晰", () => {
  const workspace = makeWorkspace();
  writeMcpConfig(workspace, JSON.stringify({ mcpServers: {} }));
  const error = expectInvalid(loadMcpConfig(workspace, {}));
  assert.match(error, /缺少 servers/);
});

test("servers 不是对象时报错清晰", () => {
  const workspace = makeWorkspace();
  writeMcpConfig(workspace, JSON.stringify({ servers: [] }));
  const error = expectInvalid(loadMcpConfig(workspace, {}));
  assert.match(error, /servers 必须是对象/);
});

test("缺 command / command 为空时报错清晰", () => {
  const workspace = makeWorkspace();
  writeMcpConfig(workspace, JSON.stringify({ servers: { fs: { args: [] } } }));
  assert.match(expectInvalid(loadMcpConfig(workspace, {})), /servers\.fs\.command/);

  writeMcpConfig(workspace, JSON.stringify({ servers: { fs: { command: "   " } } }));
  assert.match(expectInvalid(loadMcpConfig(workspace, {})), /command 必须是非空字符串/);
});

test("args 非数组或含非字符串项时报错清晰", () => {
  const workspace = makeWorkspace();
  writeMcpConfig(workspace, JSON.stringify({ servers: { fs: { command: "node", args: "x" } } }));
  assert.match(expectInvalid(loadMcpConfig(workspace, {})), /args 必须是字符串数组/);

  writeMcpConfig(workspace, JSON.stringify({ servers: { fs: { command: "node", args: ["ok", 2] } } }));
  assert.match(expectInvalid(loadMcpConfig(workspace, {})), /args 第 2 项必须是字符串/);
});

test("env 非对象或值为非字符串时报错清晰", () => {
  const workspace = makeWorkspace();
  writeMcpConfig(workspace, JSON.stringify({ servers: { fs: { command: "node", env: [] } } }));
  assert.match(expectInvalid(loadMcpConfig(workspace, {})), /env 必须是对象/);

  writeMcpConfig(workspace, JSON.stringify({ servers: { fs: { command: "node", env: { A: 1 } } } }));
  assert.match(expectInvalid(loadMcpConfig(workspace, {})), /env\.A 必须是字符串/);
});

test("trustReadOnly 非布尔时报错清晰", () => {
  const workspace = makeWorkspace();
  writeMcpConfig(
    workspace,
    JSON.stringify({ servers: { fs: { command: "node", trustReadOnly: "yes" } } }),
  );
  assert.match(expectInvalid(loadMcpConfig(workspace, {})), /trustReadOnly 必须是布尔值/);
});

test("server 名不合法时报错清晰", () => {
  const workspace = makeWorkspace();
  writeMcpConfig(workspace, JSON.stringify({ servers: { "bad name!": { command: "node" } } }));
  assert.match(expectInvalid(loadMcpConfig(workspace, {})), /server 名「bad name!」不合法/);
});

test("MEWCODE_MCP=0 时不读配置（坏 JSON 也返回 disabled）", () => {
  const workspace = makeWorkspace();
  writeMcpConfig(workspace, "{ broken");
  const result = loadMcpConfig(workspace, { MEWCODE_MCP: "0" });
  assert.equal(result.kind, "disabled");

  const missing = makeWorkspace();
  assert.equal(loadMcpConfig(missing, { MEWCODE_MCP: "off" }).kind, "disabled");
  assert.equal(loadMcpConfig(missing, { MEWCODE_MCP: "1" }).kind, "missing");
});

test("mcp.json 无法读取（路径是目录）时报错清晰", () => {
  const workspace = makeWorkspace();
  const filePath = resolveMcpConfigPath(workspace);
  mkdirSync(filePath, { recursive: true });
  const error = expectInvalid(loadMcpConfig(workspace, {}));
  assert.match(error, /无法读取 MCP 配置文件/);
});

test("parseMcpConfigFile：纯函数可独立校验", () => {
  const ok = parseMcpConfigFile({ servers: { fs: { command: "node" } } });
  assert.equal(ok.ok, true);
  const bad = parseMcpConfigFile({ servers: { fs: {} } });
  assert.equal(bad.ok, false);
});
