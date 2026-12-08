import { readFileSync } from "node:fs";
import path from "node:path";

import { stripBom } from "../config.js";

/**
 * `.mewcode/mcp.json` 里的单个 stdio MCP server 定义。
 * 加载后归一化：文件里 args/env 可省略，返回的配置里一定是数组/对象。
 */
export interface McpStdioServerConfig {
  readonly kind: "stdio";
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly trustReadOnly?: boolean;
}

/** 显式指定远程传输；缺省时由 URL 推断（`/sse` 结尾 → SSE，其余 Streamable HTTP）。 */
export type McpRemoteTransport = "sse" | "http";

/**
 * V3-3-1：远程 MCP server（HTTP / SSE），无需本地子进程。
 * headers 里的 `${ENV}` 在加载时展开（V3-3-3）；`headerMasks` 是给 `/mcp` 展示用的脱敏串，
 * 永远只含「头名 + `${变量}` 或 `***`」，不含真实值。
 */
export interface McpRemoteServerConfig {
  readonly kind: "remote";
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly transport?: McpRemoteTransport;
  readonly trustReadOnly?: boolean;
  /** 脱敏后的 headers 摘要（如 `Authorization=${GITHUB_TOKEN}`），仅用于 `/mcp`。 */
  readonly headerMasks?: readonly string[];
}

/** 一个 MCP server：本地子进程（stdio）或远程地址（HTTP/SSE），二者只能选一。 */
export type McpServerConfig = McpStdioServerConfig | McpRemoteServerConfig;

/** 实际使用的传输方式。 */
export type McpTransportKind = "stdio" | "sse" | "http";

export interface McpConfigFile {
  readonly servers: Readonly<Record<string, McpServerConfig>>;
}

export type McpConfigLoadResult =
  | { readonly kind: "disabled" }
  | { readonly kind: "missing"; readonly path: string }
  | { readonly kind: "loaded"; readonly path: string; readonly config: McpConfigFile }
  | { readonly kind: "invalid"; readonly path: string; readonly error: string };

export type ParseMcpConfigResult =
  | { readonly ok: true; readonly config: McpConfigFile }
  | { readonly ok: false; readonly error: string };

type ParseServerResult =
  | { readonly ok: true; readonly config: McpServerConfig }
  | { readonly ok: false; readonly error: string };

/** 相对工作区的 MCP 配置文件路径（`.mewcode/` 已被 .gitignore 忽略，配置不随仓库提交）。 */
export const MCP_CONFIG_RELATIVE_PATH = path.join(".mewcode", "mcp.json");

/** 关闭 MCP 的环境变量名。 */
export const MCP_DISABLED_ENV = "MEWCODE_MCP";

/** 远程连接超时上限：保护 —— 不要无限等待。 */
export const MCP_TIMEOUT_MS_MAX = 600_000;

const MCP_SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]+$/;
const DISABLED_ENV_VALUES = new Set(["0", "false", "off", "no"]);

export function resolveMcpConfigPath(workspace: string): string {
  return path.resolve(workspace, MCP_CONFIG_RELATIVE_PATH);
}

/** `MEWCODE_MCP=0/false/off/no`（大小写、首尾空白不敏感）时整体关闭 MCP；默认开启。 */
export function isMcpDisabled(env: Readonly<Record<string, string | undefined>>): boolean {
  const raw = env[MCP_DISABLED_ENV];
  return raw !== undefined && DISABLED_ENV_VALUES.has(raw.trim().toLowerCase());
}

/**
 * 选择实际传输方式：
 * - 有 `command` → stdio；
 * - `type: "sse"` 或 URL 以 `/sse` 结尾 → SSE；
 * - 其余 http/https → Streamable HTTP。
 */
export function selectServerTransport(config: McpServerConfig): McpTransportKind {
  if (config.kind === "stdio") {
    return "stdio";
  }
  if (config.transport !== undefined) {
    return config.transport;
  }
  // 去掉 query / hash 再判断后缀，避免 `.../sse?token=...` 被误判成 HTTP。
  const trimmed = config.url.trim();
  const queryIndex = trimmed.search(/[?#]/u);
  const pathname = queryIndex === -1 ? trimmed : trimmed.slice(0, queryIndex);
  return pathname.toLowerCase().endsWith("/sse") ? "sse" : "http";
}

/**
 * 校验 mcp.json 的解析结果。
 * 未知字段（顶层或 server 内）忽略，便于后续版本前向兼容。
 */
export function parseMcpConfigFile(value: unknown): ParseMcpConfigResult {
  if (!isPlainObject(value)) {
    return {
      ok: false,
      error: 'MCP 配置的顶层必须是 JSON 对象，例如 { "servers": { } }。',
    };
  }
  const serversValue = value["servers"];
  if (serversValue === undefined) {
    return {
      ok: false,
      error:
        '缺少 servers 对象。\n下一步：写成 { "servers": { "<server 名>": { "command": "npx", "args": ["-y", "<包名>"] } } }；不需要 MCP 时设置 MEWCODE_MCP=0 关闭。',
    };
  }
  if (!isPlainObject(serversValue)) {
    return {
      ok: false,
      error: "servers 必须是对象（键为 server 名，值为 { command, args?, env?, trustReadOnly? } 或 { url, headers?, timeoutMs? }）。",
    };
  }

  const servers: Record<string, McpServerConfig> = {};
  for (const [name, rawServer] of Object.entries(serversValue)) {
    const parsed = parseServer(name, rawServer);
    if (!parsed.ok) {
      return parsed;
    }
    servers[name] = parsed.config;
  }
  return { ok: true, config: { servers } };
}

export function loadMcpConfig(
  workspace: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): McpConfigLoadResult {
  if (isMcpDisabled(env)) {
    return { kind: "disabled" };
  }

  const filePath = resolveMcpConfigPath(workspace);
  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch (error) {
    if (isEnoent(error)) {
      return { kind: "missing", path: filePath };
    }
    return { kind: "invalid", path: filePath, error: `无法读取 MCP 配置文件：${describeError(error)}` };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(text));
  } catch (error) {
    return { kind: "invalid", path: filePath, error: `MCP 配置文件不是合法 JSON：${describeError(error)}` };
  }

  const result = parseMcpConfigFile(parsed);
  if (!result.ok) {
    return { kind: "invalid", path: filePath, error: result.error };
  }

  // V3-3-3：加载时展开 `${ENV}`，并把脱敏摘要附在配置上供 `/mcp` 展示。
  const expanded = expandServerPlaceholders(result.config, env);
  if (!expanded.ok) {
    return { kind: "invalid", path: filePath, error: expanded.error };
  }
  return { kind: "loaded", path: filePath, config: expanded.config };
}

const ENV_PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/gu;

type ExpandResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly missing: string };

/**
 * 展开单个字符串里的 `${VAR}`（`$$` 转义为字面 `$`）。
 * 缺失变量只返回变量名，不泄露上下文里的其它内容。
 */
export function expandEnvPlaceholders(
  raw: string,
  env: Readonly<Record<string, string | undefined>>,
): ExpandResult {
  const escaped = raw.replace(/\$\$/gu, "\u0000");
  let missing: string | null = null;
  const value = escaped.replace(ENV_PLACEHOLDER, (_match, name: string) => {
    const found = env[name];
    if (found === undefined) {
      missing ??= name;
      return "";
    }
    return found;
  });
  if (missing !== null) {
    return { ok: false, missing };
  }
  return { ok: true, value: value.replace(/\u0000/gu, "$") };
}

/**
 * `/mcp` 用的 header 脱敏：整值是 `${VAR}` 时保留变量名，其余一律 `***`。
 * 注意必须在展开之前算，展开后就没有变量名可展示了。
 */
export function maskHeaderValue(raw: string): string {
  const trimmed = raw.trim();
  const exact = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/u.exec(trimmed);
  if (exact !== null) {
    return `\${${exact[1]}}`;
  }
  return "***";
}

function expandServerPlaceholders(
  config: McpConfigFile,
  env: Readonly<Record<string, string | undefined>>,
): { readonly ok: true; readonly config: McpConfigFile } | { readonly ok: false; readonly error: string } {
  const servers: Record<string, McpServerConfig> = {};
  for (const [name, server] of Object.entries(config.servers)) {
    if (server.kind === "stdio") {
      servers[name] = server;
      continue;
    }
    const masks = Object.entries(server.headers).map(
      ([headerName, raw]) => `${headerName}=${maskHeaderValue(raw)}`,
    );

    const urlResult = expandEnvPlaceholders(server.url, env);
    if (!urlResult.ok) {
      return {
        ok: false,
        error: `servers.${name}.url：环境变量 ${urlResult.missing} 未设置（支持 \${VAR} 语法；不需要 MCP 时可设置 MEWCODE_MCP=0 关闭）。`,
      };
    }

    const headers: Record<string, string> = {};
    for (const [headerName, raw] of Object.entries(server.headers)) {
      const headerResult = expandEnvPlaceholders(raw, env);
      if (!headerResult.ok) {
        return {
          ok: false,
          error: `servers.${name}.headers.${headerName}：环境变量 ${headerResult.missing} 未设置（支持 \${VAR} 语法；不需要 MCP 时可设置 MEWCODE_MCP=0 关闭）。`,
        };
      }
      headers[headerName] = headerResult.value;
    }

    servers[name] = {
      ...server,
      url: urlResult.value,
      headers,
      ...(masks.length === 0 ? {} : { headerMasks: masks }),
    };
  }
  return { ok: true, config: { servers } };
}

function parseServer(name: string, value: unknown): ParseServerResult {
  if (!MCP_SERVER_NAME_PATTERN.test(name)) {
    return {
      ok: false,
      error: `server 名「${name}」不合法：只允许字母、数字、下划线与连字符（会用于生成 mcp__<server>__<tool> 工具名）。`,
    };
  }
  if (!isPlainObject(value)) {
    return { ok: false, error: `servers.${name} 必须是对象。` };
  }

  const command = value["command"];
  const url = value["url"];
  const trustReadOnly = value["trustReadOnly"];
  if (trustReadOnly !== undefined && typeof trustReadOnly !== "boolean") {
    return { ok: false, error: `servers.${name}.trustReadOnly 必须是布尔值（true/false）。` };
  }

  const hasCommand = typeof command === "string" && command.trim() !== "";
  const hasUrl = url !== undefined;

  if (hasCommand && hasUrl) {
    return {
      ok: false,
      error: `servers.${name} 不能同时配置 command 与 url（二选一：本地子进程用 command，远程用 url）。`,
    };
  }
  if (!hasCommand && !hasUrl) {
    if (command !== undefined) {
      return {
        ok: false,
        error: `servers.${name}.command 必须是非空字符串（要启动的可执行文件，如 npx / node）。`,
      };
    }
    return {
      ok: false,
      error: `servers.${name}.command 或 servers.${name}.url 必须配置其一：command 启动本地子进程，url 连接远程 HTTP/SSE。`,
    };
  }

  return hasUrl
    ? parseRemoteServer(name, value, url, trustReadOnly)
    : parseStdioServer(name, value, command as string, trustReadOnly);
}

function parseStdioServer(
  name: string,
  value: Readonly<Record<string, unknown>>,
  command: string,
  trustReadOnly: boolean | undefined,
): ParseServerResult {
  if (value["type"] !== undefined) {
    return {
      ok: false,
      error: `servers.${name}.type 只用于远程 url 配置（"sse" / "http"），stdio 由 command 自动确定。`,
    };
  }

  const argsValue = value["args"] ?? [];
  if (!Array.isArray(argsValue)) {
    return { ok: false, error: `servers.${name}.args 必须是字符串数组。` };
  }
  const args: string[] = [];
  for (let index = 0; index < argsValue.length; index += 1) {
    const item: unknown = argsValue[index];
    if (typeof item !== "string") {
      return { ok: false, error: `servers.${name}.args 第 ${index + 1} 项必须是字符串。` };
    }
    args.push(item);
  }

  const envValue = value["env"] ?? {};
  if (!isPlainObject(envValue)) {
    return {
      ok: false,
      error: `servers.${name}.env 必须是对象（键值均为字符串，作为额外环境变量传给子进程）。`,
    };
  }
  const serverEnv: Record<string, string> = {};
  for (const [envName, envRaw] of Object.entries(envValue)) {
    if (typeof envRaw !== "string") {
      return { ok: false, error: `servers.${name}.env.${envName} 必须是字符串。` };
    }
    serverEnv[envName] = envRaw;
  }

  return {
    ok: true,
    config: {
      kind: "stdio",
      command,
      args,
      env: serverEnv,
      ...(trustReadOnly === undefined ? {} : { trustReadOnly }),
    },
  };
}

function parseRemoteServer(
  name: string,
  value: Readonly<Record<string, unknown>>,
  urlValue: unknown,
  trustReadOnly: boolean | undefined,
): ParseServerResult {
  if (typeof urlValue !== "string" || urlValue.trim() === "") {
    return {
      ok: false,
      error: `servers.${name}.url 必须是非空字符串（例如 https://example.com/mcp）。`,
    };
  }
  const url = urlValue.trim();
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return {
      ok: false,
      error: `servers.${name}.url 不是合法 URL：${url}（需要 http:// 或 https:// 开头）。`,
    };
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return {
      ok: false,
      error: `servers.${name}.url 只支持 http:// 或 https://，收到 ${parsedUrl.protocol}//（不支持 file/ftp 等协议）。`,
    };
  }

  const argsValue = value["args"];
  if (argsValue !== undefined) {
    return { ok: false, error: `servers.${name}.args 只用于 stdio（command）配置，远程 server 不启动子进程。` };
  }
  const envValue = value["env"];
  if (envValue !== undefined) {
    return { ok: false, error: `servers.${name}.env 只用于 stdio（command）配置，远程 server 请用 headers。` };
  }

  const headersValue = value["headers"] ?? {};
  if (!isPlainObject(headersValue)) {
    return {
      ok: false,
      error: `servers.${name}.headers 必须是对象（键值均为字符串，作为 HTTP 请求头发送）。`,
    };
  }
  const headers: Record<string, string> = {};
  for (const [headerName, headerRaw] of Object.entries(headersValue)) {
    if (typeof headerRaw !== "string") {
      return { ok: false, error: `servers.${name}.headers.${headerName} 必须是字符串。` };
    }
    headers[headerName] = headerRaw;
  }

  const timeoutValue = value["timeoutMs"];
  if (
    timeoutValue !== undefined &&
    (typeof timeoutValue !== "number" ||
      !Number.isInteger(timeoutValue) ||
      timeoutValue <= 0 ||
      timeoutValue > MCP_TIMEOUT_MS_MAX)
  ) {
    return {
      ok: false,
      error: `servers.${name}.timeoutMs 必须是 1 到 ${MCP_TIMEOUT_MS_MAX} 之间的整数（毫秒，缺省 8000）。`,
    };
  }

  const transportValue = value["type"];
  if (transportValue !== undefined && transportValue !== "sse" && transportValue !== "http") {
    return {
      ok: false,
      error: `servers.${name}.type 只能是 "sse" 或 "http"（缺省按 URL 推断：/sse 结尾走 SSE）。`,
    };
  }

  return {
    ok: true,
    config: {
      kind: "remote",
      url,
      headers,
      ...(timeoutValue === undefined ? {} : { timeoutMs: timeoutValue }),
      ...(transportValue === undefined ? {} : { transport: transportValue }),
      ...(trustReadOnly === undefined ? {} : { trustReadOnly }),
    },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEnoent(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT";
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
