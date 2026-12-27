// S1-2 OpenAI 兼容流式客户端：fetch + SSE + text delta + tool_calls 增量聚合 + abort。
//
// 边界（方案 §3.1）：llm 层只负责协议，不执行工具、不读 stdin、不 import Ink。
// 为了可测，fetch 通过参数注入（`fetchImpl`），测试用假流喂 SSE，不碰网络、
// 也不打补丁全局 fetch。
//
// 关键规则（方案 §6.2）：
// - `delta.tool_calls` 按 `index` 聚合；`id` / `function.name` 取第一次出现的非空值；
// - `function.arguments` 字符串累加；
// - 结束时按 index 排序，过滤掉没有 name 的项；
// - 有 tool_calls 时 finishReason 以实际数据为准（有些供应商返回 stop）。

import { toApiMessages } from "../agent/messages.js";
import type {
  LlmChatOptions,
  LlmChatResult,
  LlmClient,
  Message,
  ToolCall,
  ToolSpec,
  Usage,
} from "../types.js";
import { isRetryableError, parseRetryAfter, withRetry } from "./retry.js";
import type { RetryAttemptInfo, RetryPolicy } from "./retry.js";
import { parseSseStream } from "./sse.js";

/** 流式响应里 `delta.tool_calls` 的单片；字段都可能缺失。 */
export interface ToolCallDelta {
  index?: number;
  id?: string;
  function?: {
    name?: string;
    arguments?: string;
  };
}

/** 只声明客户端实际用到的 fetch 形状，便于测试注入假实现。 */
export type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal | undefined;
  },
) => Promise<{
  ok: boolean;
  status: number;
  statusText: string;
  /** 真实 fetch 的 `Response.headers`；V3-1 起用来读 `Retry-After`。 */
  headers?: { get(name: string): string | null } | undefined;
  text(): Promise<string>;
  body: ReadableStream<Uint8Array> | null;
}>;

export interface OpenAiClientConfig {
  /** 例如 `https://api.deepseek.com`；客户端负责拼 `/chat/completions`。 */
  baseUrl: string;
  /** 只在这里使用，绝不写进错误消息或日志。 */
  apiKey: string;
  model: string;
  /** 测试注入；默认用全局 fetch。 */
  fetchImpl?: FetchLike;
  /**
   * 请求发出前的只读调试钩子（`MEWCODE_DEBUG=1` 用）。
   * 传入的是最终请求体字符串：不含 apiKey，可安全打印。
   */
  onRequest?: (info: { url: string; body: string }) => void;
  /**
   * V3-1：重试策略与时钟注入。
   *
   * `sleep` / `random` / `now` 只为测试准备：退避用注入时钟推进，避免单测真的等 500ms；
   * `maxRetries` 来自 `MEWCODE_RETRY_MAX`（0 表示关闭）。
   */
  retry?: {
    maxRetries?: number;
    sleep?: (delayMs: number) => Promise<void>;
    random?: () => number;
    now?: () => number;
    /** 退避/预算的高级调优（测试断言预算与抖动用）；其余字段走默认策略。 */
    policy?: Partial<RetryPolicy>;
  };
  /** V3-1：每次决定重试时回调；UI 状态行与 headless stderr 都挂这里。 */
  onRetry?: (info: RetryAttemptInfo) => void;
}

/** 请求失败（非 2xx）时抛出；UI 据此显示状态码与供应商摘要。 */
export class LlmHttpError extends Error {
  readonly status: number;
  /** V3-1：`Retry-After` 换算成的毫秒数（429 常见）；没有时为 undefined。 */
  retryAfterMs: number | undefined = undefined;

  constructor(status: number, message: string) {
    super(message);
    this.name = "LlmHttpError";
    this.status = status;
  }
}

function createAbortError(): Error {
  const error = new Error("LLM 请求已被中断（AbortSignal）。");
  error.name = "AbortError";
  return error;
}

/** 统一的取消检查；独立成函数，避免调用处被 TS 的 `aborted` 收窄误导。 */
function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw createAbortError();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function truncate(value: string, limit = 400): string {
  return value.length <= limit ? value : `${value.slice(0, limit)}…`;
}

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, "");
}

/**
 * 把流式 `tool_calls` 分片聚合成完整工具调用（纯函数，便于单测）。
 *
 * 分片规则见方案 §6.2：index 稳定、id/name 只取第一次非空、arguments 累加；
 * 最后按 index 排序并丢弃没有 name 的残缺项。
 */
export function aggregateToolCallDeltas(deltas: readonly ToolCallDelta[]): ToolCall[] {
  const byIndex = new Map<number, { id?: string; name?: string; arguments: string }>();

  for (const delta of deltas) {
    const index = typeof delta.index === "number" && delta.index >= 0 ? delta.index : 0;
    let entry = byIndex.get(index);
    if (entry === undefined) {
      entry = { arguments: "" };
      byIndex.set(index, entry);
    }

    if (entry.id === undefined && typeof delta.id === "string" && delta.id !== "") {
      entry.id = delta.id;
    }

    const fn = delta.function;
    if (fn === undefined) continue;
    if (entry.name === undefined && typeof fn.name === "string" && fn.name !== "") {
      entry.name = fn.name;
    }
    if (typeof fn.arguments === "string" && fn.arguments !== "") {
      entry.arguments += fn.arguments;
    }
  }

  const calls: ToolCall[] = [];
  for (const index of [...byIndex.keys()].sort((a, b) => a - b)) {
    const entry = byIndex.get(index);
    if (entry === undefined || entry.name === undefined) continue;
    // 正常响应第一片就带 id；缺失时给个确定性占位值，避免下游拿到空 id。
    calls.push({
      id: entry.id ?? `call_${index}`,
      name: entry.name,
      arguments: entry.arguments,
    });
  }
  return calls;
}

interface DeltaChunk {
  usageOnly?: boolean;
  content: string;
  toolCallDeltas: ToolCallDelta[];
  finishReason: string | null;
  /** V3-2-1：末块（或 `stream_options.include_usage` 追加块）里的用量。 */
  usage?: Usage;
}

/** 单个 token 计数：只接受有限非负数字，其余一律视为缺失。 */
function toTokenCount(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.trunc(value);
}

/**
 * V3-2-1：把供应商的 `usage` 对象换算成契约里的 `Usage`。
 *
 * 只做宽松解析——字段缺失、类型不对、负数都返回 null（调用方当作"没有 usage"），
 * 不因为用量字段有问题就中断整轮对话：文本已经产出，不该被统计字段拖垮。
 * `total_tokens` 缺失时用输入 + 输出补上。
 */
export function toUsage(value: unknown): Usage | null {
  if (!isRecord(value)) return null;
  const promptTokens = toTokenCount(value.prompt_tokens);
  const completionTokens = toTokenCount(value.completion_tokens);
  if (promptTokens === null || completionTokens === null) return null;
  const totalTokens = toTokenCount(value.total_tokens) ?? promptTokens + completionTokens;
  return { promptTokens, completionTokens, totalTokens };
}

function toToolCallDelta(value: unknown): ToolCallDelta | null {
  if (!isRecord(value)) return null;
  const delta: ToolCallDelta = {};
  if (typeof value.index === "number") delta.index = value.index;
  if (typeof value.id === "string") delta.id = value.id;

  const fn = isRecord(value.function) ? value.function : undefined;
  if (fn !== undefined) {
    const functionDelta: NonNullable<ToolCallDelta["function"]> = {};
    if (typeof fn.name === "string") functionDelta.name = fn.name;
    if (typeof fn.arguments === "string") functionDelta.arguments = fn.arguments;
    delta.function = functionDelta;
  }
  return delta;
}

/** 解析一条 `data:` 负载；坏 JSON 直接抛出可读错误（调用方会原样冒泡给 UI）。 */
function readDeltaChunk(payload: string): DeltaChunk {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    throw new Error("流式响应不是合法 JSON。");
  }

  const chunk: DeltaChunk = { content: "", toolCallDeltas: [], finishReason: null };
  if (!isRecord(parsed)) return chunk;
  if (parsed.error != null) {
    const error = isRecord(parsed.error) ? parsed.error : {};
    const message = typeof parsed.error === "string" ? parsed.error : error.message;
    const status = error.status ?? error.code ?? parsed.status;
    throw Object.assign(new Error(typeof message === "string" ? message : "服务返回错误帧"), {
      status: typeof status === "number" ? status : undefined,
    });
  }

  // usage 先解析：它通常出现在 `choices: []` 的独立末块里，不能因为 choices 为空就提前返回。
  const usage = toUsage(parsed.usage);
  if (usage !== null) chunk.usage = usage;

  const choices = parsed.choices;
  if (!Array.isArray(choices)) return chunk;
  if (choices.length === 0) {
    chunk.usageOnly = usage !== null;
    return chunk;
  }
  const first = choices[0];
  if (!isRecord(first)) return chunk;

  if (typeof first.finish_reason === "string" && first.finish_reason !== "") {
    if (first.finish_reason === "error") throw new Error("服务返回异常结束标记。");
    chunk.finishReason = first.finish_reason;
  }

  const delta = isRecord(first.delta) ? first.delta : undefined;
  if (delta === undefined) return chunk;

  if (typeof delta.content === "string" && delta.content !== "") {
    chunk.content = delta.content;
  }
  if (Array.isArray(delta.tool_calls)) {
    for (const raw of delta.tool_calls) {
      const toolCallDelta = toToolCallDelta(raw);
      if (toolCallDelta !== null) chunk.toolCallDeltas.push(toolCallDelta);
    }
  }
  return chunk;
}

async function toHttpError(response: {
  status: number;
  statusText: string;
  text(): Promise<string>;
}, apiKey: string): Promise<LlmHttpError> {
  let detail = "";
  try {
    detail = truncate(await response.text()).trim();
  } catch {
    // 读失败不影响报错本身。
  }
  if (apiKey !== "" && detail.includes(apiKey)) {
    detail = detail.split(apiKey).join("[REDACTED]");
  }
  const statusText = response.statusText === "" ? "" : ` ${response.statusText}`;
  const suffix = detail === "" ? "" : `：${detail}`;
  return new LlmHttpError(
    response.status,
    `LLM 请求失败（HTTP ${response.status}${statusText}）${suffix}`,
  );
}

/**
 * V3-1：放弃前给错误补一句"已重试 N 次"，保留状态码/错误类型
 * （`describeFailure` 与 `isNetworkFailure` 依赖 instanceof 判断）。
 */
function annotateRetryFailure(error: unknown, retries: number): unknown {
  if (retries === 0) return error;
  const note = `（已重试 ${retries} 次后仍失败）`;

  if (error instanceof LlmHttpError) {
    const next = new LlmHttpError(error.status, `${error.message}${note}`);
    next.retryAfterMs = error.retryAfterMs;
    return next;
  }

  if (error instanceof TypeError) {
    return Object.assign(new TypeError(`${error.message}${note}`), { name: error.name });
  }

  if (error instanceof Error) {
    const next = new Error(`${error.message}${note}`);
    next.name = error.name;
    return next;
  }

  return error;
}

/** 创建真实 LLM 客户端；每个实例只绑定配置，不持有请求状态。 */
export function createOpenAiLlmClient(config: OpenAiClientConfig): LlmClient {
  const fetchImpl: FetchLike = config.fetchImpl ?? fetch;
  const endpoint = `${stripTrailingSlashes(config.baseUrl)}/chat/completions`;

  return {
    async chat(
      messages: Message[],
      tools: ToolSpec[],
      opts: LlmChatOptions = {},
    ): Promise<LlmChatResult> {
      const { signal, onText } = opts;
      throwIfAborted(signal);

      const requestBody: Record<string, unknown> = {
        model: config.model,
        messages: toApiMessages(messages),
        stream: true,
        // V3-2-1：让 OpenAI 兼容服务在流末块补一条 usage（DeepSeek 等支持）；
        // 不支持的服务会忽略这个字段，此时 usage 缺省、由上层决定是否估算。
        stream_options: { include_usage: true },
      };
      if (tools.length > 0) requestBody.tools = tools;

      const body = JSON.stringify(requestBody);
      config.onRequest?.({ url: endpoint, body });

      const nowMs = config.retry?.now ?? Date.now;
      // 幂等边界（plan D1）：一旦向 UI 吐过 delta 或收到 tool_calls，重试会重复文本/
      // 重复工具调用；此时再失败就直接把错误交给用户。
      let outputStarted = false;

      const runAttempt = async (): Promise<LlmChatResult> => {
        const response = await fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
            Authorization: `Bearer ${config.apiKey}`,
          },
          body,
          signal,
        });

        if (!response.ok) {
          const error = await toHttpError(response, config.apiKey);
          const retryAfter = response.headers?.get("retry-after") ?? null;
          const hinted = parseRetryAfter(retryAfter, nowMs());
          if (hinted !== null) error.retryAfterMs = hinted;
          throw error;
        }
        if (response.body === null) {
          throw new Error("LLM 响应没有可读取的 body（应返回 text/event-stream）。");
        }

        let content = "";
        let finishReason: string | null = null;
        let usage: Usage | undefined;
        const toolCallDeltas: ToolCallDelta[] = [];

        let done = false;
        let usageTail = false;
        try {
          const stream = parseSseStream(response.body, { signal, onDone: () => { done = true; } });
          for await (const payload of stream) {
            throwIfAborted(signal);
            const chunk = readDeltaChunk(payload);
            usageTail = chunk.usageOnly === true;
            if (chunk.usage !== undefined) usage = chunk.usage;
            if (chunk.content !== "") {
              outputStarted = true;
              content += chunk.content;
              onText?.(chunk.content);
            }
            if (chunk.toolCallDeltas.length > 0) {
              outputStarted = true;
              toolCallDeltas.push(...chunk.toolCallDeltas);
            }
            if (chunk.finishReason !== null) finishReason = chunk.finishReason;
          }
          // 部分兼容服务以独立用量帧结束，既无 finish_reason 也无 [DONE]。
          if (!done && !usageTail && finishReason === null) throw new Error("响应流提前结束。");
        } catch (error) {
          throwIfAborted(signal);
          const detail = error instanceof Error ? error.message : String(error);
          const safe = config.apiKey ? detail.replaceAll(config.apiKey, "[REDACTED]") : detail;
          const message = `回答未完成，流式响应出错：${truncate(safe)}`;
          const failure = error instanceof TypeError ? new TypeError(message) : new Error(message);
          failure.name = "LlmStreamError";
          throw Object.assign(failure, { status: isRecord(error) ? error.status : undefined });
        }

        const toolCalls = aggregateToolCallDeltas(toolCallDeltas);
        return {
          content,
          toolCalls,
          // 方案 §6.2：以实际数据为准，避免供应商把 tool_calls 报成 stop。
          finishReason: toolCalls.length > 0 ? "tool_calls" : finishReason ?? "stop",
          // 没 usage 时不带这个键：调用方的 deepEqual 断言与 JSON 序列化都不该被 undefined 污染。
          ...(usage === undefined ? {} : { usage }),
        };
      };

      const retry = config.retry;
      return withRetry(async () => {
        try {
          return await runAttempt();
        } catch (error) {
          // 只有调用方的信号能表示主动取消，服务端中止仍属于请求失败。
          if (error instanceof Error && error.name === "AbortError" && !signal?.aborted) {
            throw Object.assign(new Error("回答未完成，服务意外中止了请求。"), { name: "LlmStreamError" });
          }
          throw error;
        }
      }, {
        policy: {
          ...(retry?.policy ?? {}),
          ...(retry?.maxRetries === undefined ? {} : { maxRetries: retry.maxRetries }),
        },
        ...(signal === undefined ? {} : { signal }),
        ...(retry?.sleep === undefined ? {} : { sleep: retry.sleep }),
        ...(retry?.random === undefined ? {} : { random: retry.random }),
        ...(retry?.now === undefined ? {} : { now: retry.now }),
        ...(config.onRetry === undefined ? {} : { onRetry: config.onRetry }),
        isRetryable: (error: unknown) => !outputStarted && isRetryableError(error),
        annotate: annotateRetryFailure,
      });
    },
  };
}
