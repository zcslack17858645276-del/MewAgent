import { readFileSync, readdirSync } from "node:fs";
import type { BigIntStats } from "node:fs";
import path from "node:path";
import { expandCommandTemplate, loadCustomCommands } from "../commands/custom.js";
import { prepareMemoryText } from "../context/memory.js";
import { loadSkills } from "../context/skills.js";
import { HOOKS_MAX_FILE_BYTES, parseHooksConfig } from "../hooks/config.js";
import type { HookDefinition } from "../hooks/config.js";
import { hookFailureWarnings, runHooks } from "../hooks/runner.js";
import { waitForResponse } from "../llm/abort.js";
import type { McpRuntime } from "../mcp/runtime.js";
import { truncateUtf8 } from "../tools/output.js";
import { materialEntry, sameMaterial, withMaterialFile } from "../tools/paths.js";
import type { ToolRunContext, WorkspaceOptions } from "../types.js";
import { CleanupFailure } from "./scope.js";
import { Credentials } from "./credentials.js";
import { isPrivateMaterial, isPrivateStorage } from "./storage.js";

function commandEnvironment() {
  const env: Record<string, string> = {};
  for (const key of ["PATH", "PATHEXT", "SystemRoot", "windir", "ComSpec", "TMP", "TEMP", "TMPDIR", "LANG", "LC_ALL"]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  // Windows 的子进程会自动补回这些缺省项，必须显式置空才能隔离宿主账户信息。
  if (process.platform === "win32") {
    for (const key of ["HOMEDRIVE", "HOMEPATH", "LOGONSERVER", "SYSTEMDRIVE", "USERDOMAIN", "USERNAME", "USERPROFILE"]) {
      env[key] = "";
    }
  }
  return Object.freeze(env);
}

type Boundary = NonNullable<ToolRunContext["material"]>;
const sources = { commands: "commands", skills: "skills", hooks: "hooks.json", mcp: "mcp.json" } as const;

/** 一次打开一个实例。只共享定义和连接，授权、技能选择和 Hook 生命周期留给会话。 */
export class ProjectExtensions {
  readonly material: Boundary;
  readonly env = commandEnvironment();
  readonly credentials: Credentials;
  readonly #source: ToolRunContext;
  readonly #dir: string;
  #catalog?: ReturnType<ProjectExtensions["loadCatalog"]>;
  readonly #lifetime = new AbortController();
  #connection?: Promise<McpRuntime | undefined>;

  constructor(
    readonly workspace: string, root: BigIntStats,
    private readonly options?: WorkspaceOptions["extensions"], apiKey?: string,
    private readonly official?: {
      memory(): string;
      catalog(): { commands: readonly import("../commands/custom.js").CustomCommand[]; skills: readonly import("../context/skills.js").SkillDefinition[]; hooks: readonly HookDefinition[] };
    },
  ) {
    const { dev, ino, birthtimeNs } = root;
    this.material = { dev, ino, birthtimeNs, directory: true, label: "", isPrivate: isPrivateMaterial };
    this.#source = { workspace, material: { ...this.material, isPrivate: isPrivateStorage } };
    this.#dir = path.join(workspace, ".mewcode");
    this.credentials = new Credentials(apiKey);
  }

  isCurrent = () => {
    try {
      return !!materialEntry(this.#source, this.workspace)?.isDirectory();
    } catch {
      return false;
    }
  };

  notice = (text: string) => {
    try {
      this.options?.onNotice(this.credentials.redact(text));
    } catch {
      // 通知失败不能改变一次已经作出的审批或阻止其他资源释放。
      this.noticeFailed = true;
    }
  };
  noticeFailed = false;

  private readFile = (file: string): string => {
    // 只允许已有加载器约定的文件，不能把这个读取上下文交给模型的工具。
    const rel = path.relative(this.#dir, file).split(path.sep).join("/");
    if (!/^(?:memory\.md|hooks\.json|mcp\.json|commands\/[a-z][a-z0-9_-]{0,31}\.md|skills\/[a-z][a-z0-9_-]{0,31}\/SKILL\.md)$/u.test(rel)) {
      throw new Error("项目扩展路径不在允许范围。");
    }
    if (!materialEntry(this.#source, file)) throw Object.assign(new Error("文件不存在。"), { code: "ENOENT" });
    return withMaterialFile(this.#source, file, undefined, fd => readFileSync(fd, "utf8"));
  };

  private listDir = (dir: string): string[] => {
    if (dir !== path.join(this.#dir, "commands") && dir !== path.join(this.#dir, "skills")) return [];
    const before = materialEntry(this.#source, dir);
    if (!before?.isDirectory()) return [];
    const names = readdirSync(dir).sort();
    const after = materialEntry(this.#source, dir);
    if (!after || !sameMaterial(before, after)) throw new Error("项目扩展目录已改变。");
    if (names.length > 64) this.notice("项目扩展目录超过 64 项，只加载按名称排序的前 64 项。");
    return names.slice(0, 64);
  };

  memory(): string {
    if (this.official) return this.official.memory();
    const file = path.join(this.#dir, "memory.md");
    try {
      if (!materialEntry(this.#source, file)?.isFile()) return "";
      const memory = prepareMemoryText(this.readFile(file));
      if (memory.truncated) this.notice("项目记忆超过 4096 字符，已截断。");
      return memory.text;
    } catch {
      this.notice("无法安全读取项目记忆，已跳过。请检查 memory.md 和目录权限。");
      return "";
    }
  }

  private loadCatalog() {
    const options = this.options;
    for (const key of Object.keys(sources) as (keyof typeof sources)[]) {
      if (!options?.[key]) continue;
      this.notice("已启用项目级扩展（来源：" + path.join(this.#dir, sources[key]) + "），请确认内容可信。");
      if (this.noticeFailed) throw new Error("无法显示项目扩展来源，已停止加载。请检查 onNotice。");
    }
    const inputs = { workspace: this.workspace, userConfigDir: null, readFile: this.readFile, listDir: this.listDir,
      env: { MEWCODE_PROJECT_COMMANDS: "1", MEWCODE_PROJECT_SKILLS: "1" } };
    const commands = options?.commands ? loadCustomCommands(inputs) : undefined;
    const skillCatalog = options?.skills ? loadSkills(inputs) : undefined;
    // 既有加载器按字符截断。独立项目还要把多字节正文和提示一并限制在 8 KiB。
    const skills = (skillCatalog?.skills ?? []).map(skill => {
      if (Buffer.byteLength(skill.body) <= 8192) return skill;
      const marker = "\n\n…（技能正文超过 8KB，已截断）";
      const body = truncateUtf8(skill.body, 8192 - Buffer.byteLength(marker)).text + marker;
      return { ...skill, body, truncated: true };
    });
    if (commands?.notice?.includes("跳过")) this.notice("部分项目命令已跳过，请检查文件格式和读取权限。");
    if (skillCatalog?.notice?.includes("跳过") || skills.some(skill => skill.truncated)) {
      this.notice("部分项目技能已截断或跳过，请检查文件格式和读取权限。");
    }
    const hooks: HookDefinition[] = [];
    if (options?.hooks) {
      const file = path.join(this.#dir, "hooks.json");
      try {
        const text = this.readFile(file);
        if (Buffer.byteLength(text) > HOOKS_MAX_FILE_BYTES) throw new Error("Hook 文件过大。");
        const parsed = parseHooksConfig(text);
        if (parsed.problems.length) this.notice("部分项目 Hook 无效，已跳过。请检查 hooks.json。");
        for (const hook of parsed.hooks) hooks.push({ ...hook, source: "project", path: file });
      } catch {
        this.notice("项目 Hook 未加载，请检查 hooks.json 和目录权限。");
      }
    }
    return { commands: commands?.commands ?? [], skills, hooks };
  }

  get catalog() { return this.official?.catalog() ?? (this.#catalog ??= this.loadCatalog()); }

  expand(name: string, args: readonly string[]) {
    const command = this.catalog.commands.find(item => item.name === name);
    if (!command) throw new Error("项目命令未启用或不存在，请检查项目来源。");
    return expandCommandTemplate(command.body, args);
  }

  async sessionHook(event: "session_start" | "session_end", signal?: AbortSignal,
    onNotice?: (level: "info" | "warning", text: string) => void) {
    const { hooks } = this.catalog;
    if (!hooks.length) return;
    const report = (level: "info" | "warning", text: string) => {
      onNotice?.(level, this.credentials.redact(text));
      this.notice(text);
    };
    if (!this.isCurrent()) {
      report("warning", "项目根已改变，已跳过会话 Hook。请重新打开项目。");
      return;
    }
    const result = await runHooks(hooks, { event }, {
      env: this.env, cwd: this.workspace, signal, isCurrent: () => !signal?.aborted && this.isCurrent(),
    });
    for (const warning of hookFailureWarnings(result)) report("warning", warning);
    for (const item of result.outcomes) {
      if (item.ok && item.stdout.trim()) report("info", "Hook " + event + "：" + item.stdout.trim().split(/\r?\n/)[0]);
    }
  }

  async tools(signal?: AbortSignal) {
    const { hooks } = this.catalog;
    signal?.throwIfAborted();
    // 单轮可停止等待，只有工作区关闭才有权中止共享握手。
    const mcp = this.options?.mcp ? await waitForResponse(this.#connection ??= this.connect(), signal) : undefined;
    return { hooks, external: mcp?.tools ?? [] };
  }

  async prepareConnection() {
    if (!this.options?.mcp) return;
    return this.#connection ??= this.connect();
  }

  private async connect() {
    try {
      const { loadMcpRuntime } = await import("../mcp/runtime.js");
      if (this.#lifetime.signal.aborted) return undefined;
      const mcp = await loadMcpRuntime({
        workspace: this.workspace, env: this.env,
        project: { signal: this.#lifetime.signal, readFile: this.readFile, protect: this.credentials.protect, isCurrent: this.isCurrent },
      });
      if (this.#lifetime.signal.aborted) return mcp;
      if (mcp.kind === "invalid") this.notice("MCP 配置无效，已跳过。请检查项目 mcp.json。");
      for (const server of mcp.servers) {
        if (server.status === "failed") this.notice("MCP 服务 " + server.name + " 连接失败，本地工具仍可用。");
      }
      return mcp;
    } catch {
      this.notice("MCP 加载失败。请检查项目服务配置，本地工具仍可用。");
      return undefined;
    }
  }

  async close() {
    this.#lifetime.abort();
    const connection = await this.#connection;
    try {
      await connection?.close();
    } catch (error) {
      // manager.close 仅报告本工作区的服务名，底层异常从不外传。
      const message = error instanceof Error && error.message.startsWith("无法确认 MCP 连接已释放：")
        ? error.message : "无法确认 MCP 连接已释放。请核对服务状态。";
      throw new CleanupFailure(this.credentials.redact(message));
    }
  }
}
