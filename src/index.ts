#!/usr/bin/env node

import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { runAgent } from "./agent/loop.js";
import { buildSystemPrompt } from "./agent/prompt.js";
import {
  DEFAULT_BASE_URL,
  DEFAULT_SUGGESTED_MODEL,
  CliError,
  findMissingConfig,
  readCliEnvironment,
  parseArgs,
  readPackageVersion,
  readUserConfig,
  resolveConfig,
  resolveUserConfigDir,
  resolveWorkspacePath,
  saveUserConfig,
  usage,
} from "./config.js";
import type { AppConfig, EnvLayerLoader, UserConfig } from "./config.js";
import { createCompressor } from "./context/compress.js";
import type { CompressResult } from "./context/compress.js";
import { initMemoryFile, loadMemory } from "./context/memory.js";
import { loadSkills } from "./context/skills.js";
import { resolveSummaryTimeoutEnv } from "./context/summarize.js";
import { DEFAULT_CONTEXT_TOKENS } from "./context/tokens.js";
import { describeFailure, describeHttpStatus, describeToolFailure, isNetworkFailure } from "./errors.js";
import { createMockLlmClient } from "./llm/mock.js";
import { createOpenAiLlmClient, LlmHttpError } from "./llm/openai.js";
import type { FetchLike } from "./llm/openai.js";
import { DEFAULT_RETRY_POLICY, clampRetryMax } from "./llm/retry.js";
import { loadHooks } from "./hooks/config.js";
import type { HookDefinition } from "./hooks/config.js";
import { hookFailureWarnings, runHooks } from "./hooks/runner.js";
import { officialWorkspace } from "./runtime/official.js";
import { isMcpDisabled } from "./mcp/config.js";
import { loadMcpRuntime } from "./mcp/runtime.js";
import { createPermissionGate } from "./safety/permissions.js";
import { inspectApplicationStore, inspectSessions, listSessions } from "./session/store.js";
import type { SessionIndexEntry } from "./session/store.js";
import type { Message, ToolResult } from "./types.js";
import { ToolRegistry } from "./tools/registry.js";
import { createDefaultRegistry } from "./tools/index.js";
import { HookedToolRegistry } from "./tools/hooked-registry.js";
import { terminalApprovals } from "./ui/approval.js";
import {
  SLASH_COMMAND_NAMES,
  BUSY_SLASH_MESSAGE,
  sessionCommand,
  attachmentPath,
  inputFile,
  parseSlash,
} from "./ui/commands.js";
import type { SlashContext } from "./ui/commands.js";
import { expandCommandTemplate, loadCustomCommands } from "./commands/custom.js";
import { runSetupWizard } from "./ui/start-setup.js";
import type { SetupOutcome, SetupWizardRequest } from "./ui/start-setup.js";
import { startSessionPicker } from "./ui/start-session-picker.js";
import type { SessionPickResult, StartSessionPickerOptions } from "./ui/start-session-picker.js";
import { startTui } from "./ui/start-tui.js";
import type { StartTuiOptions } from "./ui/start-tui.js";
import { createRetryStatusController, formatRetryStatus } from "./ui/retry-status.js";
import { createSkillStatusController } from "./ui/skill-status.js";
import { createTheme, resolveThemeMode } from "./ui/theme.js";
import { probeConnection } from "./setup/probe.js";

export interface MainDeps {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  stdinIsTTY?: boolean;
  stdoutIsTTY?: boolean;
  write?: (text: string) => void;
  writeError?: (text: string) => void;
  /** `--print` 无位置参数且 stdin 不是 TTY 时调用，默认读 fd 0。 */
  readStdin?: () => string;
  /** 加载 `.env` 的钩子；测试传空函数即可让用例完全确定。 */
  loadDotEnv?: EnvLayerLoader;
  startTui?: (options: StartTuiOptions) => Promise<void>;
  startSessionPicker?: (options: StartSessionPickerOptions) => Promise<SessionPickResult>;
  runSetupWizard?: (request: SetupWizardRequest) => Promise<SetupOutcome>;
  fetchImpl?: FetchLike;
}

function formatConfigLines(config: AppConfig): string[] {
  return [
    `workspace: ${config.workspace}`,
    `model: ${config.model}`,
    `base-url: ${config.baseUrl}`,
    `mock: ${String(config.mock)}`,
  ];
}

function formatPrintHeader(
  version: string,
  config: AppConfig,
  prompt: string,
  mode: string,
): string {
  return [
    `mewagent ${version} · headless（${mode}）`,
    ...formatConfigLines(config),
    `prompt: ${prompt}`,
    "",
  ].join("\n");
}

async function runMockTwoRounds(
  prompt: string,
  write: (text: string) => void,
): Promise<void> {
  const client = createMockLlmClient();
  const messages: Message[] = [{ role: "user", content: prompt }];

  write("--- 第 1 轮：模型 → 工具调用 ---\n");
  const first = await client.chat(messages, []);
  messages.push({
    role: "assistant",
    content: first.content,
    toolCalls: first.toolCalls,
  });
  for (const call of first.toolCalls) {
    write(`tool_call: ${call.name} ${call.arguments}\n`);
    const placeholder: ToolResult = {
      ok: true,
      output: `（离线模拟工具结果，未实际执行 ${call.name}）`,
    };
    messages.push({
      role: "tool",
      toolCallId: call.id,
      content: placeholder.output,
    });
  }

  write("\n--- 第 2 轮：模型 → 最终文本 ---\n");
  const second = await client.chat(messages, []);
  write(`${second.content}\n`);
  write(`finish: ${second.finishReason}\n`);
}

function readPromptFromStdin(deps: MainDeps, stdinIsTTY: boolean): string {
  if (stdinIsTTY) {
    throw new CliError(
      '缺少 prompt。\n下一步：用 --print "你的问题" 直接传入；或从 stdin 管道输入，例如 echo "你的问题" | npm start -- --print。',
    );
  }
  const read = deps.readStdin ?? (() => readFileSync(0, "utf8"));
  const text = read().trim();
  if (text === "") {
    throw new CliError(
      'stdin 没有内容，缺少 prompt。\n下一步：用 --print "你的问题" 直接传入。',
    );
  }
  return text;
}

function readMockDelayMs(env: NodeJS.ProcessEnv): number {
  const raw = env["MEWCODE_MOCK_DELAY_MS"];
  if (raw === undefined || raw.trim() === "") {
    return 0;
  }
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** `MEWCODE_DEBUG=1/true/yes` 时把请求体打到 stderr（不含 apiKey，可安全粘贴）。 */
function readDebugEnabled(env: NodeJS.ProcessEnv): boolean {
  const raw = env["MEWCODE_DEBUG"];
  if (raw === undefined) return false;
  const value = raw.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

function readContextTokens(env: NodeJS.ProcessEnv): number {
  const raw = env["MEWCODE_CONTEXT_TOKENS"];
  if (raw === undefined || raw.trim() === "") return DEFAULT_CONTEXT_TOKENS;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : DEFAULT_CONTEXT_TOKENS;
}

/**
 * 读取重试次数上限（`MEWCODE_RETRY_MAX`）：0 关闭，缺省 2，上限 5。
 * 非法值回默认；越界夹取，避免一个环境变量把等待时间放大到不可用。
 */
function readRetryMax(env: NodeJS.ProcessEnv): number {
  const raw = env["MEWCODE_RETRY_MAX"];
  if (raw === undefined || raw.trim() === "") return DEFAULT_RETRY_POLICY.maxRetries;
  const value = Number(raw);
  return Number.isFinite(value) ? clampRetryMax(value) : DEFAULT_RETRY_POLICY.maxRetries;
}

function readPricePerMillion(env: NodeJS.ProcessEnv, name: string): number | undefined {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function createCompressionReporter(
  debug: boolean,
  writeError: (text: string) => void,
): ((info: CompressResult) => void) | undefined {
  if (!debug) {
    return undefined;
  }
  return (info) => {
    if (info.strategy === "drop" && info.droppedTurns === 0 && !info.truncated) {
      return;
    }
    const note = info.truncated ? "（截断最新轮）" : "";
    if (info.strategy === "summary") {
      writeError(
        `[压缩] 摘要策略：丢弃 ${info.droppedTurns} 轮，摘要 ${info.summarizedTurns} 轮（${info.summaryChars} 字符），tokens ${info.beforeTokens} → ${info.afterTokens}${note}\n`,
      );
      return;
    }
    writeError(
      `[压缩] 丢弃 ${info.droppedTurns} 轮，tokens ${info.beforeTokens} → ${info.afterTokens}${note}\n`,
    );
  };
}

/**
 * 会话列表里的更新时间：固定为本地时区的 `YYYY-MM-DD HH:mm`，便于人眼比对。
 * 非法时间串原样返回，避免一行坏数据打断整个表格。
 */
function formatUpdatedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** `--list` 的非交互输出：表头 + 每行一个会话（已按正文 updatedAt 倒序）。 */
function formatSessionList(
  version: string,
  workspace: string,
  sessions: readonly SessionIndexEntry[],
): string {
  const header = `mewagent ${version} · 会话列表（${workspace}）\n\n`;
  if (sessions.length === 0) {
    return `${header}（还没有会话；运行 mewagent 开始第一个会话）\n`;
  }
  const rows = sessions.map((entry) => {
    const id = entry.id.padEnd(23);
    const updated = formatUpdatedAt(entry.updatedAt).padEnd(16);
    const count = String(entry.messageCount).padStart(4);
    const title = entry.corrupt === undefined ? entry.title : `${entry.title}（损坏）`;
    return `${id}  ${updated}  ${count}  ${title}`;
  });
  const table = [
    `${"ID".padEnd(23)}  ${"更新时间".padEnd(16)}  ${"条数".padStart(4)}  标题`,
    ...rows,
    "",
    `共 ${sessions.length} 个会话`,
  ].join("\n");
  return `${header}${table}\n`;
}


async function runRealHeadless(
  prompt: string,
  config: AppConfig,
  version: string,
  write: (text: string) => void,
  writeError: (text: string) => void,
  deps: MainDeps,
  env: NodeJS.ProcessEnv,
): Promise<number> {
  const debug = readDebugEnabled(env);
  const contextTokens = readContextTokens(env);
  const onCompress = createCompressionReporter(debug, writeError);
  const summaryTimeout = resolveSummaryTimeoutEnv(env["MEWCODE_SUMMARY_TIMEOUT_MS"]);
  const client = createOpenAiLlmClient({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    model: config.model,
    fetchImpl: deps.fetchImpl,
    retry: { maxRetries: readRetryMax(env) },
    onRetry: (info) => {
      // headless 的 stdout 只放模型文本，重试提示走 stderr；错误本身随后由 errors.ts 统一呈现。
      writeError(`[重试] ${formatRetryStatus(info)}\n`);
    },
    onRequest: debug
      ? ({ url, body }) => {
          writeError(`[debug] POST ${url}\n[debug] 请求体：${body}\n`);
        }
      : undefined,
  });
  const compress = createCompressor(client, {
    ...(debug ? { debug: (message: string) => writeError(`[压缩] ${message}\n`) } : {}),
    summarizeTimeoutMs: summaryTimeout.timeoutMs,
  });

  const personal = config.workspace === "default";
  const mcp = personal ? { tools: [], notice: undefined, async close() {} } : await loadMcpRuntime({ workspace: config.workspace, env });
  const hooks = personal ? { hooks: [], warnings: [], notice: undefined } : loadHooks({ workspace: config.workspace, env });
  const baseTools = personal ? new ToolRegistry() : createDefaultRegistry(mcp.tools);
  const tools =
    hooks.hooks.length === 0
      ? baseTools
      : new HookedToolRegistry(baseTools, hooks.hooks, {
          onNotice: (notice) => writeError(`[Hook] ${notice.text}\n`),
        });
  const memory = personal ? {text:"", notice:undefined} : loadMemory(config.workspace, env);
  const systemPrompt = personal ? "默认工作区没有项目或资料授权，仅限对话。请用户指定资料。" : buildSystemPrompt({
    workspace: config.workspace,
    toolNames: tools.names(),
    ...(memory.text === "" ? {} : { memory: memory.text }),
  });
  const permissions = createPermissionGate({
    tools,
    workspace: config.workspace,
    mode: "headless",
  });

  try {
    writeError(
      `mewagent ${version} · headless · model: ${config.model} · base-url: ${config.baseUrl}\n`,
    );
    if (mcp.notice !== undefined) {
      writeError(`${mcp.notice}\n`);
    }
    if (summaryTimeout.notice !== undefined) {
      writeError(`${summaryTimeout.notice}\n`);
    }
    if (memory.notice !== undefined) {
      writeError(`${memory.notice}\n`);
    }
    if (hooks.notice !== undefined) {
      writeError(`${hooks.notice}\n`);
    }
    for (const warning of hooks.warnings) {
      writeError(`${warning}\n`);
    }
    await runSessionHooks(hooks.hooks, "session_start", writeError);

  let streamed = "";
  const result = await runAgent({
    llm: client,
    tools,
    workspace: config.workspace,
    messages: [{ role: "user", content: prompt }],
    systemPrompt,
    gate: permissions.gate,
    contextTokens,
    compress,
    onCompress,
    emit: (event) => {
      if (event.type === "assistant_text") {
        streamed += event.delta;
        write(event.delta);
        return;
      }
      if (event.type === "tool_start") {
        writeError(`[工具] ${event.call.name} ${event.call.arguments || "{}"}\n`);
        return;
      }
      if (event.type === "tool_end") {
        const status = event.result.ok ? "成功" : "失败";
        writeError(`[工具结果] ${event.call.name} ${status}（${event.durationMs}ms）\n`);
        if (!event.result.ok) {
          const failure = describeToolFailure(event.result.output);
          writeError(`  ${failure.what}\n`);
          if (failure.next !== null) {
            writeError(`  下一步：${failure.next}\n`);
          }
        }
      }
    },
  });

  if (streamed !== "" && !streamed.endsWith("\n")) {
    write("\n");
  }
  if (streamed === "") {
    writeError("（模型没有返回任何文本）\n");
  }
  if (result.stopReason === "max_steps") {
    writeError(
      `（已达到最大步数 ${result.steps}，已停止）\n` +
        '下一步：回复"继续"让我接着做，或把任务拆小后重发。\n',
    );
  } else if (result.stopReason === "aborted") {
    writeError("（已中断）\n");
  }
  return 0;
  } finally {
    await runSessionHooks(hooks.hooks, "session_end", writeError);
    await mcp.close();
  }
}

async function runSessionHooks(
  hooks: readonly HookDefinition[],
  event: "session_start" | "session_end",
  writeError: (text: string) => void,
): Promise<void> {
  if (hooks.length === 0) {
    return;
  }
  const result = await runHooks(hooks, { event });
  for (const warning of hookFailureWarnings(result)) {
    writeError(`[Hook] ${warning}\n`);
  }
  for (const outcome of result.outcomes) {
    const line = outcome.stderr.trim() === "" ? outcome.stdout.trim() : outcome.stderr.trim();
    if (line !== "") {
      writeError(`[Hook] ${event}：${line.split(/\r?\n/u)[0] ?? ""}\n`);
    }
  }
}

/**
 * CLI 主流程：返回进程退出码（0 成功；2 用法/配置错误；1 未预期错误）。
 * 不调用 `process.exit`，方便测试与被其他入口复用。
 */
export async function main(
  argv: readonly string[],
  deps: MainDeps = {},
): Promise<number> {
  const system = deps.env ?? process.env;
  const cwd = deps.cwd ?? process.cwd();
  const write = deps.write ?? ((text: string) => void process.stdout.write(text));
  const writeError =
    deps.writeError ?? ((text: string) => void process.stderr.write(text));
  const stdinIsTTY = deps.stdinIsTTY ?? Boolean(process.stdin.isTTY);
  const stdoutIsTTY = deps.stdoutIsTTY ?? Boolean(process.stdout.isTTY);

  try {
    const options = parseArgs(argv);

    // --help / --version 先于一切配置校验：不需要 .env、key 或 TTY。
    if (options.help) {
      write(usage(readPackageVersion()));
      return 0;
    }
    if (options.version) {
      write(`${readPackageVersion()}\n`);
      return 0;
    }

    const version = readPackageVersion();
    const personal = options.defaultWorkspace;
    const workspace = personal ? "default" : resolveWorkspacePath(cwd, options.workspace);
    const list = () => personal
      ? inspectApplicationStore(path.join(resolveUserConfigDir(system), "workspaces", "default", "sessions"), "default").list()
      : inspectSessions(workspace);
    if (options.listSessions) {
      let entries: readonly SessionIndexEntry[];
      try {
        entries = list();
      } catch (cause) {
        throw new CliError("无法安全读取会话列表。请检查项目下 .mewcode 的目录、链接及读取权限。", { cause });
      }
      write(formatSessionList(version, workspace, entries));
      return 0;
    }

    const env = readCliEnvironment(personal ? undefined : workspace, system, deps.loadDotEnv);

    // 用户级结构化配置（首次配置向导写入的 config.json）；损坏只警告，不阻断启动。
    let stored: UserConfig = {};
    const storedRead = readUserConfig(env);
    if (storedRead.kind === "loaded") {
      stored = storedRead.config;
    } else if (storedRead.kind === "corrupt") {
      writeError(
        `警告：用户配置文件损坏，已忽略（${storedRead.path}）。\n原因：${storedRead.reason}\n下一步：运行 mewagent --setup 重新生成，或删除该文件后重试。\n`,
      );
    }

    const interactive = !options.print && stdinIsTTY && stdoutIsTTY;
    if (options.setup && !interactive) {
      throw new CliError(
        "--setup 需要交互式终端（TTY）。\n下一步：在 Windows Terminal 等终端里运行 mewagent --setup；非交互场景请改用环境变量或 .env 配置。",
      );
    }

    const missing = findMissingConfig(options, env, stored);
    if (options.setup || (interactive && (missing.model || missing.apiKey))) {
      const existingKey = env.MEWCODE_API_KEY?.trim() || stored.apiKey?.trim() || undefined;
      const initialBaseUrl = (options.baseUrl?.trim() || env.MEWCODE_BASE_URL?.trim() ||
        stored.baseUrl?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, "") || DEFAULT_BASE_URL;
      const initialModel = options.model?.trim() || env.MEWCODE_MODEL?.trim() ||
        stored.model?.trim() || DEFAULT_SUGGESTED_MODEL;
      const wizard = deps.runSetupWizard ?? runSetupWizard;
      const outcome = await wizard({
        version,
        initial: {
          baseUrl: initialBaseUrl,
          model: initialModel,
          hasApiKey: existingKey !== undefined,
        },
        probe: (draft) =>
          probeConnection({
            baseUrl: draft.baseUrl,
            model: draft.model,
            apiKey: draft.apiKey !== "" ? draft.apiKey : (existingKey ?? ""),
            fetchImpl: deps.fetchImpl,
          }),
        onSubmit: (draft) => {
          const toSave: UserConfig = {
            baseUrl: draft.baseUrl,
            model: draft.model,
            ...(draft.apiKey === "" ? {} : { apiKey: draft.apiKey }),
          };
          return saveUserConfig(env, toSave);
        },
      });
      if (outcome.kind === "cancelled") {
        throw new CliError(
          "已取消首次配置向导。\n下一步：重新运行 mewagent 再试；或运行 mewagent --setup；也可以改用环境变量或 .env 配置（见 README）。",
        );
      }
      stored = { ...stored, ...outcome.config };
      if (options.setup) {
        write(
          `配置已保存：${outcome.path}\n下一步：运行 mewagent 开始对话（在任何目录都可以）；想重新配置再运行 mewagent --setup。\n`,
        );
        return 0;
      }
    }

    const config = resolveConfig(options, env, cwd, stored);

    if (!config.print && !(stdinIsTTY && stdoutIsTTY)) {
      throw new CliError(
        '当前不是交互式终端（TTY），无法启动 TUI。\n下一步：在 Windows Terminal 里运行 npm start；非交互场景请加 --print "你的问题"。',
      );
    }

    if (config.print) {
      const prompt =
        config.prompt !== ""
          ? config.prompt
          : readPromptFromStdin(deps, stdinIsTTY);
      if (config.mock) {
        write(formatPrintHeader(version, config, prompt, "mock 离线两轮"));
        await runMockTwoRounds(prompt, write);
        return 0;
      }
      return await runRealHeadless(
        prompt,
        config,
        version,
        write,
        writeError,
        deps,
        env,
      );
    }

    const requested = config.resumeSessionId;
    let id: string | undefined;
    let sessionNotice: string | undefined;
    let title: string | undefined;
    if (!config.newSession) {
      try {
        const entries = list();
        id = requested ?? entries[0]?.id;
        if (requested === "") {
          const pick = entries.length && await (deps.startSessionPicker ?? startSessionPicker)({ version, workspace, sessions: entries });
          id = pick && pick.kind === "selected" ? pick.id : undefined;
          if (!id) sessionNotice = pick ? "已取消恢复会话，已开始新会话" : "没有可恢复的会话，已开始新会话";
        }
        if (!personal && id === "session.json") {
          const migration = listSessions(workspace);
          if (migration.migrationError) throw new Error("旧会话文件损坏或迁移失败。" + migration.migrationError);
          id = migration.migratedId;
          if (!id) throw new Error("旧会话已变更，请重新选择。");
        }
        if (id) {
          const entry = list().find(item => item.id === id);
          if (!entry) throw new Error("指定会话不存在：" + id);
          if (entry.corrupt) throw new Error("会话文件损坏：" + id + "。损坏文件默认不会被覆盖。");
          title = entry.title;
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : "会话读取失败";
        if (requested) throw new CliError(reason + "\n下一步：运行 mewagent --list 查看可用会话 id，或加 --new 另开会话。");
        id = undefined;
        if (/目录|ENOTDIR|EEXIST/.test(reason)) writeError("警告：会话保存失败：" + reason + "\n");
        sessionNotice = "恢复会话失败，已按新会话启动。" + reason;
      }
    }
    const summaryTimeout = resolveSummaryTimeoutEnv(env.MEWCODE_SUMMARY_TIMEOUT_MS);
    const theme = createTheme(resolveThemeMode(env));
    const skillStatus = createSkillStatusController();
    const approvals = terminalApprovals();
    const retryStatus = createRetryStatusController();
    const createClient: Parameters<typeof officialWorkspace>[2]["service"]["createClient"] = (model, retry) => config.mock
      ? personal ? { async chat(_messages, _tools, opts) {
          const content = "MewAgent 离线演示，默认工作区仅按指定范围读取资料。";
          opts?.onText?.(content);
          return { content, toolCalls: [], finishReason: "stop" };
        } } : createMockLlmClient({ chunkDelayMs: readMockDelayMs(env) })
      : createOpenAiLlmClient({
          baseUrl: config.baseUrl, apiKey: config.apiKey, model, fetchImpl: deps.fetchImpl,
          retry: { maxRetries: readRetryMax(env) }, onRetry: info => retry("start", info), onRetryEnd: info => retry("end", info),
        });
    const sources = { workspace, env };
    const memory = () => personal ? { enabled: false, text: "", sources: [], chars: 0, truncated: false, notice: undefined } : loadMemory(workspace, env);
    const skills = () => personal ? { enabled: false, skills: [], notice: undefined } : loadSkills(sources);
    const hooks = personal ? { hooks: [], warnings: [], notice: undefined } : loadHooks(sources);
    const commands = personal ? { commands: [], notice: undefined } : loadCustomCommands(sources);
    const builtin = new Set<string>(SLASH_COMMAND_NAMES);
    const usable = commands.commands.filter(item => !builtin.has(item.name));
    const shadowed = commands.commands.filter(item => builtin.has(item.name)).map(item => "/" + item.name);
    const customCommands = usable.map(({ name, description }) => ({ name, description }));
    const runtime = officialWorkspace(resolveUserConfigDir(env), personal ? { kind: "default" } : {
      kind: "project", root: workspace,
      extensions: { mcp: !isMcpDisabled(env), onNotice: text => writeError(text + "\n") },
    }, {
      service: { defaultModel: env.MEWCODE_MODEL?.trim() || stored.model?.trim() || config.model, apiKey: config.apiKey, createClient },
      session: { contextTokens: readContextTokens(env), onApproval: approvals.receive },
      tuning: { summarizeTimeoutMs: summaryTimeout.timeoutMs,
        debug: readDebugEnabled(env) ? message => writeError("[压缩] " + message + "\n") : undefined },
      sources: { memory: () => memory().text, catalog: () => ({ commands: usable, skills: skills().skills, hooks: hooks.hooks }) },
    });
    let exitCode = 0;
    let discarded: string | undefined;
    try {
      try {
        await runtime.open(id, options.model);
      } catch (cause) {
        throw new CliError((cause instanceof Error ? cause.message : "无法打开会话。") +
          "\n下一步：运行 mewagent --list 查看会话，或用 --new 另开。", { cause });
      }
      const bind = () => runtime.session.subscribe(event => {
        if (event.kind === "save" && (event.status === "failed" || event.status === "conflict")) writeError("警告：会话保存失败：" + event.reason + "\n");
        if (event.kind === "retry") {
          if (event.phase === "start") {
            const { attempt, maxAttempts, delayMs, status } = event;
            retryStatus.report({ attempt, maxAttempts, delayMs, status, reason: status ? "HTTP " + status : "网络错误" });
          } else retryStatus.clear();
        }
        if (event.kind === "approval" && event.phase === "resolved") approvals.resolved(event.requestId);
      });
      bind();
      const { toolNames, mcp } = await runtime.prepare();
      const initial = runtime.session.snapshot();
      const slash: StartTuiOptions["slash"] = (line, _messages, signal) => {
        const command = parseSlash(line);
        if (!command) return;
        const session = runtime.session;
        const view = session.snapshot();
        if (view.activeTurnId) return { kind: "message", text: BUSY_SLASH_MESSAGE };
        if (/^\/attach(?:\s|$)/i.test(line)) {
          if (!personal) return {kind: "message", text:"请在 --default-workspace 中指定只读资料。"};
          const file = attachmentPath(line);
          if (!file) return {kind:"message", text:'用法：/attach "文件或目录的完整路径"'};
          return session.attach(file).then(label => ({kind:"message" as const,text:"本会话只读资料：" + label}),
            (error: Error) => ({kind:"message" as const, text:error.message}));
        }
        if (personal && ["init","memory","skill","mcp"].includes(command.kind))
          return {kind:"message", text:"默认工作区不加载项目。请用 /attach 指定资料，需要开发时请打开项目。"};
        const context: SlashContext = {
          currentModel: view.currentModel ?? config.model,
          clearSession: () => ({ id: runtime.session.snapshot().sessionId, title: "新会话" }),
          switchModel: model => ({ ok: true, model }),
          planMode: () => view.planMode, setPlanMode: enabled => runtime.plan.set(enabled),
          cost: () => ({ ...view.usage, priceInputPerMillion: readPricePerMillion(env, "MEWCODE_PRICE_INPUT"),
            priceOutputPerMillion: readPricePerMillion(env, "MEWCODE_PRICE_OUTPUT") }),
          memory, initMemory: () => initMemoryFile(workspace, env),
          customCommands, expandCommand(name, args) {
            const item = usable.find(command => command.name === name);
            return item && expandCommandTemplate(item.body, args);
          },
          skills, activeSkill: skillStatus.current,
          activateSkill(name) {
            try {
              runtime.setSkill(name);
              if (name) skillStatus.set(name);
              else skillStatus.clear();
              return { ok: true, name, description: skills().skills.find(s => s.name === name)?.description ?? "" };
            } catch {
              return { ok: false, reason: "技能未启用或不存在。请用 /skill 查看可用技能。" };
            }
          },
          mcp: () => mcp ?? { kind: "disabled", configPath: "", servers: [] },
        };
        return sessionCommand(command, session, context, async () => { skillStatus.clear(); bind(); await runtime.prepare(); }, signal);
      };
      await (deps.startTui ?? startTui)({
        version, config: { ...config, model: initial.currentModel ?? config.model },
        get session() { return runtime.session; }, currentSession: () => runtime.session,
        exitControl: {
          prepare: runtime.prepareExit,
          discard(snapshot) {
            if (runtime.session.unsaved() !== snapshot) throw new Error("未保存内容已变化，请重新确认。");
            discarded = runtime.session.snapshot().sessionId;
          },
        },
        submitInput(text, onScope) {
          const file = personal && inputFile(text);
          return file ? runtime.submitFile(text, file, onScope) : runtime.session.submit(text);
        },
        toolNames, approvals, slash, customCommands, theme, skillStatus, retryStatus,
        get planMode() { return runtime.plan; },
        initialMessages: initial.messages, restoredMessageCount: initial.messages.length,
        sessionInfo: id ? { id, title: title ?? "会话" } : undefined, sessionNotice,
        mcpNotice: mcp?.notice, memoryNotice: memory().notice, skillsNotice: skills().notice,
        hooksNotice: [hooks.notice, ...hooks.warnings].filter(Boolean).join("；") || undefined,
        commandsNotice: [commands.notice, shadowed.length && "与内置命令重名，已忽略：" + shadowed.join("、")].filter(Boolean).join("；") || undefined,
        compressNotice: summaryTimeout.notice,
      });
    } finally {
      const result = await runtime.close();
      for (const issue of result.failures) writeError(issue.id + "：" + issue.reason + "\n");
      const remaining = result.unsaved?.filter(item => item.sessionId !== discarded);
      for (const item of remaining ?? []) writeError("这轮对话尚未保存。" + item.reason + "\n");
      if (result.failures.length || remaining?.length) exitCode = 1;
    }
    return exitCode;
  } catch (error) {
    if (error instanceof CliError) {
      writeError(`${error.message}\n`);
      return error.exitCode;
    }
    if (error instanceof LlmHttpError) {
      writeError(`${error.message}\n下一步：${describeHttpStatus(error.status)}\n`);
      return 1;
    }
    if (isNetworkFailure(error) || (error instanceof Error && error.name === "LlmStreamError")) {
      const failure = describeFailure(error);
      writeError(`${failure.what}\n下一步：${failure.next}\n`);
      return 1;
    }
    const message = error instanceof Error ? error.message : String(error);
    writeError(`内部错误：${message}\n下一步：可先重试一次；仍失败请把上面的错误信息与操作步骤反馈给维护者。\n`);
    return 1;
  }
}

// 直接运行时才启动 CLI。比较真实路径而不是字面 URL：
// `npm link` / `npx` 会把 dist/index.js 通过 junction/symlink 暴露出去，
// 此时 process.argv[1] 是链接路径，而 import.meta.url 已被 Node 解析为真实路径。
function isDirectRun(): boolean {
  const entryPath = process.argv[1];
  if (entryPath === undefined) {
    return false;
  }
  try {
    const entryReal = realpathSync(path.resolve(entryPath));
    const moduleReal = realpathSync(fileURLToPath(import.meta.url));
    return path.resolve(entryReal) === path.resolve(moduleReal);
  } catch {
    return pathToFileURL(entryPath).href === import.meta.url;
  }
}

if (isDirectRun()) {
  process.exitCode = await main(process.argv.slice(2));
}
