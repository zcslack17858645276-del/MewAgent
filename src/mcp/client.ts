// MCP 客户端管理（V2-4-2 / V3-3-1）：每个 server 独立连接、独立超时；失败的 server 标记 failed 且不影响其它 server。
//
// V3-3-1 起 server 可以是本地子进程（stdio）或远程地址（SSE / Streamable HTTP）：
// 传输方式由 config.selectServerTransport 决定，远程连接超时默认 8s 并重试一次。
import { ListToolsResultSchema, type Request, type Tool } from "@modelcontextprotocol/sdk/types.js";
import type { AnySchema, SchemaOutput } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import type { RequestOptions } from "@modelcontextprotocol/sdk/shared/protocol.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { selectServerTransport } from "./config.js";
import type { McpConfigFile, McpServerConfig } from "./config.js";

/** stdio 连接（含 `tools/list`）超时，plan D9：5s。 */
export const MCP_CONNECT_TIMEOUT_MS = 5_000;
/** 远程（HTTP/SSE）连接超时，V3-3-1：8s；server 的 `timeoutMs` 只作用于工具调用。 */
export const MCP_REMOTE_CONNECT_TIMEOUT_MS = 8_000;
/** 单次工具调用超时，plan D9：60s。 */
export const MCP_CALL_TIMEOUT_MS = 60_000;
/** 远程连接失败最多尝试次数（= 首次 + 1 次重连）；stdio 仍只尝试一次。 */
export const MCP_REMOTE_ATTEMPTS = 2;

export type McpServerStatus = "connected" | "failed";

export interface McpToolInfo {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly readOnlyHint: boolean;
}

export type McpContentBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly mimeType: string; readonly data: string }
  | { readonly type: "other"; readonly typeName: string };

export interface McpToolCallResult {
  readonly content: readonly McpContentBlock[];
  readonly isError: boolean;
}

export interface McpServerState {
  readonly name: string;
  readonly status: McpServerStatus;
  readonly tools: readonly McpToolInfo[];
  readonly error?: string;
}

export interface McpClientOptions {
  readonly connectTimeoutMs?: number;
  readonly callTimeoutMs?: number;
  readonly clientName?: string;
  readonly clientVersion?: string;
  /** 测试注入点：自定义 transport 工厂（缺省按 server 配置创建 SDK transport）。 */
  readonly transportFactory?: (config: McpServerConfig) => Transport;
}

export interface McpClientManager {
  readonly servers: readonly McpServerState[];
  callTool(
    serverName: string,
    toolName: string,
    args?: Readonly<Record<string, unknown>>,
  ): Promise<McpToolCallResult>;
  close(): Promise<void>;
}

interface ConnectedServer {
  readonly state: McpServerState;
  readonly client?: Client;
  readonly transport?: Transport;
  /** 该 server 的单次工具调用超时（远程可由 `timeoutMs` 覆盖）。 */
  readonly callTimeoutMs: number;
}

class TimeoutError extends Error {}

function withTimeout<T>(task: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new TimeoutError(`${label}超时（${timeoutMs}ms）`));
    }, timeoutMs);
    timer.unref?.();
    task.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

function describeError(error: unknown): string {
  const base = error instanceof Error ? error.message : String(error);
  // fetch 的 "fetch failed" 丢掉了真正原因（ECONNREFUSED / 证书错误等），
  // 把 cause 拼上来，B 级排查才看得懂。
  const cause = error instanceof Error ? (error as { cause?: unknown }).cause : undefined;
  if (cause === undefined) {
    return base;
  }
  const causeText = cause instanceof Error ? cause.message : String(cause);
  return causeText === "" || base.includes(causeText) ? base : `${base}：${causeText}`;
}

function toToolInfo(tool: {
  name: string;
  description?: string;
  inputSchema: unknown;
  annotations?: { readOnlyHint?: boolean };
}): McpToolInfo {
  return {
    name: tool.name,
    description: tool.description ?? "",
    inputSchema: (tool.inputSchema ?? {}) as Readonly<Record<string, unknown>>,
    readOnlyHint: tool.annotations?.readOnlyHint === true,
  };
}

function normalizeContentBlocks(rawContent: readonly unknown[]): McpContentBlock[] {
  const blocks: McpContentBlock[] = [];
  for (const block of rawContent) {
    if (typeof block !== "object" || block === null) continue;
    const record = block as Record<string, unknown>;
    const typeName = typeof record.type === "string" ? record.type : "unknown";
    if (typeName === "text" && typeof record.text === "string") {
      blocks.push({ type: "text", text: record.text });
    } else if (
      typeName === "image" &&
      typeof record.data === "string" &&
      typeof record.mimeType === "string"
    ) {
      blocks.push({ type: "image", mimeType: record.mimeType, data: record.data });
    } else {
      blocks.push({ type: "other", typeName });
    }
  }
  return blocks;
}

function normalizeCallResult(raw: unknown, serverName: string, toolName: string): McpToolCallResult {
  if (typeof raw !== "object" || raw === null) {
    throw new Error(`MCP server "${serverName}" 的工具 "${toolName}" 返回了无法识别的结果。`);
  }
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.content)) {
    throw new Error(`MCP server "${serverName}" 的工具 "${toolName}" 返回结果缺少 content。`);
  }
  return {
    content: normalizeContentBlocks(record.content),
    isError: record.isError === true,
  };
}

/**
 * 按 server 配置创建传输层（V3-3-1）：
 * - stdio：本地子进程（v0.2 行为不变）；
 * - sse：`SSEClientTransport`（旧式 /sse 端点）；
 * - http：`StreamableHTTPClientTransport`（其余 http/https 端点）。
 * headers 通过 `requestInit` 透传；`${ENV}` 展开在 V3-3-3 处理。
 */
export function createServerTransport(
  config: McpServerConfig,
  options: McpClientOptions = {},
): Transport {
  if (options.transportFactory !== undefined) {
    return options.transportFactory(config);
  }
  if (config.kind === "stdio") {
    return new StdioClientTransport({
      command: config.command,
      args: [...config.args],
      env: { ...getDefaultEnvironment(), ...config.env },
      stderr: "ignore",
    });
  }

  const transportKind = selectServerTransport(config);
  const requestInit: RequestInit = { headers: { ...config.headers } };
  const url = new URL(config.url);
  return transportKind === "sse"
    ? new SSEClientTransport(url, { requestInit })
    : new StreamableHTTPClientTransport(url, { requestInit });
}

function connectTimeoutFor(
  config: McpServerConfig,
  options: McpClientOptions,
): number {
  if (options.connectTimeoutMs !== undefined) {
    return options.connectTimeoutMs;
  }
  return config.kind === "remote" ? MCP_REMOTE_CONNECT_TIMEOUT_MS : MCP_CONNECT_TIMEOUT_MS;
}

/** 工具调用超时：测试注入 > 远程 server 的 `timeoutMs` > 全局 60s。 */
export function resolveCallTimeoutMs(
  config: McpServerConfig,
  options: McpClientOptions = {},
): number {
  if (options.callTimeoutMs !== undefined) {
    return options.callTimeoutMs;
  }
  if (config.kind === "remote" && config.timeoutMs !== undefined) {
    return config.timeoutMs;
  }
  return MCP_CALL_TIMEOUT_MS;
}

/**
 * SDK 每次 listTools 都会重建输出校验器和任务限制缓存。
 * 在其公开 request 接口内逐页校验并汇总，让 SDK 一次缓存完整清单。
 */
class PagedClient extends Client {
  override request<T extends AnySchema>(request: Request, schema: T, options?: RequestOptions): Promise<SchemaOutput<T>>;
  override async request(request: Request, schema: AnySchema, options?: RequestOptions): Promise<unknown> {
    if (request.method !== "tools/list" || schema !== ListToolsResultSchema) {
      return super.request(request, schema, options);
    }
    const tools: Tool[] = [];
    const names = new Set<string>();
    const seen = new Set<string>();
    const deadline = Date.now() + (options?.timeout ?? MCP_CALL_TIMEOUT_MS);
    let params = request.params;
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new TimeoutError("列出 MCP 工具超时。");
      const page = await super.request({ ...request, params }, ListToolsResultSchema, options);
      for (const tool of page.tools) {
        const name = tool.name.trim();
        if (names.has(name)) throw new Error("MCP 工具名重复，请检查服务端工具列表。");
        names.add(name);
        tools.push(tool);
      }
      const cursor = page.nextCursor;
      if (cursor === undefined) return { ...page, tools };
      if (seen.has(cursor)) throw new Error("MCP 分页游标重复，请检查服务端分页配置。");
      seen.add(cursor);
      params = { ...request.params, cursor };
    }
  }
}

async function connectServer(
  name: string,
  config: McpServerConfig,
  options: McpClientOptions,
): Promise<ConnectedServer> {
  const connectTimeoutMs = connectTimeoutFor(config, options);
  const callTimeoutMs = resolveCallTimeoutMs(config, options);
  const attempts = config.kind === "remote" ? MCP_REMOTE_ATTEMPTS : 1;
  let lastError: unknown;

  // 每次尝试都用新的 transport + client：SDK 的 transport 不能复用，重连必须重建。
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const transport = createServerTransport(config, options);
    const client = new PagedClient(
      { name: options.clientName ?? "mewagent", version: options.clientVersion ?? "0.3.0" },
      { capabilities: {} },
    );
    try {
      await withTimeout(client.connect(transport), connectTimeoutMs, `连接 MCP server "${name}" `);
      const listed = await withTimeout(
        client.listTools(undefined, { timeout: callTimeoutMs }), callTimeoutMs, `列出 MCP server "${name}" 工具 `,
      );
      const tools = listed.tools.map(toToolInfo);
      return {
        state: {
          name,
          status: "connected",
          tools,
        },
        client,
        transport,
        callTimeoutMs,
      };
    } catch (error) {
      lastError = error;
      // 连接/列表失败时确保资源被关闭，避免孤儿进程或悬挂的 HTTP 会话。
      await transport.close().catch(() => undefined);
    }
  }

  return {
    state: { name, status: "failed", tools: [], error: describeError(lastError) },
    callTimeoutMs,
  };
}

/** 按配置并发连接所有 MCP server；单个失败只影响自身状态。 */
export async function connectMcpServers(
  config: McpConfigFile,
  options: McpClientOptions = {},
): Promise<McpClientManager> {
  const entries = Object.entries(config.servers);
  const connected = await Promise.all(
    entries.map(([name, serverConfig]) => connectServer(name, serverConfig, options)),
  );
  const byName = new Map(connected.map((server) => [server.state.name, server]));

  return {
    servers: connected.map((server) => server.state),
    async callTool(serverName, toolName, args = {}) {
      const server = byName.get(serverName);
      if (server === undefined) {
        throw new Error(`MCP server "${serverName}" 不在配置中。`);
      }
      if (server.state.status !== "connected" || server.client === undefined) {
        const reason = server.state.error === undefined ? "" : `：${server.state.error}`;
        throw new Error(`MCP server "${serverName}" 不可用${reason}`);
      }
      const raw = await withTimeout(
        server.client.callTool({ name: toolName, arguments: { ...args } }),
        server.callTimeoutMs,
        `调用 MCP 工具 "${serverName}.${toolName}" `,
      );
      return normalizeCallResult(raw, serverName, toolName);
    },
    async close() {
      await Promise.all(
        connected.map(async (server) => {
          await server.transport?.close().catch(() => undefined);
        }),
      );
    },
  };
}
