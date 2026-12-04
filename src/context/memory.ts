// 跨会话记忆：项目级 + 用户级 `memory.md` 的读取、拼接与截断（v0.3 V3-2-5）。
//
// 为什么在 prompt 层注入：memory 是用户维护的约定，不属于对话历史。写进 Message 会污染
// 上下文（`/clear` 后仍残留），也会被当成模型发言持久化（见 plan D12）。
// 纯函数 + 同步读文件：两份文件各 4KB 上限，每轮读取成本可忽略。

import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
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
  /** 两级文件的路径，供 `/memory` 在文件缺失时也能显示位置。 */
  readonly paths?: { readonly project: string; readonly user: string };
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
  const paths = {
    project: resolveMemoryPath("project", workspace, env),
    user: resolveMemoryPath("user", workspace, env),
  };

  if (!isMemoryEnabled(env)) {
    return {
      enabled: false,
      text: "",
      sources: [],
      chars: 0,
      truncated: false,
      paths,
    };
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
    paths,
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

// ---------------------------------------------------------------------------
// `/init`：生成项目级 memory.md 模板（V3-2-6）。
//
// 为什么放在 context 层而不是 UI 层：模板内容属于"喂给模型的上下文"，UI 只负责显示结果；
// 生成逻辑保持纯函数 + 一次同步写，方便在 tests 里用临时目录验证「不覆盖」。
// ---------------------------------------------------------------------------

/** `/init` 的结果；`error` 也带路径，方便提示里直接可复制。 */
export type InitMemoryResult =
  | { readonly kind: "created"; readonly path: string; readonly suggestions: number }
  | { readonly kind: "exists"; readonly path: string }
  | { readonly kind: "error"; readonly path: string; readonly reason: string };

/** 模板四节（顺序即文件里的顺序）。 */
export const MEMORY_TEMPLATE_SECTIONS = ["项目简介", "技术栈", "约定", "禁区"] as const;

export type MemoryTemplateSection = (typeof MEMORY_TEMPLATE_SECTIONS)[number];

export interface MemorySuggestion {
  readonly section: MemoryTemplateSection;
  readonly line: string;
}

const TEMPLATE_HEADER = [
  "# 项目约定（memory.md）",
  "",
  "> 本文件由 MewAgent 的 `/init` 生成，每轮对话前注入 system prompt；请按项目实际情况修改。",
  "> 单文件上限 4096 字符，超出会截断；不要在这里写密钥、token 或个人隐私。",
  "> 临时关闭：设环境变量 MEWCODE_MEMORY=0。",
  "",
].join("\n");

const SECTION_HINTS: Record<MemoryTemplateSection, readonly string[]> = {
  项目简介: ["一句话说明这个项目是做什么的、给谁用。"],
  技术栈: ["语言与版本、框架、构建/测试工具（写清「不要引入新依赖」之类的约束）。"],
  约定: ["代码风格、命名、提交规范、目录边界等团队约定。"],
  禁区: ["不要提交 .env / 密钥 / node_modules；不要改哪些生成产物或契约文件。"],
};

/** 从 `package.json` 文本草拟技术栈与命令建议（纯函数，便于单测）。 */
function suggestionsFromPackageJson(text: string): MemorySuggestion[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null) {
    return [];
  }
  const record = parsed as Record<string, unknown>;
  const suggestions: MemorySuggestion[] = [];

  const name = typeof record["name"] === "string" ? record["name"] : undefined;
  const description =
    typeof record["description"] === "string" ? record["description"] : undefined;
  if (name !== undefined && description !== undefined) {
    suggestions.push({ section: "项目简介", line: `${name}：${description}` });
  }

  const deps = [
    ...Object.keys(isRecord(record["dependencies"]) ? record["dependencies"] : {}),
    ...Object.keys(isRecord(record["devDependencies"]) ? record["devDependencies"] : {}),
  ];
  if (deps.includes("typescript")) {
    const engines = isRecord(record["engines"]) ? record["engines"] : {};
    const node = typeof engines["node"] === "string" ? engines["node"] : undefined;
    suggestions.push({
      section: "技术栈",
      line:
        node === undefined
          ? "TypeScript（strict），依赖锁定精确版本。"
          : `TypeScript（strict）；Node ${node}。`,
    });
  }
  if (deps.includes("ink") && deps.includes("react")) {
    suggestions.push({ section: "技术栈", line: "终端 UI 使用 Ink + React，组件只消费事件流。" });
  }

  const scripts = isRecord(record["scripts"]) ? record["scripts"] : {};
  const commands = ["test", "typecheck", "build"]
    .filter((name) => typeof scripts[name] === "string")
    .map((name) => `npm run ${name}`);
  if (commands.length > 0) {
    suggestions.push({
      section: "约定",
      line: `提交前必须通过：${commands.join(" / ")}。`,
    });
  }
  return suggestions;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 从 README 首行标题草拟一条项目简介（读不到就跳过）。 */
function suggestionsFromReadme(text: string): MemorySuggestion[] {
  const firstLine = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line.startsWith("#"));
  if (firstLine === undefined) {
    return [];
  }
  const title = firstLine.replace(/^#+\s*/u, "").trim();
  return title === "" ? [] : [{ section: "项目简介", line: title }];
}

/**
 * 根据项目里已有的说明文件草拟 3–5 条建议；一个都读不到时给通用三条。
 * 超出 5 条只保留前 5 条（模板不应比正文还长）。
 */
export function collectMemorySuggestions(input: {
  readonly packageJsonText?: string | undefined;
  readonly readmeText?: string | undefined;
}): readonly MemorySuggestion[] {
  const suggestions: MemorySuggestion[] = [
    ...(input.packageJsonText === undefined ? [] : suggestionsFromPackageJson(input.packageJsonText)),
    ...(input.readmeText === undefined ? [] : suggestionsFromReadme(input.readmeText)),
  ];
  const unique: MemorySuggestion[] = [];
  for (const suggestion of suggestions) {
    if (!unique.some((item) => item.line === suggestion.line)) {
      unique.push(suggestion);
    }
  }
  if (unique.length >= 3) {
    return unique.slice(0, 5);
  }
  const fallback: readonly MemorySuggestion[] = [
    { section: "技术栈", line: "说明主要语言、运行时版本与关键依赖。" },
    { section: "约定", line: "列出提交前必须跑通的命令（测试 / 类型检查 / 构建）。" },
    { section: "禁区", line: "不要提交密钥或本地配置；不要改动契约文件。" },
  ];
  return [...unique, ...fallback].slice(0, 5);
}

/** 渲染完整模板：四节固定存在，建议按节填进去，其余留占位。 */
export function buildMemoryTemplate(
  suggestions: readonly MemorySuggestion[] = [],
): string {
  const lines: string[] = [TEMPLATE_HEADER.trimEnd(), ""];
  for (const section of MEMORY_TEMPLATE_SECTIONS) {
    lines.push(`## ${section}`, "");
    const matched = suggestions.filter((item) => item.section === section);
    if (matched.length === 0) {
      for (const hint of SECTION_HINTS[section]) {
        lines.push(`- <!-- 待填写：${hint} -->`);
      }
    } else {
      for (const item of matched) {
        lines.push(`- ${item.line}`);
      }
    }
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

/** 读文件，不存在/读失败返回 undefined（`/init` 只是草拟建议，不因缺文件失败）。 */
function readOptionalText(filePath: string): string | undefined {
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * 生成项目级 `.mewcode/memory.md`：已存在时**不覆盖**，只返回路径。
 * 只写项目级，不碰用户级（用户级跨项目共享，应由用户自己维护）。
 */
export function initMemoryFile(
  workspace: string,
  env: NodeJS.ProcessEnv = process.env,
): InitMemoryResult {
  const filePath = resolveMemoryPath("project", workspace, env);
  const readmePath = path.join(workspace, "README.md");
  const packagePath = path.join(workspace, "package.json");
  const readmeText = readOptionalText(readmePath);
  const packageJsonText = readOptionalText(packagePath);
  const suggestions = collectMemorySuggestions({ readmeText, packageJsonText });

  try {
    if (existsSyncSafe(filePath)) {
      return { kind: "exists", path: filePath };
    }
    mkdirSync(path.dirname(filePath), { recursive: true });
    // 加 `wx`：并发/竞态下也不覆盖已有文件（哪怕刚被别的进程创建）。
    writeFileSync(filePath, buildMemoryTemplate(suggestions), { encoding: "utf8", flag: "wx" });
    return { kind: "created", path: filePath, suggestions: suggestions.length };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") {
      return { kind: "exists", path: filePath };
    }
    return {
      kind: "error",
      path: filePath,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

function existsSyncSafe(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}
