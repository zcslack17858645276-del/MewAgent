import { setTimeout as delay } from "node:timers/promises";
import { waitForResponse } from "./abort.js";

/** `MEWCODE_RETRY_MAX` 的上限：再多就不是"网络抖动"而是供应商故障了。 */
export const MAX_RETRIES_LIMIT = 5;

export interface RetryPolicy {
  /** 首次之外的额外尝试次数（0 表示关闭重试）。 */
  readonly maxRetries: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  /** 抖动比例，0.2 表示 ±20%。 */
  readonly jitterRatio: number;
  /** 单次等待的硬上限，避免 Retry-After 给出离谱值。 */
  readonly maxSingleWaitMs: number;
  /** 一次 chat 内所有重试等待的总预算，超了立刻失败。 */
  readonly totalBudgetMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxRetries: 2,
  baseDelayMs: 500,
  maxDelayMs: 8_000,
  jitterRatio: 0.2,
  maxSingleWaitMs: 30_000,
  totalBudgetMs: 45_000,
};

export interface RetryAttemptInfo {
  /** 第几次重试（1 起，不含首次尝试）。 */
  readonly attempt: number;
  /** 总共允许的尝试次数（maxRetries + 1）。 */
  readonly maxAttempts: number;
  readonly delayMs: number;
  /** 给用户看的原因，如 "HTTP 429" 或 "网络错误"。 */
  readonly reason: string;
  readonly status?: number;
}

export interface RetryOptions {
  readonly policy?: Partial<RetryPolicy> | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly sleep?: ((delayMs: number) => Promise<void>) | undefined;
  readonly random?: (() => number) | undefined;
  readonly now?: (() => number) | undefined;
  /** 每次决定重试时回调（UI 状态行/headless stderr 都挂这里）。 */
  readonly onRetry?: ((info: RetryAttemptInfo) => void) | undefined;
  readonly onRetryEnd?: (info: RetryAttemptInfo) => void;
  /** 调用方按幂等边界覆盖可重试判定；默认只看错误本身。 */
  readonly isRetryable?: ((error: unknown) => boolean) | undefined;
  /** 放弃前给错误补一句"已重试 N 次"，返回新错误或原错误。 */
  readonly annotate?: ((error: unknown, retries: number) => unknown) | undefined;
  readonly describeError?: ((error: unknown) => string) | undefined;
}

const NETWORK_FAILURE_PATTERN =
  /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE|EHOSTUNREACH|ENETUNREACH|socket hang up|fetch failed|network|terminated/i;

/** 把任意 `MEWCODE_RETRY_MAX` 文本夹到 0–5；非法值回默认 2。 */
export function clampRetryMax(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_RETRY_POLICY.maxRetries;
  }

  return Math.min(MAX_RETRIES_LIMIT, Math.max(0, Math.floor(value)));
}

export function resolveRetryPolicy(partial: Partial<RetryPolicy> = {}): RetryPolicy {
  const number = (value: number | undefined, fallback: number): number =>
    typeof value === "number" && Number.isFinite(value) ? value : fallback;

  const baseDelayMs = Math.max(0, number(partial.baseDelayMs, DEFAULT_RETRY_POLICY.baseDelayMs));

  return {
    maxRetries: clampRetryMax(number(partial.maxRetries, DEFAULT_RETRY_POLICY.maxRetries)),
    baseDelayMs,
    maxDelayMs: Math.max(baseDelayMs, number(partial.maxDelayMs, DEFAULT_RETRY_POLICY.maxDelayMs)),
    jitterRatio: Math.min(1, Math.max(0, number(partial.jitterRatio, DEFAULT_RETRY_POLICY.jitterRatio))),
    maxSingleWaitMs: Math.max(0, number(partial.maxSingleWaitMs, DEFAULT_RETRY_POLICY.maxSingleWaitMs)),
    totalBudgetMs: Math.max(0, number(partial.totalBudgetMs, DEFAULT_RETRY_POLICY.totalBudgetMs)),
  };
}

export function createRetryAbortError(): Error {
  const error = new Error("请求已中断");
  error.name = "AbortError";
  return error;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

/** 只认协议层可重试错误：408/409/425/429/5xx 与典型网络失败。 */
export function isRetryableError(error: unknown): boolean {
  if (isAbortError(error)) {
    return false;
  }

  const status = statusOf(error);
  if (status !== null) {
    if (status === 429 || status === 408 || status === 409 || status === 425) {
      return true;
    }

    // 501/505 之类“能力不支持”重试也没用，但 500–599 里绝大多数是临时故障，
    // 先按 500/502/503/504/529 等统一处理（供应商差异比误判更常见）。
    return status >= 500 && status <= 599;
  }

  if (error instanceof TypeError) {
    return NETWORK_FAILURE_PATTERN.test(error.message);
  }

  if (error instanceof Error) {
    return NETWORK_FAILURE_PATTERN.test(error.message);
  }

  return false;
}

/**
 * 解析 `Retry-After`：既可能是秒数（"2"），也可能是 HTTP 日期。
 * 返回毫秒等待时间；无法解析时返回 null。
 */
export function parseRetryAfter(value: string | null | undefined, nowMs = Date.now()): number | null {
  if (value === null || value === undefined) {
    return null;
  }

  const trimmed = value.trim();
  if (trimmed === "") {
    return null;
  }

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return Math.max(0, Math.round(Number(trimmed) * 1_000));
  }

  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) {
    return null;
  }

  return Math.max(0, at - nowMs);
}

/** 第 retryNumber 次重试（1 起）的等待时间：min(2^n × base, max) ± jitter。 */
export function computeBackoffDelay(
  retryNumber: number,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
  random: () => number = Math.random,
): number {
  const exponent = Math.max(0, retryNumber - 1);
  const base = Math.min(policy.baseDelayMs * 2 ** exponent, policy.maxDelayMs);
  const jitter = 1 + (random() * 2 - 1) * policy.jitterRatio;
  const delay = Math.round(base * jitter);

  return Math.min(policy.maxSingleWaitMs, Math.max(0, delay));
}

/** 给用户看的简短原因（状态行/日志用，不带堆栈）。 */
export function describeRetryReason(error: unknown): string {
  const status = statusOf(error);
  if (status !== null) {
    return `HTTP ${status}`;
  }

  if (error instanceof TypeError) {
    return "网络错误";
  }

  if (error instanceof Error) {
    const firstLine = error.message.split(/\r?\n/, 1)[0]?.trim() ?? "";
    return firstLine === "" ? "请求失败" : truncateText(firstLine, 120);
  }

  return "请求失败";
}

/**
 * 执行 run(attempt)；失败且判定可重试时等待后重试，直到预算/次数用尽。
 * 返回最后一次成功的结果；失败时抛出 annotate 包装后的错误。
 */
export async function withRetry<T>(
  run: (attempt: number) => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const policy = resolveRetryPolicy(options.policy);
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const isRetryable = options.isRetryable ?? isRetryableError;
  const annotate = options.annotate ?? ((error: unknown): unknown => error);
  const describe = options.describeError ?? describeRetryReason;

  const startedAt = now();
  let retries = 0;

  for (;;) {
    throwIfAborted(options.signal);

    try {
      return await waitForResponse(run(retries + 1), options.signal);
    } catch (error: unknown) {
      throwIfAborted(options.signal);
      if (isAbortError(error)) {
        throw error;
      }

      if (!isRetryable(error) || retries >= policy.maxRetries) {
        throw annotate(error, retries);
      }

      const hinted = retryAfterOf(error);
      // Retry-After 也可能给得很离谱：单次等待上限同样适用于它。
      const delayMs = Math.min(
        policy.maxSingleWaitMs,
        hinted ?? computeBackoffDelay(retries + 1, policy, random),
      );
      if (now() - startedAt + delayMs > policy.totalBudgetMs) {
        // 预算用尽：宁可失败也不让用户干等，错误里已带"已重试 N 次"。
        throw annotate(error, retries);
      }

      retries += 1;
      const status = statusOf(error);
      const info: RetryAttemptInfo = {
        attempt: retries,
        maxAttempts: policy.maxRetries + 1,
        delayMs,
        reason: describe(error),
        ...(status === null ? {} : { status }),
      };
      options.onRetry?.(info);
      try {
        throwIfAborted(options.signal);
        if (delayMs > 0) {
          if (options.sleep) await waitForResponse(options.sleep(delayMs), options.signal);
          else await delay(delayMs, undefined, { signal: options.signal });
        }
      } finally {
        options.onRetryEnd?.(info);
      }
    }
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    throw createRetryAbortError();
  }
}

function statusOf(error: unknown): number | null {
  if (typeof error !== "object" || error === null) {
    return null;
  }

  const status = (error as { status?: unknown }).status;
  return typeof status === "number" && Number.isFinite(status) ? status : null;
}

function retryAfterOf(error: unknown): number | null {
  if (typeof error !== "object" || error === null) {
    return null;
  }

  const value = (error as { retryAfterMs?: unknown }).retryAfterMs;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function truncateText(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}
