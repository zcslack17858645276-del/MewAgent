import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { resolveUserConfigDir } from "../config.js";

/**
 * 自定义命令加载：用户级 `~/.mewcode/commands/*.md` 默认启用，
 * 项目级 `<workspace>/.mewcode/commands/*.md` 需显式开启（ADR-0003 的信任边界）。
 * 这里只做"读文件 + 解析 + 汇总跳过原因"，不解析 slash、不展开模板。
 */

export const COMMAND_DIR_NAME = "commands";
export const COMMAND_FILE_EXTENSION = ".md";
/** 单个命令正文（含 frontmatter）上限，防止误把大文件当命令。 */
export const COMMAND_MAX_BYTES = 8 * 1024;

const COMMAND_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
const FRONTMATTER_KEY_PATTERN = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/;

export type CustomCommandSource = "user" | "project";

export interface CustomCommand {
  /** 文件名去掉 `.md`，即 `/` 后要输入的名字。 */
  readonly name: string;
  /** frontmatter 的 `description`，缺省空串。 */
  readonly description: string;
  /** 展开前的模板正文。 */
  readonly body: string;
  readonly source: CustomCommandSource;
  readonly path: string;
}

export interface CustomCommandLoadResult {
  readonly enabled: boolean;
  /** 按名字升序，保证 `/help` 输出稳定。 */
  readonly commands: readonly CustomCommand[];
  /** 跳过/覆盖等情况汇总成一行；没有异常时为 undefined。 */
  readonly notice?: string;
}

export interface LoadCustomCommandsOptions {
  readonly workspace: string;
  readonly env: NodeJS.ProcessEnv;
  /** 测试注入用；缺省 `resolveUserConfigDir(env)`。 */
  readonly userConfigDir?: string;
  /** 测试注入读文件失败用；缺省同步读文件。 */
  readonly readFile?: (filePath: string) => string;
  /** 测试注入目录列举失败用；缺省 `readdirSync`。 */
  readonly listDir?: (dirPath: string) => readonly string[];
}

/** 读取失败/非法文件最多展示几条原因，避免 notice 过长。 */
const MAX_NOTICE_ITEMS = 5;

export function isCommandsEnabled(env: NodeJS.ProcessEnv): boolean {
  return !isOff(env["MEWCODE_COMMANDS"]);
}

export function isProjectCommandsEnabled(env: NodeJS.ProcessEnv): boolean {
  return isOn(env["MEWCODE_PROJECT_COMMANDS"]);
}

export function loadCustomCommands(options: LoadCustomCommandsOptions): CustomCommandLoadResult {
  const env = options.env;
  if (!isCommandsEnabled(env)) {
    return { enabled: false, commands: [] };
  }

  const readFile = options.readFile ?? ((filePath: string) => readFileSync(filePath, "utf8"));
  const listDir = options.listDir ?? ((dirPath: string) => readdirSync(dirPath));
  const userDir = options.userConfigDir ?? resolveUserConfigDir(env);

  const problems: string[] = [];
  const userCommands = readCommandDir({
    dir: path.join(userDir, COMMAND_DIR_NAME),
    source: "user",
    readFile,
    listDir,
    problems,
  });

  const projectEnabled = isProjectCommandsEnabled(env);
  const projectDir = path.join(options.workspace, ".mewcode", COMMAND_DIR_NAME);
  const projectCommands = projectEnabled
    ? readCommandDir({
        dir: projectDir,
        source: "project",
        readFile,
        listDir,
        problems,
      })
    : new Map<string, CustomCommand>();

  // 项目级覆盖用户级：同名时项目级生效（项目通常更具体），并在 notice 里说明。
  const merged = new Map<string, CustomCommand>(userCommands);
  for (const [name, command] of projectCommands) {
    if (userCommands.has(name)) {
      problems.push(`${name}：项目级覆盖用户级同名命令`);
    }
    merged.set(name, command);
  }

  const commands = [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
  // 只有项目级目录真实存在时才提示开关，否则每次启动都会多一行与用户无关的说明。
  const projectDirPresent = !projectEnabled && existsSync(projectDir);
  const notice = formatProblems(problems, projectDirPresent, commands.length);
  return notice === undefined ? { enabled: true, commands } : { enabled: true, commands, notice };
}

interface ReadCommandDirOptions {
  readonly dir: string;
  readonly source: CustomCommandSource;
  readonly readFile: (filePath: string) => string;
  readonly listDir: (dirPath: string) => readonly string[];
  readonly problems: string[];
}

function readCommandDir(options: ReadCommandDirOptions): Map<string, CustomCommand> {
  const commands = new Map<string, CustomCommand>();
  let entries: readonly string[];
  try {
    entries = options.listDir(options.dir);
  } catch (error) {
    // 目录不存在是正常状态（还没建命令目录）；其它读失败降级为一条原因。
    if (isMissingDirectory(error)) {
      return commands;
    }
    options.problems.push(`${label(options.source)}目录读取失败：${errorMessage(error)}`);
    return commands;
  }

  for (const entry of entries) {
    if (!entry.toLowerCase().endsWith(COMMAND_FILE_EXTENSION)) {
      continue;
    }
    const name = entry.slice(0, -COMMAND_FILE_EXTENSION.length);
    if (!COMMAND_NAME_PATTERN.test(name)) {
      options.problems.push(`${entry}：文件名不合规（须匹配 [a-z][a-z0-9_-]{0,31}）`);
      continue;
    }
    const filePath = path.join(options.dir, entry);
    let raw: string;
    try {
      raw = options.readFile(filePath);
    } catch (error) {
      options.problems.push(`${entry}：读取失败（${errorMessage(error)}）`);
      continue;
    }
    const parsed = parseCommandFile(raw);
    if (typeof parsed === "string") {
      options.problems.push(`${entry}：${parsed}`);
      continue;
    }
    commands.set(name, {
      name,
      description: parsed.description,
      body: parsed.body,
      source: options.source,
      path: filePath,
    });
  }
  return commands;
}

export interface ParsedCommandFile {
  readonly description: string;
  readonly body: string;
}

/**
 * 解析 `---` frontmatter + 正文。frontmatter 只认 `description`（给 `/help` 用），
 * 其它键忽略；语法错误返回原因字符串（调用方跳过该文件）。
 */
export function parseCommandFile(raw: string): ParsedCommandFile | string {
  const byteLength = Buffer.byteLength(raw, "utf8");
  if (byteLength > COMMAND_MAX_BYTES) {
    return `超过 ${COMMAND_MAX_BYTES / 1024}KB（${byteLength} 字节）`;
  }
  const normalized = raw.replace(/\r\n?/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { description: "", body: normalized.trim() };
  }
  const end = normalized.indexOf("\n---", 3);
  if (end === -1) {
    return "frontmatter 缺少结束的 ---";
  }
  const headerEnd = end + "\n---".length;
  const headerLines = normalized.slice(4, end).split("\n");
  let description = "";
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
    if (key === "description") {
      description = unquote(value);
    }
  }
  const body = normalized.slice(headerEnd).replace(/^\n/, "");
  if (body.trim() === "") {
    return "正文为空";
  }
  return { description, body: body.trim() };
}

function unquote(value: string): string {  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1);
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1);
  }
  return value;
}

/**
 * 展开命令模板（V4-1-2）：`$ARGUMENTS` 为整行参数，`$1..$9` 为按空白切分后的第 n 个；
 * 模板里没有任何占位符且有参数时，参数以空行追加到正文后。
 *
 * 只做一次替换，替换进来的文本不会再次被当作占位符解析（用 split/join 而非正则替换，
 * 避免参数里的 `$&`/`$1` 被 String.replace 当特殊替换模式）。
 */
export function expandCommandTemplate(body: string, args: readonly string[]): string {
  const joined = args.join(" ");
  const hasPlaceholder = body.includes("$ARGUMENTS") || /\$[1-9]/.test(body);
  let expanded = "";
  let index = 0;
  while (index < body.length) {
    const rest = body.slice(index);
    if (rest.startsWith("$ARGUMENTS")) {
      expanded += joined;
      index += "$ARGUMENTS".length;
      continue;
    }
    const next = body[index + 1];
    if (
      body[index] === "$" &&
      next !== undefined &&
      next >= "1" &&
      next <= "9"
    ) {
      expanded += args[Number(next) - 1] ?? "";
      index += 2;
      continue;
    }
    expanded += body[index];
    index += 1;
  }
  if (!hasPlaceholder && joined !== "") {
    return `${expanded}\n\n${joined}`;
  }
  return expanded;
}

function formatProblems(
  problems: readonly string[],
  projectDirPresent: boolean,
  count: number,
): string | undefined {
  const parts: string[] = [];
  if (projectDirPresent) {
    parts.push("项目级 commands/ 存在但未启用（MEWCODE_PROJECT_COMMANDS=1 可开启）");
  }
  if (problems.length > 0) {
    const shown = problems.slice(0, MAX_NOTICE_ITEMS).join("；");
    const more = problems.length > MAX_NOTICE_ITEMS ? `；…共 ${problems.length} 个问题` : "";
    parts.push(`跳过 ${problems.length} 项（${shown}${more}）`);
  }
  if (count > 0) {
    parts.push(`已加载 ${count} 个`);
  }
  if (parts.length === 0) {
    return undefined;
  }
  return `自定义命令：${parts.join("，")}`;
}

function label(source: CustomCommandSource): string {
  return source === "user" ? "用户级命令" : "项目级命令";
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
