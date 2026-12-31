import { spawn } from "node:child_process";
import { observeExit } from "../tools/process.js";

import type { HookDefinition, HookEvent } from "./config.js";


export const HOOK_OUTPUT_LIMIT_BYTES = 2 * 1024;
export const HOOK_REASON_MAX_CHARS = 500;
export const HOOK_STDOUT_MARKER = "\n…（输出超过 2KB，已截断）";

export interface HookPayload {
  readonly event: HookEvent;
  readonly tool?: { readonly name: string; readonly arguments: unknown };
  readonly result?: { readonly ok: boolean; readonly output: string };
}

export interface HookOutcome {
  readonly hook: HookDefinition;
  readonly ok: boolean;
  readonly blocked: boolean;
  readonly code: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
  readonly timedOut: boolean;
  readonly cancelled?: boolean;
  readonly unconfirmed?: boolean;
  readonly durationMs: number;
  readonly error?: string;
}

export interface HookRunResult {
  readonly outcomes: readonly HookOutcome[];
  readonly blocked: boolean;
  readonly reason?: string;
}

export interface RunHookOptions {
  readonly cwd?: string;
  readonly signal?: AbortSignal;
  readonly isCurrent?: () => boolean;
  readonly timeoutMs?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly maxOutputBytes?: number;
}

const truncateUtf8 = (text: string, maxBytes: number): { text: string; truncated: boolean } => {
  const buffer = Buffer.from(text, "utf8");
  if (buffer.length <= maxBytes) return { text, truncated: false };
  // 按字节切 UTF-8 可能截断多字节字符，解码时忽略尾部残缺字节。
  const sliced = buffer.subarray(0, maxBytes).toString("utf8").replace(/\uFFFD$/u, "");
  return { text: sliced, truncated: true };
};

/** 选出某个事件（以及可选工具名）要跑的 hook，保持配置顺序。 */
export const selectHooks = (
  hooks: readonly HookDefinition[],
  event: HookEvent,
  toolName?: string,
): HookDefinition[] =>
  hooks.filter((hook) => {
    if (hook.event !== event) return false;
    if (hook.match === undefined) return true;
    if (toolName === undefined) return false;
    try {
      return new RegExp(hook.match).test(toolName);
    } catch {
      // 配置阶段已校验正则；这里兜底为"不匹配"，避免一次执行把会话带崩。
      return false;
    }
  });

const truncateReason = (text: string): string => {
  const trimmed = text.trim();
  if (trimmed.length <= HOOK_REASON_MAX_CHARS) return trimmed;
  return `${trimmed.slice(0, HOOK_REASON_MAX_CHARS)}…`;
};

const formatDefaultReason = (hook: HookDefinition): string =>
  `Hook 拒绝执行（${hook.command}）：脚本以退出码 2 结束但未输出原因`;

export const runHook = async (
  hook: HookDefinition,
  payload: HookPayload,
  options: RunHookOptions = {},
): Promise<HookOutcome> => {
  const timeoutMs = hook.timeoutMs ?? options.timeoutMs ?? 5_000;
  const maxOutputBytes = options.maxOutputBytes ?? HOOK_OUTPUT_LIMIT_BYTES;
  const startedAt = Date.now();
  const stdinText = `${JSON.stringify(payload)}\n`;

  let stdout = "";
  let stderr = "";
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let stdoutTruncated = false;
  let stderrTruncated = false;

  const child = spawn(hook.command, {
    shell: true,
    cwd: options.cwd,
    windowsHide: true,
    detached: process.platform !== "win32",
    stdio: ["pipe", "pipe", "pipe"],
    env: options.env ?? process.env,
  });

  const collect = (chunk: Buffer, stream: "stdout" | "stderr"): void => {
    const currentBytes = stream === "stdout" ? stdoutBytes : stderrBytes;
    if (currentBytes >= maxOutputBytes) {
      if (stream === "stdout") stdoutTruncated = true;
      else stderrTruncated = true;
      return;
    }
    const remaining = maxOutputBytes - currentBytes;
    const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
    const text = slice.toString("utf8");
    if (stream === "stdout") {
      stdout += text;
      stdoutBytes += slice.length;
      if (chunk.length > remaining) stdoutTruncated = true;
    } else {
      stderr += text;
      stderrBytes += slice.length;
      if (chunk.length > remaining) stderrTruncated = true;
    }
  };

  child.stdout?.on("data", (chunk: Buffer) => collect(chunk, "stdout"));
  child.stderr?.on("data", (chunk: Buffer) => collect(chunk, "stderr"));
  child.stdin?.on("error", () => {
    // 脚本不读 stdin 时会 EPIPE，属于正常情况。
  });
  child.stdin?.end(stdinText);

  const exit = await observeExit(child, timeoutMs, options.signal);
  const code = exit.exitCode;
  const blocked = !exit.stopped && code === 2 && hook.event === "before_tool";
  return {
    hook, blocked, code, signal: exit.signal,
    ok: !exit.stopped && code === 0 && !exit.spawnError,
    stdout: truncateUtf8(stdout, maxOutputBytes).text,
    stderr: truncateUtf8(stderr, maxOutputBytes).text,
    stdoutTruncated: stdoutTruncated || Buffer.byteLength(stdout, "utf8") > maxOutputBytes,
    stderrTruncated: stderrTruncated || Buffer.byteLength(stderr, "utf8") > maxOutputBytes,
    timedOut: exit.stopped === "timeout",
    cancelled: exit.stopped === "cancel",
    unconfirmed: !!exit.stopped && !exit.verified,
    durationMs: Date.now() - startedAt,
    ...(exit.spawnError ? { error: exit.spawnError.message } : {}),
  };
};

export const describeHookOutcome = (outcome: HookOutcome): string => {
  const target = `${outcome.hook.event}${outcome.hook.match === undefined ? "" : `（match: ${outcome.hook.match}）`}`;
  if (outcome.unconfirmed) return `${target} 无法确认进程退出，结果未知，请核对脚本状态`;
  if (outcome.cancelled) return `${target} 已中断，已核实进程退出`;
  if (outcome.timedOut) return `${target} 超时，已终止`;
  if (outcome.error !== undefined) return `${target} 启动失败：${outcome.error}`;
  if (outcome.code === 0) return `${target} 完成（${outcome.durationMs}ms）`;
  return `${target} 退出码 ${outcome.code ?? "?"}`;
};

/** 跑某个事件的全部 hook；只有 before_tool 的退出码 2 会返回 blocked。 */
export const runHooks = async (
  hooks: readonly HookDefinition[],
  payload: HookPayload,
  options: RunHookOptions = {},
): Promise<HookRunResult> => {
  const selected = selectHooks(hooks, payload.event, payload.tool?.name);
  const outcomes: HookOutcome[] = [];
  for (const hook of selected) {
    if (options.signal?.aborted || (options.isCurrent && !options.isCurrent())) break;
    const outcome = await runHook(hook, payload, options);
    outcomes.push(outcome);
    // 已被拒绝就不必再跑后续 hook：结果已定，再执行只是额外开销。
    if (outcome.blocked) break;
  }
  const blocker = outcomes.find((outcome) => outcome.blocked);
  if (blocker === undefined) return { outcomes, blocked: false };
  const reason = truncateReason(blocker.stderr) || formatDefaultReason(blocker.hook);
  return { outcomes, blocked: true, reason };
};

export const hookFailureWarnings = (result: HookRunResult): string[] =>
  result.outcomes
    .filter((outcome) => !outcome.ok && !outcome.blocked)
    .map((outcome) => `Hook 告警：${describeHookOutcome(outcome)}${outcome.stderr.trim() === "" ? "" : `——${truncateReason(outcome.stderr)}`}`);
