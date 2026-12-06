import { spawn } from "node:child_process";

import type { HookDefinition, HookEvent } from "./config.js";

// Hook 执行器只负责"跑脚本 + 收集结果"，不认识工具与 UI；接线放 V4-3-2 的 HookedToolRegistry。
// 语义按 ADR-0003 §2.5：只有 before_tool 的退出码 2 会拦截，其余失败一律降级成告警。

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
  readonly durationMs: number;
  readonly error?: string;
}

export interface HookRunResult {
  readonly outcomes: readonly HookOutcome[];
  readonly blocked: boolean;
  readonly reason?: string;
}

export interface RunHookOptions {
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

export const runHook = (
  hook: HookDefinition,
  payload: HookPayload,
  options: RunHookOptions = {},
): Promise<HookOutcome> => {
  const timeoutMs = hook.timeoutMs ?? options.timeoutMs ?? 5_000;
  const maxOutputBytes = options.maxOutputBytes ?? HOOK_OUTPUT_LIMIT_BYTES;
  const startedAt = Date.now();
  const stdinText = `${JSON.stringify(payload)}\n`;

  return new Promise<HookOutcome>((resolve) => {
    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let timedOut = false;
    let settled = false;
    let spawnError: string | undefined;

    const child = spawn(hook.command, {
      shell: true,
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

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);

    const finish = (code: number | null, signal: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const blocked = !timedOut && code === 2 && hook.event === "before_tool";
      const ok = !timedOut && code === 0 && spawnError === undefined;
      const base: HookOutcome = {
        hook,
        ok,
        blocked,
        code,
        signal,
        stdout: truncateUtf8(stdout, maxOutputBytes).text,
        stderr: truncateUtf8(stderr, maxOutputBytes).text,
        stdoutTruncated: stdoutTruncated || Buffer.byteLength(stdout, "utf8") > maxOutputBytes,
        stderrTruncated: stderrTruncated || Buffer.byteLength(stderr, "utf8") > maxOutputBytes,
        timedOut,
        durationMs: Date.now() - startedAt,
        ...(spawnError === undefined ? {} : { error: spawnError }),
      };
      resolve(base);
    };

    child.on("error", (error) => {
      spawnError = error.message;
      finish(null, null);
    });
    child.on("close", (code, signal) => finish(code, signal));
  });
};

export const describeHookOutcome = (outcome: HookOutcome): string => {
  const target = `${outcome.hook.event}${outcome.hook.match === undefined ? "" : `（match: ${outcome.hook.match}）`}`;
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
