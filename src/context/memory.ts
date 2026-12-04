// 跨会话记忆：项目级 + 用户级 `memory.md` 的读取、拼接与截断（v0.3 V3-2-5）。
//
// 为什么在 prompt 层注入：memory 是用户维护的约定，不属于对话历史。写进 Message 会污染
// 上下文（`/clear` 后仍残留），也会被当成模型发言持久化（见 plan D12）。
// 纯函数 + 同步读文件：两份文件各 4KB 上限，每轮读取成本可忽略。

import { readFileSync } from "node:fs";
import process from "node:process";
import path from "node:path";

import { resolveUserConfigDir } from "../config.js";

/** 记忆文件名；项目级放在 `<workspace>/.mewcode/`，用户级放在用户配置目录。 */
export const MEMORY_FILE_NAME = "memory.md";

/** 单个文件的最大字符数（按码点计，中文与 emoji 都算 1）。 */
export const MEMORY_MAX_CHARS = 4_096;

/** system prompt 里的段落标题。 */
export const MEMORY_SECTION_TITLE = "## 项目约定";

/** 段首冲突说明：记忆可能与当前指令冲突，明确让用户消息优先。 */
export const MEMORY_CONFLICT_NOTE =
  "以下是用户维护的项目约定，与当前用户消息冲突时以用户消息为准。";

/** 截断标记；计入 4096 字符上限，让模型与人都能看出内容不完整。 */
export const MEMORY_TRUNCATED_SUFFIX = "\n…（memory.md 超过 4KB，已截断）";

/** `project` = 当前工作区；`user` = 用户级配置目录（跨项目共享）。 */
export type MemoryScope = "project" | "user";

export interface MemorySource {
  readonly scope: MemoryScope;
  readonly path: string;
  /** 实际注入的字符数（截断后）。 */
  readonly chars: number;
  readonly truncated: boolean;
}

export interface MemorySnapshot {
  /** `MEWCODE_MEMORY=0` 时为 false，读取与注入都跳过。 */
  readonly enabled: boolean;
  /** 拼接后的正文（不含标题与冲突说明），已做换行归一化与截断。 */
  readonly text: string;
  readonly sources: readonly MemorySource[];
  readonly chars: number;
  readonly truncated: boolean;
  /** 需要向用户提示一次的信息（截断 / 读取失败）；无异常时不设置。 */
  readonly notice?: string;
}

const DISABLED_VALUES = new Set(["0", "false", "off", "no"]);
const SCOPES: readonly MemoryScope[] = ["project", "user"];

/** `MEWCODE_MEMORY` 开关：`0`/`false`/`off`/`no` 关闭，其余（含未设置）开启。 */
export function isMemoryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.MEWCODE_MEMORY?.trim().toLowerCase();
  if (raw === undefined || raw === "") {
    return true;
  }
  return !DISABLED_VALUES.has(raw);
}

/** 某一级记忆文件的绝对路径；路径拼接统一走这里，方便 `/memory` 展示来源。 */
export function resolveMemoryPath(
  scope: MemoryScope,
  workspace: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return scope === "project"
    ? path.join(workspace, ".mewcode", MEMORY_FILE_NAME)
    : path.join(resolveUserConfigDir(env), MEMORY_FILE_NAME);
}

/**
 * 读取并拼接记忆。项目级在前、用户级在后，各自按 4096 字符截断。
 *
 * 文件不存在视为「这一级没有记忆」；其他读取错误只降级为提示，不影响本轮对话
 * （memory 是可选增强，不能因为它读不了就让 CLI 起不来）。
 */
export function loadMemory(
  workspace: string,
  env: NodeJS.ProcessEnv = process.env,
): MemorySnapshot {
  if (!isMemoryEnabled(env)) {
    return { enabled: false, text: "", sources: [], chars: 0, truncated: false };
  }

  const parts: string[] = [];
  const sources: MemorySource[] = [];
  const warnings: string[] = [];
  let chars = 0;
  let truncated = false;

  for (const scope of SCOPES) {
    const filePath = resolveMemoryPath(scope, workspace, env);
    const file = readMemoryFile(filePath);
    if (file.error !== undefined) {
      warnings.push(`读取 memory.md 失败（${filePath}）：${file.error}`);
      continue;
    }
    if (file.content === undefined) {
      continue;
    }
    const normalized = normalizeMemoryText(file.content);
    if (normalized.length === 0) {
      continue;
    }
    const limited = limitMemoryText(normalized);
    parts.push(limited.text);
    chars += countChars(limited.text);
    truncated = truncated || limited.truncated;
    if (limited.truncated) {
      warnings.push(`memory.md 超过 4KB，已截断（${filePath}）`);
    }
    sources.push({
      scope,
      path: filePath,
      chars: countChars(limited.text),
      truncated: limited.truncated,
    });
  }

  const notice = warnings.length > 0 ? warnings.join("；") : undefined;
  return {
    enabled: true,
    text: parts.join("\n\n"),
    sources,
    chars,
    truncated,
    ...(notice === undefined ? {} : { notice }),
  };
}

interface ReadMemoryFileResult {
  /** 读到的原始内容；文件不存在时为 undefined。 */
  content?: string;
  /** 非「不存在」类错误的原因；此时 content 为 undefined。 */
  error?: string;
}

function readMemoryFile(filePath: string): ReadMemoryFileResult {
  try {
    return { content: readFileSync(filePath, "utf8") };
  } catch (error) {
    // 文件不存在是常态（大多数项目没有 memory.md），不当作错误。
    if (isMissingFileError(error)) {
      return {};
    }
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function isMissingFileError(error: unknown): boolean {
  if (!(error instanceof Error) || !("code" in error)) {
    return false;
  }
  const code = (error as NodeJS.ErrnoException).code;
  // EISDIR/EACCES 说明路径存在但不可用，按「读失败」提示；只有真正不存在才静默跳过。
  return code === "ENOENT" || code === "ENOTDIR";
}

/** 统一换行、去掉 BOM 与首尾空白，避免注入后出现乱码或双倍空行。 */
function normalizeMemoryText(raw: string): string {
  return raw.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n").trim();
}

function limitMemoryText(text: string): { text: string; truncated: boolean } {
  const chars = Array.from(text);
  if (chars.length <= MEMORY_MAX_CHARS) {
    return { text, truncated: false };
  }
  const suffix = Array.from(MEMORY_TRUNCATED_SUFFIX);
  const keep = Math.max(0, MEMORY_MAX_CHARS - suffix.length);
  return { text: `${chars.slice(0, keep).join("")}${MEMORY_TRUNCATED_SUFFIX}`, truncated: true };
}

/** 按码点计长度：`"😀".length` 是 2 个 UTF-16 单元，但按码点只算 1 个字符。 */
function countChars(text: string): number {
  return Array.from(text).length;
}
