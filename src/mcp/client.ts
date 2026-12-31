import { addAbortListener } from "node:events";
import { ErrorCode, McpError, ListToolsResultSchema, type Request, type Tool } from "@modelcontextprotocol/sdk/types.js";
import type { AnySchema, SchemaOutput } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import type { RequestOptions } from "@modelcontextprotocol/sdk/shared/protocol.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { selectServerTransport } from "./config.js";
import { projectStdio } from "./project-stdio.js";
import type { McpConfigFile, McpServerConfig } from "./config.js";

/** stdio 连接（含 `tools/list`）超时，plan D9：5s。 */
export const MCP_CONNECT_TIMEOUT_MS = 5_000;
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
  readonly project?: { readonly signal?: AbortSignal; readonly cwd: string; readonly env: NodeJS.ProcessEnv; readonly isCurrent: () => boolean };
  readonly connectTimeoutMs?: number;
  readonly callTimeoutMs?: number;
  readonly clientName?: string;
  readonly clientVersion?: string;
  readonly transportFactory?: (config: McpServerConfig) => Transport;
}

export interface McpClientManager {
  readonly servers: readonly McpServerState[];
  callTool(
    serverName: string,
    toolName: string,
    args?: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<McpToolCallResult>;
  close(): Promise<void>;
}

interface ConnectedServer {
  readonly state: McpServerState;
  readonly client?: PagedClient;
  readonly cleanupFailed?: boolean;
  /** 该 server 的单次工具调用超时（远程可由 `timeoutMs` 覆盖）。 */
  readonly callTimeoutMs: number;
}

class TimeoutError extends Error {}

async function withTimeout<T>(task: Promise<T>, timeoutMs: number, label: string, signal?: AbortSignal): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  let listener: ReturnType<typeof addAbortListener> | undefined;
  const timeout = () => new TimeoutError(`${label}超时（${timeoutMs}ms）`);
  try {
    return await Promise.race([task, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(timeout()), timeoutMs);
      timer.unref();
      if (signal) listener = addAbortListener(signal, () => reject(signal.reason));
    })]);
  } catch (error) {
    // SDK 的每页时限和外层总时限可能在同一轮到期，保留一致的错误分类。
    if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) throw timeout();
    throw error;
  } finally {
    clearTimeout(timer);
    listener?.[Symbol.dispose]();
  }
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

export function createServerTransport(
  config: McpServerConfig,
  options: McpClientOptions = {},
): Transport {
  if (options.transportFactory !== undefined) {
    return options.transportFactory(config);
  }
  if (config.kind === "stdio") {
    if (options.project) return projectStdio(config, options.project);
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
  #closing?: Promise<void>;
  #failed = false;

  // SDK 初始化失败也会自行异步 close。与显式清理共用一次调用，由持有者检查结果。
  override close(): Promise<void> {
    return this.#closing ??= super.close().catch(() => { this.#failed = true; });
  }

  async release(): Promise<boolean> {
    await this.close();
    return !this.#failed;
  }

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
      const page = await super.request({ ...request, params }, ListToolsResultSchema, { ...options, timeout: remaining });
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
    let transport: Transport;
    try {
      options.project?.signal?.throwIfAborted();
      if (options.project && !options.project.isCurrent()) throw new Error("项目根已变更。");
      transport = createServerTransport(config, options);
    } catch (error) {
      lastError = error;
      break;
    }
    const client = new PagedClient(
      { name: options.clientName ?? "mewagent", version: options.clientVersion ?? "0.3.0" },
      { capabilities: {} },
    );
    try {
      await withTimeout(client.connect(transport), connectTimeoutMs, `连接 MCP server "${name}" `, options.project?.signal);
      options.project?.signal?.throwIfAborted();
      const listed = await withTimeout(
        client.listTools(undefined, { timeout: callTimeoutMs }), callTimeoutMs, `列出 MCP server "${name}" 工具 `, options.project?.signal,
      );
      const tools = listed.tools.map(toToolInfo);
      return {
        state: {
          name,
          status: "connected",
          tools,
        },
        client,
        callTimeoutMs,
      };
    } catch (error) {
      lastError = error;
      // 连接/列表失败时确保资源被关闭，避免孤儿进程或悬挂的 HTTP 会话。
      if (!await client.release()) {
        return { state: { name, status: "failed", tools: [], error: "启动失败且无法确认连接已释放。" },
          callTimeoutMs, cleanupFailed: true };
      }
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

  let closing: Promise<void> | undefined;
  async function release(): Promise<void> {
    const failed: string[] = [];
    for (const server of [...connected].reverse()) {
      if (server.cleanupFailed || (server.client && !await server.client.release())) failed.push(server.state.name);
    }
    if (failed.length) throw new Error("无法确认 MCP 连接已释放：" + failed.join("、") + "。请核对服务状态。");
  }

  return {
    servers: connected.map((server) => server.state),
    async callTool(serverName, toolName, args = {}, signal) {
      if (closing) throw new Error("MCP 连接正在关闭。");
      signal?.throwIfAborted();
      const server = byName.get(serverName);
      if (server === undefined) {
        throw new Error(`MCP server "${serverName}" 不在配置中。`);
      }
      if (server.state.status !== "connected" || server.client === undefined) {
        const reason = server.state.error === undefined ? "" : `：${server.state.error}`;
        throw new Error(`MCP server "${serverName}" 不可用${reason}`);
      }
      // SDK 的取消监听随请求信号存活。用独立信号，已完成的调用不会收到后续取消。
      const request = new AbortController();
      const listener = signal && addAbortListener(signal, () => request.abort());
      try {
        const raw = await withTimeout(
          server.client.callTool({ name: toolName, arguments: { ...args } }, undefined, {
            signal: request.signal, timeout: server.callTimeoutMs,
          }),
          server.callTimeoutMs,
          `调用 MCP 工具 "${serverName}.${toolName}" `,
        );
        return normalizeCallResult(raw, serverName, toolName);
      } catch (error) {
        if (error instanceof TimeoutError) {
          request.abort();
          throw new TimeoutError(`调用 MCP 工具 "${serverName}.${toolName}" 超时（${server.callTimeoutMs}ms），结果未知。`);
        }
        throw error;
      } finally {
        listener?.[Symbol.dispose]();
      }
    },
    close: () => closing ??= release(),
  };
}
