// V2-2-1：多会话存储（方案 §3.1、§5.4，决策 D4 / D5）。
//
// 布局：
//   <workspace>/.mewcode/sessions/<id>.json    会话正文（唯一事实来源）
//   <workspace>/.mewcode/sessions/index.json   列表缓存（损坏/缺失时扫描目录重建）
// id 形如 `20261126-143005-a1b2`（本地时间 + 4 位十六进制随机）。
//
// 旧版单文件 `<workspace>/.mewcode/session.json`（v1 或 v2）首次访问时迁移到
// `sessions/<id>.json`，原文件改名为 `session.json.bak`（已有 .bak 时保留最早一份）。
// v2 多会话文件在读取时升级为 v3（增加 usage 汇总），升级前保留 `<id>.json.bak`。
//
// 所有写入都走"临时文件 + rename"，避免进程中途退出留下半个 JSON。
// 索引只是缓存：索引缺失/损坏/与目录不一致时扫描 sessions/ 重建，会话不会因索引丢失。
//
// 边界（方案 §3.1）：本模块只做文件读写与数据校验，不碰 UI、不碰 LLM。

import { randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import type { UsageSummary } from "../agent/loop.js";
import type { Message, ToolCall } from "../types.js";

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

/** 落盘的会话文件结构（v3；summary / usage 相关字段可缺省）。 */
export interface SessionFile {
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
  /** 会话级用量汇总（V3-2-3）；旧会话迁移时补零，从未统计过的会话可缺省。 */
  readonly usage?: SessionUsage;
  readonly messages: readonly Message[];
}

/** 旧会话迁移时使用的空用量汇总（V3-2-3）。 */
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
  /**
   * 运行时探测到的损坏原因（V2-2-4）。
   *
   * 只用于列表/选择器展示，**不写入 index.json**：文件修好后下次读取自动消失。
   */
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
  readonly sessions: readonly SessionIndexEntry[];
  readonly rebuilt: boolean;
}

/** 加载结果：缺失 / 已加载 / 指定 id 不存在 / 损坏。 */
export type SessionLoadResult =
  | { readonly kind: "empty" }
  | {
      readonly kind: "loaded";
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
  /** 目标会话 id；不传则创建新会话并返回生成的 id。 */
  readonly id?: string | undefined;
  /** 已有会话的创建时间；不传则复用文件里的值，再缺省用当前时间。 */
  readonly createdAt?: string | undefined;
  /** 测试注入的当前时间。 */
  readonly now?: Date;
  /** 滚动摘要正文；空串视为"没有摘要"。 */
  readonly summary?: string | undefined;
  /** 摘要覆盖的旧轮数；仅当 summary 非空时写入。 */
  readonly summarizedTurns?: number | undefined;
  /** 会话级用量汇总（V3-2-3）；不传则不写 usage 字段。 */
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

/**
 * 生成会话 id：本地时间 + 4 位十六进制随机。
 *
 * `randomHex` 仅供测试注入；默认用 crypto 随机，同秒创建的两个会话也不会撞 id。
 */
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
    messages,
    createdAt: isIsoDate(createdAtRaw) ? createdAtRaw : new Date().toISOString(),
    updatedAt: isIsoDate(updatedAtRaw) ? updatedAtRaw : undefined,
    model: typeof modelRaw === "string" ? modelRaw : "",
    summary: summaryFields.summary,
    summarizedTurns: summaryFields.summarizedTurns,
    usage,
  };
}

/** 会话正文的内存表示（写文件/写索引都从这里出发）。 */
interface SessionData {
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

/** 读取并校验索引；缺失/损坏返回 null（调用方会重建）。 */
function readIndex(workspace: string): SessionIndexFile | null {
  const indexPath = resolveIndexPath(workspace);
  let raw: string;
  try {
    raw = readFileSync(indexPath, "utf8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed["version"] !== SESSION_INDEX_VERSION) {
    return null;
  }
  const rawSessions = parsed["sessions"];
  if (!Array.isArray(rawSessions)) {
    return null;
  }
  const sessions: SessionIndexEntry[] = [];
  for (const item of rawSessions) {
    const entry = parseIndexEntry(item);
    if (entry === null) {
      return null;
    }
    sessions.push(entry);
  }
  return {
    version: SESSION_INDEX_VERSION,
    updatedAt: typeof parsed["updatedAt"] === "string" ? parsed["updatedAt"] : "",
    sessions,
  };
}

/** 原子写 JSON（临时文件 + rename）。返回 undefined 表示成功，否则是错误描述。 */
function writeJsonAtomic(filePath: string, value: unknown): string | undefined {
  const tempPath = `${filePath}.tmp`;
  try {
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    renameSync(tempPath, filePath);
    return undefined;
  } catch (error) {
    try {
      rmSync(tempPath, { force: true });
    } catch {
      // 清理失败不影响主流程：临时文件残留比抛异常更可接受。
    }
    return describeError(error);
  }
}

/** 把内存会话写成 `<sessions>/<id>.json`。 */
function writeSessionData(workspace: string, data: SessionData): string | undefined {
  const file: SessionFile = {
    version: SESSION_VERSION,
    id: data.id,
    title: data.title,
    workspace: path.resolve(workspace),
    model: data.model,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
    ...(data.summary !== undefined
      ? { summary: data.summary, summarizedTurns: data.summarizedTurns ?? 0 }
      : {}),
    ...(data.usage !== undefined ? { usage: data.usage } : {}),
    messages: data.messages,
  };
  return writeJsonAtomic(resolveSessionFilePath(workspace, data.id), file);
}

/** 读取单个会话正文；文件不存在/损坏返回 null（重建索引用）。 */
function tryReadSessionData(workspace: string, id: string): SessionData | null {
  const filePath = resolveSessionFilePath(workspace, id);
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !isReadableSessionVersion(parsed["version"])) {
    return null;
  }
  const payload = parseSessionPayload(parsed);
  if (typeof payload === "string") {
    return null;
  }
  if (payload.id !== undefined && payload.id !== id) {
    return null;
  }
  const updatedAt = payload.updatedAt ?? payload.createdAt;
  return {
    id,
    title: payload.title ?? deriveTitle(payload.messages),
    messages: payload.messages,
    createdAt: payload.createdAt,
    updatedAt,
    model: payload.model,
    summary: payload.summary,
    summarizedTurns: payload.summarizedTurns,
    usage: payload.usage,
  };
}

/** 读取已存在会话的元信息（用于保存时保留 createdAt / title）。 */
function readExistingMeta(
  workspace: string,
  id: string,
): { readonly createdAt: string | undefined; readonly title: string | undefined } | undefined {
  const data = tryReadSessionData(workspace, id);
  if (data === null) {
    return undefined;
  }
  return { createdAt: data.createdAt, title: data.title };
}

/** 列出 sessions/ 下的合法会话 id（不含 index.json）。 */
function readSessionIds(sessionsDir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(sessionsDir);
  } catch {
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

/**
 * 给索引条目补「损坏」标记（V2-2-4）。
 *
 * 索引只是缓存，文件可能被外部改坏；这里逐个探测，损坏的条目保留展示但标记原因，
 * 让 `--list` / 选择器能给出可读提示而不是加载时才炸。
 */
function markCorruptEntries(
  workspace: string,
  entries: readonly SessionIndexEntry[],
): readonly SessionIndexEntry[] {
  return entries.map((entry) => {
    if (tryReadSessionData(workspace, entry.id) !== null) {
      return stripCorruption(entry);
    }
    return { ...stripCorruption(entry), corrupt: "会话文件损坏或无法读取。" };
  });
}

function sortEntries(entries: readonly SessionIndexEntry[]): readonly SessionIndexEntry[] {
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

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  const sortedLeft = [...left].sort();
  const sortedRight = [...right].sort();
  return sortedLeft.every((id, index) => id === sortedRight[index]);
}

/** 扫描目录收集所有合法会话条目（跳过损坏文件）。 */
function collectEntries(workspace: string): readonly SessionIndexEntry[] {
  const sessionsDir = resolveSessionsDir(workspace);
  const entries: SessionIndexEntry[] = [];
  for (const id of readSessionIds(sessionsDir)) {
    const data = tryReadSessionData(workspace, id);
    if (data !== null) {
      entries.push(toEntry(data));
    }
  }
  return sortEntries(entries);
}

/** 写索引（失败只忽略：索引只是缓存，下次读取会重建）。 */
function writeIndex(workspace: string, entries: readonly SessionIndexEntry[]): void {
  const index: SessionIndexFile = {
    version: SESSION_INDEX_VERSION,
    updatedAt: new Date().toISOString(),
    sessions: entries,
  };
  writeJsonAtomic(resolveIndexPath(workspace), index);
}

/** 会话保存后更新索引：upsert 一条并按 updatedAt 倒序重写。 */
function upsertIndexEntry(workspace: string, data: SessionData): void {
  const cached = readIndex(workspace);
  const entries =
    cached !== null
      ? cached.sessions.filter((entry) => entry.id !== data.id)
      : collectEntries(workspace).filter((entry) => entry.id !== data.id);
  entries.push(toEntry(data));
  // corrupt 只是运行时标记，绝不能写进索引文件。
  writeIndex(workspace, sortEntries(entries.map(stripCorruption)));
}

/** 备份旧版单会话文件；保留最早的一份 .bak，不覆盖。 */
function backupLegacyFile(legacyPath: string): void {
  const backupPath = `${legacyPath}${SESSION_BACKUP_SUFFIX}`;
  try {
    if (!existsSync(backupPath)) {
      copyFileSync(legacyPath, backupPath);
    }
  } catch {
    // 备份失败不阻塞：源文件仍原样保留。
  }
}

/** 迁移成功后归档旧文件：改名 .bak；已有 .bak 时保留最早一份并删除源文件。 */
function archiveLegacyFile(legacyPath: string): void {
  const backupPath = `${legacyPath}${SESSION_BACKUP_SUFFIX}`;
  try {
    if (!existsSync(backupPath)) {
      renameSync(legacyPath, backupPath);
      return;
    }
    rmSync(legacyPath, { force: true });
  } catch {
    // 归档失败时源文件仍在；下次启动会再次尝试迁移（幂等）。
  }
}

/** 单独读取旧文件，查询与迁移共用校验，备份仅由迁移路径执行。 */
function readLegacySession(legacyPath: string): ParsedSession | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(legacyPath, "utf8"));
  } catch (error) {
    return error instanceof SyntaxError
      ? "旧会话文件不是合法 JSON。"
      : `无法读取旧会话文件：${describeError(error)}`;
  }
  if (!isRecord(parsed)) return "旧会话文件顶层不是对象。";
  const version = parsed["version"];
  if (version !== LEGACY_SESSION_VERSION && version !== SESSION_VERSION) {
    return `不支持的旧会话版本：${String(version)}。`;
  }
  return parseSessionPayload(parsed);
}

/** --list 直接读取正文，不重建索引，不分配尚不能用于恢复的会话 ID。 */
export function inspectSessions(workspace: string): readonly SessionIndexEntry[] {
  const cached = new Map(readIndex(workspace)?.sessions.map((entry) => [entry.id, entry]));
  const entries = readSessionIds(resolveSessionsDir(workspace)).map((id): SessionIndexEntry => {
    const data = tryReadSessionData(workspace, id);
    if (data) return toEntry(data);
    const meta = cached.get(id) ?? { id, title: "无法读取", createdAt: "", updatedAt: "", messageCount: 0 };
    return { ...meta, corrupt: "会话文件损坏或无法读取。" };
  });
  const legacyPath = resolveLegacySessionPath(workspace);
  if (existsSync(legacyPath)) {
    const legacy = readLegacySession(legacyPath);
    const id = "session.json";
    entries.push(typeof legacy === "string"
      ? { id, title: "旧会话", corrupt: legacy, createdAt: "", updatedAt: "", messageCount: 0 }
      : {
          id, title: `${legacy.title ?? deriveTitle(legacy.messages)}（旧会话，正常启动时迁移）`,
          createdAt: legacy.createdAt, updatedAt: legacy.updatedAt ?? legacy.createdAt,
          messageCount: legacy.messages.length,
        });
  }
  return sortEntries(entries);
}

function ensureLegacyMigrated(workspace: string): {
  readonly migratedId?: string;
  readonly corrupt?: string;
} {
  const legacyPath = resolveLegacySessionPath(workspace);
  if (!existsSync(legacyPath)) return {};
  const payload = readLegacySession(legacyPath);
  if (typeof payload === "string") {
    backupLegacyFile(legacyPath);
    return { corrupt: payload };
  }

  const now = new Date();
  const createdAt = isIsoDate(payload.createdAt) ? payload.createdAt : now.toISOString();
  const baseDate = new Date(createdAt);
  const data: SessionData = {
    id: "",
    title: payload.title ?? deriveTitle(payload.messages),
    messages: payload.messages,
    createdAt,
    updatedAt: payload.updatedAt ?? now.toISOString(),
    model: payload.model,
    summary: payload.summary,
    summarizedTurns: payload.summarizedTurns,
    usage: payload.usage ?? EMPTY_SESSION_USAGE,
  };

  // 尽量保留旧 id；与已有文件冲突时重新生成。
  const candidates: string[] = [];
  if (payload.id !== undefined) {
    candidates.push(payload.id);
  }
  for (let attempt = 0; attempt < 5; attempt += 1) {
    candidates.push(createSessionId(baseDate));
  }
  let writtenId: string | undefined;
  for (const candidate of candidates) {
    if (existsSync(resolveSessionFilePath(workspace, candidate))) {
      continue;
    }
    const writeError = writeSessionData(workspace, { ...data, id: candidate });
    if (writeError !== undefined) {
      return { corrupt: `旧会话迁移失败：${writeError}` };
    }
    writtenId = candidate;
    break;
  }
  if (writtenId === undefined) {
    return { corrupt: "旧会话迁移失败：无法生成不冲突的会话 id。" };
  }

  archiveLegacyFile(legacyPath);
  return { migratedId: writtenId };
}

/**
 * 列出会话（按 updatedAt 倒序）。
 *
 * 事实来源是 `sessions/*.json`；索引缺失/损坏/与目录不一致时自动重建。
 */
export function listSessions(workspace: string): ListSessionsResult {
  ensureLegacyMigrated(workspace);
  const sessionsDir = resolveSessionsDir(workspace);
  const dirIds = readSessionIds(sessionsDir);
  const cached = readIndex(workspace);
  if (cached !== null && sameIds(cached.sessions.map((entry) => entry.id), dirIds)) {
    // 索引一致时仍逐条探测文件：损坏条目要能标记出来供列表/选择器降级。
    return { sessions: sortEntries(markCorruptEntries(workspace, cached.sessions)), rebuilt: false };
  }
  const entries = collectEntries(workspace);
  writeIndex(workspace, entries);
  return { sessions: entries, rebuilt: true };
}

/**
 * 加载最近一次更新的会话。
 *
 * - `--new` → 不读文件（也不迁移），直接 `empty`；
 * - 无会话 → `empty`；
 * - 旧文件迁移失败但已有其它会话 → 仍加载最新会话，不让旧文件损坏阻塞启动。
 */
export function loadLatestSession(
  workspace: string,
  options: LoadLatestOptions = {},
): SessionLoadResult {
  if (options.forceNew === true) {
    return { kind: "empty" };
  }

  const migration = ensureLegacyMigrated(workspace);
  const { sessions } = listSessions(workspace);
  const latest = sessions[0];
  if (latest !== undefined) {
    return loadSessionById(workspace, latest.id);
  }
  if (migration.corrupt !== undefined) {
    return { kind: "corrupt", reason: migration.corrupt };
  }
  return { kind: "empty" };
}

/**
 * 把 v2 会话文件原地升到 v3（V3-2-3）。
 *
 * 升级前保留一份原文件 `<id>.json.bak`（已存在则不覆盖，保住最早一次的升级前内容），
 * 再写回 v3；usage 缺失时补全为空汇总。写盘失败只返回原因、不抛异常：
 * 会话仍可按 v2 内容读取，不让一次升级失败阻塞加载。
 */
function migrateSessionFileToV3(
  workspace: string,
  id: string,
  filePath: string,
  payload: ParsedSession,
): string | undefined {
  const backupPath = resolveSessionBackupPath(workspace, id);
  try {
    if (!existsSync(backupPath)) {
      copyFileSync(filePath, backupPath);
    }
  } catch (error) {
    return `备份旧会话失败：${describeError(error)}`;
  }
  const data: SessionData = {
    id,
    title: payload.title ?? deriveTitle(payload.messages),
    messages: payload.messages,
    createdAt: payload.createdAt,
    updatedAt: payload.updatedAt ?? payload.createdAt,
    model: payload.model,
    summary: payload.summary,
    summarizedTurns: payload.summarizedTurns,
    usage: payload.usage ?? EMPTY_SESSION_USAGE,
  };
  return writeSessionData(workspace, data);
}

/** 按 id 读取会话；id 不合法或文件不存在都返回 `not_found`。 */
export function loadSessionById(workspace: string, id: string): SessionLoadResult {
  if (!SESSION_ID_PATTERN.test(id)) {
    return { kind: "not_found", id };
  }
  const filePath = resolveSessionFilePath(workspace, id);
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (error) {
    if (isEnoent(error)) {
      return { kind: "not_found", id };
    }
    return { kind: "corrupt", id, reason: `无法读取会话文件：${describeError(error)}` };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return { kind: "corrupt", id, reason: `会话文件不是合法 JSON：${describeError(error)}` };
  }
  if (!isRecord(parsed)) {
    return { kind: "corrupt", id, reason: "会话文件顶层不是对象。" };
  }
  const version = parsed["version"];
  if (version !== SESSION_VERSION && version !== PREVIOUS_SESSION_VERSION) {
    return {
      kind: "corrupt",
      id,
      reason: `不支持的会话版本：${String(version)}（期望 ${SESSION_VERSION}）。`,
    };
  }
  const payload = parseSessionPayload(parsed);
  if (typeof payload === "string") {
    return { kind: "corrupt", id, reason: payload };
  }
  if (payload.id !== undefined && payload.id !== id) {
    return { kind: "corrupt", id, reason: `会话文件 id（${payload.id}）与文件名不一致。` };
  }

  // v2 → v3：读入时顺手升级并留 .bak；升级失败不影响本次读取。
  if (version !== SESSION_VERSION) {
    migrateSessionFileToV3(workspace, id, filePath, payload);
  }

  return {
    kind: "loaded",
    id,
    title: payload.title ?? deriveTitle(payload.messages),
    messages: payload.messages,
    createdAt: payload.createdAt,
    updatedAt: payload.updatedAt ?? payload.createdAt,
    model: payload.model,
    summary: payload.summary,
    summarizedTurns: payload.summarizedTurns,
    usage: payload.usage ?? EMPTY_SESSION_USAGE,
  };
}

/**
 * 保存会话（每轮结束后调用；失败只返回原因，由调用方决定是否警告）。
 *
 * - 不传 `id` → 创建新会话并返回生成的 id/createdAt；
 * - 传 `id` → 更新同一文件（同时保留已有 createdAt/title）；
 * - 空历史不落盘；写文件成功后才更新索引（索引失败不影响保存结果）。
 */
export function saveSession(
  workspace: string,
  model: string,
  messages: readonly Message[],
  options: SaveSessionOptions = {},
): SessionSaveResult {
  const persisted = messages.filter((message) => message.role !== "system");
  if (persisted.length === 0) {
    return { ok: false, reason: "没有可保存的消息。" };
  }

  const now = options.now ?? new Date();
  const id = options.id ?? createSessionId(now);
  if (!SESSION_ID_PATTERN.test(id)) {
    return { ok: false, reason: `非法会话 id：${id}` };
  }

  const existing = options.id !== undefined ? readExistingMeta(workspace, id) : undefined;
  const createdAtRaw = options.createdAt ?? existing?.createdAt;
  const createdAt = isIsoDate(createdAtRaw) ? createdAtRaw : now.toISOString();
  const derivedTitle = deriveTitle(persisted);
  const title =
    derivedTitle !== TITLE_FALLBACK
      ? derivedTitle
      : (existing?.title ?? TITLE_FALLBACK);
  const rawSummary = options.summary?.trim();
  const summary = rawSummary !== undefined && rawSummary !== "" ? rawSummary : undefined;

  const data: SessionData = {
    id,
    title,
    messages: persisted,
    createdAt,
    updatedAt: now.toISOString(),
    model,
    summary,
    summarizedTurns: summary !== undefined ? (options.summarizedTurns ?? 0) : undefined,
    usage: options.usage,
  };

  const writeError = writeSessionData(workspace, data);
  if (writeError !== undefined) {
    return { ok: false, reason: writeError };
  }

  upsertIndexEntry(workspace, data);
  return { ok: true, id, createdAt, title };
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
