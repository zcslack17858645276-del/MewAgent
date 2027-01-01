
import { isUtf8 } from "node:buffer";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import type { UsageSummary } from "../agent/loop.js";
import { assertStorageDirectory } from "../runtime/storage.js";
import type { DisplayTurn, Message, SessionInfo, SessionInspection, ToolCall } from "../types.js";

/** 会话文件格式版本（v3：增加会话级 usage 汇总）。 */
export const SESSION_VERSION = 3;
/** 旧版会话文件版本；读取后自动迁移（v1 → v3 双跳）。 */
export const LEGACY_SESSION_VERSION = 1;
/** 上一版会话文件版本（v2：id / title / summary / summarizedTurns）；读入时升 v3 并留 `.bak`。 */
export const PREVIOUS_SESSION_VERSION = 2;
/** 列表索引文件格式版本。 */
export const SESSION_INDEX_VERSION = 1;
/** 会话目录名（相对工作区）。 */
export const SESSION_DIR = ".mewcode";
/** 多会话文件所在子目录名。 */
export const SESSIONS_DIR_NAME = "sessions";
/** 列表索引文件名。 */
export const SESSION_INDEX_FILE = "index.json";
/** 旧版单会话文件名（迁移后改名为 `session.json.bak`）。 */
export const LEGACY_SESSION_FILE = "session.json";
/** 迁移/损坏时保留原文件的备份后缀。 */
export const SESSION_BACKUP_SUFFIX = ".bak";
/** 会话 id：本地时间 + 4 位十六进制随机。 */
export const SESSION_ID_PATTERN = /^\d{8}-\d{6}-[0-9a-f]{4}$/;
/** 会话标题最大字符数（按码点计，超出用省略号）。 */
export const TITLE_MAX_CHARS = 60;
/** 没有 user 消息时的标题兜底。 */
const TITLE_FALLBACK = "新会话";
const SESSION_FILE_SUFFIX = ".json";

/** 子代理明细已包含在总数中，旧会话可以缺省。 */
interface SessionUsage extends UsageSummary {
  readonly subagent?: UsageSummary;
}

type DisplayStep = DisplayTurn["steps"][number];

export function freezeHistory(messages: readonly Message[], displayTurns: readonly DisplayTurn[] = []) {
  for (const message of messages) {
    if (message.role === "assistant") {
      message.toolCalls.forEach(Object.freeze);
      Object.freeze(message.toolCalls);
    }
    Object.freeze(message);
  }
  for (const turn of displayTurns) {
    turn.steps.forEach(Object.freeze);
    Object.freeze(turn.steps);
    Object.freeze(turn.supplements);
    Object.freeze(turn);
  }
  return { messages: Object.freeze(messages), displayTurns: Object.freeze(displayTurns) };
}

function validateHistory(messages: readonly Message[], raw: unknown): readonly DisplayTurn[] | string | undefined {
  const pending = new Map<string, number>();
  const pairs = new Map<number, DisplayStep>();
  const pairingError = "会话工具调用与结果未按 ID 唯一配对。";
  for (const [position, message] of messages.entries()) {
    if (message.role === "tool") {
      const call = pending.get(message.toolCallId);
      if (call === undefined) return pairingError;
      pending.delete(message.toolCallId);
      pairs.set(position, { call, result: position, toolCallId: message.toolCallId });
      continue;
    }
    if (pending.size) return pairingError;
    if (message.role === "assistant") {
      for (const { id } of message.toolCalls) {
        if (!id.trim() || pending.has(id)) return pairingError;
        pending.set(id, position);
      }
    }
  }
  if (pending.size) return pairingError;
  if (raw === undefined) return undefined;
  const invalid = "会话展示记录损坏。请核对轮次、消息区间、补充位置与工具步骤。";
  if (!Array.isArray(raw)) return invalid;
  const ids = new Set<string>();
  const turns: DisplayTurn[] = [];
  let previousEnd = 0;
  for (const item of raw) {
    if (!isRecord(item) || Object.keys(item).some(key =>
      !["turnId", "start", "end", "supplements", "steps", "status", "fragment"].includes(key))) return invalid;
    const { turnId, start, end, supplements, steps, status, fragment } = item;
    if (typeof turnId !== "string" || !turnId.trim() || ids.has(turnId)
        || !isNonNegativeInt(start) || !isNonNegativeInt(end) || start < previousEnd || start >= end
        || end > messages.length || messages[start]?.role !== "user"
        || (end < messages.length && messages[end]?.role !== "user")
        || !Array.isArray(supplements) || !Array.isArray(steps)
        || (status !== "completed" && status !== "limit" && status !== "cancelled" && status !== "failed")
        || (fragment !== undefined && (typeof fragment !== "string" || status === "completed"))) return invalid;
    // 从原文反推本轮所有引用，避免漏报补充或借用另一轮的同名调用。
    const positions: number[] = [];
    const references: DisplayStep[] = [];
    for (let pos = start + 1; pos < end; pos++) {
      if (messages[pos]?.role === "user") {
        if (supplements[positions.length] !== pos) return invalid;
        positions.push(pos);
      }
      const pair = pairs.get(pos);
      if (!pair) continue;
      const ref: unknown = steps[references.length];
      if (pair.call < start || !isRecord(ref) || Object.keys(ref).length !== 3
          || ref.call !== pair.call || ref.result !== pos || ref.toolCallId !== pair.toolCallId) return invalid;
      references.push(pair);
    }
    if (positions.length !== supplements.length || references.length !== steps.length) return invalid;
    turns.push({ turnId, start, end, supplements: positions, steps: references, status,
      ...(fragment !== undefined ? { fragment } : {}) });
    ids.add(turnId);
    previousEnd = end;
  }
  return turns;
}

/** 落盘的会话文件结构（v3；summary / usage 相关字段可缺省）。 */
export interface SessionFile {
  readonly displayTurns?: readonly DisplayTurn[];
  readonly version: number;
  readonly id: string;
  readonly title: string;
  readonly workspace: string;
  readonly model: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** 滚动摘要正文；从未发生摘要的会话不写该字段。 */
  readonly summary?: string;
  /** 摘要已覆盖的旧轮数，用于重启后恢复滚动位置，避免重复摘要。 */
  readonly summarizedTurns?: number;
  readonly usage?: SessionUsage;
  readonly messages: readonly Message[];
}

export const EMPTY_SESSION_USAGE: UsageSummary = Object.freeze({
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
  estimatedTurns: 0,
});

/** 索引里的一条会话摘要（只够列表展示，不含消息正文）。 */
export interface SessionIndexEntry {
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly messageCount: number;
  readonly corrupt?: string;
}

/** 索引文件结构；`sessions` 按 updatedAt 倒序。 */
export interface SessionIndexFile {
  readonly version: number;
  readonly updatedAt: string;
  readonly sessions: readonly SessionIndexEntry[];
}

/** 列表结果；`rebuilt` 表示这次读取触发了索引重建。 */
export interface ListSessionsResult {
  readonly migratedId?: string;
  readonly migrationError?: string;
  readonly indexWarning?: string;
  readonly sessions: readonly SessionIndexEntry[];
  readonly rebuilt: boolean;
}

/** 加载结果：缺失 / 已加载 / 指定 id 不存在 / 损坏。 */
export type SessionLoadResult =
  | { readonly kind: "empty" }
  | {
      readonly kind: "loaded";
      readonly displayTurns?: readonly DisplayTurn[];
      readonly indexWarning?: string;
      readonly id: string;
      readonly title: string;
      readonly messages: readonly Message[];
      readonly createdAt: string;
      readonly updatedAt: string;
      readonly model: string;
      readonly summary?: string;
      readonly summarizedTurns?: number;
      /** 会话级用量汇总（v3 起；旧会话为全零）。 */
      readonly usage?: SessionUsage;
    }
  | { readonly kind: "not_found"; readonly id: string }
  | { readonly kind: "corrupt"; readonly reason: string; readonly id?: string };

/** 保存结果；失败只用于警告，不抛异常。 */
export type SessionSaveResult =
  | {
      readonly ok: true;
      readonly indexWarning?: string;
      readonly id: string;
      readonly createdAt: string;
      /** 保存后的标题（首个用户消息派生，供 UI header 展示）。 */
      readonly title: string;
    }
  | { readonly ok: false; readonly reason: string };

export interface LoadLatestOptions {
  /** `--new` 时跳过加载（不读文件，直接新会话；也不触发迁移）。 */
  readonly forceNew?: boolean;
}

export interface SaveSessionOptions {
  readonly displayTurns?: readonly DisplayTurn[];
  /** 目标会话 id；不传则创建新会话并返回生成的 id。 */
  readonly id?: string | undefined;
  /** 已有会话的创建时间；不传则复用文件里的值，再缺省用当前时间。 */
  readonly createdAt?: string | undefined;
  readonly now?: Date;
  /** 滚动摘要正文；空串视为"没有摘要"。 */
  readonly summary?: string | undefined;
  /** 摘要覆盖的旧轮数；仅当 summary 非空时写入。 */
  readonly summarizedTurns?: number | undefined;
  readonly usage?: SessionUsage | undefined;
}

/** 会话目录绝对路径：`<workspace>/.mewcode/sessions`。 */
export function resolveSessionsDir(workspace: string): string {
  return path.join(path.resolve(workspace), SESSION_DIR, SESSIONS_DIR_NAME);
}

/** 单个会话文件绝对路径：`<workspace>/.mewcode/sessions/<id>.json`。 */
export function resolveSessionFilePath(workspace: string, id: string): string {
  return path.join(resolveSessionsDir(workspace), `${id}${SESSION_FILE_SUFFIX}`);
}

/** 会话升级/损坏备份路径：`<workspace>/.mewcode/sessions/<id>.json.bak`。 */
export function resolveSessionBackupPath(workspace: string, id: string): string {
  return `${resolveSessionFilePath(workspace, id)}${SESSION_BACKUP_SUFFIX}`;
}

/** 可读的会话版本：当前 v3 与上一版 v2（v1 只出现在旧版单文件里）。 */
function isReadableSessionVersion(value: unknown): boolean {
  return value === SESSION_VERSION || value === PREVIOUS_SESSION_VERSION;
}

/** 索引文件绝对路径：`<workspace>/.mewcode/sessions/index.json`。 */
export function resolveIndexPath(workspace: string): string {
  return path.join(resolveSessionsDir(workspace), SESSION_INDEX_FILE);
}

/** 旧版单会话文件绝对路径：`<workspace>/.mewcode/session.json`。 */
export function resolveLegacySessionPath(workspace: string): string {
  return path.join(path.resolve(workspace), SESSION_DIR, LEGACY_SESSION_FILE);
}

/** 迁移/损坏备份的绝对路径：`<workspace>/.mewcode/session.json.bak`。 */
export function resolveLegacyBackupPath(workspace: string): string {
  return `${resolveLegacySessionPath(workspace)}${SESSION_BACKUP_SUFFIX}`;
}

export function createSessionId(
  now: Date = new Date(),
  randomHex: string = randomBytes(2).toString("hex"),
): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${date}-${time}-${randomHex}`;
}

/** 标题取首条 user 消息：折叠空白、按码点截断到 60 字（超出加省略号）。 */
export function deriveTitle(messages: readonly Message[]): string {
  const firstUser = messages.find(
    (message) => message.role === "user" && message.content.trim() !== "",
  );
  if (firstUser === undefined) {
    return TITLE_FALLBACK;
  }
  const normalized = firstUser.content.replace(/\s+/gu, " ").trim();
  if (normalized === "") {
    return TITLE_FALLBACK;
  }
  const chars = Array.from(normalized);
  if (chars.length <= TITLE_MAX_CHARS) {
    return normalized;
  }
  return `${chars.slice(0, TITLE_MAX_CHARS - 1).join("")}…`;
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

/** 解析后的会话内容（各版本共用）。 */
interface ParsedSession {
  readonly displayTurns?: readonly DisplayTurn[];
  readonly id: string | undefined;
  readonly title: string | undefined;
  readonly messages: readonly Message[];
  readonly createdAt: string;
  readonly updatedAt: string | undefined;
  readonly model: string;
  readonly summary: string | undefined;
  readonly summarizedTurns: number | undefined;
  readonly usage: SessionUsage | undefined;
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

/** 解析 v3 的 usage 汇总；返回错误字符串表示文件损坏。 */
function parseUsageFields(record: Record<string, unknown>): SessionUsage | string | undefined {
  const raw = record["usage"];
  const total = parseUsage(raw);
  if (!isRecord(raw) || !total || typeof total === "string") return total;
  const subagent = parseUsage(raw["subagent"]);
  if (typeof subagent === "string") return subagent.replace("usage", "usage.subagent");
  return subagent ? { ...total, subagent } : total;
}

function parseUsage(raw: unknown): UsageSummary | string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isRecord(raw)) {
    return "会话文件的 usage 不是对象。";
  }
  const promptTokens = raw["promptTokens"];
  const completionTokens = raw["completionTokens"];
  const totalTokens = raw["totalTokens"];
  const estimatedTurns = raw["estimatedTurns"];
  if (!isNonNegativeInt(promptTokens)) {
    return "会话文件的 usage.promptTokens 不是非负整数。";
  }
  if (!isNonNegativeInt(completionTokens)) {
    return "会话文件的 usage.completionTokens 不是非负整数。";
  }
  if (!isNonNegativeInt(totalTokens)) {
    return "会话文件的 usage.totalTokens 不是非负整数。";
  }
  if (!isNonNegativeInt(estimatedTurns)) {
    return "会话文件的 usage.estimatedTurns 不是非负整数。";
  }
  return { promptTokens, completionTokens, totalTokens, estimatedTurns };
}

type ReadMode = "inspect" | "load";

/** 校验消息数组与顶层字段；返回错误字符串表示文件损坏。 */
function parseSessionPayload(record: Record<string, unknown>, mode: ReadMode): ParsedSession | string {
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

  const displayTurns = validateHistory(messages, record["displayTurns"]);
  if (typeof displayTurns === "string") return displayTurns;
  const rawId = record["id"];
  let id: string | undefined;
  if (rawId !== undefined) {
    if (typeof rawId !== "string" || !SESSION_ID_PATTERN.test(rawId)) {
      return "会话文件的 id 非法。";
    }
    id = rawId;
  }

  const rawTitle = record["title"];
  let title: string | undefined;
  if (rawTitle !== undefined) {
    if (typeof rawTitle !== "string") {
      return "会话文件的 title 不是字符串。";
    }
    const trimmed = rawTitle.trim();
    if (trimmed !== "") {
      title = trimmed;
    }
  }

  const createdAtRaw = record["createdAt"];
  const modelRaw = record["model"];
  const updatedAtRaw = record["updatedAt"];
  const summaryFields = parseSummaryFields(record);
  if (typeof summaryFields === "string") {
    return summaryFields;
  }
  const usage = parseUsageFields(record);
  if (typeof usage === "string") {
    return usage;
  }

  return {
    id,
    title,
    ...(displayTurns !== undefined ? { displayTurns } : {}),
    messages,
    // 可写恢复保留原来的补时规则。只读时不能把缺失时间的旧档排到最近一次对话之前。
    createdAt: isIsoDate(createdAtRaw) ? createdAtRaw : mode === "inspect" ? "" : new Date().toISOString(),
    updatedAt: isIsoDate(updatedAtRaw) ? updatedAtRaw : undefined,
    model: typeof modelRaw === "string" ? modelRaw : "",
    summary: summaryFields.summary,
    summarizedTurns: summaryFields.summarizedTurns,
    usage,
  };
}

/** 会话正文的内存表示（写文件/写索引都从这里出发）。 */
interface SessionData {
  readonly displayTurns?: readonly DisplayTurn[];
  readonly id: string;
  readonly title: string;
  readonly messages: readonly Message[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly model: string;
  readonly summary: string | undefined;
  readonly summarizedTurns: number | undefined;
  readonly usage: SessionUsage | undefined;
}

/** 解析索引条目；返回 null 表示索引损坏。 */
function parseIndexEntry(value: unknown): SessionIndexEntry | null {
  if (!isRecord(value)) {
    return null;
  }
  const id = value["id"];
  const title = value["title"];
  const createdAt = value["createdAt"];
  const updatedAt = value["updatedAt"];
  const messageCount = value["messageCount"];
  if (
    typeof id !== "string" ||
    !SESSION_ID_PATTERN.test(id) ||
    typeof title !== "string" ||
    typeof createdAt !== "string" ||
    typeof updatedAt !== "string" ||
    typeof messageCount !== "number" ||
    !Number.isInteger(messageCount) ||
    messageCount < 0
  ) {
    return null;
  }
  return { id, title, createdAt, updatedAt, messageCount };
}

/** 索引只能作缓存。格式错误时重建，不从不安全的目标读取。 */
function readIndex(file: string): SessionIndexFile | null {
  const raw = readSessionFile(file, true);
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.version !== SESSION_INDEX_VERSION || !isIsoDate(parsed.updatedAt)
      || !Array.isArray(parsed.sessions)) return null;
  const sessions: SessionIndexEntry[] = [];
  for (const value of parsed.sessions) {
    const entry = parseIndexEntry(value);
    if (!entry || !isRecord(value) || Object.keys(value).length !== 5) return null;
    sessions.push(entry);
  }
  return { version: SESSION_INDEX_VERSION, updatedAt: parsed.updatedAt, sessions };
}

function decodeSession(raw: string, id: string, mode: ReadMode, owner: string, alias?: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "会话文件不是合法 JSON。";
  }
  if (!isRecord(parsed)) return "会话文件顶层不是对象。";
  const version = parsed.version;
  if (typeof version !== "number") return "会话文件的版本字段无效。";
  if (!isReadableSessionVersion(version)) return `不支持的会话版本：${version}（期望 ${SESSION_VERSION}）。`;
  // 只接受调用方已核实的入口，不按存档提供的路径探测文件系统。
  if (parsed.workspace !== owner && (alias === undefined || parsed.workspace !== alias)) {
    if (alias !== undefined && mode === "inspect") return "会话归属与项目不符。";
    throw new Error("会话归属与工作区不符。请核对应用数据根和项目映射。");
  }
  // 独立任务没有历史版本、系统角色、持久摘要或旧会话展示信息。拒绝在恢复时迁移或继承它们。
  if (owner.startsWith("task-") && (version !== SESSION_VERSION || parsed.id !== id
      || parsed.displayTurns !== undefined || parsed.summary !== undefined || parsed.summarizedTurns !== undefined
      || !Array.isArray(parsed.messages) || parsed.messages.some(m => isRecord(m) && m.role === "system"))) {
    return "任务档的版本、标识或历史无效。请核对原档。";
  }
  const payload = parseSessionPayload(parsed, mode);
  if (typeof payload === "string") return payload;
  if (payload.id !== undefined && payload.id !== id) return "会话文件 id 与文件名不一致。";
  return { version, data: sessionData(id, payload) };
}

function sessionData(id: string, payload: ParsedSession): SessionData {
  const updatedAt = payload.updatedAt ?? payload.createdAt;
  return {
    id,
    title: payload.title ?? deriveTitle(payload.messages),
    messages: payload.messages,
    ...(payload.displayTurns !== undefined ? { displayTurns: payload.displayTurns } : {}),
    createdAt: payload.createdAt,
    updatedAt,
    model: payload.model,
    summary: payload.summary,
    summarizedTurns: payload.summarizedTurns,
    usage: payload.usage,
  };
}

/** 列出 sessions/ 下的合法会话 id（不含 index.json）。 */
function readSessionIds(sessionsDir: string, strict = false): string[] {
  let names: string[];
  try {
    names = readdirSync(sessionsDir);
  } catch (error) {
    if (strict && !isEnoent(error)) throw new Error("无法读取会话目录。请检查应用数据目录的权限。");
    return [];
  }
  const ids: string[] = [];
  for (const name of names) {
    if (!name.endsWith(SESSION_FILE_SUFFIX) || name === SESSION_INDEX_FILE) {
      continue;
    }
    const id = name.slice(0, -SESSION_FILE_SUFFIX.length);
    if (SESSION_ID_PATTERN.test(id)) {
      ids.push(id);
    }
  }
  return ids.sort();
}

function toEntry(data: SessionData): SessionIndexEntry {
  return {
    id: data.id,
    title: data.title,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
    messageCount: data.messages.length,
  };
}

/** 去掉运行时损坏标记，保证 index.json 里只存持久字段。 */
function stripCorruption(entry: SessionIndexEntry): SessionIndexEntry {
  return {
    id: entry.id,
    title: entry.title,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    messageCount: entry.messageCount,
  };
}

function sortEntries<T extends SessionIndexEntry>(entries: readonly T[]): readonly T[] {
  return [...entries].sort((left, right) => {
    const byUpdated = right.updatedAt.localeCompare(left.updatedAt);
    if (byUpdated !== 0) {
      return byUpdated;
    }
    const byCreated = right.createdAt.localeCompare(left.createdAt);
    if (byCreated !== 0) {
      return byCreated;
    }
    return right.id.localeCompare(left.id);
  });
}

const UNSAFE_SESSION_FILE = "会话文件已被替换或不是独立普通文件。请检查链接及存储位置。";

/** 缺失、无法读取与越界分别处理。只读取核实过身份的描述符，避免检查后按路径重新打开。 */
function readSessionFile(file: string, strictUtf8 = false): string | null | undefined {
  const info = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!info) {
    // Windows 上的坏链接也可能报 ENOENT，不能当作空历史。
    const parent = path.dirname(file);
    if (process.platform === "win32" && existsSync(parent)
        && readdirSync(parent).some((name) => name.toLowerCase() === path.basename(file).toLowerCase())) {
      throw new Error(UNSAFE_SESSION_FILE);
    }
    return undefined;
  }
  if (!info.isFile() || info.nlink !== 1n || path.relative(file, realpathSync.native(file))) {
    throw new Error(UNSAFE_SESSION_FILE);
  }
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if (isEnoent(error)) return undefined;
    if (isRecord(error) && error["code"] === "ELOOP") throw new Error(UNSAFE_SESSION_FILE);
    return null;
  }
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || opened.dev !== info.dev || opened.ino !== info.ino) {
      throw new Error(UNSAFE_SESSION_FILE);
    }
    try {
      // 续写基准必须能逐字节还原。只读查看沿用原有的解码方式。
      if (!strictUtf8) return readFileSync(fd, "utf8");
      const raw = readFileSync(fd);
      const after = lstatSync(file, { bigint: true, throwIfNoEntry: false });
      if (!after?.isFile() || after.nlink !== 1n || after.dev !== opened.dev || after.ino !== opened.ino
          || after.mtimeNs !== opened.mtimeNs || after.ctimeNs !== opened.ctimeNs
          || after.size !== BigInt(raw.length) || path.relative(file, realpathSync.native(file))) return null;
      return isUtf8(raw) ? raw.toString("utf8") : null;
    } catch {
      return null;
    }
  } finally {
    closeSync(fd);
  }
}

function assertSessionId(id: string): void {
  if (typeof id !== "string" || !SESSION_ID_PATTERN.test(id)) {
    throw new Error("会话 ID 无效。请从会话列表中选择。");
  }
}

type InspectionSource =
  | { sessions: () => string; owner: string }
  | { sessions: () => string; legacy: true; workspace: string };

/** 只读入口只共享正文解析和排序。旧单文件标记只能选中官方项目的固定路径。 */
function inspectionStore(source: InspectionSource) {
  function read(dir: string, id: string): SessionData | string | undefined {
    const legacy = "legacy" in source && id === LEGACY_SESSION_FILE;
    const file = legacy
      ? path.join(path.dirname(dir), LEGACY_SESSION_FILE)
      : path.join(dir, id + SESSION_FILE_SUFFIX);
    const raw = readSessionFile(file);
    if (raw === undefined) return undefined;
    if (raw === null) return "无法读取会话文件。请检查文件及读取权限。";
    const owner = "owner" in source ? source.owner : path.dirname(path.dirname(dir));
    const alias = "workspace" in source ? path.resolve(source.workspace) : undefined;
    if (legacy) {
      const payload = parseLegacySession(raw, "inspect", { owner, alias });
      return typeof payload === "string" ? payload : sessionData(id, payload);
    }
    const decoded = decodeSession(raw, id, "inspect", owner, alias);
    return typeof decoded === "string" ? "会话文件损坏或无法读取。" : decoded.data;
  }

  function summary(id: string, data: SessionData | string): SessionInfo {
    if (typeof data === "string") {
      return Object.freeze({ id, title: "无法读取", createdAt: "", updatedAt: "", messageCount: 0, corrupt: data });
    }
    return Object.freeze({ ...toEntry(data), storedModel: data.model.trim() || undefined });
  }

  return {
    list(): readonly SessionInfo[] {
      const entries: SessionInfo[] = [];
      const dir = source.sessions();
      const ids = readSessionIds(dir, true);
      if ("legacy" in source) ids.push(LEGACY_SESSION_FILE);
      for (const id of ids) {
        const data = read(dir, id);
        if (data !== undefined) entries.push(summary(id, data));
      }
      return Object.freeze(sortEntries(entries));
    },
    inspect(id: string): SessionInspection | undefined {
      const legacy = "legacy" in source && id === LEGACY_SESSION_FILE;
      if (!legacy) assertSessionId(id);
      const data = read(source.sessions(), id);
      if (data === undefined) return undefined;
      const messages = typeof data === "string" ? [] : data.messages;
      const turns = typeof data === "string" ? undefined : data.displayTurns;
      freezeHistory(messages, turns);
      return Object.freeze({ ...summary(id, data), messages, ...(turns && { displayTurns: turns }) });
    },
  };
}

/** 独立应用只使用自身的分档目录，正文归属必须与工作区匹配。 */
export function inspectApplicationStore(sessionsDir: string, owner: string, checkRoot?: () => void) {
  return inspectionStore({
    owner,
    sessions() {
      checkRoot?.();
      assertStorageDirectory(sessionsDir);
      return sessionsDir;
    },
  });
}

function projectInspection(workspace: string) {
  return inspectionStore({
    legacy: true,
    workspace,
    sessions() {
      const dir = resolveSessionsDir(realpathSync.native(workspace));
      assertStorageDirectory(path.dirname(dir));
      assertStorageDirectory(dir);
      return dir;
    },
  });
}

/** 官方项目只读详情。session.json 是列表中的旧档标记，不作为分档 ID 拼接。 */
export function inspectSession(workspace: string, id: string): SessionInspection | undefined {
  return projectInspection(workspace).inspect(id);
}

/** 保留原 CLI 列表结构和旧档提示，不暴露额外字段或采信索引中的旧标题。 */
export function inspectSessions(workspace: string): readonly SessionIndexEntry[] {
  return projectInspection(workspace).list().map((entry) => {
    const legacy = entry.id === LEGACY_SESSION_FILE;
    if (entry.corrupt) return legacy ? { ...entry, title: "旧会话" } : entry;
    const meta = stripCorruption(entry);
    return legacy ? { ...meta, title: meta.title + "（旧会话，正常启动时迁移）" } : meta;
  });
}

class InvalidSession extends Error {
  constructor(readonly reason: string) {
    super("会话文件损坏。" + reason);
  }
}

/** 新存储路径在获权后调用。用同一次安全读取的原文构造恢复数据和后续比较基准。 */
export function readSessionBaseline(dir: string, id: string, owner: string, alias?: string) {
  assertSessionId(id);
  assertStorageDirectory(dir);
  const raw = readSessionFile(path.join(dir, id + SESSION_FILE_SUFFIX), true);
  if (raw === undefined) throw new Error("会话不存在。请重新查看会话列表。");
  if (raw === null) throw new Error("无法读取会话文件。请检查原件编码及读取权限。");
  const decoded = decodeSession(raw, id, "load", owner, alias);
  if (typeof decoded === "string") throw new InvalidSession(decoded);
  return { baseline: raw, ...decoded };
}

const lost = "无法核实会话锁的持有者，写入权已失效。请核实原进程及存储位置。";

// 只登记真实目录下的锁路径，不共享会话数据。磁盘标记被移走也不能在进程内重复授权。
const active = new Set<string>();

/** 原描述符保留到释放，防止路径被替换后读到另一个文件，或文件编号被复用。 */
function tryLock(directory: string, id: string) {
  const real = realpathSync.native(directory);
  if (path.relative(directory, real)) throw new Error("存储目录已被重定向。请检查链接目标。");
  const file = path.join(real, id + ".lock");
  if (active.has(file)) return undefined;
  const marker = randomUUID() + " " + process.pid + "\n";
  let fd: number;
  try {
    fd = openSync(file, "wx+", 0o600);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") return undefined;
    throw new Error("无法创建会话锁。请检查存储路径、剩余空间和写入权限。", { cause: error });
  }

  let complete = false;
  let released = false;
  function assertOwned() {
    if (released) throw new Error(lost);
    assertStorageDirectory(directory);
    const opened = fstatSync(fd, { bigint: true });
    const buffer = Buffer.alloc(marker.length + 1);
    const size = readSync(fd, buffer, 0, buffer.length, 0);
    const current = buffer.toString("utf8", 0, size);
    const actual = lstatSync(file, { bigint: true, throwIfNoEntry: false });
    // 时间只用于发现读取期间的原位改写，不作为回收锁的依据。
    if (!actual?.isFile() || actual.nlink !== 1n || actual.dev !== opened.dev || actual.ino !== opened.ino
        || actual.mtimeNs !== opened.mtimeNs || actual.ctimeNs !== opened.ctimeNs
        || actual.size !== BigInt(size) || path.relative(file, realpathSync.native(file))) {
      throw new Error(lost);
    }
    // 只有本次创建后写入中断，才允许清理同一文件里尚未写完的标记。
    if (complete ? current !== marker : !marker.startsWith(current)) throw new Error(lost);
  }

  function release() {
    if (released) return;
    try {
      assertOwned();
      try {
        unlinkSync(file);
      } catch (error) {
        throw new Error("无法清理会话锁。请检查目录权限，确认无人写入后再处理残留锁。", { cause: error });
      }
    } finally {
      released = true;
      active.delete(file);
      closeSync(fd);
    }
  }

  active.add(file);
  try {
    writeFileSync(fd, marker);
    complete = true;
    assertOwned();
    return { assertOwned, release };
  } catch (error) {
    try {
      release();
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], "会话锁初始化及清理失败。请核实原进程和残留锁。");
    }
    throw new Error("会话锁写入失败。请检查存储路径和写入权限。", { cause: error });
  }
}

function sessionExists(dir: string, id: string): boolean {
  const name = id + ".json";
  const backup = name + SESSION_BACKUP_SUFFIX;
  // Windows 可能把坏联接当作不存在。即使正文损坏或只剩备份，也不能复用该 ID。
  if (process.platform === "win32") {
    return readdirSync(dir).some((file) => file.toLowerCase() === name || file.toLowerCase() === backup);
  }
  return [name, backup].some((file) => lstatSync(path.join(dir, file), { throwIfNoEntry: false }));
}

interface Location {
  readonly dir: string;
  readonly owner: string;
  readonly alias?: string;
  readonly checkDirectory: () => void;
}

type Guard = () => void;

function projectLocation(workspace: string): Location {
  const alias = path.resolve(workspace);
  const owner = realpathSync.native(alias);
  const dir = resolveSessionsDir(owner);
  function checkDirectory() {
    if (path.relative(owner, realpathSync.native(alias))) throw new Error("项目已被重定向。请重新打开工作区。");
    assertStorageDirectory(path.dirname(dir));
    assertStorageDirectory(dir);
  }
  checkDirectory();
  return { dir, owner, alias, checkDirectory };
}

/** 只在迁移和维护缓存期间持有。先取会话锁，回调不得再申请会话锁。 */
function withDirectoryLock<T>(location: Location, work: (guard: Guard) => T): T {
  const { dir, checkDirectory } = location;
  const deadline = performance.now() + 2000;
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    checkDirectory();
    const lock = tryLock(dir, ".directory");
    if (lock) {
      try {
        return work(() => { checkDirectory(); lock.assertOwned(); });
      } finally {
        lock.release();
      }
    }
    // 同步入口只能等待其他进程。进程内重入立即返回，不能阻塞自己或按时间抢锁。
    if (active.has(path.join(dir, ".directory.lock")) || performance.now() >= deadline) {
      throw new Error("会话目录正被占用。请稍后重试，若有残留锁请先核实原进程。");
    }
    Atomics.wait(wait, 0, 0, 10);
  }
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}

/** 先写完并核实同目录的独立文件。备份用排他发布，永不替换先到的首份备份。 */
class UncertainReplacement extends Error {}

function replaceFile(file: string, text: string, beforeReplace: Guard, exclusive = false): void {
  const dir = path.dirname(file);
  assertStorageDirectory(dir);
  let replacing = false;
  const tmp = file + "." + randomUUID() + ".tmp";
  const fd = openSync(tmp, "wx", 0o600);
  let identity: { dev: bigint; ino: bigint } | undefined;
  function checkTemp() {
    assertStorageDirectory(dir);
    const current = lstatSync(tmp, { bigint: true });
    if (!identity || !current.isFile() || current.nlink !== 1n || current.dev !== identity.dev || current.ino !== identity.ino
        || path.relative(tmp, realpathSync.native(tmp))) throw new Error("临时文件已被替换，请检查存储目录。");
  }
  try {
    try {
      identity = fstatSync(fd, { bigint: true });
      writeFileSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    checkTemp();
    if (readSessionFile(tmp, true) !== text) throw new Error("临时文件校验失败，请检查磁盘。");
    beforeReplace();
    checkTemp();
    if (exclusive) {
      linkSync(tmp, file);
      unlinkSync(tmp);
    } else {
      replacing = true;
      renameSync(tmp, file);
    }
  } catch (error) {
    try {
      checkTemp();
      unlinkSync(tmp);
    } catch (cleanup) {
      if (replacing && isEnoent(cleanup)) {
        throw new UncertainReplacement("临时文件已消失，需核对替换结果。", { cause: error });
      }
      if (!isEnoent(cleanup)) throw new AggregateError([error, cleanup], "替换失败且临时文件未清理，请核实存储位置。");
    }
    throw error;
  }
}

function backup(file: string, original: string, guard: Guard): Guard {
  const target = file + SESSION_BACKUP_SUFFIX;
  try {
    guard();
    // 已有备份可以早于本次原文。用它自己的内容核实，不强求与本次原文相同。
    const previous = readSessionFile(target);
    if (previous === null) throw new Error("无法读取首份备份。");
    if (previous === undefined) replaceFile(target, original, guard, true);
    return () => {
      guard();
      if (readSessionFile(target) !== (previous ?? original)) {
        throw new Error("首份备份已变化，请检查原件和备份。");
      }
    };
  } catch (error) {
    throw new Error("备份旧会话失败，请检查备份位置及写入权限。", { cause: error });
  }
}

function scan(location: Location): readonly SessionIndexEntry[] {
  const { dir, owner, alias, checkDirectory } = location;
  checkDirectory();
  const entries: SessionIndexEntry[] = [];
  for (const id of readSessionIds(dir, true)) {
    checkDirectory();
    const raw = readSessionFile(path.join(dir, id + SESSION_FILE_SUFFIX), true);
    if (raw === undefined) continue;
    const decoded = raw === null ? "无法读取" : decodeSession(raw, id, "inspect", owner, alias);
    if (typeof decoded === "string") {
      entries.push({ id, title: "无法读取", createdAt: "", updatedAt: "", messageCount: 0, corrupt: "会话文件损坏或无法读取。" });
    } else {
      entries.push(toEntry(decoded.data));
    }
  }
  return sortEntries(entries);
}

/** 每个合法文件名只产生一行。锁内重扫，不把调用方提交时的旧标题回填到缓存。 */
function updateIndex(location: Location, assertOwned?: Guard): ListSessionsResult {
  return withDirectoryLock(location, guard => {
    assertOwned?.();
    const sessions = scan(location);
    const valid = sessions.filter(item => !item.corrupt);
    const file = path.join(location.dir, SESSION_INDEX_FILE);
    guard();
    const cached = readIndex(file);
    if (cached && JSON.stringify(cached.sessions) === JSON.stringify(valid)) return { sessions, rebuilt: false };
    const index: SessionIndexFile = {
      version: SESSION_INDEX_VERSION, updatedAt: new Date().toISOString(), sessions: valid,
    };
    replaceFile(file, json(index), () => {
      guard();
      assertOwned?.();
      readSessionFile(file);
    });
    return { sessions, rebuilt: true };
  });
}

type Saved = { readonly kind: "saved" } | { readonly kind: "index_pending"; readonly reason: string };
type Submission = Pick<SaveSessionOptions, "usage" | "summary" | "summarizedTurns" | "displayTurns" | "now"> & {
  readonly model: string;
  readonly messages: readonly Message[];
};

function encode(owner: string, data: SessionData): string {
  const file: SessionFile = {
    version: SESSION_VERSION, workspace: owner, ...data,
    ...(data.summary !== undefined ? { summarizedTurns: data.summarizedTurns ?? 0 } : {}),
  };
  return json(file);
}

class Conflict extends Error {}

function assertBaseline(file: string, expected: string | undefined, guard: Guard): void {
  try {
    guard();
    if (readSessionFile(file, true) !== expected) throw new Error("正文已变化。");
  } catch (error) {
    throw new Conflict("会话冲突，正文或写入权已变化。请保留未保存内容并核对磁盘版本。", { cause: error });
  }
}

function prepareSubmission(id: string, input: Submission, previous?: SessionData, initialCreatedAt?: string): SessionData {
  const { model, messages, now = new Date() } = input;
  if (typeof model !== "string" || !Array.isArray(messages)) throw new Error("会话模型或消息无效。");
  const updatedAt = now.toISOString();
  const parsed = parseSessionPayload({
    model, messages, createdAt: previous?.createdAt ?? initialCreatedAt ?? updatedAt, updatedAt,
    summary: input.summary === undefined ? previous?.summary : input.summary,
    summarizedTurns: input.summarizedTurns === undefined ? previous?.summarizedTurns : input.summarizedTurns,
    usage: input.usage === undefined ? previous?.usage : input.usage,
    displayTurns: input.displayTurns === undefined ? previous?.displayTurns : input.displayTurns,
  }, "load");
  if (typeof parsed === "string") throw new Error(parsed);
  if (!parsed.messages.length) throw new Error("没有可保存的消息。");
  const title = deriveTitle(parsed.messages);
  return sessionData(id, { ...parsed, title: title === TITLE_FALLBACK ? previous?.title : title });
}

function beginWrite(location: Location, id: string, assertOwned: Guard, mode: "new" | "resume" | "save", createdAt?: string) {
  const { dir, owner, alias } = location;
  const file = path.join(dir, id + SESSION_FILE_SUFFIX);
  const snapshot = mode === "new" ? undefined : readSessionBaseline(dir, id, owner, alias);
  let baseline = snapshot?.baseline;
  let data = snapshot?.data;
  let upgrade = snapshot?.version === PREVIOUS_SESSION_VERSION;
  let indexWarning: string | undefined;
  assertOwned();

  function refreshIndex(): Saved {
    try {
      updateIndex(location, assertOwned);
      indexWarning = undefined;
      return { kind: "saved" };
    } catch (error) {
      indexWarning = "正文已存，索引待修。请检查目录后单独修复索引。" + describeError(error);
      return { kind: "index_pending", reason: indexWarning };
    }
  }

  function repairIndex(): Saved {
    assertOwned();
    if (baseline === undefined) throw new Error("尚未提交正文，不能修复索引。");
    return refreshIndex();
  }

  function persist(next: SessionData, retry = false) {
    const text = encode(owner, next);
    const verify = () => assertBaseline(file, baseline, assertOwned);
    verify();
    if (upgrade && snapshot) {
      withDirectoryLock(location, guard => {
        const verifyBackup = backup(file, snapshot.baseline, () => { guard(); verify(); });
        replaceFile(file, text, verifyBackup);
      });
      upgrade = false;
    } else {
      // 只在原持有者和原始正文都可再次确认时重写。索引故障不进入这个循环。
      for (let attempt = 0; ; attempt++) {
        try {
          replaceFile(file, text, verify);
          break;
        } catch (error) {
          if (error instanceof Conflict) throw error;
          let observed: string | undefined | null;
          try {
            location.checkDirectory();
            observed = readSessionFile(file, true);
          } catch (cause) {
            throw new Conflict("会话冲突，无法确认正文替换结果。请核对磁盘版本。", { cause });
          }
          // rename 可能已经成功，不能再按旧基准重写一次。
          if (observed === text && (text !== baseline || error instanceof UncertainReplacement)) break;
          if (error instanceof UncertainReplacement || observed !== baseline) {
            throw new Conflict("会话冲突，无法确认正文替换结果。请取回未保存内容，核对磁盘版本。", { cause: error });
          }
          verify();
          const code = isRecord(error) ? error["code"] : undefined;
          if (!retry || attempt !== 0 || (code !== "EBUSY" && code !== "EAGAIN" && code !== "ETXTBSY")) {
            throw error;
          }
        }
      }
    }
    baseline = text;
    data = next;
    return refreshIndex();
  }

  if (upgrade && data) {
    data = { ...data, usage: data.usage ?? EMPTY_SESSION_USAGE };
    // 直接保存先校验待写内容，再将升级和保存合为一次替换。
    if (mode === "resume") persist(data);
  }

  function commit(input: Submission, retry = false): Saved | {
    kind: "failed" | "conflict"; reason: string; unsaved: Submission;
  } {
    try {
      return persist(prepareSubmission(id, input, data, createdAt), retry);
    } catch (error) {
      return {
        kind: error instanceof Conflict ? "conflict" : "failed",
        reason: error instanceof Conflict ? error.message :
          isRecord(error) && error["code"] === "ENOSPC" ? "正文未保存，磁盘空间不足。请释放空间后重试保存。" :
          isRecord(error) && (error["code"] === "EACCES" || error["code"] === "EPERM")
            ? "正文未保存，写入权限不足。请检查权限后重试保存。"
            : "正文未保存，请核对原件、可用空间及写入权限后重试保存。" + describeError(error),
        unsaved: input,
      };
    }
  }

  return {
    assertUnchanged: () => assertBaseline(file, baseline, assertOwned),
    get baseline() { return baseline; },
    get data() { return data; },
    get indexWarning() { return indexWarning; },
    commit, repairIndex,
  };
}

/** 共用同步存储实现。调用者决定持有期，旧 CLI 一次操作结束即释放。 */
export function trySessionWriter(
  location: Location, id: string, mode: "new" | "resume" | "save", createdAt?: string,
) {
  assertSessionId(id);
  const { dir, checkDirectory } = location;
  checkDirectory();
  const lock = tryLock(dir, id);
  if (!lock) return undefined;
  const assertOwned = () => { checkDirectory(); lock.assertOwned(); };
  try {
    assertOwned();
    const exists = mode !== "resume" && sessionExists(dir, id);
    if (mode === "new" && exists) {
      lock.release();
      return undefined;
    }
    const current = beginWrite(location, id, assertOwned, mode === "save" && !exists ? "new" : mode, createdAt);
    assertOwned();
    return Object.freeze({
      kind: "acquired" as const, id, assertOwned, release: lock.release,
      get baseline() { return current.baseline; },
      get data() { return current.data; },
      get indexWarning() { return current.indexWarning; },
      assertUnchanged: current.assertUnchanged, commit: current.commit, repairIndex: current.repairIndex,
    });
  } catch (error) {
    try {
      lock.release();
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], "获取写入权失败且会话锁未能清理。请核实持有者与存储位置。");
    }
    throw error;
  }
}

function parseLegacySession(raw: string, mode: ReadMode, location: Pick<Location, "owner" | "alias">): ParsedSession | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "旧会话文件不是合法 JSON。";
  }
  if (!isRecord(parsed)) return "旧会话文件顶层不是对象。";
  const version = parsed["version"];
  if (typeof version !== "number") return "旧会话文件的版本字段无效。";
  if (version !== LEGACY_SESSION_VERSION && version !== SESSION_VERSION) {
    return `不支持的旧会话版本：${String(version)}。`;
  }
  if (parsed.workspace !== undefined && parsed.workspace !== location.owner
      && parsed.workspace !== location.alias) {
    if (mode === "inspect") return "旧会话归属与项目不符。";
    throw new Error("旧会话归属与项目不符。请核实项目位置。");
  }
  return parseSessionPayload(parsed, mode);
}

/** 只保存原文字节摘要和首次选定的 ID、补齐的时间。不靠标题或相似消息猜测是否迁入。 */
function readMigration(raw: string | undefined, source: string) {
  if (raw === undefined) return;
  const value: unknown = JSON.parse(raw);
  if (!isRecord(value) || value.source !== source || typeof value.id !== "string"
      || !SESSION_ID_PATTERN.test(value.id) || !isIsoDate(value.createdAt) || !isIsoDate(value.updatedAt)) {
    throw new Error("迁移记录与旧会话不符。请核实原件和已迁入的正文。");
  }
  return { id: value.id, createdAt: value.createdAt, updatedAt: value.updatedAt };
}

function migrateLegacy(location: Location): string | undefined {
  const { dir, owner, checkDirectory } = location;
  const legacy = resolveLegacySessionPath(owner);
  const journal = legacy + ".migrating";
  const original = readSessionFile(legacy, true);
  if (original === undefined) return;
  if (original === null) throw new Error("旧会话不可读，请核对原件及编码。");
  const payload = parseLegacySession(original, "load", location);
  if (typeof payload === "string") {
    withDirectoryLock(location, guard => backup(legacy, original, () => assertBaseline(legacy, original, guard)));
    throw new Error(payload);
  }
  const source = createHash("sha256").update(original).digest("hex");
  const previous = readSessionFile(journal, true);
  if (previous === null) throw new Error("迁移记录不可读，请核实存储位置。");
  const retry = readMigration(previous, source);
  const createdAt = retry?.createdAt ?? payload.createdAt;
  const updatedAt = retry?.updatedAt ?? payload.updatedAt ?? new Date().toISOString();
  for (let n = 0; n < 16; n++) {
    const id = retry?.id ?? (n === 0 ? payload.id : undefined) ?? createSessionId(new Date(createdAt));
    assertSessionId(id);
    checkDirectory();
    const lock = tryLock(dir, id);
    if (!lock) {
      if (retry) throw new Error("迁移目标已被占用，请核实原进程后重试。");
      continue;
    }
    try {
      if (!retry && sessionExists(dir, id)) continue;
      const target = path.join(dir, id + SESSION_FILE_SUFFIX);
      const data = sessionData(id, { ...payload, createdAt, updatedAt, usage: payload.usage ?? EMPTY_SESSION_USAGE });
      const text = encode(owner, data);
      withDirectoryLock(location, guard => {
        const verify = () => {
          guard();
          assertBaseline(legacy, original, lock.assertOwned);
        };
        verify();
        assertBaseline(journal, previous, guard);
        const verifyBackup = backup(legacy, original, verify);
        const record = previous ?? json({ source, id, createdAt, updatedAt });
        if (!retry) replaceFile(journal, record, verify, true);
        if (readSessionFile(target, true) === undefined) {
          replaceFile(target, text, () => assertBaseline(target, undefined, verifyBackup));
        }
        // 正文已替换、旧文件尚未归档时重启，必须逐字节确认上一次提交。
        assertBaseline(target, text, verify);
        assertBaseline(journal, record, verifyBackup);
        unlinkSync(legacy);
        unlinkSync(journal);
      });
      return id;
    } finally {
      lock.release();
    }
  }
  throw new Error("无法生成不冲突的会话 ID。请核实存储目录。");
}

/** 旧 CLI 的可写列表。只读查看使用 inspectSessions，不经过这里。 */
export function listSessions(workspace: string): ListSessionsResult {
  const location = projectLocation(workspace);
  mkdirSync(location.dir, { recursive: true, mode: 0o700 });
  let migrationError: string | undefined;
  let migratedId: string | undefined;
  try {
    migratedId = migrateLegacy(location);
  } catch (error) {
    migrationError = "旧会话迁移失败。" + describeError(error);
  }
  const extra = migrationError ? { migrationError } : migratedId ? { migratedId } : {};
  try {
    return { ...updateIndex(location), ...extra };
  } catch (error) {
    return { sessions: scan(location), rebuilt: false, ...extra, indexWarning: "索引待修。" + describeError(error) };
  }
}

export function loadLatestSession(workspace: string, options: LoadLatestOptions = {}): SessionLoadResult {
  if (options.forceNew) return { kind: "empty" };
  try {
    const { sessions, migrationError, indexWarning } = listSessions(workspace);
    if (migrationError) return { kind: "corrupt", reason: migrationError };
    const latest = sessions[0];
    if (!latest) return { kind: "empty" };
    const result = loadSessionById(workspace, latest.id);
    return result.kind === "loaded" && indexWarning ? { ...result, indexWarning } : result;
  } catch (error) {
    return { kind: "corrupt", reason: describeError(error) };
  }
}

export function loadSessionById(workspace: string, id: string): SessionLoadResult {
  const missing = { kind: "not_found" as const, id };
  if (typeof id !== "string" || !SESSION_ID_PATTERN.test(id)) return missing;
  try {
    const location = projectLocation(workspace);
    if (!existsSync(location.dir) || !sessionExists(location.dir, id)) return missing;
    const writer = trySessionWriter(location, id, "resume");
    if (!writer) return { kind: "corrupt", id, reason: "会话已被占用，请只读查看或另开。" };
    try {
      const data = writer.data;
      if (!data) return missing;
      return { kind: "loaded", ...data, usage: data.usage ?? EMPTY_SESSION_USAGE,
        ...(writer.indexWarning ? { indexWarning: writer.indexWarning } : {}) };
    } finally {
      writer.release();
    }
  } catch (error) {
    return { kind: "corrupt", id, reason: error instanceof InvalidSession ? error.reason : describeError(error) };
  }
}

/** 兼容旧调用签名。仅持有本次保存的写入权，不能替代续写者从恢复起持有的基准。 */
export function saveSession(
  workspace: string, model: string, messages: readonly Message[], options: SaveSessionOptions = {},
): SessionSaveResult {
  if (!messages.some(message => message.role !== "system")) return { ok: false, reason: "没有可保存的消息。" };
  if (options.id !== undefined && (typeof options.id !== "string" || !SESSION_ID_PATTERN.test(options.id))) {
    return { ok: false, reason: "非法会话 id。" };
  }
  try {
    const location = projectLocation(workspace);
    mkdirSync(location.dir, { recursive: true, mode: 0o700 });
    for (let n = 0; n < 16; n++) {
      const id = options.id ?? createSessionId(options.now);
      const writer = trySessionWriter(location, id, options.id ? "save" : "new", options.createdAt);
      if (!writer) {
        if (options.id) return { ok: false, reason: "会话已被占用，请核实写入者。" };
        continue;
      }
      try {
        const result = writer.commit({ ...options, model, messages });
        if (result.kind !== "saved" && result.kind !== "index_pending") return { ok: false, reason: result.reason };
        const { createdAt, title } = writer.data!;
        return { ok: true, id, createdAt, title,
          ...(result.kind === "index_pending" ? { indexWarning: result.reason } : {}) };
      } finally {
        writer.release();
      }
    }
    return { ok: false, reason: "无法分配会话 ID，请检查存储目录。" };
  } catch (error) {
    return { ok: false, reason: describeError(error) };
  }
}

function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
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
