#!/usr/bin/env node
// MewAgent CLI 入口：参数解析 → 配置校验 → 交互 / headless 分发。
//
// 边界（方案 §3.1）：本文件只做参数与 IO 编排，不直接调 LLM、不读输入循环；
// 交互 TUI 在 src/ui/（S1-4），真实 API 客户端在 src/llm/openai.ts（S1-2）；
// 本文件保证：`--help` / `--version` 可用、缺 key / 未知参数 / 无 TTY 的报错可操作、
// `--print` 走 headless（S1-5：mock 两轮 / 真实 API 流式）、TUI 走交互渲染。

import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { addUsage, runAgent, usageForChat } from "./agent/loop.js";
import type { UsageSummary } from "./agent/loop.js";
import { buildSystemPrompt } from "./agent/prompt.js";
import {
  DEFAULT_BASE_URL,
  DEFAULT_SUGGESTED_MODEL,
  CliError,
  findMissingConfig,
  loadDotEnv,
  parseArgs,
  readPackageVersion,
  readUserConfig,
  resolveConfig,
  resolveEnvFilePaths,
  resolveWorkspacePath,
  saveUserConfig,
  usage,
} from "./config.js";
import type { AppConfig, UserConfig } from "./config.js";
import { createCompressor } from "./context/compress.js";
import type { CompressFn, CompressResult } from "./context/compress.js";
import { initMemoryFile, loadMemory } from "./context/memory.js";
import { loadSkills } from "./context/skills.js";
import type { SkillCatalog } from "./context/skills.js";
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
import { loadMcpRuntime } from "./mcp/runtime.js";
import { createPermissionGate } from "./safety/permissions.js";
import { EMPTY_SESSION_USAGE, createSessionId, inspectSessions, listSessions, loadLatestSession, loadSessionById, saveSession } from "./session/store.js";
import type { SessionIndexEntry, SessionLoadResult } from "./session/store.js";
import type { Gate, LlmClient, Message, ToolResult } from "./types.js";
import { createDefaultRegistry } from "./tools/index.js";
import { HookedToolRegistry } from "./tools/hooked-registry.js";
import { ToolRegistry } from "./tools/registry.js";
import { createSubagentTool } from "./tools/subagent.js";
import type { HookNotice } from "./tools/hooked-registry.js";
import type { RunAgentTurn, SessionHeaderInfo } from "./ui/App.js";
import { createApprovalController } from "./ui/approval.js";
import { createHookStatusController } from "./ui/hook-status.js";
import {
  SLASH_COMMAND_NAMES,
  createSlashContext,
  createSlashModelController,
  executeSlash,
  parseSlash,
} from "./ui/commands.js";
import type {
  CompactRunResult,
  CostSnapshot,
  McpSnapshot,
  SkillActivateResult,
  SlashOutcome,
} from "./ui/commands.js";
import { expandCommandTemplate, loadCustomCommands } from "./commands/custom.js";
import { runSetupWizard } from "./ui/start-setup.js";
import type { SetupOutcome, SetupWizardRequest } from "./ui/start-setup.js";
import { startSessionPicker } from "./ui/start-session-picker.js";
import type { SessionPickResult, StartSessionPickerOptions } from "./ui/start-session-picker.js";
import { startTui } from "./ui/start-tui.js";
import type { StartTuiOptions } from "./ui/start-tui.js";
import { createRetryStatusController, formatRetryStatus } from "./ui/retry-status.js";
import { createSkillStatusController } from "./ui/skill-status.js";
import { createPlanModeController, createPlanModeGate } from "./agent/plan-mode.js";
import { createSubagentStatusController } from "./ui/subagent-status.js";
import { createCompressStatusController } from "./ui/compress-status.js";
import { createTheme, resolveThemeMode } from "./ui/theme.js";
import { probeConnection } from "./setup/probe.js";

/** 入口依赖（测试注入用）：默认全部走真实 `process` / 文件系统。 */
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
  loadDotEnv?: (envPath: string) => void;
  /** 交互 TUI 启动钩子；测试注入假实现，避免真的进入 Ink 渲染。 */
  startTui?: (options: StartTuiOptions) => Promise<void>;
  /** 会话选择器钩子（V2-2-3）；测试注入假实现，避免真的进入 Ink 渲染。 */
  startSessionPicker?: (options: StartSessionPickerOptions) => Promise<SessionPickResult>;
  /** 首启配置向导钩子；测试注入假实现，避免真的进入 Ink 渲染。 */
  runSetupWizard?: (request: SetupWizardRequest) => Promise<SetupOutcome>;
  /** 真实 API 的 fetch 注入；测试用假 SSE 流，避免联网。 */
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

/**
 * S0-4 的两轮驱动骨架：只负责“调 mock → 回填占位工具结果 → 再调 mock”。
 * 真正的 Agent Loop（多轮、Gate、真实工具执行）在 S2 接入，这里不重复实现。
 */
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
      output: `（S0-4 占位工具结果：${call.name} 将在 S2 实现）`,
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
      '缺少 prompt。\n下一步：用 --print "你的问题" 直接传入；或从 stdin 管道输入，例如 echo "你的问题" | npm run dev -- --print。',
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

/**
 * 读取 mock 慢速流式的块间延迟（毫秒）。仅交互 TUI 使用，供手工验收"流式观感/生成中中断"；
 * 未设置或非法值一律回落到 0（一次性发出），保持自动化测试与 --print 的确定性。
 */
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

/**
 * 读取上下文窗口大小（token）。默认 {@link DEFAULT_CONTEXT_TOKENS}；
 * `MEWCODE_CONTEXT_TOKENS` 可覆盖（小窗口便于手工观察压缩，S3-4 B 级验收）。
 */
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

/**
 * 读取每百万 token 的单价（`MEWCODE_PRICE_INPUT` / `MEWCODE_PRICE_OUTPUT`，单位美元）。
 *
 * V3-2-2 / D5：不内置供应商价格，只认用户显式配置；必须为正的有限数，否则视为未配置。
 */
function readPricePerMillion(env: NodeJS.ProcessEnv, name: string): number | undefined {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * 压缩统计回调：只在 `MEWCODE_DEBUG=1` 时输出，且只报告"真的发生了压缩"的情况，
 * 满足 S3-4 B 级第 3 项「观察压缩前后 token 估算」。
 */
function createCompressionReporter(
  debug: boolean,
  writeError: (text: string) => void,
): ((info: CompressResult) => void) | undefined {
  if (!debug) {
    return undefined;
  }
  return (info) => {
    // V2-1-3：摘要策略即使丢了 0 轮也要报告（说明摘要真的发生了）；纯 drop 只在有损失时报告。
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

/** `--list` 的非交互输出：表头 + 每行一个会话（索引已按 updatedAt 倒序）。 */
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

/** 把 HTTP 状态码翻译成"下一步怎么做"的映射在 `errors.ts` 里（S4-1 起 UI 与 headless 共用）。 */

/**
 * S1-5 / S3-1 的 headless 真实链路：Agent Loop + 只读工具 + headless 权限闸。
 *
 * stdout 只放模型文本（便于管道/重定向）；诊断、工具状态与错误都走 stderr。
 * headless 规则：只读工具放行；写文件 / bash / 危险命令由 `permissions.ts` 直接拒绝，
 * 拒绝原因回填给模型让它换方案（S3-1 验收第 8 条）。
 */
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
  // V3-2-4：摘要超时可配（MEWCODE_SUMMARY_TIMEOUT_MS，夹取 500–120000ms）。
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
  // V2-1-3：headless 也走滚动摘要（进程内只有一轮，仍复用同一个压缩器语义）。
  const compress = createCompressor(client, {
    ...(debug ? { debug: (message: string) => writeError(`[压缩] ${message}\n`) } : {}),
    // V3-2-4：超时来自环境变量（已夹取）；headless 没有状态行，提示直接走 stderr。
    summarizeTimeoutMs: summaryTimeout.timeoutMs,
  });

  // V2-4-4：加载 MCP server 并把工具注册进同一个 registry；坏配置/连接失败只降级，不影响本地 6 工具。
  const mcp = await loadMcpRuntime({ workspace: config.workspace, env });
  // V4-3-2：Hook 启动时读一次；没有 hook 时保持原始 registry（零额外开销）。
  const hooks = loadHooks({ workspace: config.workspace, env });
  const baseTools = createDefaultRegistry(mcp.tools);
  const tools =
    hooks.hooks.length === 0
      ? baseTools
      : new HookedToolRegistry(baseTools, hooks.hooks, {
          onNotice: (notice) => writeError(`[Hook] ${notice.text}\n`),
        });
  // V3-2-5：跨会话记忆在启动时读一次（截断/读失败提示只出现一次），headless 只有一轮。
  const memory = loadMemory(config.workspace, env);
  const systemPrompt = buildSystemPrompt({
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
    // V2-4-4：MCP 状态（未配置/已关闭时不打印，避免噪音）。
    if (mcp.notice !== undefined) {
      writeError(`${mcp.notice}\n`);
    }
    // V3-2-4：摘要超时配置被夹取/非法回落时提示一次，避免"配了但没生效"。
    if (summaryTimeout.notice !== undefined) {
      writeError(`${summaryTimeout.notice}\n`);
    }
    // V3-2-5：memory.md 被截断或读取失败时提示一次；不静默丢弃。
    if (memory.notice !== undefined) {
      writeError(`${memory.notice}\n`);
    }
    // V4-3-2：Hook 配置问题与「项目级扩展»警告都提示一次。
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
          // S4-1：失败时连"下一步"一起打出来，headless 用户也能自己修。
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
    // V4-3-2：会话结束钩子在关闭 MCP 之前跑，脚本仍能看到完整运行时状态。
    await runSessionHooks(hooks.hooks, "session_end", writeError);
    // V2-4-4：headless 是一轮进程，退出前关闭 MCP 子进程，避免孤儿进程（V2-4-5 验收）。
    await mcp.close();
  }
}

/**
 * 跑 session_start / session_end 钩子（V4-3-2）。
 *
 * 这两类事件没有工具名可 match，失败也只告警：hook 是旁路能力，不能影响主流程。
 */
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
  const env = deps.env ?? process.env;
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
    if (options.listSessions) {
      const workspace = resolveWorkspacePath(cwd, options.workspace);
      write(formatSessionList(version, workspace, inspectSessions(workspace)));
      return 0;
    }

    // 两种加载器都只填未定义项，因此按优先级从高到低加载。
    const loadEnv = deps.loadDotEnv ?? loadDotEnv;
    for (const envPath of resolveEnvFilePaths(cwd, env)) {
      // 与 resolveConfig 的 firstNonEmpty 一致，空值不能挡住下一层。
      for (const key of ["MEWCODE_MODEL", "MEWCODE_BASE_URL", "MEWCODE_API_KEY"]) {
        if (env[key]?.trim() === "") delete env[key];
      }
      loadEnv(envPath);
    }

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
      const existingKey =
        (env.MEWCODE_API_KEY ?? "").trim() !== ""
          ? env.MEWCODE_API_KEY?.trim()
          : stored.apiKey;
      const initialBaseUrl =
        (
          options.baseUrl ??
          env.MEWCODE_BASE_URL ??
          stored.baseUrl ??
          DEFAULT_BASE_URL
        )
          .trim()
          .replace(/\/+$/, "") || DEFAULT_BASE_URL;
      const initialModel =
        (options.model ?? env.MEWCODE_MODEL ?? stored.model)?.trim() ||
        DEFAULT_SUGGESTED_MODEL;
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
        '当前不是交互式终端（TTY），无法启动 TUI。\n下一步：在 Windows Terminal 里运行 npm run dev；非交互场景请加 --print "你的问题"。',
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

    // V2-2-1：启动时恢复最近一次更新的会话（`--new` 跳过）；损坏时按新会话启动并提示原因。
    // V2-2-2：`--resume <id>` 直接恢复指定会话。
    // V2-2-3：`--resume` 无 id 时先弹会话选择器；空列表或取消则按新会话启动。
    let session: SessionLoadResult;
    let sessionNotice: string | undefined;
    if (config.resumeSessionId === undefined) {
      session = loadLatestSession(config.workspace, { forceNew: config.newSession });
      if (session.kind === "corrupt") {
        sessionNotice = `会话文件损坏，已按新会话启动（${session.reason}）`;
      } else if (session.kind === "not_found") {
        sessionNotice = `指定会话不存在，已按新会话启动（${session.id}）`;
      }
    } else if (config.resumeSessionId === "") {
      const listed = listSessions(config.workspace);
      if (listed.sessions.length === 0) {
        session = loadLatestSession(config.workspace, { forceNew: true });
        sessionNotice = "（没有可恢复的会话，已开始新会话）";
      } else {
        const pick = deps.startSessionPicker ?? startSessionPicker;
        const picked = await pick({
          version,
          workspace: config.workspace,
          sessions: listed.sessions,
        });
        if (picked.kind === "cancelled") {
          session = loadLatestSession(config.workspace, { forceNew: true });
          sessionNotice = "（已取消恢复会话，已开始新会话）";
        } else {
          session = loadSessionById(config.workspace, picked.id);
          if (session.kind === "not_found" || session.kind === "corrupt") {
            // 选择器已阻止进入损坏条目；这里只兜底「选完到加载之间文件被改坏」的竞态：
            // 按新会话启动并给出原因，不让一个坏文件把整个启动流程打断。
            const reason = session.kind === "not_found" ? "会话不存在" : session.reason;
            session = loadLatestSession(config.workspace, { forceNew: true });
            sessionNotice = `恢复会话失败，已按新会话启动（${picked.id}：${reason}）`;
          }
        }
      }
    } else {
      session = loadSessionById(config.workspace, config.resumeSessionId);
      if (session.kind === "not_found") {
        throw new CliError(
          `指定会话不存在：${config.resumeSessionId}\n下一步：运行 npm run dev -- --list 查看可用会话 id；或加 --new 开始新会话。`,
        );
      }
      if (session.kind === "corrupt") {
        throw new CliError(
          `会话文件损坏：${config.resumeSessionId}\n原因：${session.reason}\n下一步：运行 npm run dev -- --list 查看其它会话；损坏文件默认不会被覆盖。`,
        );
      }
    }
    const initialMessages = session.kind === "loaded" ? session.messages : [];
    const restoredMessageCount = session.kind === "loaded" ? session.messages.length : 0;
    // V2-2-1：新会话首次保存时才生成 id；之后每轮写回同一个文件。
    let sessionId: string | undefined = session.kind === "loaded" ? session.id : undefined;
    let sessionCreatedAt: string | undefined =
      session.kind === "loaded" ? session.createdAt : undefined;
    // V2-1-4：会话文件里的摘要与覆盖轮数决定压缩器重启后的滚动起点。
    let summaryState: { summary: string; summarizedTurns: number } = {
      summary: session.kind === "loaded" ? (session.summary ?? "") : "",
      summarizedTurns: session.kind === "loaded" ? (session.summarizedTurns ?? 0) : 0,
    };
    // V2-1-3：压缩器在进程内只建一次，闭包里的 previousSummary 才能在多轮间滚动合并。
    const tuiDebug = readDebugEnabled(env);
    // V3-2-4：摘要超时（MEWCODE_SUMMARY_TIMEOUT_MS）与压缩状态桥；弱网下可调大超时。
    const summaryTimeout = resolveSummaryTimeoutEnv(env["MEWCODE_SUMMARY_TIMEOUT_MS"]);
    const compressStatus = createCompressStatusController();
    // V3-2-7：主题在入口解析一次（MEWCODE_THEME=plain / NO_COLOR），UI 只认 token。
    const theme = createTheme(resolveThemeMode(env));
    // V3-1：重试提示需要跨客户端重建（/model）保留，因此控制器在 Client 之外创建。
    const retryStatus = createRetryStatusController();
    // V4-2-2：技能激活状态跨轮保留（/model 重建客户端也不丢），/clear 时清空。
    const skillStatus = createSkillStatusController();
    // V4-5-1：计划模式按"本次运行"生效，不写会话文件；prompt 与权限闸都读它。
    const planMode = createPlanModeController();
    const retryMax = readRetryMax(env);
    // V3-2-3：用量口径改为「本会话累计」——恢复会话时从文件里的 usage 续算，新会话从零开始。
    const savedUsage = session.kind === "loaded" ? session.usage : undefined;
    let costTotals: UsageSummary = savedUsage ?? EMPTY_SESSION_USAGE;
    let subagentTotals = savedUsage?.subagent ?? EMPTY_SESSION_USAGE;
    let sessionGeneration = 0;
    const priceInput = readPricePerMillion(env, "MEWCODE_PRICE_INPUT");
    const priceOutput = readPricePerMillion(env, "MEWCODE_PRICE_OUTPUT");
    // V2-3-2：模型控制器负责按当前模型创建/重建 LlmClient；
    // mock 与真实客户端走同一工厂，/model 切换时由 onModelChanged 重建压缩器。
    const createClient = (model: string): LlmClient =>
      config.mock
        ? createMockLlmClient({ chunkDelayMs: readMockDelayMs(env) })
        : createOpenAiLlmClient({
            baseUrl: config.baseUrl,
            apiKey: config.apiKey,
            model,
            fetchImpl: deps.fetchImpl,
            retry: { maxRetries: retryMax },
            onRetry: retryStatus.report,
          });
    // V2-2-4：/clear 开新会话时摘要状态要一起重置，因此压缩器改为可重建。
    const buildCompressor = (
      state: { summary: string; summarizedTurns: number },
      llm: LlmClient,
      manual = false,
    ): CompressFn =>
      createCompressor({
        async chat(messages, tools, options) {
          const generation = sessionGeneration;
          const result = await llm.chat(messages, tools, options);
          // 只在实际摘要请求完成时计费，复用摘要不会经过这里。
          if (generation === sessionGeneration && !options?.signal?.aborted) {
            costTotals = addUsage(costTotals, usageForChat(messages, result));
          }
          return result;
        },
      }, {
        ...(tuiDebug ? { debug: (message: string) => writeError(`[压缩] ${message}\n`) } : {}),
        summarizeTimeoutMs: summaryTimeout.timeoutMs,
        manual,
        injectSummaryWhenUnderBudget: true,
        ...(state.summary !== "" ? { previousSummary: state.summary } : {}),
        ...(state.summarizedTurns > 0 ? { initialCoveredTurns: state.summarizedTurns } : {}),
        onSummaryChange: (next) => {
          if (!manual) summaryState = next;
        },
      });
    let client: LlmClient;
    let compress: CompressFn;
    const modelController = createSlashModelController({
      initialModel: config.model,
      createClient,
      onModelChanged: (_model, nextClient) => {
        client = nextClient;
        compress = buildCompressor(summaryState, nextClient);
      },
    });
    client = modelController.client;
    compress = buildCompressor(summaryState, client);
    // V2-2-4：header 展示当前会话；新会话（未落盘）时先显示占位文案。
    const sessionInfo: SessionHeaderInfo | undefined =
      session.kind === "loaded" ? { id: session.id, title: session.title } : undefined;
    // S2-7：TUI 不再直接调 LLM，而是注入"跑一轮 Agent Loop"的函数；
    // UI 只消费 AgentEvent（assistant_text / tool_start / tool_end / turn_end）。
    // V2-4-4：加载 MCP server 并把工具注册进同一个 registry；坏配置/连接失败只降级，不影响本地 6 工具。
    const mcp = await loadMcpRuntime({ workspace: config.workspace, env });
    // V4-3-2：Hook 启动时读一次；没有 hook 时保持原始 registry（零额外开销）。
    const hooks = loadHooks({ workspace: config.workspace, env });
    const hookStatus = createHookStatusController();
    const baseTools = createDefaultRegistry(mcp.tools);
    // V4-4-2：子代理工具先注册、Hook 后包一层——子代理内部工具走未包装的 baseTools，
    // 因此内部调用不触发工具钩子（ADR-0003），而子代理本身仍受钩子与权限闸约束。
    let permissionGate: Gate | undefined;
    let currentTurnSignal: AbortSignal | undefined;
    const subagentStatus = createSubagentStatusController();
    const subagentTool = createSubagentTool({
      // 注册表跨轮复用，派发时再取 /model 当前选中的客户端。
      get llm() { return modelController.client; },
      baseTools,
      // 惰性求值：每轮主提示词可能随 memory/skill 变化，派发时才生成。
      systemPrompt: () => buildTurnSystemPrompt(),
      gate: async (call) =>
        permissionGate === undefined
          ? { allow: false, reason: "权限闸尚未就绪。" }
          : permissionGate(call),
      getSignal: () => currentTurnSignal,
      contextTokens: readContextTokens(env),
      onUsage: (usage) => {
        costTotals = addUsage(costTotals, usage);
        subagentTotals = addUsage(subagentTotals, usage);
      },
      onProgress: (phase) => {
        if (phase === "start") {
          subagentStatus.start();
        } else {
          subagentStatus.end();
        }
      },
    });
    const localTools = new ToolRegistry([
      ...baseTools.names().map((name) => {
        const tool = baseTools.get(name);
        if (tool === undefined) {
          throw new Error(`内部错误：工具 ${name} 不存在。`);
        }
        return tool;
      }),
      subagentTool,
    ]);
    const tools =
      hooks.hooks.length === 0
        ? localTools
        : new HookedToolRegistry(localTools, hooks.hooks, {
            onNotice: (notice: HookNotice) => hookStatus.report(notice),
          });
    // 启动提示合并成一条：配置问题在前，项目级扩展警告在后（ADR-0003 要求显式提示）。
    const hooksNotice = [...(hooks.notice === undefined ? [] : [hooks.notice]), ...hooks.warnings].join("；");
    // V3-2-5：启动时读一次记忆，既用于首轮 prompt，也用于把截断/读失败提示带进 TUI。
    const memory = loadMemory(config.workspace, env);
    // V4-2-2：启动时读一次技能清单（提示用）；激活后的正文每轮重读，便于编辑后下一轮生效。
    const skills = loadSkills({ workspace: config.workspace, env });
    let activeSkillName: string | null = null;
    // V4-1-1/V4-1-2：启动时加载一次自定义命令；内置同名一律让路（内置优先），冲突进一次性提示。
    const customCommands = loadCustomCommands({ workspace: config.workspace, env });
    const builtinCommandNames = new Set<string>(SLASH_COMMAND_NAMES);
    const usableCommands = customCommands.commands.filter(
      (command) => !builtinCommandNames.has(command.name),
    );
    const shadowedNames = customCommands.commands
      .filter((command) => builtinCommandNames.has(command.name))
      .map((command) => `/${command.name}`);
    const commandsNotice = [
      customCommands.notice,
      shadowedNames.length === 0
        ? undefined
        : `自定义命令与内置命令重名，已忽略：${shadowedNames.join("、")}`,
    ]
      .filter((part): part is string => part !== undefined && part !== "")
      .join("；");
    const customCommandInfos = usableCommands.map((command) => ({
      name: command.name,
      description: command.description,
    }));
    const expandCustomCommand = (name: string, args: readonly string[]): string | undefined => {
      const command = usableCommands.find((candidate) => candidate.name === name);
      return command === undefined ? undefined : expandCommandTemplate(command.body, args);
    };
    const buildTurnSystemPrompt = (): string => {
      // 每轮重读：`/init` 生成或用户编辑 memory.md 后，下一轮立即生效（plan D12）。
      const current = loadMemory(config.workspace, env);
      // V4-2-2：技能正文同样每轮重读；技能被删除时静默跳过注入，状态行仍保留激活名。
      const currentSkill =
        activeSkillName === null
          ? undefined
          : loadSkills({ workspace: config.workspace, env }).skills.find(
              (skill) => skill.name === activeSkillName,
            );
      return buildSystemPrompt({
        workspace: config.workspace,
        toolNames: tools.names(),
        ...(current.text === "" ? {} : { memory: current.text }),
        ...(currentSkill === undefined
          ? {}
          : { skill: { name: currentSkill.name, body: currentSkill.body } }),
        ...(planMode.current() ? { planMode: true } : {}),
      });
    };
    // S3-2：交互审批桥——gate 的 ask 挂起，App 渲染 ApprovalPrompt，按键后 respond。
    const approvals = createApprovalController();
    const permissions = createPermissionGate({
      tools,
      workspace: config.workspace,
      mode: "interactive",
      ask: approvals.ask,
    });
    // V4-5-2：计划模式下拦截写类工具（只读工具仍走原闸门做路径/危险命令检查），
    // 拦截发生在 ask 之前，因此不会弹审批。
    const planAwareGate = createPlanModeGate(permissions.gate, tools, () => planMode.current());
    // 子代理工具在构造期就拿不到 gate（gate 依赖含该工具的 registry），用一次性赋值补上。
    permissionGate = planAwareGate;
    const runTurn: RunAgentTurn = async (messages, { signal, emit, onFailure }) => {
      // 子代理的 signal 从当前轮取：Esc/Ctrl+C 取消主循环时子代理也停。
      currentTurnSignal = signal;
      try {
        const result = await runAgent({
        llm: client,
        tools,
        workspace: config.workspace,
        messages: [...messages],
        systemPrompt: buildTurnSystemPrompt(),
        signal,
        emit,
        gate: planAwareGate,
        onFailure: (completed, usage) => {
          costTotals = addUsage(costTotals, usage);
          onFailure?.(completed);
        },
        contextTokens: readContextTokens(env),
        compress,
        onCompress: createCompressionReporter(readDebugEnabled(env), writeError),
        // V3-2-4：压缩开始/结束驱动状态行；结束结果由 App 决定是否写成系统消息。
        onCompressPhase: (phase, info) => {
          if (phase === "start") {
            compressStatus.start();
            return;
          }
          compressStatus.end(info);
        },
      });
      // V3-2-2：把本轮用量累加进会话总量；纯中断（无 usage）不计。
      // V4-4-2：子代理的用量在 onUsage 里已经累加，这里只收主循环的部分。
      const usage = result.usage;
      if (usage !== undefined) {
        costTotals = addUsage(costTotals, usage);
      }
      return result;
      } finally {
        currentTurnSignal = undefined;
      }
    };
    const persistMessages = (messages: readonly Message[]): SessionHeaderInfo | undefined => {
      const saved = saveSession(config.workspace, modelController.currentModel, messages, {
        ...(sessionId !== undefined ? { id: sessionId } : {}),
        ...(sessionCreatedAt !== undefined ? { createdAt: sessionCreatedAt } : {}),
        ...(summaryState.summary !== ""
          ? {
              summary: summaryState.summary,
              summarizedTurns: summaryState.summarizedTurns,
            }
          : {}),
        // V3-2-3：会话级用量随每轮落盘；恢复会话时 /cost 能接着显示历史累计。
        usage: subagentTotals.totalTokens > 0 ? { ...costTotals, subagent: subagentTotals } : costTotals,
      });
      if (!saved.ok) {
        writeError(`警告：会话保存失败：${saved.reason}\n`);
        return undefined;
      }
      // 首次保存返回新会话 id；后续轮次继续写同一个文件；返回值供 UI 更新 header/提示。
      sessionId = saved.id;
      sessionCreatedAt = saved.createdAt;
      return { id: saved.id, title: saved.title };
    };
    // V2-2-4：/clear 清空上下文并开新会话（旧会话文件保留；下一次保存写到新文件）。
    // V3-2-3：新会话是新账本，用量归零（旧会话累计已写在旧文件里）。
    const startNewSession = (): SessionHeaderInfo => {
      permissions.resetSession();
      sessionId = createSessionId();
      sessionCreatedAt = undefined;
      summaryState = { summary: "", summarizedTurns: 0 };
      sessionGeneration++;
      costTotals = EMPTY_SESSION_USAGE;
      subagentTotals = EMPTY_SESSION_USAGE;
      // V4-2-2：新会话不继承旧会话激活的技能。
      activeSkillName = null;
      skillStatus.clear();
      compress = buildCompressor(summaryState, client);
      return { id: sessionId, title: "新会话" };
    };
    // V2-3-2：slash 执行器。V2-3-3 起 App 在提交前调用；命中时不会进入 runTurn。
    // V3-2-2：/cost 只读快照；金额只在两个价格都配置时才显示（D5）。
    const buildCostSnapshot = (): CostSnapshot => ({
      ...costTotals,
      subagent: { ...subagentTotals },
      ...(priceInput !== undefined ? { priceInputPerMillion: priceInput } : {}),
      ...(priceOutput !== undefined ? { priceOutputPerMillion: priceOutput } : {}),
    });
    // 手动摘要先在独立压缩器中计算，成功且会话仍有效时才提交。
    const compactMessages = async (
      messages: readonly Message[],
      signal?: AbortSignal,
    ): Promise<CompactRunResult | undefined> => {
      const active = compress;
      const previousCost = costTotals;
      const manual = buildCompressor(summaryState, client, true);
      const result = await manual(messages, readContextTokens(env), signal);
      signal?.throwIfAborted();
      if (active !== compress) return undefined;
      if (result.summary === undefined || result.summarizedTurns === 0) {
        // 空摘要不会触发 UI 的成功保存，但已完成请求的用量仍需随原历史落盘。
        if (costTotals !== previousCost) persistMessages(messages);
        return undefined;
      }
      summaryState = { summary: result.summary, summarizedTurns: result.droppedTurns };
      compress = buildCompressor(summaryState, client);
      return {
        droppedTurns: result.droppedTurns,
        keptTurns: result.keptTurns,
        summarizedTurns: result.summarizedTurns,
        beforeTokens: result.beforeTokens,
        afterTokens: result.afterTokens,
        messages,
      };
    };
    const buildMcpSnapshot = (): McpSnapshot => ({
      kind: mcp.kind,
      configPath: mcp.configPath,
      ...(mcp.notice === undefined ? {} : { notice: mcp.notice }),
      servers: mcp.servers.map((server) => ({
        name: server.name,
        transport: server.transport,
        status: server.status,
        toolCount: server.toolCount,
        toolNames: server.toolNames,
        ...(server.error === undefined ? {} : { error: server.error }),
        ...(server.headerMasks === undefined ? {} : { headerMasks: server.headerMasks }),
      })),
    });
    const buildSkillCatalog = (): SkillCatalog => loadSkills({ workspace: config.workspace, env });
    // V4-2-2：/skill <name> 每次激活都重读磁盘，校验名字后再改状态；失败原因带可用名单。
    const activateSkill = (name: string | null): SkillActivateResult => {
      if (name === null) {
        activeSkillName = null;
        skillStatus.clear();
        return { ok: true, name: null, description: "" };
      }
      const catalog = buildSkillCatalog();
      if (!catalog.enabled) {
        return { ok: false, reason: "技能已关闭（MEWCODE_SKILLS=0），无法激活。" };
      }
      const found = catalog.skills.find((skill) => skill.name === name);
      if (found === undefined) {
        const names = catalog.skills.map((skill) => skill.name);
        const available =
          names.length === 0
            ? "当前没有已加载的技能：把技能放到 ~/.mewcode/skills/<name>/SKILL.md 后重试。"
            : `可用技能：${names.join("、")}`;
        return { ok: false, reason: `没有名为 ${name} 的技能。${available}` };
      }
      activeSkillName = found.name;
      skillStatus.set(found.name);
      return { ok: true, name: found.name, description: found.description };
    };
    const slashContext = createSlashContext(modelController, startNewSession, buildCostSnapshot, {
      memory: () => loadMemory(config.workspace, env),
      initMemory: () => initMemoryFile(config.workspace, env),
      compact: compactMessages,
      mcp: buildMcpSnapshot,
      expandCommand: expandCustomCommand,
      customCommands: customCommandInfos,
      skills: buildSkillCatalog,
      activeSkill: () => activeSkillName,
      activateSkill,
      planMode: () => planMode.current(),
      setPlanMode: (enabled: boolean) => planMode.set(enabled),
    });
    const handleSlash = (
      line: string,
      messages: readonly Message[] = [],
      signal?: AbortSignal,
    ): SlashOutcome | Promise<SlashOutcome> | undefined => {
      const parsed = parseSlash(line);
      return parsed === undefined ? undefined : executeSlash(parsed, slashContext, messages, signal);
    };
    const launchTui = deps.startTui ?? startTui;
    try {
      await runSessionHooks(hooks.hooks, "session_start", writeError);
      await launchTui({
        version,
        config,
        runTurn,
        toolNames: tools.names(),
        approvals,
        initialMessages,
        restoredMessageCount,
        sessionNotice,
        sessionInfo,
        onClearSession: startNewSession,
        persistMessages,
        slash: handleSlash,
        mcpNotice: mcp.notice,
        retryStatus,
        compressStatus,
        compressNotice: summaryTimeout.notice,
        memoryNotice: memory.notice,
        skillsNotice: skills.notice,
        skillStatus,
        hooksNotice: hooksNotice === "" ? undefined : hooksNotice,
        hookStatus,
        subagentStatus,
        planMode,
        commandsNotice,
        customCommands: customCommandInfos,
        theme,
      });
    } finally {
      // V4-3-2：会话结束钩子先跑，再关闭 MCP 子进程。
      await runSessionHooks(hooks.hooks, "session_end", writeError);
      // V2-4-4：TUI 退出（正常/异常）都关闭 MCP 子进程，避免孤儿进程。
      await mcp.close();
    }
    return 0;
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
