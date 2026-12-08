import { existsSync as fsExistsSync } from "node:fs";
import { readFileSync } from "node:fs";
import path from "node:path";

import { resolveUserConfigDir, stripBom } from "../config.js";

// Hook 是"直接执行用户脚本"的扩展面，配置必须显式、可解释：任何解析问题都降级成
// 一条 notice，绝不阻止 CLI 启动（ADR-0003 §2.4）。

export const HOOKS_FILE_NAME = "hooks.json";
export const HOOKS_PER_FILE_LIMIT = 64;
export const HOOK_TIMEOUT_DEFAULT_MS = 5_000;
export const HOOK_TIMEOUT_MAX_MS = 120_000;
export const HOOKS_MAX_FILE_BYTES = 64 * 1024;

export const HOOK_EVENTS = ["session_start", "before_tool", "after_tool", "session_end"] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

export type HookSource = "user" | "project";

/** 一条可执行 hook；`match` 只在工具事件里用于匹配工具名。 */
export interface HookDefinition {
  readonly event: HookEvent;
  readonly command: string;
  readonly match?: string;
  readonly timeoutMs?: number;
  readonly source: HookSource;
  readonly path: string;
}

export interface HookLoadResult {
  readonly enabled: boolean;
  readonly hooks: readonly HookDefinition[];
  readonly warnings: readonly string[];
  readonly notice?: string;
}

export interface LoadHooksOptions {
  readonly workspace: string;
  readonly env: Record<string, string | undefined>;
  readonly userConfigDir?: string;
  readonly readFile?: (filePath: string) => string;
  readonly existsSync?: (filePath: string) => boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isOff = (value: string | undefined): boolean => {
  const normalized = (value ?? "").trim().toLowerCase();
  return normalized === "0" || normalized === "false" || normalized === "off" || normalized === "no";
};

const isOn = (value: string | undefined): boolean => {
  const normalized = (value ?? "").trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "on" || normalized === "yes";
};

export const isHooksEnabled = (env: Record<string, string | undefined>): boolean => !isOff(env["MEWCODE_HOOKS"]);

export const isProjectHooksEnabled = (env: Record<string, string | undefined>): boolean =>
  isOn(env["MEWCODE_PROJECT_HOOKS"]);

export const resolveHooksPath = (
  scope: HookSource,
  workspace: string,
  env: Record<string, string | undefined>,
): string => {
  const base = scope === "user" ? resolveUserConfigDir(env) : path.join(workspace, ".mewcode");
  return path.join(base, HOOKS_FILE_NAME);
};

export const isHookEvent = (value: unknown): value is HookEvent =>
  typeof value === "string" && (HOOK_EVENTS as readonly string[]).includes(value);

const formatEvents = (): string => HOOK_EVENTS.join(" / ");

interface ParsedEntry {
  readonly entry: Omit<HookDefinition, "source" | "path">;
}

const parseEntry = (event: HookEvent, raw: unknown): ParsedEntry | string => {
  if (!isRecord(raw)) return "必须是对象";
  const command = raw["command"];
  if (typeof command !== "string" || command.trim() === "") return "command 必须是非空字符串";
  const match = raw["match"];
  if (match !== undefined) {
    if (typeof match !== "string" || match === "") return "match 必须是非空字符串";
    try {
      // 配置期就编译一次，避免每次工具调用才发现正则写错。
      void new RegExp(match);
    } catch {
      return `match 不是合法正则：${match}`;
    }
  }
  const timeoutMs = raw["timeoutMs"];
  if (timeoutMs !== undefined) {
    if (typeof timeoutMs !== "number" || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > HOOK_TIMEOUT_MAX_MS) {
      return `timeoutMs 必须是 1–${HOOK_TIMEOUT_MAX_MS} 的整数`;
    }
  }
  const known = new Set(["command", "match", "timeoutMs"]);
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) return `未知字段 ${key}`;
  }
  return { entry: { event, command: command.trim(), ...(match === undefined ? {} : { match }), ...(timeoutMs === undefined ? {} : { timeoutMs }) } };
};

const parseEventMap = (eventMap: Record<string, unknown>): { hooks: Omit<HookDefinition, "source" | "path">[]; problems: string[] } => {
  const hooks: Omit<HookDefinition, "source" | "path">[] = [];
  const problems: string[] = [];
  for (const [key, value] of Object.entries(eventMap)) {
    if (!isHookEvent(key)) {
      problems.push(`未知 event ${key}（支持 ${formatEvents()}）`);
      continue;
    }
    if (!Array.isArray(value)) {
      problems.push(`${key} 必须是数组`);
      continue;
    }
    for (const [index, raw] of value.entries()) {
      const parsed = parseEntry(key, raw);
      if (typeof parsed === "string") {
        problems.push(`${key} 第 ${index + 1} 项：${parsed}`);
        continue;
      }
      hooks.push(parsed.entry);
    }
  }
  return { hooks, problems };
};

/** 解析 hooks.json 文本；返回 hooks 与可读问题（问题不抛异常）。 */
export const parseHooksConfig = (text: string): { hooks: Omit<HookDefinition, "source" | "path">[]; problems: string[] } => {
  let raw: unknown;
  try {
    raw = JSON.parse(stripBom(text));
  } catch (error) {
    return { hooks: [], problems: [`不是合法 JSON（${error instanceof Error ? error.message : String(error)}）`] };
  }
  if (!isRecord(raw)) return { hooks: [], problems: ["顶层必须是对象"] };
  const eventMap = "hooks" in raw ? raw["hooks"] : raw;
  if (!isRecord(eventMap)) return { hooks: [], problems: ["hooks 必须是对象"] };
  if ("hooks" in raw) {
    const extra = Object.keys(raw).filter((key) => key !== "hooks");
    if (extra.length > 0) return { hooks: [], problems: [`顶层只允许 hooks 字段（多余：${extra.join("、")}）`] };
  }
  const parsed = parseEventMap(eventMap);
  if (parsed.hooks.length > HOOKS_PER_FILE_LIMIT) {
    return { hooks: parsed.hooks.slice(0, HOOKS_PER_FILE_LIMIT), problems: [...parsed.problems, `条目超过 ${HOOKS_PER_FILE_LIMIT} 条，已截断`] };
  }
  return parsed;
};

export const DEFAULT_PROJECT_HOOKS_WARNING = (filePath: string): string =>
  `已启用项目级扩展（来源：${filePath}），内容随仓库分发，请确认可信`;

export const loadHooks = (options: LoadHooksOptions): HookLoadResult => {
  const { workspace, env } = options;
  const readFile = options.readFile ?? ((filePath: string) => readFileSync(filePath, "utf8"));
  const exists = options.existsSync ?? fsExistsSync;
  if (!isHooksEnabled(env)) return { enabled: false, hooks: [], warnings: [] };

  const problems: string[] = [];
  const hooks: HookDefinition[] = [];
  const warnings: string[] = [];
  const enabledSources: HookSource[] = ["user"];
  if (isProjectHooksEnabled(env)) enabledSources.push("project");

  for (const source of enabledSources) {
    const filePath = resolveHooksPath(source, workspace, env);
    const label = source === "user" ? "用户级" : "项目级";
    if (!exists(filePath)) {
      if (source === "project") warnings.push(DEFAULT_PROJECT_HOOKS_WARNING(filePath));
      continue;
    }
    if (source === "project") warnings.push(DEFAULT_PROJECT_HOOKS_WARNING(filePath));
    let text: string;
    try {
      text = readFile(filePath);
    } catch (error) {
      problems.push(`${label} hooks.json 读取失败（${filePath}）：${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (Buffer.byteLength(text, "utf8") > HOOKS_MAX_FILE_BYTES) {
      problems.push(`${label} hooks.json 超过 ${HOOKS_MAX_FILE_BYTES / 1024}KB，已跳过（${filePath}）`);
      continue;
    }
    const parsed = parseHooksConfig(text);
    for (const problem of parsed.problems) problems.push(`${label} hooks.json：${problem}`);
    for (const entry of parsed.hooks) hooks.push({ ...entry, source, path: filePath });
  }

  const notice =
    problems.length > 0
      ? `Hook：跳过/提示 ${problems.length} 项（${problems.slice(0, 3).join("；")}${problems.length > 3 ? "…" : ""}），已加载 ${hooks.length} 个`
      : hooks.length > 0
        ? `Hook：已加载 ${hooks.length} 个`
        : undefined;
  return { enabled: true, hooks, warnings, ...(notice === undefined ? {} : { notice }) };
};
