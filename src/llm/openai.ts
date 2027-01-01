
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
import { validFinish } from "./response.js";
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
  fetchImpl?: FetchLike;
  /** 独立任务不伪造工具 ID，不接受未完成或损坏的响应。 */
  strictResponse?: boolean;
  /** 每次 chat 的首个有效响应块（包括纯工具响应），先于 onText。 */
  onResponseStarted?: () => void;
  /**
   * 请求发出前的只读调试钩子（`MEWCODE_DEBUG=1` 用）。
   * 传入的是最终请求体字符串：不含 apiKey，可安全打印。
   */
  onRequest?: (info: { url: string; body: string }) => void;
  retry?: {
    maxRetries?: number;
    sleep?: (delayMs: number) => Promise<void>;
    random?: () => number;
    now?: () => number;
    /** 退避/预算的高级调优（测试断言预算与抖动用）；其余字段走默认策略。 */
    policy?: Partial<RetryPolicy>;
  };
  onRetry?: (info: RetryAttemptInfo) => void;
  onRetryEnd?: (info: RetryAttemptInfo) => void;
}

/** 请求失败（非 2xx）时抛出；UI 据此显示状态码与供应商摘要。 */
export class LlmHttpError extends Error {
  readonly status: number;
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

function invalidResponse(): never {
  throw Object.assign(new Error("模型响应格式无效或未完成。请核对兼容服务的返回内容。"), {
    name: "LlmInvalidResponse",
  });
}

export function aggregateToolCallDeltas(deltas: readonly ToolCallDelta[]): ToolCall[] {
  return collectToolCalls(deltas, false);
}

function collectToolCalls(deltas: readonly ToolCallDelta[], strict: boolean): ToolCall[] {
  const byIndex = new Map<number, { id?: string; name?: string; arguments?: string }>();

  for (const delta of deltas) {
    const index = typeof delta.index === "number" && delta.index >= 0 ? delta.index : 0;
    let entry = byIndex.get(index);
    if (entry === undefined) {
      entry = {};
      byIndex.set(index, entry);
    }

    if (typeof delta.id === "string" && delta.id !== "") {
      if (strict && entry.id && entry.id !== delta.id) invalidResponse();
      entry.id ??= delta.id;
    }

    const fn = delta.function;
    if (fn === undefined) continue;
    if (typeof fn.name === "string" && fn.name !== "") {
      if (strict && entry.name && entry.name !== fn.name) invalidResponse();
      entry.name ??= fn.name;
    }
    if (typeof fn.arguments === "string") {
      entry.arguments = (entry.arguments ?? "") + fn.arguments;
    }
  }

  const calls: ToolCall[] = [];
  const ids = new Set<string>();
  for (const index of [...byIndex.keys()].sort((a, b) => a - b)) {
    const entry = byIndex.get(index);
    if (strict) {
      if (index !== calls.length || !entry?.id?.trim() || !entry.name?.trim()
          || entry.arguments === undefined || ids.has(entry.id)) invalidResponse();
      ids.add(entry.id);
    }
    if (entry === undefined || entry.name === undefined) continue;
    // 正常响应第一片就带 id；缺失时给个确定性占位值，避免下游拿到空 id。
    calls.push({
      id: entry.id ?? `call_${index}`,
      name: entry.name,
      arguments: entry.arguments ?? "",
    });
  }
  return calls;
}

interface DeltaChunk {
  usageOnly?: boolean;
  content: string;
  toolCallDeltas: ToolCallDelta[];
  finishReason: string | null;
  usage?: Usage;
}

/** 单个 token 计数：只接受有限非负数字，其余一律视为缺失。 */
function toTokenCount(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.trunc(value);
}

export function toUsage(value: unknown): Usage | null {
  if (!isRecord(value)) return null;
  const promptTokens = toTokenCount(value.prompt_tokens);
  const completionTokens = toTokenCount(value.completion_tokens);
  if (promptTokens === null || completionTokens === null) return null;
  const totalTokens = toTokenCount(value.total_tokens) ?? promptTokens + completionTokens;
  return { promptTokens, completionTokens, totalTokens };
}

function toToolCallDelta(value: unknown, strict: boolean): ToolCallDelta | null {
  if (strict && (!isRecord(value) || typeof value.index !== "number" || !Number.isSafeInteger(value.index)
      || value.index < 0 || (value.type !== undefined && value.type !== "function")
      || (value.id !== undefined && typeof value.id !== "string")
      || (value.function !== undefined && !isRecord(value.function)))) invalidResponse();
  if (!isRecord(value)) return null;
  const delta: ToolCallDelta = {};
  if (typeof value.index === "number") delta.index = value.index;
  if (typeof value.id === "string") delta.id = value.id;

  const fn = isRecord(value.function) ? value.function : undefined;
  if (fn !== undefined) {
    if (strict && ((fn.name !== undefined && typeof fn.name !== "string")
        || (fn.arguments !== undefined && typeof fn.arguments !== "string"))) invalidResponse();
    const functionDelta: NonNullable<ToolCallDelta["function"]> = {};
    if (typeof fn.name === "string") functionDelta.name = fn.name;
    if (typeof fn.arguments === "string") functionDelta.arguments = fn.arguments;
    delta.function = functionDelta;
  }
  return delta;
}

/** 服务在 HTTP 200 内返回的错误也需按相同重试策略处理。 */
function readPayload(payload: string, strict: boolean): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    if (strict) invalidResponse();
    throw new Error("流式响应不是合法 JSON。");
  }
  if (!isRecord(parsed)) return strict ? invalidResponse() : {};
  if (parsed.error != null) {
    const error = isRecord(parsed.error) ? parsed.error : {};
    const message = typeof parsed.error === "string" ? parsed.error : error.message;
    const status = error.status ?? error.code ?? parsed.status;
    throw Object.assign(new Error(typeof message === "string" ? message : "服务返回错误帧"), {
      status: typeof status === "number" ? status : undefined,
    });
  }
  return parsed;
}

function checkMessage(message: Record<string, unknown>) {
  if ((message.role !== undefined && message.role !== "assistant")
      || (message.content != null && typeof message.content !== "string")
      || (message.tool_calls != null && !Array.isArray(message.tool_calls))
      || message.function_call != null) invalidResponse();
}

function finishResponse(chunk: DeltaChunk, strict: boolean): LlmChatResult {
  const toolCalls = collectToolCalls(chunk.toolCallDeltas, strict);
  const { content, finishReason, usage } = chunk;
  if (strict && !validFinish(finishReason, toolCalls.length > 0)) invalidResponse();
  return {
    content, toolCalls, finishReason: toolCalls.length > 0 ? "tool_calls" : finishReason ?? "stop",
    ...(usage === undefined ? {} : { usage }),
  };
}

function readJsonResponse(payload: string): LlmChatResult {
  const parsed = readPayload(payload, true);
  const first: unknown = Array.isArray(parsed.choices) ? parsed.choices[0] : undefined;
  if (!isRecord(first) || !isRecord(first.message) || typeof first.finish_reason !== "string") invalidResponse();
  const { message } = first;
  checkMessage(message);
  const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  if (typeof message.content !== "string" && !(message.content === null && calls.length)) invalidResponse();
  return finishResponse({
    content: typeof message.content === "string" ? message.content : "",
    finishReason: first.finish_reason, usage: toUsage(parsed.usage) ?? undefined,
    toolCallDeltas: calls.map((call: unknown, index) => {
      if (!isRecord(call)) invalidResponse();
      return toToolCallDelta({ ...call, index }, true) ?? invalidResponse();
    }),
  }, true);
}

function readDeltaChunk(payload: string, strict: boolean): DeltaChunk {
  const parsed = readPayload(payload, strict);
  const chunk: DeltaChunk = { content: "", toolCallDeltas: [], finishReason: null };

  // usage 先解析：它通常出现在 `choices: []` 的独立末块里，不能因为 choices 为空就提前返回。
  const usage = toUsage(parsed.usage);
  if (usage !== null) chunk.usage = usage;

  const choices = parsed.choices;
  if (!Array.isArray(choices)) return strict ? invalidResponse() : chunk;
  if (choices.length === 0) {
    if (strict && usage === null) invalidResponse();
    chunk.usageOnly = usage !== null;
    return chunk;
  }
  const first: unknown = choices[0];
  if (!isRecord(first)) return strict ? invalidResponse() : chunk;
  if (strict && ((first.index !== undefined && first.index !== 0)
      || (first.finish_reason != null && (typeof first.finish_reason !== "string" || !first.finish_reason.trim())))) {
    invalidResponse();
  }

  if (typeof first.finish_reason === "string" && first.finish_reason !== "") {
    if (!strict && first.finish_reason === "error") throw new Error("服务返回异常结束标记。");
    chunk.finishReason = first.finish_reason;
  }

  const delta = isRecord(first.delta) ? first.delta : undefined;
  if (delta === undefined) {
    if (strict && (first.delta != null || !chunk.finishReason)) invalidResponse();
    return chunk;
  }
  if (strict) checkMessage(delta);

  if (typeof delta.content === "string" && delta.content !== "") {
    chunk.content = delta.content;
  }
  if (Array.isArray(delta.tool_calls)) {
    // index 可跨帧复用以续接参数，同一个数组中重复会把两个调用误拼在一起。
    const indices = new Set<number>();
    for (const raw of delta.tool_calls) {
      const toolCallDelta = toToolCallDelta(raw, strict);
      if (strict && toolCallDelta?.index !== undefined) {
        if (indices.has(toolCallDelta.index)) invalidResponse();
        indices.add(toolCallDelta.index);
      }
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
      const { signal, onText, stream = true } = opts;
      const strict = config.strictResponse === true;
      throwIfAborted(signal);

      const requestBody: Record<string, unknown> = {
        model: config.model,
        messages: toApiMessages(messages),
        stream,
      };
      if (stream) requestBody.stream_options = { include_usage: true };
      if (tools.length > 0) requestBody.tools = tools;

      const body = JSON.stringify(requestBody);
      config.onRequest?.({ url: endpoint, body });

      const nowMs = config.retry?.now ?? Date.now;
      // 幂等边界（plan D1）：一旦向 UI 吐过 delta 或收到 tool_calls，重试会重复文本/
      // 重复工具调用；此时再失败就直接把错误交给用户。
      let outputStarted = false;
      let received = false;
      const notifyResponse = () => {
        if (received) return;
        received = true;
        config.onResponseStarted?.();
        throwIfAborted(signal);
      };

      const runAttempt = async (): Promise<LlmChatResult> => {
        const response = await fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: stream ? "text/event-stream" : "application/json",
            Authorization: `Bearer ${config.apiKey}`,
          },
          body,
          signal,
        });

        throwIfAborted(signal);
        if (!response.ok) {
          const error = await toHttpError(response, config.apiKey);
          const retryAfter = response.headers?.get("retry-after") ?? null;
          const hinted = parseRetryAfter(retryAfter, nowMs());
          if (hinted !== null) error.retryAfterMs = hinted;
          throw error;
        }
        if (!stream) {
          const payload = await response.text();
          throwIfAborted(signal);
          const result = readJsonResponse(payload);
          notifyResponse();
          return result;
        }
        if (response.body === null) {
          if (strict) invalidResponse();
          throw new Error("LLM 响应没有可读取的 body（应返回 text/event-stream）。");
        }

        let content = "";
        let finishReason: string | null = null;
        let usage: Usage | undefined;
        const toolCallDeltas: ToolCallDelta[] = [];

        let done = false;
        let usageTail = false;
        try {
          const frames = parseSseStream(response.body, { signal, onDone: () => { done = true; } });
          for await (const payload of frames) {
            throwIfAborted(signal);
            const chunk = readDeltaChunk(payload, strict);
            if (strict && finishReason !== null && !chunk.usageOnly) invalidResponse();
            notifyResponse();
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
          if (!strict && !done && !usageTail && finishReason === null) throw new Error("响应流提前结束。");
        } catch (error) {
          throwIfAborted(signal);
          if (error instanceof Error && error.name === "LlmInvalidResponse") throw error;
          const detail = error instanceof Error ? error.message : String(error);
          const safe = config.apiKey ? detail.replaceAll(config.apiKey, "[REDACTED]") : detail;
          const message = `回答未完成，流式响应出错：${truncate(safe)}`;
          const failure = error instanceof TypeError ? new TypeError(message) : new Error(message);
          failure.name = "LlmStreamError";
          throw Object.assign(failure, { status: isRecord(error) ? error.status : undefined });
        }

        return finishResponse({ content, toolCallDeltas, finishReason, usage }, strict);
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
        onRetryEnd: config.onRetryEnd,
        isRetryable: (error: unknown) => !outputStarted && isRetryableError(error),
        annotate: annotateRetryFailure,
      });
    },
  };
}
