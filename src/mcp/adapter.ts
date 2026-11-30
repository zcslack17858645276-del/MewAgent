/**
 * MCP 工具适配器（V2-4-3）：把已连接 server 的 MCP 工具映射成 MewAgent 的 `ToolDefinition`。
 *
 * 边界（plan §3.4 / D8 / D9）：
 * - 命名固定 `mcp__<server>__<tool>`：只允许 `[A-Za-z0-9_-]`，非法字符替换为 `_`；
 *   总长按 OpenAI function name 上限 64 截断并追加 4 位哈希，规范化后重名再追加哈希去重；
 * - `readOnlyHint` 只做展示与「可信只读」开关：默认 `readOnly: false`（仍过 Gate 审批），
 *   只有调用方显式传入 `trustReadOnly(serverName) === true` 时才把该 server 的只读工具标为只读；
 * - 结果统一成 `{ ok, output }`：text 拼接、image/其它块给占位；`isError` → `ok:false` 且带「下一步」；
 *   单次输出按 30KB 截断并加标记（与本地工具一致）；
 * - 本文件不 import Ink / 不读 stdin / 不 console；失败的 server 由 client 层剔除，这里不注册其工具。
 */
import { truncateUtf8 } from "../tools/bash.js";
import type { ToolDefinition, ToolResult } from "../types.js";
import type {
  McpClientManager,
  McpContentBlock,
  McpServerState,
  McpToolCallResult,
} from "./client.js";

/** MCP 工具名前缀（D8）。 */
export const MCP_TOOL_NAME_PREFIX = "mcp__";
/** OpenAI function name 上限。 */
export const MCP_TOOL_NAME_MAX_LENGTH = 64;
/** 单次 MCP 工具输出上限（与本地工具一致：30KB）。 */
export const MCP_TOOL_OUTPUT_MAX_BYTES = 30 * 1024;
/** 截断标记。 */
export const MCP_OUTPUT_TRUNCATED_NOTE = `…（输出已截断：单次最多 ${MCP_TOOL_OUTPUT_MAX_BYTES} 字节）`;

/**
 * 适配器只需要「server 状态 + 调用能力」；`McpClientManager` 结构上直接满足，
 * 测试可用假 source 驱动而不启动子进程。
 */
export interface McpToolSource {
  readonly servers: readonly McpServerState[];
  callTool(server: string, tool: string, args?: Record<string, unknown>): Promise<McpToolCallResult>;
}

export interface McpAdapterOptions {
  /** 可信只读开关：返回 true 时，该 server 声明 readOnlyHint 的工具才标 `readOnly: true`。默认全 false。 */
  readonly trustReadOnly?: (serverName: string) => boolean;
}

export interface SkippedMcpTool {
  readonly server: string;
  readonly tool: string;
  readonly reason: string;
}

export interface AdaptedMcpTools {
  readonly tools: readonly ToolDefinition[];
  readonly skipped: readonly SkippedMcpTool[];
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    const message = error.message.trim();
    return message === "" ? error.name : message;
  }
  return String(error);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** FNV-1a 32 位 → 4 位十六进制；仅用于消歧，不做安全用途。 */
function hash4(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0").slice(0, 4);
}

function clipToolName(name: string): string {
  if (name.length <= MCP_TOOL_NAME_MAX_LENGTH) {
    return name;
  }
  const suffix = `_${hash4(name)}`;
  return `${name.slice(0, MCP_TOOL_NAME_MAX_LENGTH - suffix.length)}${suffix}`;
}

/** 单段名称清洗：非 `[A-Za-z0-9_-]` 一律替换为 `_`（空串兜底 `_`）。 */
export function sanitizeMcpNameSegment(value: string): string {
  const replaced = value.replace(/[^A-Za-z0-9_-]/g, "_");
  return replaced === "" ? "_" : replaced;
}

/** `mcp__<server>__<tool>`；超长截断 + 哈希，返回值稳定（同输入同输出）。 */
export function toMcpToolName(serverName: string, toolName: string): string {
  const full = `${MCP_TOOL_NAME_PREFIX}${sanitizeMcpNameSegment(serverName)}__${sanitizeMcpNameSegment(toolName)}`;
  return clipToolName(full);
}

/** 生成不冲突的最终名字：同 rawKey 复用；不同 rawKey 撞名时追加哈希直到唯一。 */
function uniqueToolName(serverName: string, toolName: string, rawKey: string, used: Map<string, string>): string {
  const base = toMcpToolName(serverName, toolName);
  const existing = used.get(base);
  if (existing === undefined) {
    used.set(base, rawKey);
    return base;
  }
  if (existing === rawKey) {
    return base;
  }
  for (let attempt = 1; attempt <= 100; attempt += 1) {
    const suffix = `_${hash4(`${rawKey}#${attempt}`)}`;
    const candidate = clipToolName(`${base.slice(0, MCP_TOOL_NAME_MAX_LENGTH - suffix.length)}${suffix}`);
    if (!used.has(candidate)) {
      used.set(candidate, rawKey);
      return candidate;
    }
  }
  // 100 次仍撞名只可能是哈希碰撞到极端情况；退回带序号的确定性名字。
  const fallback = clipToolName(`${MCP_TOOL_NAME_PREFIX}${hash4(rawKey)}__${hash4(`${rawKey}!`)}`);
  used.set(fallback, rawKey);
  return fallback;
}

function buildDescription(
  serverName: string,
  tool: { readonly name: string; readonly description: string; readonly readOnlyHint: boolean },
): string {
  const head = tool.description.trim() === "" ? `MCP 工具 ${tool.name}` : tool.description.trim();
  const hint = tool.readOnlyHint ? "；只读提示" : "";
  return `${head}\n（来源：MCP server ${serverName}${hint}）`;
}

function cloneParameters(inputSchema: Record<string, unknown>): Record<string, unknown> {
  return isPlainObject(inputSchema) ? inputSchema : { type: "object", properties: {} };
}

function truncateMcpOutput(text: string): string {
  const clipped = truncateUtf8(text, MCP_TOOL_OUTPUT_MAX_BYTES);
  return clipped.truncated ? `${clipped.text}\n${MCP_OUTPUT_TRUNCATED_NOTE}` : clipped.text;
}

/** 把 MCP content 块渲染成模型可读文本（image/其它块给占位，不展开 base64）。 */
export function renderMcpContent(content: readonly McpContentBlock[]): string {
  const parts: string[] = [];
  for (const block of content) {
    if (block.type === "text") {
      if (block.text !== "") {
        parts.push(block.text);
      }
      continue;
    }
    if (block.type === "image") {
      parts.push(`[图片：${block.mimeType}，base64 ${block.data.length} 字符，未展开]`);
      continue;
    }
    parts.push(`[内容块：${block.typeName}]`);
  }
  return parts.join("\n");
}

async function runMcpTool(
  source: McpToolSource,
  serverName: string,
  rawToolName: string,
  adaptedName: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  let result: McpToolCallResult;
  try {
    result = await source.callTool(serverName, rawToolName, args);
  } catch (error) {
    return {
      ok: false,
      output:
        `Error: MCP 工具 ${adaptedName} 调用失败：${describeError(error)}\n` +
        `下一步：检查 MCP server 状态与 \`.mewcode/mcp.json\` 配置，或改用本地工具完成该步骤。`,
    };
  }
  const rendered = renderMcpContent(result.content);
  const body = rendered === "" ? "（MCP 工具未返回文本内容）" : rendered;
  if (result.isError) {
    return {
      ok: false,
      output:
        `Error: MCP 工具 ${adaptedName} 返回错误：\n${truncateMcpOutput(body)}\n` +
        `下一步：根据错误信息修正参数或换用其它工具后重试，不要重复相同调用。`,
    };
  }
  return { ok: true, output: truncateMcpOutput(body) };
}

/**
 * 把 `source.servers` 中已连接 server 的工具适配为 `ToolDefinition[]`。
 *
 * 失败的 server 不注册工具（client 层已把 tools 置空）；空工具名进 `skipped`；
 * 重名工具经哈希消歧，保证注册进 ToolRegistry 不抛「已注册」。
 */
export function adaptMcpTools(source: McpToolSource, options: McpAdapterOptions = {}): AdaptedMcpTools {
  const tools: ToolDefinition[] = [];
  const skipped: SkippedMcpTool[] = [];
  const usedNames = new Map<string, string>();

  for (const server of source.servers) {
    if (server.status !== "connected") {
      continue;
    }
    for (const tool of server.tools) {
      const rawToolName = tool.name.trim();
      if (rawToolName === "") {
        skipped.push({ server: server.name, tool: tool.name, reason: "工具名为空" });
        continue;
      }
      const rawKey = `${server.name}\u0000${rawToolName}`;
      const name = uniqueToolName(server.name, rawToolName, rawKey, usedNames);
      const readOnly = tool.readOnlyHint && options.trustReadOnly?.(server.name) === true;
      tools.push({
        name,
        description: buildDescription(server.name, tool),
        parameters: cloneParameters(tool.inputSchema),
        readOnly,
        run: (args) => runMcpTool(source, server.name, rawToolName, name, args),
      });
    }
  }

  return { tools, skipped };
}

/** 类型收窄辅助：编译期确认 `McpClientManager` 可直接作为 `McpToolSource` 使用。 */
export function asMcpToolSource(manager: McpClientManager): McpToolSource {
  return manager;
}
