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
  expandEnvPlaceholders,
  isMcpDisabled,
  loadMcpConfig,
  maskHeaderValue,
  parseMcpConfigFile,
  resolveMcpConfigPath,
  selectServerTransport,
} from "../src/mcp/config.js";
import type { McpConfigFile, McpConfigLoadResult, McpServerConfig } from "../src/mcp/config.js";
import { createServerTransport } from "../src/mcp/client.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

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

test("mcp.json 带 UTF-8 BOM 时仍能解析", () => {
  const workspace = makeWorkspace();
  writeMcpConfig(workspace, "\uFEFF" + JSON.stringify({ servers: { demo: { command: "node", args: [] } } }));
  const config = expectLoaded(loadMcpConfig(workspace));
  assert.deepEqual(Object.keys(config.servers), ["demo"]);
  assert.equal(config.servers["demo"]?.kind, "stdio");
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
  assert.deepEqual(config.servers["minimal"], { kind: "stdio", command: "node", args: [], env: {} });
  const filesystem = config.servers["filesystem"];
  assert.ok(filesystem);
  assert.equal(filesystem.kind, "stdio");
  if (filesystem.kind !== "stdio") {
    throw new Error("期望 stdio 配置");
  }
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
  assert.deepEqual(config.servers["fs"], { kind: "stdio", command: "node", args: [], env: {} });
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

// —— V3-3-1：远程 server 配置（url / headers / timeoutMs / type） ——

function parseRemote(server: Record<string, unknown>): Record<string, unknown> {
  const parsed = parseMcpConfigFile({ servers: { remote: server } });
  if (!parsed.ok) {
    throw new Error(`期望合法配置，实际报错：${parsed.error}`);
  }
  const config = parsed.config.servers["remote"];
  assert.ok(config !== undefined);
  return config as unknown as Record<string, unknown>;
}

function remoteError(server: Record<string, unknown>): string {
  const parsed = parseMcpConfigFile({ servers: { remote: server } });
  if (parsed.ok) {
    throw new Error("期望配置校验失败，实际通过");
  }
  return parsed.error;
}

test("V3-3-1 仅 url：归一化为远程 server，headers 缺省为空对象", () => {
  const config = parseRemote({ url: "https://example.com/mcp" });
  assert.equal(config["kind"], "remote");
  assert.equal(config["url"], "https://example.com/mcp");
  assert.deepEqual(config["headers"], {});
  assert.equal(config["transport"], undefined);
});

test("V3-3-1 远程配置保留 headers / timeoutMs / type / trustReadOnly", () => {
  const config = parseRemote({
    url: "https://example.com/sse",
    headers: { Authorization: "Bearer token", "X-Trace": "1" },
    timeoutMs: 12000,
    type: "sse",
    trustReadOnly: true,
  });
  assert.deepEqual(config["headers"], { Authorization: "Bearer token", "X-Trace": "1" });
  assert.equal(config["timeoutMs"], 12000);
  assert.equal(config["transport"], "sse");
  assert.equal(config["trustReadOnly"], true);
});

test("V3-3-1 command 与 url 同时出现时报错清晰", () => {
  const error = remoteError({ command: "node", url: "https://example.com/mcp" });
  assert.match(error, /不能同时配置 command 与 url/);
});

test("V3-3-1 command 与 url 都没有时报错清晰", () => {
  const parsed = parseMcpConfigFile({ servers: { remote: { args: [] } } });
  assert.equal(parsed.ok, false);
  if (!parsed.ok) {
    assert.match(parsed.error, /或 servers\.remote\.url 必须配置其一/);
  }
});

test("V3-3-1 非法协议（ftp://）报错清晰", () => {
  const error = remoteError({ url: "ftp://example.com/mcp" });
  assert.match(error, /只支持 http:\/\/ 或 https:\/\//);
  assert.match(error, /ftp:\/\//);
});

test("V3-3-1 url 不是合法 URL 时报错清晰", () => {
  const error = remoteError({ url: "example.com/mcp" });
  assert.match(error, /不是合法 URL/);
});

test("V3-3-1 headers 值为非字符串时报错清晰", () => {
  const error = remoteError({ url: "https://example.com/mcp", headers: { Authorization: 42 } });
  assert.match(error, /headers\.Authorization 必须是字符串/);
});

test("V3-3-1 timeoutMs 非正整数或越界时报错清晰", () => {
  assert.match(
    remoteError({ url: "https://example.com/mcp", timeoutMs: 0 }),
    /timeoutMs 必须是 1 到 600000 之间的整数/,
  );
  assert.match(
    remoteError({ url: "https://example.com/mcp", timeoutMs: 600001 }),
    /timeoutMs 必须是 1 到 600000 之间的整数/,
  );
  assert.match(
    remoteError({ url: "https://example.com/mcp", timeoutMs: "8000" }),
    /timeoutMs 必须是 1 到 600000 之间的整数/,
  );
});

test("V3-3-1 type 只允许 sse / http；stdio 不接受 type", () => {
  assert.match(
    remoteError({ url: "https://example.com/mcp", type: "websocket" }),
    /type 只能是 "sse" 或 "http"/,
  );
  const parsed = parseMcpConfigFile({ servers: { fs: { command: "node", type: "sse" } } });
  assert.equal(parsed.ok, false);
  if (!parsed.ok) {
    assert.match(parsed.error, /type 只用于远程 url 配置/);
  }
});

test("V3-3-1 远程 server 不接受 args / env（改用 headers）", () => {
  assert.match(
    remoteError({ url: "https://example.com/mcp", args: ["x"] }),
    /args 只用于 stdio/,
  );
  assert.match(
    remoteError({ url: "https://example.com/mcp", env: { A: "1" } }),
    /env 只用于 stdio/,
  );
});

test("V3-3-1 selectServerTransport：/sse 结尾与 type=sse 走 SSE，其余走 Streamable HTTP", () => {
  const sseByUrl = parseRemote({ url: "https://example.com/sse" }) as unknown as McpServerConfig;
  assert.equal(selectServerTransport(sseByUrl), "sse");

  const sseByQuery = parseRemote({ url: "https://example.com/sse?token=abc" }) as unknown as McpServerConfig;
  assert.equal(selectServerTransport(sseByQuery), "sse");

  const http = parseRemote({ url: "https://example.com/mcp" }) as unknown as McpServerConfig;
  assert.equal(selectServerTransport(http), "http");

  const forcedSse = parseRemote({
    url: "https://example.com/mcp",
    type: "sse",
  }) as unknown as McpServerConfig;
  assert.equal(selectServerTransport(forcedSse), "sse");

  const forcedHttp = parseRemote({
    url: "https://example.com/sse",
    type: "http",
  }) as unknown as McpServerConfig;
  assert.equal(selectServerTransport(forcedHttp), "http");

  const stdio = parseRemote({ command: "node" }) as unknown as McpServerConfig;
  assert.equal(selectServerTransport(stdio), "stdio");
});

test("V3-3-1 createServerTransport：按配置创建对应的 SDK transport", () => {
  const sseConfig = parseRemote({ url: "https://example.com/sse" }) as unknown as McpServerConfig;
  assert.ok(createServerTransport(sseConfig) instanceof SSEClientTransport);

  const httpConfig = parseRemote({ url: "https://example.com/mcp" }) as unknown as McpServerConfig;
  assert.ok(createServerTransport(httpConfig) instanceof StreamableHTTPClientTransport);

  const stdioConfig = parseRemote({ command: "node" }) as unknown as McpServerConfig;
  assert.ok(createServerTransport(stdioConfig) instanceof StdioClientTransport);
});


test("V3-3-3 ${ENV} 展开：url 与 headers 的值都替换为环境变量", () => {
  const workspace = makeWorkspace();
  writeMcpConfig(
    workspace,
    JSON.stringify({
      servers: {
        remote: {
          url: "https://${HOST}/mcp",
          headers: { Authorization: "Bearer ${TOKEN}", "X-Env": "${MCP_ENV}" },
        },
      },
    }),
  );

  const config = expectLoaded(
    loadMcpConfig(workspace, { HOST: "example.com", TOKEN: "s3cret", MCP_ENV: "prod" }),
  );
  const remote = config.servers["remote"];
  assert.ok(remote !== undefined);
  assert.equal(remote.kind, "remote");
  if (remote.kind !== "remote") return;
  assert.equal(remote.url, "https://example.com/mcp");
  assert.equal(remote.headers["Authorization"], "Bearer s3cret");
  assert.equal(remote.headers["X-Env"], "prod");
});

test("V3-3-3 缺失变量：报错只含变量名，不泄露其它 header 的值", () => {
  const workspace = makeWorkspace();
  writeMcpConfig(
    workspace,
    JSON.stringify({
      servers: {
        remote: {
          url: "https://example.com/mcp",
          headers: { Authorization: "Bearer ${MISSING_TOKEN}", "X-Secret": "plain-value" },
        },
      },
    }),
  );

  const error = expectInvalid(loadMcpConfig(workspace, {}));
  assert.match(error, /环境变量 MISSING_TOKEN 未设置/);
  assert.ok(!error.includes("plain-value"), error);
  assert.ok(!error.includes("Bearer"), error);
});

test("V3-3-3 headerMasks：整值是 ${VAR} 时保留变量名，其余显示 ***", () => {
  const workspace = makeWorkspace();
  writeMcpConfig(
    workspace,
    JSON.stringify({
      servers: {
        remote: {
          url: "https://example.com/mcp",
          headers: {
            Authorization: "${GITHUB_TOKEN}",
            "X-Api-Version": "2025-01-01",
            "X-Bearer": "Bearer ${TOKEN}",
          },
        },
      },
    }),
  );

  const config = expectLoaded(loadMcpConfig(workspace, { GITHUB_TOKEN: "ghp_x", TOKEN: "t" }));
  const remote = config.servers["remote"];
  assert.ok(remote !== undefined && remote.kind === "remote");
  if (remote === undefined || remote.kind !== "remote") return;
  assert.deepEqual(remote.headerMasks, [
    "Authorization=${GITHUB_TOKEN}",
    "X-Api-Version=***",
    "X-Bearer=***",
  ]);
  assert.equal(remote.headers["Authorization"], "ghp_x");
});

test("V3-3-3 $$ 转义为字面 $，普通文本原样保留", () => {
  assert.deepEqual(expandEnvPlaceholders("cost=$$5", {}), { ok: true, value: "cost=$5" });
  assert.deepEqual(expandEnvPlaceholders("plain", {}), { ok: true, value: "plain" });
  assert.deepEqual(expandEnvPlaceholders("${A}-${B}", { A: "1", B: "2" }), {
    ok: true,
    value: "1-2",
  });
  assert.deepEqual(expandEnvPlaceholders("${A}", {}), { ok: false, missing: "A" });
});

test("V3-3-3 maskHeaderValue：只暴露变量名，不暴露值", () => {
  assert.equal(maskHeaderValue("${GITHUB_TOKEN}"), "${GITHUB_TOKEN}");
  assert.equal(maskHeaderValue("  ${TOKEN}  "), "${TOKEN}");
  assert.equal(maskHeaderValue("Bearer ${TOKEN}"), "***");
  assert.equal(maskHeaderValue("plain-secret"), "***");
});

test("V3-3-3 stdio server 的 env 不做 ${ENV} 展开（保持字面值）", () => {
  const workspace = makeWorkspace();
  writeMcpConfig(
    workspace,
    JSON.stringify({
      servers: { local: { command: "npx", env: { TOKEN: "${TOKEN}" } } },
    }),
  );

  const config = expectLoaded(loadMcpConfig(workspace, { TOKEN: "expanded" }));
  const local = config.servers["local"];
  assert.ok(local !== undefined && local.kind === "stdio");
  if (local === undefined || local.kind !== "stdio") return;
  assert.equal(local.env["TOKEN"], "${TOKEN}");
});
