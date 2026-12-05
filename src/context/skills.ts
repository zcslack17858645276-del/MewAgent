// V4-2-1：Skill 加载器。
//
// 目录约定（ADR-0003）：
//   - 用户级 `<用户配置目录>/skills/<name>/SKILL.md`，默认启用；
//   - 项目级 `<workspace>/.mewcode/skills/<name>/SKILL.md`，需 `MEWCODE_PROJECT_SKILLS=1`；
//   - 总开关 `MEWCODE_SKILLS=0` 全部关闭。
//
// 与自定义命令的区别：Skill 的正文会整段注入 system prompt，所以超限是"截断 + 提示"而不是
// 拒收（拒收会让用户看不到技能存在），并且正文不做模板替换（ADR 明确：不让用户以为能执行逻辑）。

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { resolveUserConfigDir } from "../config.js";

export const SKILL_DIR_NAME = "skills";
export const SKILL_FILE_NAME = "SKILL.md";
/** 注入 system prompt 的正文上限；超限截断而不是拒收。 */
export const SKILL_MAX_CHARS = 8 * 1024;

const SKILL_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
const FRONTMATTER_KEY_PATTERN = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/;
const DESCRIPTION_MAX_CHARS = 120;
const MAX_NOTICE_ITEMS = 5;

export type SkillSource = "user" | "project";

export interface SkillDefinition {
  /** `/<name>` 后要输入的名字；frontmatter `name` 优先，缺省用目录名。 */
  readonly name: string;
  /** 一句话说明（`/skill` 列表用）；缺省取正文首个非空行。 */
  readonly description: string;
  /** 注入 prompt 的正文（未超限时原样，超限时已截断并带提示）。 */
  readonly body: string;
  readonly source: SkillSource;
  readonly path: string;
  /** 正文是否被截断（V4-2-2 状态行/`/skill` 列表可提示）。 */
  readonly truncated: boolean;
}

export interface SkillCatalog {
  readonly enabled: boolean;
  /** 按名字升序，保证 `/skill` 输出稳定。 */
  readonly skills: readonly SkillDefinition[];
  /** 跳过/覆盖/截断等情况汇总成一行；没有异常时为 undefined。 */
  readonly notice?: string;
}

export interface LoadSkillsOptions {
  readonly workspace: string;
  readonly env: NodeJS.ProcessEnv;
  /** 测试注入用；缺省 `resolveUserConfigDir(env)`。 */
  readonly userConfigDir?: string;
  /** 测试注入读文件失败用；缺省同步读文件。 */
  readonly readFile?: (filePath: string) => string;
  /** 测试注入目录列举失败用；缺省 `readdirSync`。 */
  readonly listDir?: (dirPath: string) => readonly string[];
}

export function isSkillsEnabled(env: NodeJS.ProcessEnv): boolean {
  return !isOff(env["MEWCODE_SKILLS"]);
}

export function isProjectSkillsEnabled(env: NodeJS.ProcessEnv): boolean {
  return isOn(env["MEWCODE_PROJECT_SKILLS"]);
}

export function loadSkills(options: LoadSkillsOptions): SkillCatalog {
  const env = options.env;
  if (!isSkillsEnabled(env)) {
    return { enabled: false, skills: [] };
  }

  const readFile = options.readFile ?? ((filePath: string) => readFileSync(filePath, "utf8"));
  const listDir = options.listDir ?? ((dirPath: string) => readdirSync(dirPath));
  const userDir = options.userConfigDir ?? resolveUserConfigDir(env);

  const problems: string[] = [];
  const userSkills = readSkillDir({
    dir: path.join(userDir, SKILL_DIR_NAME),
    source: "user",
    readFile,
    listDir,
    problems,
  });

  const projectEnabled = isProjectSkillsEnabled(env);
  const projectDir = path.join(options.workspace, ".mewcode", SKILL_DIR_NAME);
  const projectSkills = projectEnabled
    ? readSkillDir({
        dir: projectDir,
        source: "project",
        readFile,
        listDir,
        problems,
      })
    : new Map<string, SkillDefinition>();

  // 项目级覆盖用户级：同名时项目级生效，并在 notice 里说明。
  const merged = new Map<string, SkillDefinition>(userSkills);
  for (const [name, skill] of projectSkills) {
    if (userSkills.has(name)) {
      problems.push(`${name}：项目级覆盖用户级同名技能`);
    }
    merged.set(name, skill);
  }

  const skills = [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
  // 只有项目级目录真实存在时才提示开关，否则每次启动都会多一行与用户无关的说明。
  const projectDirPresent = !projectEnabled && existsSync(projectDir);
  const notice = formatNotice(problems, projectDirPresent, skills.length);
  return notice === undefined ? { enabled: true, skills } : { enabled: true, skills, notice };
}

interface ReadSkillDirOptions {
  readonly dir: string;
  readonly source: SkillSource;
  readonly readFile: (filePath: string) => string;
  readonly listDir: (dirPath: string) => readonly string[];
  readonly problems: string[];
}

function readSkillDir(options: ReadSkillDirOptions): Map<string, SkillDefinition> {
  const skills = new Map<string, SkillDefinition>();
  let entries: readonly string[];
  try {
    entries = options.listDir(options.dir);
  } catch (error) {
    // 目录不存在是正常状态（还没建技能目录）；其它读失败降级为一条原因。
    if (isMissingDirectory(error)) {
      return skills;
    }
    options.problems.push(`${label(options.source)}目录读取失败：${errorMessage(error)}`);
    return skills;
  }

  for (const entry of entries) {
    if (!SKILL_NAME_PATTERN.test(entry)) {
      options.problems.push(`${entry}：目录名不合规（须匹配 [a-z][a-z0-9_-]{0,31}）`);
      continue;
    }
    const filePath = path.join(options.dir, entry, SKILL_FILE_NAME);
    let raw: string;
    try {
      raw = options.readFile(filePath);
    } catch (error) {
      // 目录里没有 SKILL.md 的条目直接忽略：允许放 README、资源文件等。
      if (!isMissingDirectory(error)) {
        options.problems.push(`${entry}：读取 SKILL.md 失败（${errorMessage(error)}）`);
      }
      continue;
    }
    const parsed = parseSkillFile(raw, entry);
    if (typeof parsed === "string") {
      options.problems.push(`${entry}：${parsed}`);
      continue;
    }
    if (parsed.truncated) {
      options.problems.push(`${parsed.name}：正文超过 8KB，已截断`);
    }
    skills.set(parsed.name, {
      name: parsed.name,
      description: parsed.description,
      body: parsed.body,
      source: options.source,
      path: filePath,
      truncated: parsed.truncated,
    });
  }
  return skills;
}

export interface ParsedSkillFile {
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly truncated: boolean;
}

/**
 * 解析 `SKILL.md`：可选 `---` frontmatter（只认 `name`/`description`），正文注入 prompt。
 * `fallbackName` 是目录名；frontmatter 没写 `name` 或写了非法名时用它（非法名记一条原因）。
 */
export function parseSkillFile(raw: string, fallbackName: string): ParsedSkillFile | string {
  const normalized = raw.replace(/\r\n?/g, "\n");
  let headerName = "";
  let headerDescription: string | undefined;
  let bodyStart = 0;
  if (normalized.startsWith("---\n")) {
    const end = normalized.indexOf("\n---", 3);
    if (end === -1) {
      return "frontmatter 缺少结束的 ---";
    }
    const headerEnd = end + "\n---".length;
    const headerLines = normalized.slice(4, end).split("\n");
    for (const line of headerLines) {
      if (line.trim() === "") {
        continue;
      }
      const match = FRONTMATTER_KEY_PATTERN.exec(line);
      if (match === null) {
        return `frontmatter 行不合法：${line}`;
      }
      const key = match[1];
      const value = (match[2] ?? "").trim();
      if (key === "name") {
        headerName = unquote(value);
      } else if (key === "description") {
        headerDescription = unquote(value);
      }
    }
    bodyStart = headerEnd;
  }

  const rawBody = normalized.slice(bodyStart).replace(/^\n/, "");
  const trimmedBody = rawBody.trim();
  if (trimmedBody === "") {
    return "正文为空（SKILL.md 需要有内容）";
  }

  let name = fallbackName;
  if (headerName !== "") {
    name = SKILL_NAME_PATTERN.test(headerName) ? headerName : fallbackName;
  }

  const limited = limitBody(trimmedBody);
  const description =
    headerDescription !== undefined && headerDescription !== ""
      ? truncateText(headerDescription, DESCRIPTION_MAX_CHARS)
      : truncateText(firstLine(trimmedBody), DESCRIPTION_MAX_CHARS);

  return { name, description, body: limited.body, truncated: limited.truncated };
}

/** 正文超出上限时截断并追加提示；提示文案本身计入 8KB 上限。 */
function limitBody(body: string): { body: string; truncated: boolean } {
  if (body.length <= SKILL_MAX_CHARS) {
    return { body, truncated: false };
  }
  const marker = "\n\n…（技能正文超过 8KB，已截断）";
  const keep = SKILL_MAX_CHARS - marker.length;
  return { body: `${body.slice(0, keep)}${marker}`, truncated: true };
}

function firstLine(text: string): string {
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed !== "") {
      return trimmed.replace(/^#+\s*/, "");
    }
  }
  return "";
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, maxChars - 1)}…`;
}

function formatNotice(
  problems: readonly string[],
  projectDirPresent: boolean,
  count: number,
): string | undefined {
  const parts: string[] = [];
  if (projectDirPresent) {
    parts.push("项目级 skills/ 存在但未启用（MEWCODE_PROJECT_SKILLS=1 可开启）");
  }
  if (problems.length > 0) {
    const shown = problems.slice(0, MAX_NOTICE_ITEMS).join("；");
    const more = problems.length > MAX_NOTICE_ITEMS ? `；…共 ${problems.length} 个问题` : "";
    parts.push(`跳过/提示 ${problems.length} 项（${shown}${more}）`);
  }
  if (count > 0) {
    parts.push(`已加载 ${count} 个`);
  }
  if (parts.length === 0) {
    return undefined;
  }
  return `技能：${parts.join("，")}`;
}

function label(source: SkillSource): string {
  return source === "user" ? "用户级技能" : "项目级技能";
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function isOff(value: string | undefined): boolean {
  if (value === undefined) {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === "0" || normalized === "false" || normalized === "off" || normalized === "no";
}

function isOn(value: string | undefined): boolean {
  if (value === undefined) {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "on" || normalized === "yes";
}

function isMissingDirectory(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    ((error as { readonly code?: unknown }).code === "ENOENT" ||
      (error as { readonly code?: unknown }).code === "ENOTDIR")
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
