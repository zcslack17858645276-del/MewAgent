// S2-6 Agent Loop：模型 ⇄ 工具 的循环（§3.2 / §6.3）。
//
// 边界（§3.1）：
// - 不 import Ink、不 console.log、不读 stdin；所有对外信息走 `emit(AgentEvent)`；
// - 只依赖契约（LlmClient / ToolRegistry / Gate），不关心 UI 与真实网络；
// - 终止条件是协议层信号：某轮 chat 不返回 tool_call 就结束，不靠关键词（§6.3）。
//
// 事件顺序约定（S2-7 UI 依赖）：
//   每轮：assistant_text*（流式 delta）→ [tool_start → tool_end]* → 下一轮 …
//   结束：turn_end（reason = LLM finishReason / "max_steps" / "aborted"）。
//
// 与 §6.3 伪代码的两处有意偏差（已记录到 HANDOFF §4）：
// 1. 达到 maxSteps 时**不抛异常**，而是发 `turn_end("max_steps")` 后正常返回：
//    UI/headless 需要拿到已产生的消息与事件，抛异常会让调用方丢掉上下文；
// 2. 中断（AbortSignal）同样收敛为 `turn_end("aborted")` 并返回，而不是抛错；
//    只有非中断的 LLM 错误才向上抛，由调用方（UI/headless）负责提示。

import type {
  AgentEvent,
  GateResult,
  LlmChatResult,
  LlmClient,
  Message,
  ToolCall,
  ToolResult,
  ToolRunContext,
} from "../types.js";
import type { ToolRegistry } from "../tools/registry.js";
import { compressMessages } from "../context/compress.js";
import type { CompressFn, CompressResult } from "../context/compress.js";
import { estimateMessagesTokens, estimateTextTokens } from "../context/tokens.js";
import { withSystemPrompt } from "./prompt.js";

/** 默认最大步数（§4：单 Agent startLoop maxSteps=30）。 */
export const DEFAULT_MAX_STEPS = 30;

/** loop 结束原因：模型正常结束 / 达到步数上限 / 用户中断。 */
export type AgentStopReason = "stop" | "max_steps" | "aborted";

/** `runAgent` 的入参与依赖注入（测试可塞假 LLM / 假 Gate）。 */
export interface AgentLoopOptions {
  readonly llm: LlmClient;
  readonly tools: ToolRegistry;
  /** 工具与 system prompt 使用的工作区绝对路径。 */
  readonly workspace: string;
  /** 事件回调；缺省为丢弃（纯逻辑测试）。 */
  readonly emit?: (event: AgentEvent) => void;
  /** 后续请求失败时交还已完成的步骤，保留原始异常供上层诊断。 */
  readonly onFailure?: (messages: readonly Message[], usage: UsageSummary) => void;
  /** 传入则归一化到消息首位（旧 system 会被替换，§S1-3）。 */
  readonly systemPrompt?: string;
  /** 历史消息（可含 system；不含本轮新 user 时由调用方自行追加）。 */
  readonly messages?: readonly Message[];
  /** 权限闸；S3 接线。缺省全部放行。 */
  readonly gate?: (call: ToolCall) => Promise<GateResult>;
  /** 步数上限，默认 {@link DEFAULT_MAX_STEPS}。 */
  readonly maxSteps?: number;
  /** Esc 中断：透传给 LLM，并在工具执行前后检查。 */
  readonly signal?: AbortSignal;
  /**
   * 上下文预算（token）；设置后每次请求 LLM 前按轮压缩（S3-4）。
   * 压缩只作用于发给模型的副本，返回值 `messages` 仍是完整历史（供会话持久化）。
   */
  readonly contextTokens?: number;
  /** 每次压缩后的统计回调（调试/提示用）；未设置则不回调。 */
  readonly onCompress?: (info: CompressResult) => void;
  /**
   * V3-2-4：压缩开始/结束通知，供 UI 状态行显示「正在压缩上下文」。
   *
   * 与 `onCompress` 分开是因为它只在压缩**失败/中断**时也需要配对收尾；`end`
   * 的 `info` 在中断路径上为 undefined（没有结果可显示）。不进 `AgentEvent`：
   * 压缩是 loop 内部行为，UI 只需要一行提示（D7）。
   */
  readonly onCompressPhase?: (phase: "start" | "end", info?: CompressResult) => void;
  /**
   * 可注入的异步压缩函数（V2-1-3）；仅当 `contextTokens` 设置时调用，优先于内置同步规则压缩。
   *
   * 语义（与 v0.1 规则压缩的差异只在这里）：
   * - 压缩函数会被 `await`，期间 `signal` 透传；压缩发出/返回后 signal 已中断则以
   *   `turn_end(aborted)` 收敛，不再请求 LLM；
   * - 压缩抛非中断错误时**不阻断对话**：回退 `compressMessages` 规则压缩并继续本轮；
   * - 未注入时行为与 v0.1 完全一致（同步规则压缩）。
   */
  readonly compress?: CompressFn;
}

/**
 * 一次 Loop 的用量汇总（V3-2-2，D4/D5 的数据基础）。
 *
 * 不进 `types.ts`：它只描述 Agent Loop 的统计结果，不是 LLM 协议的一部分。
 * 供应商返回 usage 的步计入真值；缺失的步用 `context/tokens.ts` 的字符估算顶上，
 * 并让 `estimatedTurns` 记录有几轮是估算——UI/`/cost` 据此决定是否加「≈」。
 */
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

/** `runAgent` 的返回值：消息历史 + 结束原因，便于调用方持久化/展示。 */
export interface AgentLoopResult {
  readonly messages: Message[];
  readonly stopReason: AgentStopReason;
  /** 最后一次 LLM 的 finishReason（max_steps/aborted 时为同名标记）。 */
  readonly finishReason: string;
  /** 实际执行的 LLM 轮数。 */
  readonly steps: number;
  /** 实际执行的工具调用次数。 */
  readonly toolCallCount: number;
  readonly durationMs: number;
  /**
   * V3-2-2：本轮的 token 用量汇总。
   *
   * 至少有一轮 LLM 真正返回时才存在；纯中断（第一轮请求前/请求中被打断）不附带，
   * 保持 v0.2 时代的返回形状（可选的「只增」字段，不改契约）。
   */
  readonly usage?: UsageSummary;
}

/** 工具阶段被中断时的回填内容：既保证 assistant/tool 配对，又让模型知道发生了什么。 */
function abortedToolResult(): ToolResult {
  return {
    ok: false,
    output:
      "Error: 用户已中断本次执行（AbortSignal）。\n" +
      "下一步：如需继续，请重新发送请求；中断前已完成的工具调用结果仍然有效。",
  };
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

/** 回填给模型的 tool 消息内容：失败时保证只有一个 `Error:` 前缀（工具实现可能已带）。 */
function toolContentForModel(result: ToolResult): string {
  if (result.ok) {
    return result.output;
  }
  return /^\s*Error:/i.test(result.output) ? result.output : `Error: ${result.output}`;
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

  const toolCtx: ToolRunContext = { workspace: options.workspace };
  let toolCallCount = 0;

  // V3-2-2：用量聚合。`recordedSteps` 只数「LLM 真正返回」的步，决定返回值是否带 `usage`。
  const usageTotals = { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedTurns: 0 };
  let recordedSteps = 0;

  /**
   * 记录一步用量（V3-2-2，D4）。
   *
   * 规则：`response.usage` 存在则按供应商真值累加；缺失（abort 之外的断流、供应商不返回）
   * 时按字符估算并 `estimatedTurns += 1`——估算不是账单，调用方必须能区分。
   */
  const recordUsage = (requestMessages: readonly Message[], response: LlmChatResult): void => {
    recordedSteps += 1;
    const usage = response.usage;
    if (usage !== undefined) {
      usageTotals.promptTokens += usage.promptTokens;
      usageTotals.completionTokens += usage.completionTokens;
      usageTotals.totalTokens += usage.totalTokens;
      return;
    }

    const estimatedPrompt = estimateMessagesTokens(requestMessages);
    let estimatedCompletion = estimateTextTokens(response.content);
    for (const call of response.toolCalls) {
      estimatedCompletion +=
        estimateTextTokens(call.id) +
        estimateTextTokens(call.name) +
        estimateTextTokens(call.arguments);
    }
    usageTotals.promptTokens += estimatedPrompt;
    usageTotals.completionTokens += estimatedCompletion;
    usageTotals.totalTokens += estimatedPrompt + estimatedCompletion;
    usageTotals.estimatedTurns += 1;
  };

  /** 只在至少一步完成后附带 `usage`，其余情况保持旧形状（避免 `usage: undefined` 键）。 */
  const withUsage = (result: Omit<AgentLoopResult, "usage">): AgentLoopResult =>
    recordedSteps === 0 ? result : { ...result, usage: { ...usageTotals } };

  /** 中断收敛：不抛错，以 turn_end(aborted) 返回已产生的历史（V2-1-3 压缩中断也走这里）。 */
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
    if (isAborted(options.signal)) {
      emit({ type: "turn_end", reason: "aborted" });
      return withUsage({
        messages,
        stopReason: "aborted",
        finishReason: "aborted",
        steps: step - 1,
        toolCallCount,
        durationMs: Date.now() - startedAt,
      });
    }

    // S3-4：请求前按轮压缩（§3 架构流 L238）。只把压缩副本发给模型，
    // `messages` 保持完整历史——返回给调用方后用于会话持久化/UI 展示。
    // V2-1-3：可注入异步压缩（摘要策略）；失败回退规则压缩，中断收敛为 aborted。
    let requestMessages: Message[] = messages;
    if (options.contextTokens !== undefined) {
      const contextTokens = options.contextTokens;
      let compressed: CompressResult;
      // V3-2-4：状态行只在"压缩真的会发生"时才有意义，但同步/异步两条路径都得成对收尾，
      // 所以 start 在此刻发出，end 在每条退出路径上显式补发（中断时没有 info）。
      options.onCompressPhase?.("start");
      if (options.compress === undefined) {
        compressed = compressMessages(messages, { contextTokens });
      } else {
        try {
          compressed = await options.compress(messages, contextTokens, options.signal);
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

    let streamed = "";
    let response: LlmChatResult;
    try {
      response = await options.llm.chat(requestMessages, options.tools.specs(), {
        signal: options.signal,
        onText: (delta) => {
          streamed += delta;
          if (delta.length > 0) {
            emit({ type: "assistant_text", delta });
          }
        },
      });
    } catch (error) {
      if (isAbortError(error)) {
        emit({ type: "turn_end", reason: "aborted" });
        return withUsage({
          messages,
          stopReason: "aborted",
          finishReason: "aborted",
          steps: step,
          toolCallCount,
          durationMs: Date.now() - startedAt,
        });
      }
      if (recordedSteps > 0) options.onFailure?.(messages, { ...usageTotals });
      throw error;
    }

    recordUsage(requestMessages, response);

    // 非流式 provider 可能不调 onText：补发差额，保证 UI 不丢文本；流式时此处为空。
    if (response.content.length > 0 && response.content !== streamed) {
      const suffix = response.content.startsWith(streamed)
        ? response.content.slice(streamed.length)
        : response.content;
      if (suffix.length > 0) {
        emit({ type: "assistant_text", delta: suffix });
      }
    }

    messages.push({
      role: "assistant",
      content: response.content,
      toolCalls: response.toolCalls,
    });

    if (response.toolCalls.length === 0) {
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

    for (const call of response.toolCalls) {
      toolCallCount += 1;
      emit({ type: "tool_start", call, args: parseCallArguments(call) });

      const toolStartedAt = Date.now();
      let result: ToolResult;
      if (isAborted(options.signal)) {
        result = abortedToolResult();
      } else {
        let decision: GateResult = { allow: true };
        if (options.gate !== undefined) {
          try {
            decision = await options.gate(call);
          } catch (error) {
            decision = { allow: false, reason: `权限检查失败：${describeError(error)}` };
          }
        }
        if (decision.allow) {
          try {
            result = await options.tools.run(call, toolCtx);
          } catch (error) {
            // registry 承诺不抛；这里兜底只防未来改动破坏契约。
            result = {
              ok: false,
              output: `Error: 工具执行异常：${describeError(error)}\n下一步：这是内部错误，请勿重复相同调用。`,
            };
          }
        } else {
          result = {
            ok: false,
            output: `Error: 权限被拒绝：${decision.reason}\n下一步：换一种用户允许的方式，或先向用户说明需要什么权限。`,
          };
        }
      }

      messages.push({
        role: "tool",
        toolCallId: call.id,
        content: toolContentForModel(result),
      });
      emit({
        type: "tool_end",
        call,
        result,
        durationMs: Date.now() - toolStartedAt,
      });
    }

    if (isAborted(options.signal)) {
      emit({ type: "turn_end", reason: "aborted" });
      return withUsage({
        messages,
        stopReason: "aborted",
        finishReason: "aborted",
        steps: step,
        toolCallCount,
        durationMs: Date.now() - startedAt,
      });
    }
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
