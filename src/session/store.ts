// S3-3：会话持久化（方案 §6.8）；V2-1-4：v1→v2 迁移 + 摘要落盘。
//
// 路径固定为 `<workspace>/.mewcode/session.json`（已 gitignore）。
// 只存 user / assistant / tool 消息，system prompt 每次启动重建，不进文件。
// 加载失败（文件缺失 / JSON 损坏 / 版本不认识 / 单条消息结构无效）一律降级为
// "new session"，由调用方决定是否提示用户；保存失败只返回错误，不抛异常——
// 持久化是体验增强，不能阻塞对话。
//
// V2-1-4：v1 文件首次读取时自动迁移为 v2（保留摘要字段的位置），迁移前把原文件
// 备份为 `session.json.bak`；损坏文件同样只备份、不覆盖源文件。
//
// 边界（方案 §3.1）：本模块只做文件读写与数据校验，不碰 UI、不碰 LLM。

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import type { Message, ToolCall } from "../types.js";

/** 当前会话文件格式版本（v2 增加 summary / summarizedTurns 字段）。 */
export const SESSION_VERSION = 2;
/** 旧版会话文件版本；读取时自动迁移，不再写回 v1。 */
export const LEGACY_SESSION_VERSION = 1;
/** 会话目录名（相对工作区）。 */
export const SESSION_DIR = ".mewcode";
/** 会话文件名。 */
export const SESSION_FILE = "session.json";
/** 迁移/损坏时保留原文件的备份后缀（`session.json.bak`）。 */
export const SESSION_BACKUP_SUFFIX = ".bak";

/** 落盘的会话文件结构（与方案 §6.8 一致；v2 增量字段可缺省）。 */
export interface SessionFile {
  readonly version: number;
  readonly workspace: string;
  readonly model: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** 滚动摘要正文；从未发生摘要的会话不写该字段（V2-1-4）。 */
  readonly summary?: string;
  /** 摘要已覆盖的旧轮数，用于重启后恢复滚动位置，避免重复摘要（V2-1-4）。 */
  readonly summarizedTurns?: number;
  readonly messages: readonly Message[];
}

/** 加载结果：缺失 / 已加载 / 损坏三种状态，调用方据此决定提示。 */
export type SessionLoadResult =
  | { readonly kind: "empty" }
  | {
      readonly kind: "loaded";
      readonly messages: readonly Message[];
      readonly createdAt: string;
      readonly model: string;
      /** 已落盘的摘要（v2 且摘要过才有）。 */
      readonly summary?: string;
      /** 摘要覆盖的旧轮数（与 summary 同时出现）。 */
      readonly summarizedTurns?: number;
    }
  | { readonly kind: "corrupt"; readonly reason: string };

/** 保存结果；失败只用于警告，不抛异常。 */
export type SessionSaveResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

export interface LoadSessionOptions {
  /** `--new` 时跳过加载（不读文件，直接新会话；也不触发 v1 迁移）。 */
  readonly forceNew?: boolean;
}

export interface SaveSessionOptions {
  /** 已有会话的创建时间；不传则用当前时间（新会话）。 */
  readonly createdAt?: string | undefined;
  /** 测试注入的当前时间。 */
  readonly now?: Date;
  /** 滚动摘要正文；空串视为"没有摘要"（V2-1-4）。 */
  readonly summary?: string | undefined;
  /** 摘要覆盖的旧轮数；仅当 summary 非空时写入（V2-1-4）。 */
  readonly summarizedTurns?: number | undefined;
}

/** 会话文件绝对路径：`<workspace>/.mewcode/session.json`。 */
export function resolveSessionPath(workspace: string): string {
  return path.join(path.resolve(workspace), SESSION_DIR, SESSION_FILE);
}

/** 迁移/损坏备份的绝对路径：`<workspace>/.mewcode/session.json.bak`。 */
export function resolveSessionBackupPath(workspace: string): string {
  return `${resolveSessionPath(workspace)}${SESSION_BACKUP_SUFFIX}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isToolCall(value: unknown): value is ToolCall {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["name"] === "string" &&
    typeof value["arguments"] === "string"
  );
}

/**
 * 校验并还原一条落盘消息。
 * 返回 `null` 表示结构无效（整个文件按损坏处理），返回 `"skip"` 表示应静默丢弃（system）。
 */
function parseStoredMessage(value: unknown): Message | "skip" | null {
  if (!isRecord(value)) {
    return null;
  }

  const role = value["role"];
  if (role === "system") {
    return "skip";
  }

  if (role === "user" || role === "assistant" || role === "tool") {
    const content = value["content"];
    if (typeof content !== "string") {
      return null;
    }

    if (role === "user") {
      return { role: "user", content };
    }

    if (role === "tool") {
      const toolCallId = value["toolCallId"];
      if (typeof toolCallId !== "string") {
        return null;
      }
      return { role: "tool", toolCallId, content };
    }

    // assistant：toolCalls 可缺省，但存在时必须是合法的 ToolCall 数组。
    const rawCalls = value["toolCalls"];
    if (rawCalls === undefined) {
      return { role: "assistant", content, toolCalls: [] };
    }
    if (!Array.isArray(rawCalls)) {
      return null;
    }
    const toolCalls: ToolCall[] = [];
    for (const item of rawCalls) {
      if (!isToolCall(item)) {
        return null;
      }
      toolCalls.push({ id: item.id, name: item.name, arguments: item.arguments });
    }
    return { role: "assistant", content, toolCalls };
  }

  return null;
}

/** 解析后的会话内容（v1/v2 共用）。 */
interface ParsedSession {
  readonly messages: readonly Message[];
  readonly createdAt: string;
  readonly updatedAt: string | undefined;
  readonly model: string;
  readonly summary: string | undefined;
  readonly summarizedTurns: number | undefined;
}

/** 解析 v2 的摘要字段；返回错误字符串表示文件损坏。 */
function parseSummaryFields(
  record: Record<string, unknown>,
): { summary?: string; summarizedTurns?: number } | string {
  const rawSummary = record["summary"];
  if (rawSummary === undefined) {
    return {};
  }
  if (typeof rawSummary !== "string") {
    return "会话文件的 summary 不是字符串。";
  }
  const summary = rawSummary.trim();
  if (summary === "") {
    return {};
  }

  const rawTurns = record["summarizedTurns"];
  if (rawTurns === undefined) {
    return { summary };
  }
  if (typeof rawTurns !== "number" || !Number.isInteger(rawTurns) || rawTurns < 0) {
    return "会话文件的 summarizedTurns 不是非负整数。";
  }
  return { summary, summarizedTurns: rawTurns };
}

/** 校验消息数组与顶层字段；返回错误字符串表示文件损坏。 */
function parseSessionPayload(record: Record<string, unknown>): ParsedSession | string {
  const rawMessages = record["messages"];
  if (!Array.isArray(rawMessages)) {
    return "会话文件的 messages 不是数组。";
  }

  const messages: Message[] = [];
  for (let index = 0; index < rawMessages.length; index += 1) {
    const parsedMessage = parseStoredMessage(rawMessages[index]);
    if (parsedMessage === null) {
      return `第 ${index + 1} 条消息结构无效。`;
    }
    if (parsedMessage === "skip") {
      continue;
    }
    messages.push(parsedMessage);
  }

  const createdAtRaw = record["createdAt"];
  const modelRaw = record["model"];
  const updatedAtRaw = record["updatedAt"];
  const summaryFields = parseSummaryFields(record);
  if (typeof summaryFields === "string") {
    return summaryFields;
  }

  return {
    messages,
    createdAt: typeof createdAtRaw === "string" ? createdAtRaw : new Date().toISOString(),
    updatedAt: typeof updatedAtRaw === "string" ? updatedAtRaw : undefined,
    model: typeof modelRaw === "string" ? modelRaw : "",
    summary: summaryFields.summary,
    summarizedTurns: summaryFields.summarizedTurns,
  };
}

/** 备份原文件；已存在 .bak 时保留最早的一份，不重复覆盖。 */
function backupFile(filePath: string): void {
  const backupPath = `${filePath}${SESSION_BACKUP_SUFFIX}`;
  try {
    if (!existsSync(backupPath)) {
      copyFileSync(filePath, backupPath);
    }
  } catch {
    // 备份失败不影响"按损坏处理"：源文件仍原样保留。
  }
}

function corrupt(reason: string, filePath: string): SessionLoadResult {
  backupFile(filePath);
  return { kind: "corrupt", reason };
}

/** 原子写入会话文件（写临时文件再 rename，避免半个 JSON）。 */
function writeSessionFile(filePath: string, file: SessionFile): SessionSaveResult {
  const tempPath = `${filePath}.tmp`;
  try {
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(tempPath, `${JSON.stringify(file, null, 2)}\n`, "utf8");
    renameSync(tempPath, filePath);
    return { ok: true };
  } catch (error) {
    // 清理可能残留的临时文件；清理失败不影响主流程。
    try {
      rmSync(tempPath, { force: true });
    } catch {
      // ignore：临时文件残留比抛异常更可接受。
    }
    return { ok: false, reason: describeError(error) };
  }
}

/**
 * 读取工作区会话。
 *
 * - 文件不存在 → `empty`（正常首次启动）；
 * - `--new` → 不读文件，直接 `empty`（不触发迁移）；
 * - 任意解析/校验失败 → `corrupt` + 可读原因，由调用方提示"已按新会话启动"；
 * - v1 文件 → 先备份 `.bak`，再原地写成 v2（消息不丢）。
 */
export function loadSession(
  workspace: string,
  options: LoadSessionOptions = {},
): SessionLoadResult {
  if (options.forceNew === true) {
    return { kind: "empty" };
  }

  const filePath = resolveSessionPath(workspace);
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (error) {
    if (isEnoent(error)) {
      return { kind: "empty" };
    }
    return { kind: "corrupt", reason: `无法读取会话文件：${describeError(error)}` };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return corrupt(`会话文件不是合法 JSON：${describeError(error)}`, filePath);
  }

  if (!isRecord(parsed)) {
    return corrupt("会话文件顶层不是对象。", filePath);
  }

  const version = parsed["version"];
  if (version === LEGACY_SESSION_VERSION) {
    return migrateLegacySession(workspace, filePath, parsed);
  }
  if (version !== SESSION_VERSION) {
    return corrupt(
      `不支持的会话版本：${String(version)}（期望 ${SESSION_VERSION}；v${LEGACY_SESSION_VERSION} 会自动迁移）。`,
      filePath,
    );
  }

  const payload = parseSessionPayload(parsed);
  if (typeof payload === "string") {
    return corrupt(payload, filePath);
  }

  return {
    kind: "loaded",
    messages: payload.messages,
    createdAt: payload.createdAt,
    model: payload.model,
    summary: payload.summary,
    summarizedTurns: payload.summarizedTurns,
  };
}

/** v1 → v2：先备份原文件，再原地写 v2；迁移写失败不阻断加载。 */
function migrateLegacySession(
  workspace: string,
  filePath: string,
  parsed: Record<string, unknown>,
): SessionLoadResult {
  const payload = parseSessionPayload(parsed);
  if (typeof payload === "string") {
    return corrupt(payload, filePath);
  }

  backupFile(filePath);

  const file: SessionFile = {
    version: SESSION_VERSION,
    workspace: path.resolve(workspace),
    model: payload.model,
    createdAt: payload.createdAt,
    updatedAt: payload.updatedAt ?? new Date().toISOString(),
    messages: payload.messages,
  };
  writeSessionFile(filePath, file);

  return {
    kind: "loaded",
    messages: payload.messages,
    createdAt: payload.createdAt,
    model: payload.model,
  };
}

/**
 * 保存会话（每轮结束后调用；失败只返回原因，由调用方决定是否警告）。
 *
 * 写临时文件再 `rename`，避免进程中途退出留下半个 JSON。
 * 空历史不落盘（不产生无意义文件）。
 */
export function saveSession(
  workspace: string,
  model: string,
  messages: readonly Message[],
  options: SaveSessionOptions = {},
): SessionSaveResult {
  const persisted = messages.filter((message) => message.role !== "system");
  if (persisted.length === 0) {
    return { ok: true };
  }

  const now = options.now ?? new Date();
  const summary = options.summary?.trim();
  const filePath = resolveSessionPath(workspace);
  const file: SessionFile = {
    version: SESSION_VERSION,
    workspace: path.resolve(workspace),
    model,
    createdAt: options.createdAt ?? now.toISOString(),
    updatedAt: now.toISOString(),
    ...(summary !== undefined && summary !== ""
      ? { summary, summarizedTurns: options.summarizedTurns ?? 0 }
      : {}),
    messages: persisted,
  };

  return writeSessionFile(filePath, file);
}

function isEnoent(error: unknown): boolean {
  return isRecord(error) && error["code"] === "ENOENT";
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
