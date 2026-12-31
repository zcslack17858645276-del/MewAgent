import type { ToolDefinition } from "../types.js";
import { adaptMcpTools } from "./adapter.js";
import type { AdaptedMcpTools } from "./adapter.js";
import { connectMcpServers } from "./client.js";
import type { McpClientManager, McpServerState } from "./client.js";
import {
  isMcpDisabled,
  loadMcpConfig,
  resolveMcpConfigPath,
  selectServerTransport,
} from "./config.js";
import type { McpConfigFile, McpServerConfig, McpTransportKind } from "./config.js";

/** 运行时状态：loaded 表示至少连上了一个 server（可能部分失败）；其余为降级形态。 */
export type McpRuntimeKind = "disabled" | "missing" | "invalid" | "empty" | "loaded";

export interface McpServerRuntimeStatus {
  readonly name: string;
  readonly status: "connected" | "failed";
  readonly transport: McpTransportKind;
  readonly toolCount: number;
  /** 工具原名列表（`/mcp` 展示用；不是注册到 registry 的 `mcp__…` 全名）。 */
  readonly toolNames: readonly string[];
  readonly error?: string;
  /** 远程 server 的 headers 脱敏摘要（只含头名与 `${VAR}` / `***`）。 */
  readonly headerMasks?: readonly string[];
}

export interface McpRuntime {
  readonly kind: McpRuntimeKind;
  /** header / 启动横幅用的一行状态；无需展示（未配置/已关闭）时为 undefined。 */
  readonly notice: string | undefined;
  readonly tools: readonly ToolDefinition[];
  readonly servers: readonly McpServerRuntimeStatus[];
  /** 配置文件绝对路径（`/mcp` 展示用；未配置时也指向期望位置）。 */
  readonly configPath: string;
  close(): Promise<void>;
}

export interface McpRuntimeOptions {
  readonly project?: {
    readonly signal?: AbortSignal;
    readonly readFile: (file: string) => string;
    readonly protect: (config: McpConfigFile) => void;
    readonly isCurrent: () => boolean;
  };
  readonly workspace: string;
  /** 读 MEWCODE_MCP 等环境变量；缺省 process.env。 */
  readonly env?: NodeJS.ProcessEnv;
  readonly connectTimeoutMs?: number;
  readonly callTimeoutMs?: number;
}

const NOTICE_ERROR_MAX_CHARS = 120;

/** 错误信息压成单行、截断，保证 header 只占一行。 */
function clip(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length <= NOTICE_ERROR_MAX_CHARS
    ? oneLine
    : `${oneLine.slice(0, NOTICE_ERROR_MAX_CHARS)}…`;
}

function describeError(error: unknown): string {
  return clip(error instanceof Error ? error.message : String(error));
}

function emptyRuntime(kind: McpRuntimeKind, configPath: string, notice?: string): McpRuntime {
  return {
    kind,
    notice,
    tools: [],
    servers: [],
    configPath,
    close: async () => {
      // 没有建立任何连接，无需清理。
    },
  };
}

function toServerStatus(
  server: McpServerState,
  config: McpServerConfig | undefined,
): McpServerRuntimeStatus {
  const transport: McpTransportKind =
    config === undefined ? "stdio" : selectServerTransport(config);
  const headerMasks =
    config !== undefined && config.kind === "remote" ? config.headerMasks : undefined;
  return {
    name: server.name,
    status: server.status,
    transport,
    toolCount: server.tools.length,
    toolNames: server.tools.map((tool) => tool.name),
    ...(server.error !== undefined ? { error: server.error } : {}),
    ...(headerMasks === undefined ? {} : { headerMasks }),
  };
}

/** 生成一行 MCP 状态：全部成功时展示 server/工具数，部分失败时点名失败 server。 */
function formatNotice(servers: readonly McpServerRuntimeStatus[], toolCount: number): string {
  const connected = servers.filter((server) => server.status === "connected");
  const failed = servers.filter((server) => server.status === "failed");
  const connectedPart = connected
    .map((server) => `${server.name}（${server.toolCount} 工具）`)
    .join("、");

  if (failed.length === 0) {
    return `MCP：${connected.length} 个 server / ${toolCount} 个工具——${connectedPart}`;
  }

  const failedPart = failed
    .map((server) =>
      server.error === undefined ? server.name : `${server.name}（${clip(server.error)}）`,
    )
    .join("、");
  const prefix = connected.length > 0 ? `${connectedPart}；` : "";
  return `MCP：${prefix}${failed.length} 个 server 连接失败——${failedPart}；本地工具不受影响。`;
}

/**
 * 装配 MCP 运行时。任何失败都降级为可展示状态，不抛异常（入口据此继续启动本地工具）。
 */
export async function loadMcpRuntime(options: McpRuntimeOptions): Promise<McpRuntime> {
  const env = options.env ?? (options.project ? {} : process.env);
  const configPath = resolveMcpConfigPath(options.workspace);
  if (isMcpDisabled(env)) {
    return emptyRuntime("disabled", configPath);
  }

  const loaded = loadMcpConfig(options.workspace, env, options.project?.readFile);
  if (loaded.kind === "disabled") {
    return emptyRuntime("disabled", configPath);
  }
  if (loaded.kind === "missing") {
    return emptyRuntime("missing", configPath);
  }
  if (loaded.kind === "invalid") {
    return emptyRuntime(
      "invalid",
      configPath,
      `MCP 配置无效：${loaded.path}（${clip(loaded.error)}）；已跳过 MCP，本地工具不受影响。`,
    );
  }

  const config = loaded.config;
  options.project?.protect(config);
  if (Object.keys(config.servers).length === 0) {
    return emptyRuntime("empty", configPath);
  }

  let manager: McpClientManager;
  try {
    manager = await connectMcpServers(config, {
      project: options.project && { cwd: options.workspace, env, signal: options.project.signal, isCurrent: options.project.isCurrent },
      ...(options.connectTimeoutMs !== undefined
        ? { connectTimeoutMs: options.connectTimeoutMs }
        : {}),
      ...(options.callTimeoutMs !== undefined ? { callTimeoutMs: options.callTimeoutMs } : {}),
    });
  } catch (error) {
    return emptyRuntime(
      "invalid",
      configPath,
      `MCP 启动失败：${describeError(error)}；已跳过 MCP，本地工具不受影响。`,
    );
  }

  let adapted: AdaptedMcpTools;
  try {
    adapted = adaptMcpTools(manager, {
      // D8：trustReadOnly 默认 false；只有显式配置的 server 才允许把 readOnlyHint 工具标为只读。
      trustReadOnly: (serverName) => !options.project && config.servers[serverName]?.trustReadOnly === true,
    });
  } catch (error) {
    const unavailable = emptyRuntime("invalid", configPath,
      `MCP 工具注册失败：${describeError(error)}；已跳过 MCP，本地工具不受影响。`);
    try {
      await manager.close();
    } catch {
      // 工作区关闭时仍须报告这次清理的失败。manager 会复用原 Promise。
      return { ...unavailable, close: () => manager.close() };
    }
    return unavailable;
  }

  const servers = manager.servers.map((server) => toServerStatus(server, config.servers[server.name]));
  const notice = formatNotice(servers, adapted.tools.length);
  return {
    kind: "loaded",
    notice,
    tools: adapted.tools,
    servers,
    configPath,
    close: () => manager.close(),
  };
}
