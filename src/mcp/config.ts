import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * `.mewcode/mcp.json` 里的单个 stdio MCP server 定义。
 * 加载后归一化：文件里 args/env 可省略，返回的配置里一定是数组/对象。
 */
export interface McpServerConfig {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly trustReadOnly?: boolean;
}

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
      error: "servers 必须是对象（键为 server 名，值为 { command, args?, env?, trustReadOnly? }）。",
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
    parsed = JSON.parse(text);
  } catch (error) {
    return { kind: "invalid", path: filePath, error: `MCP 配置文件不是合法 JSON：${describeError(error)}` };
  }

  const result = parseMcpConfigFile(parsed);
  if (!result.ok) {
    return { kind: "invalid", path: filePath, error: result.error };
  }
  return { kind: "loaded", path: filePath, config: result.config };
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
  if (typeof command !== "string" || command.trim() === "") {
    return {
      ok: false,
      error: `servers.${name}.command 必须是非空字符串（要启动的可执行文件，如 npx / node）。`,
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

  const trustReadOnly = value["trustReadOnly"];
  if (trustReadOnly !== undefined && typeof trustReadOnly !== "boolean") {
    return { ok: false, error: `servers.${name}.trustReadOnly 必须是布尔值（true/false）。` };
  }

  return {
    ok: true,
    config: {
      command,
      args,
      env: serverEnv,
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
