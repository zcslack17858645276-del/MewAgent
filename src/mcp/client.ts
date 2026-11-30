// MCP 客户端管理（V2-4-2）：每个 server 独立连接、独立超时；失败的 server 标记 failed 且不影响其它 server。
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { McpConfigFile, McpServerConfig } from "./config.js";

/** 连接（含 `tools/list`）超时，plan D9：5s。 */
export const MCP_CONNECT_TIMEOUT_MS = 5_000;
/** 单次工具调用超时，plan D9：60s。 */
export const MCP_CALL_TIMEOUT_MS = 60_000;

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
  readonly transport?: StdioClientTransport;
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
  return error instanceof Error ? error.message : String(error);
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

async function connectServer(
  name: string,
  config: McpServerConfig,
  options: McpClientOptions,
): Promise<ConnectedServer> {
  const connectTimeoutMs = options.connectTimeoutMs ?? MCP_CONNECT_TIMEOUT_MS;
  const transport = new StdioClientTransport({
    command: config.command,
    args: [...config.args],
    env: { ...getDefaultEnvironment(), ...config.env },
    stderr: "ignore",
  });
  const client = new Client(
    { name: options.clientName ?? "mewagent", version: options.clientVersion ?? "0.2.0" },
    { capabilities: {} },
  );

  try {
    await withTimeout(client.connect(transport), connectTimeoutMs, `连接 MCP server "${name}" `);
    const listed = await withTimeout(
      client.listTools(),
      connectTimeoutMs,
      `列出 MCP server "${name}" 工具 `,
    );
    return {
      state: {
        name,
        status: "connected",
        tools: listed.tools.map((tool) => toToolInfo(tool)),
      },
      client,
      transport,
    };
  } catch (error) {
    // 连接/列表失败时确保子进程被关闭，避免孤儿进程。
    await transport.close().catch(() => undefined);
    return {
      state: { name, status: "failed", tools: [], error: describeError(error) },
    };
  }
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
  const callTimeoutMs = options.callTimeoutMs ?? MCP_CALL_TIMEOUT_MS;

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
        callTimeoutMs,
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
