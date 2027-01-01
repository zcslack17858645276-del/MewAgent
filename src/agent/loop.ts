
import type {
  AgentEvent,
  Gate,
  GateResult,
  LlmChatResult,
  LlmClient,
  Message,
  ToolCall,
  ToolControl,
  ToolResult,
  ToolRunContext,
} from "../types.js";
import { isToolCurrent, notExecuted, waitForApproval } from "../safety/execution.js";
import type { ToolRegistry } from "../tools/registry.js";
import { boundedResult } from "../tools/output.js";
import { compressMessages } from "../context/compress.js";
import type { CompressFn, CompressResult } from "../context/compress.js";
import { estimateMessagesTokens, estimateTextTokens } from "../context/tokens.js";
import { waitForResponse } from "../llm/abort.js";
import { withSystemPrompt } from "./system.js";

export const DEFAULT_MAX_STEPS = 30;

/** loop 结束原因：模型正常结束 / 达到步数上限 / 用户中断。 */
export type AgentStopReason = "stop" | "max_steps" | "aborted";

export interface AgentLoopOptions extends ToolControl {
  readonly llm: LlmClient;
  readonly tools: ToolRegistry;
  /** 工具与 system prompt 使用的工作区绝对路径。 */
  readonly workspace: string;
  /** 事件回调；缺省为丢弃（纯逻辑测试）。 */
  readonly emit?: (event: AgentEvent) => void;
  /** 运行时在循环外关联请求序号，并逐次观察实际成功的请求。 */
  readonly onHistory?: (messages: readonly Message[]) => void;
  readonly takeSupplements?: () => { texts: string[]; signal: AbortSignal; tools?: ToolRegistry; systemPrompt?: string };
  readonly onStep?: (step: number) => void;
  readonly onUsage?: (delta: UsageSummary) => void;
  /** 由持有配置的一侧过滤已知凭据，工具不接触应用密钥。 */
  /** 任务回传策略在写入历史和通知之前执行。终止时只补齐余下的配对。 */
  readonly filterToolResult?: (call: ToolCall, raw: ToolResult) => Promise<{ result: ToolResult; halt: boolean }>;
  readonly redactToolOutput?: (output: string) => string;
  /** 后续请求失败时交还已完成的步骤，保留原始异常供上层诊断。 */
  readonly onFailure?: (messages: readonly Message[], usage: UsageSummary) => void;
  readonly systemPrompt?: string;
  /** 历史消息（可含 system；不含本轮新 user 时由调用方自行追加）。 */
  readonly messages?: readonly Message[];
  readonly gate?: Gate;
  /** 步数上限，默认 {@link DEFAULT_MAX_STEPS}。 */
  readonly maxSteps?: number;
  readonly contextTokens?: number;
  /** 每次压缩后的统计回调（调试/提示用）；未设置则不回调。 */
  readonly onCompress?: (info: CompressResult) => void;
  readonly onCompressPhase?: (phase: "start" | "end", info?: CompressResult) => void;
  readonly compress?: CompressFn;
}

export interface UsageSummary {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  /** 累加过程中走估算的步数；全为供应商数据时为 0。 */
  readonly estimatedTurns: number;
}

/** 累加两份用量；入口与子代理回传共用同一套字段语义。 */
export function addUsage(total: UsageSummary, delta: UsageSummary): UsageSummary {
  return {
    promptTokens: total.promptTokens + delta.promptTokens,
    completionTokens: total.completionTokens + delta.completionTokens,
    totalTokens: total.totalTokens + delta.totalTokens,
    estimatedTurns: total.estimatedTurns + delta.estimatedTurns,
  };
}

/** 主循环、子代理和摘要按相同规则结算一次成功响应。 */
export function usageForChat(messages: readonly Message[], response: LlmChatResult): UsageSummary {
  if (response.usage) {
    const { promptTokens, completionTokens, totalTokens, estimated } = response.usage;
    return { promptTokens, completionTokens, totalTokens, estimatedTurns: estimated === true ? 1 : 0 };
  }
  const promptTokens = estimateMessagesTokens(messages);
  let completionTokens = estimateTextTokens(response.content);
  for (const call of response.toolCalls) {
    completionTokens += estimateTextTokens(call.id) + estimateTextTokens(call.name) + estimateTextTokens(call.arguments);
  }
  return { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens, estimatedTurns: 1 };
}

/** `runAgent` 的返回值：消息历史 + 结束原因，便于调用方持久化/展示。 */
export interface AgentLoopResult {
  readonly messages: Message[];
  readonly stopReason: AgentStopReason;
  /** 最后一次 LLM 的 finishReason（max_steps/aborted 时为同名标记）。 */
  readonly finishReason: string;
  /** 实际执行的 LLM 轮数。 */
  readonly steps: number;
  /** 收到的完整工具请求数，含拒绝及停止后未执行的项。 */
  readonly toolCallCount: number;
  readonly durationMs: number;
  readonly usage?: UsageSummary;
}

/** 只取消审批等待。已派发的工具必须等实际结果，不能把停止请求伪装成未执行。 */
async function runTool(call: ToolCall, original: ToolCall, options: AgentLoopOptions): Promise<ToolResult> {
  const control: ToolControl = {
    signal: options.signal,
    isCurrent: () => !options.instructionSignal?.aborted && isToolCurrent(options) && call.id === original.id &&
      call.name === original.name && call.arguments === original.arguments,
  };
  if (!isToolCurrent(control)) return notExecuted(control);
  const approvalSignal = options.instructionSignal
    ? AbortSignal.any([options.instructionSignal, ...(control.signal ? [control.signal] : [])])
    : control.signal;
  let decision: GateResult | undefined = { allow: true };
  if (options.gate) {
    try {
      decision = await waitForApproval(options.gate(call, { ...control, signal: approvalSignal }), approvalSignal);
    } catch (error) {
      decision = { allow: false, reason: `权限检查失败：${describeError(error)}` };
    }
  }
  if (!isToolCurrent(control) || !decision) return notExecuted(control);
  if (!decision.allow) {
    return {
      ok: false,
      output: `Error: 权限被拒绝：${decision.reason}\n下一步：换一种用户允许的方式，或先向用户说明需要什么权限。`,
    };
  }
  const { isCurrent, grant } = decision;
  const ctx: ToolRunContext = {
    workspace: options.workspace, signal: control.signal, instructionSignal: options.instructionSignal,
    isCurrent: () => isToolCurrent(control) && (!isCurrent || isCurrent()),
  };
  if (!isToolCurrent(ctx)) return notExecuted(ctx);
  try {
    return await options.tools.run(call, ctx, grant);
  } catch (error) {
    return {
      ok: false,
      output: `Error: 工具执行异常：${describeError(error)}\n下一步：这是内部错误，请勿重复相同调用。`,
    };
  }
}

/** 识别 AbortError（SSE/OpenAI 客户端与 mock 都用 name === "AbortError"）。 */
function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || /aborted|中断/i.test(error.message))
  );
}

/**
 * 读取 aborted 状态。
 *
 * 单独包一层是必要的：TypeScript 会把 `isAborted(options.signal)` 的首次判断
 * 收窄到后续代码（readonly 属性 + 可选链），导致第二次判断报 TS2367；函数调用不参与收窄。
 */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 解析 tool_call.arguments 用于 `tool_start` 事件；解析失败返回 null（契约约定）。 */
function parseCallArguments(call: ToolCall): Record<string, unknown> | null {
  const raw = typeof call.arguments === "string" ? call.arguments.trim() : "";
  if (raw === "") {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function assertMaxSteps(maxSteps: number): void {
  if (!Number.isInteger(maxSteps) || maxSteps < 1) {
    throw new Error(`maxSteps 必须是 ≥1 的整数（收到 ${String(maxSteps)}）。`);
  }
}

/**
 * 执行一次完整 Agent Loop。
 *
 * 正常结束（stop）或达到上限（max_steps）/ 中断（aborted）都通过 `turn_end` 事件通知；
 * 非中断异常向上抛，由调用方决定如何展示（loop 不 console、不写 UI）。
 */
export async function runAgent(options: AgentLoopOptions): Promise<AgentLoopResult> {
  const startedAt = Date.now();
  const emit = options.emit ?? ((): void => {});
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
  assertMaxSteps(maxSteps);

  const history = options.messages ?? [];
  const messages: Message[] =
    options.systemPrompt !== undefined
      ? withSystemPrompt(history, options.systemPrompt)
      : [...history];

  let toolCallCount = 0;

  // 首次请求就失败时没有已完成的用量。
  let usageTotals: UsageSummary | undefined;

  /** 只在至少一步完成后附带 `usage`，其余情况保持旧形状（避免 `usage: undefined` 键）。 */
  const withUsage = (result: Omit<AgentLoopResult, "usage">): AgentLoopResult =>
    usageTotals === undefined ? result : { ...result, usage: usageTotals };

  const finishAborted = (steps: number): AgentLoopResult => {
    emit({ type: "turn_end", reason: "aborted" });
    return withUsage({
      messages,
      stopReason: "aborted",
      finishReason: "aborted",
      steps,
      toolCallCount,
      durationMs: Date.now() - startedAt,
    });
  };

  for (let step = 1; step <= maxSteps; step += 1) {
    if (isAborted(options.signal)) return finishAborted(step - 1);
    options.onStep?.(step);

    let requestMessages: Message[] = messages;
    if (options.contextTokens !== undefined) {
      const contextTokens = options.contextTokens;
      let compressed: CompressResult;
      options.onCompressPhase?.("start");
      if (isAborted(options.signal)) {
        options.onCompressPhase?.("end");
        return finishAborted(step - 1);
      }
      if (options.compress === undefined) {
        compressed = compressMessages(messages, { contextTokens });
      } else {
        try {
          compressed = await waitForResponse(
            options.compress(messages, contextTokens, options.signal), options.signal,
          );
        } catch (error) {
          if (isAbortError(error) || isAborted(options.signal)) {
            options.onCompressPhase?.("end");
            return finishAborted(step - 1);
          }
          // 摘要失败/超时不能阻断整轮：回退 v0.1 规则压缩继续请求。
          compressed = compressMessages(messages, { contextTokens });
        }
      }
      // 压缩期间按了 Esc：即使压缩函数忽略 signal 而正常返回，也不再发请求。
      if (isAborted(options.signal)) {
        options.onCompressPhase?.("end");
        return finishAborted(step - 1);
      }
      requestMessages = compressed.messages;
      options.onCompress?.(compressed);
      options.onCompressPhase?.("end", compressed);
    }

    if (isAborted(options.signal)) return finishAborted(step - 1);
    // 压缩与网络层重试不消费新指令。只在主调用边界更新本批次的派发凭证。
    const additions = options.takeSupplements?.();
    // 补充已接收后才刷新只读范围。上一批工具沿用原来的执行凭证。
    if (additions?.tools && additions.systemPrompt && messages[0]?.role === "system") {
      options = { ...options, tools: additions.tools };
      messages[0] = { role: "system", content: additions.systemPrompt };
      if (requestMessages !== messages) requestMessages = withSystemPrompt(requestMessages, additions.systemPrompt);
    }
    const batchOptions = additions ? { ...options, instructionSignal: additions.signal } : options;
    if (additions?.texts.length) {
      const extra = additions.texts.map(content => ({ role: "user" as const, content }));
      if (requestMessages !== messages) requestMessages = [...requestMessages, ...extra];
      messages.push(...extra);
      if (isAborted(options.signal)) return finishAborted(step - 1);
    }
    options.onHistory?.(messages);
    let streamed = "";
    let receiving = true;
    let response: LlmChatResult;
    try {
      response = await waitForResponse(options.llm.chat(requestMessages, options.tools.specs(), {
        signal: options.signal,
        onText: (delta) => {
          if (!receiving || isAborted(options.signal)) return;
          streamed += delta;
          if (delta.length > 0) {
            emit({ type: "assistant_text", delta });
          }
        },
      }), options.signal);
    } catch (error) {
      if (isAborted(options.signal) || isAbortError(error)) return finishAborted(step);
      if (usageTotals) options.onFailure?.(messages, usageTotals);
      throw error;
    } finally {
      receiving = false;
    }
    if (isAborted(options.signal)) return finishAborted(step);

    const usage = usageForChat(requestMessages, response);
    usageTotals = usageTotals ? addUsage(usageTotals, usage) : usage;
    options.onUsage?.(usage);

    // 非流式 provider 可能不调 onText：补发差额，保证 UI 不丢文本；流式时此处为空。
    if (response.content.length > 0 && response.content !== streamed) {
      const suffix = response.content.startsWith(streamed)
        ? response.content.slice(streamed.length)
        : response.content;
      if (suffix.length > 0) {
        emit({ type: "assistant_text", delta: suffix });
      }
    }

    // 模型与审批方可能还持有可变对象。入历史和通知的 ID、原始参数固定在等待之前。
    const batch = response.toolCalls.map(call => ({ call, original: { ...call } }));
    messages.push({
      role: "assistant",
      content: response.content,
      toolCalls: batch.map(item => item.original),
    });

    if (response.toolCalls.length === 0) {
      if (isAborted(options.signal)) return finishAborted(step);
      const finishReason = response.finishReason === "" ? "stop" : response.finishReason;
      emit({ type: "turn_end", reason: finishReason });
      return withUsage({
        messages,
        stopReason: "stop",
        finishReason,
        steps: step,
        toolCallCount,
        durationMs: Date.now() - startedAt,
      });
    }

    let halted = false;
    for (const { call, original } of batch) {
      toolCallCount += 1;
      emit({ type: "tool_start", call: { ...original }, args: parseCallArguments(original) });

      const toolStartedAt = Date.now();
      // 拒绝和包装器产生的提示未必经过底层注册表。
      const raw = halted ? notExecuted(batchOptions) : await runTool(call, original, batchOptions);
      const filtered = options.filterToolResult ? await options.filterToolResult(original, raw) : undefined;
      if (filtered?.halt) halted = true;
      const result = filtered?.result ?? boundedResult(options.redactToolOutput
        ? { ok: raw.ok, output: options.redactToolOutput(raw.output) } : raw);

      messages.push({
        role: "tool",
        toolCallId: original.id,
        content: result.output,
      });
      emit({
        type: "tool_end",
        call: { ...original },
        result,
        durationMs: Date.now() - toolStartedAt,
      });
    }

    if (halted || isAborted(options.signal)) return finishAborted(step);
  }

  emit({ type: "turn_end", reason: "max_steps" });
  return withUsage({
    messages,
    stopReason: "max_steps",
    finishReason: "max_steps",
    steps: maxSteps,
    toolCallCount,
    durationMs: Date.now() - startedAt,
  });
}
