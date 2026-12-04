// S3-4 上下文压缩（§6.7 / §4 S3）
//
// 算法（§6.7）：
// 1. 按"轮"分组：每条 user 开始一轮，直到下一条 user 之前的所有 assistant/tool 属于该轮；
// 2. system 常驻，不计入可丢部分；
// 3. 从最新一轮往前累加，直到超过 budget = contextTokens × budgetRatio；
// 4. 被丢弃的轮次**整体移除**（不留半轮，保证 assistant.toolCalls 与 tool 结果配对）；
// 5. 最新一轮本身就超预算时：保留该轮，但把 tool 内容截到 2000 字符、assistant 内容截到 4000 字符；
// 6. 结果不能以 tool 消息开头（悬空结果会被 API 拒绝）。
//
// 边界（§3.1）：纯函数，不做 I/O、不 console、不 import Ink；loop 在请求前调用。

import type { LlmClient, Message } from "../types.js";
import {
  computeBudgetTokens,
  DEFAULT_CONTEXT_TOKENS,
  estimateMessagesTokens,
} from "./tokens.js";
import { SUMMARY_MAX_CHARS, summarizeTurns } from "./summarize.js";

/** 最新一轮超预算时，tool 消息内容的保留上限（§6.7 第 4 条）。 */
export const MAX_TOOL_CONTENT_CHARS = 2_000;

/** 最新一轮超预算时，assistant 内容（含总结）的保留上限（§6.7 第 4 条）。 */
export const MAX_ASSISTANT_CONTENT_CHARS = 4_000;

/** 截断标记：让模型/用户知道这里被裁剪过。 */
export const TRUNCATED_SUFFIX = "…（已截断）";

/** `compressMessages` 的可选项。 */
export interface CompressOptions {
  /** 上下文窗口 token 数；缺省 {@link DEFAULT_CONTEXT_TOKENS}。 */
  readonly contextTokens?: number;
  /** 预算比例；缺省 0.7。 */
  readonly budgetRatio?: number;
  /** 截断上限覆盖（测试用）。 */
  readonly maxToolContentChars?: number;
  readonly maxAssistantContentChars?: number;
}

/** 压缩策略：v0.1 整轮丢弃 / v0.2 旧轮摘要。 */
export type CompressStrategy = "drop" | "summary";

/** 默认保留最近 2 个 user 轮原文（D2）。 */
export const DEFAULT_KEEP_RECENT_TURNS = 2;

/** 摘要注入消息的前缀；用 system 角色注入请求副本，不写回历史。 */
export const SUMMARY_MESSAGE_PREFIX = "【历史摘要】";

/** 压缩结果：既有新消息数组，也有给调试/统计用的数字。 */
export interface CompressResult {
  /** 压缩后的消息（system 在最前、最新轮保留、无悬空 tool）。 */
  readonly messages: Message[];
  /** 被整体丢弃的轮数。 */
  readonly droppedTurns: number;
  /** 保留的轮数。 */
  readonly keptTurns: number;
  /** 压缩前估算 token。 */
  readonly beforeTokens: number;
  /** 压缩后估算 token。 */
  readonly afterTokens: number;
  /** 是否对最新一轮做了内容截断。 */
  readonly truncated: boolean;
  /** 本次压缩采用的策略（v0.1 的整轮丢弃 / v0.2 的旧轮摘要）。 */
  readonly strategy: CompressStrategy;
  /** 本次并入摘要的轮数；drop 策略恒为 0。 */
  readonly summarizedTurns: number;
  /** 最新一版滚动摘要正文（仅 summary 策略提供）。 */
  readonly summary?: string;
  /** 摘要正文的字符数（按码点计；drop 策略为 0）。 */
  readonly summaryChars: number;
}

/** 可注入 loop 的异步压缩函数（§5.2）；缺省仍走 v0.1 的同步规则压缩。 */
export type CompressFn = (
  messages: readonly Message[],
  contextTokens: number,
  signal?: AbortSignal,
) => Promise<CompressResult>;

/** `createCompressor` 的可选项。 */
export interface CompressorOptions {
  /** 预算比例；缺省 0.7。 */
  readonly budgetRatio?: number;
  /** 保留最近多少轮原文；缺省 {@link DEFAULT_KEEP_RECENT_TURNS}。 */
  readonly keepRecentTurns?: number;
  /** 摘要正文上限；缺省 {@link SUMMARY_MAX_CHARS}。 */
  readonly maxSummaryChars?: number;
  /** 单次摘要超时；缺省 15s。 */
  readonly summarizeTimeoutMs?: number;
  /** 上一版摘要（V2-1-4 从会话文件恢复时用）。 */
  readonly previousSummary?: string;
  /** 恢复时摘要已覆盖的旧轮数（V2-1-4）；仅当 previousSummary 非空时生效。 */
  readonly initialCoveredTurns?: number;
  /**
   * V3-2-6：手动 `/compact` 后历史已被截短，摘要只存在于这里。
   * 打开后即使当前未超预算也注入摘要 system 消息，否则早期上下文会彻底丢失。
   */
  readonly injectSummaryWhenUnderBudget?: boolean;
  /** 每次摘要滚动后回传最新状态，供调用方落盘（V2-1-4）。 */
  readonly onSummaryChange?: (state: {
    readonly summary: string;
    readonly summarizedTurns: number;
  }) => void;
  /** 摘要失败时的 debug 日志出口（D3：记一条警告，不中断主流程）。 */
  readonly debug?: (message: string) => void;
}

/**
 * 把消息按"轮"分组（system 单独拎出来）。
 *
 * 第一条 user 之前的 assistant/tool 是历史遗留的孤立消息，归入第一轮（如果没有任何
 * user，则整段非 system 消息算一轮），这样压缩不会凭空造出新的悬空消息。
 */
export function groupIntoTurns(messages: readonly Message[]): {
  readonly system: Message[];
  readonly turns: readonly (readonly Message[])[];
} {
  const system: Message[] = [];
  const turns: Message[][] = [];
  let current: Message[] | null = null;
  for (const message of messages) {
    if (message.role === "system") {
      system.push(message);
      continue;
    }
    if (message.role === "user" || current === null) {
      current = [message];
      turns.push(current);
      continue;
    }
    current.push(message);
  }
  return { system, turns };
}

/** 按码点截断文本（不切坏代理对），超限时追加截断标记。 */
function truncateText(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) {
    return text;
  }
  return `${chars.slice(0, maxChars).join("")}${TRUNCATED_SUFFIX}`;
}

/** 复制一条消息，避免压缩改动调用方的历史对象。 */
function cloneMessage(message: Message): Message {
  if (message.role === "assistant") {
    return {
      role: "assistant",
      content: message.content,
      toolCalls: message.toolCalls.map((call) => ({ ...call })),
    };
  }
  return { ...message };
}

/** 截断"最新一轮"里的 assistant/tool 内容（§6.7 第 4 条）。 */
function truncateTurn(
  turn: readonly Message[],
  options: CompressOptions,
): { readonly messages: Message[]; readonly changed: boolean } {
  const maxTool = options.maxToolContentChars ?? MAX_TOOL_CONTENT_CHARS;
  const maxAssistant = options.maxAssistantContentChars ?? MAX_ASSISTANT_CONTENT_CHARS;
  let changed = false;
  const messages = turn.map((message): Message => {
    if (message.role === "assistant" && message.content.length > maxAssistant) {
      changed = true;
      return { ...message, content: truncateText(message.content, maxAssistant) };
    }
    if (message.role === "tool" && message.content.length > maxTool) {
      changed = true;
      return { ...message, content: truncateText(message.content, maxTool) };
    }
    return cloneMessage(message);
  });
  return { messages, changed };
}

/**
 * 按轮压缩消息历史（纯函数）。
 *
 * 注意：返回的 `messages` 是新数组；调用方可以把它发给 LLM，同时保留完整历史用于
 * 会话持久化（session 存全量，不存压缩版）。
 */
export function compressMessages(
  messages: readonly Message[],
  options: CompressOptions = {},
): CompressResult {
  const contextTokens = options.contextTokens ?? DEFAULT_CONTEXT_TOKENS;
  const budget = computeBudgetTokens(contextTokens, options.budgetRatio);
  const beforeTokens = estimateMessagesTokens(messages);
  const { system, turns } = groupIntoTurns(messages);
  const systemTokens = estimateMessagesTokens(system);

  if (turns.length === 0) {
    const kept = system.map(cloneMessage);
    return {
      messages: kept,
      droppedTurns: 0,
      keptTurns: 0,
      beforeTokens,
      afterTokens: estimateMessagesTokens(kept),
      truncated: false,
      strategy: "drop",
      summarizedTurns: 0,
      summaryChars: 0,
    };
  }

  // 最新一轮必须保留，所以它无条件计入 used（即使已超预算）。
  const latestTurnIndex = turns.length - 1;
  const latestTurn = turns[latestTurnIndex]!;
  let used = systemTokens + estimateMessagesTokens(latestTurn);
  let firstKept = latestTurnIndex;
  for (let index = latestTurnIndex - 1; index >= 0; index -= 1) {
    const turnTokens = estimateMessagesTokens(turns[index]!);
    if (used + turnTokens > budget) {
      break;
    }
    used += turnTokens;
    firstKept = index;
  }

  const keptTurns = turns.slice(firstKept).map((turn) => turn.map(cloneMessage));
  let truncated = false;

  // 最新一轮自己就超预算：保留，但截断其中的长工具输出/长 assistant 文本。
  const latestKept = keptTurns[keptTurns.length - 1]!;
  if (estimateMessagesTokens(latestKept) > Math.max(0, budget - systemTokens)) {
    const result = truncateTurn(latestKept, options);
    if (result.changed) {
      keptTurns[keptTurns.length - 1] = result.messages;
      truncated = true;
    }
  }

  // system 一定在最前；其后若出现悬空 tool（孤立历史），直接丢掉，避免 API 400。
  const resultMessages: Message[] = system.map(cloneMessage);
  for (const turn of keptTurns) {
    for (const message of turn) {
      resultMessages.push(cloneMessage(message));
    }
  }
  while (system.length < resultMessages.length && resultMessages[system.length]!.role === "tool") {
    resultMessages.splice(system.length, 1);
  }

  return {
    messages: resultMessages,
    droppedTurns: turns.length - keptTurns.length,
    keptTurns: keptTurns.length,
    beforeTokens,
    afterTokens: estimateMessagesTokens(resultMessages),
    truncated,
    strategy: "drop",
    summarizedTurns: 0,
    summaryChars: 0,
  };
}

/** 给"不压缩 / 回退丢弃"的结果补上统计字段（策略恒为 drop）。 */
function dropResult(
  messages: readonly Message[],
  contextTokens: number,
  budgetRatio: number | undefined,
): CompressResult {
  return compressMessages(messages, { contextTokens, budgetRatio });
}

/** 构造注入请求的摘要 system 消息（不写回历史）。 */
function summaryMessage(summary: string, summarizedTurns: number): Message {
  // 手动 `/compact` 后 summarizedTurns 归零（旧轮已不在历史里），此时说清"更早"而不是"0 轮"。
  const label = summarizedTurns > 0 ? `已汇总 ${summarizedTurns} 轮旧对话` : "已汇总更早的对话";
  return {
    role: "system",
    content: `${SUMMARY_MESSAGE_PREFIX}（${label}）\n${summary}`,
  };
}

/** 识别 AbortError：用户取消要穿透，不能当摘要失败回退。 */
function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

/**
 * 创建可注入 loop 的异步压缩器（§5.2 / D1–D3）。
 *
 * 流程：
 * 1. 未超预算 → 原样返回（策略 drop），不产生额外开销；
 * 2. 超预算 → 保留最近 `keepRecentTurns` 轮原文，其余旧轮交给 `summarizeTurns`
 *    滚动并入上一版摘要（D1）；
 * 3. 摘要作为 system 消息注入请求副本，不写回历史，也不改 session 全量消息；
 * 4. 摘要超时/报错/空 → 回退 v0.1 整轮丢弃（D3），并记一条 debug 警告；
 * 5. 外部 signal 中断 → 抛 AbortError，不吞掉用户取消。
 *
 * 返回的函数是**有状态**的：滚动摘要只把"新掉出保留窗口的旧轮"并入上一版摘要，
 * 避免每次请求都全量重摘要（D1）。
 */
export function createCompressor(
  client: LlmClient,
  options: CompressorOptions = {},
): CompressFn {
  const keepRecentTurns = Math.max(
    1,
    Math.floor(options.keepRecentTurns ?? DEFAULT_KEEP_RECENT_TURNS),
  );
  const budgetRatio = options.budgetRatio;
  const maxSummaryChars = options.maxSummaryChars ?? SUMMARY_MAX_CHARS;
  let previousSummary = options.previousSummary?.trim() ?? "";
  // V2-1-4：从会话文件恢复"已汇总到第几轮"；缺了它重启后会把旧轮重新摘要一遍。
  let coveredTurns =
    previousSummary === ""
      ? 0
      : Math.max(0, Math.floor(options.initialCoveredTurns ?? 0));

  return async (messages, contextTokens, signal) => {
    const budget = computeBudgetTokens(contextTokens, budgetRatio);
    const beforeTokens = estimateMessagesTokens(messages);

    // 未超预算：不摘要也不丢轮，行为与 v0.1 一致。
    // V3-2-6：手动压缩过的会话历史已被截短，摘要只剩内存里的 previousSummary，
    // 因此这里必须把它补回请求副本，否则早期上下文会从下一轮开始丢失。
    if (beforeTokens <= budget) {
      if (options.injectSummaryWhenUnderBudget !== true || previousSummary.length === 0) {
        return dropResult(messages, contextTokens, budgetRatio);
      }
      const { system, turns } = groupIntoTurns(messages);
      const injected: Message[] = system.map(cloneMessage);
      injected.push(summaryMessage(previousSummary, coveredTurns));
      for (const turn of turns) {
        for (const message of turn) {
          injected.push(cloneMessage(message));
        }
      }
      return {
        messages: injected,
        droppedTurns: 0,
        keptTurns: turns.length,
        beforeTokens,
        afterTokens: estimateMessagesTokens(injected),
        truncated: false,
        strategy: "summary",
        summarizedTurns: 0,
        summary: previousSummary,
        summaryChars: Array.from(previousSummary).length,
      };
    }

    const { system, turns } = groupIntoTurns(messages);
    const recentCount = Math.min(keepRecentTurns, turns.length);
    const oldEnd = turns.length - recentCount;
    const start = Math.min(coveredTurns, oldEnd);
    const newOldTurns = turns.slice(start, oldEnd);

    // 没有可摘要的旧轮，也没有上一版摘要：只能退回 v0.1 的整轮丢弃。
    if (newOldTurns.length === 0 && previousSummary.length === 0) {
      return dropResult(messages, contextTokens, budgetRatio);
    }

    let summarized;
    try {
      summarized = await summarizeTurns(client, newOldTurns, {
        previousSummary: previousSummary.length > 0 ? previousSummary : undefined,
        maxChars: maxSummaryChars,
        timeoutMs: options.summarizeTimeoutMs,
        signal,
      });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      options.debug?.(
        `摘要调用异常：${error instanceof Error ? error.message : String(error)}；已回退整轮丢弃。`,
      );
      return dropResult(messages, contextTokens, budgetRatio);
    }

    if (!summarized.ok) {
      options.debug?.(
        `摘要失败（${summarized.failure}）：${summarized.error}；已回退整轮丢弃。`,
      );
      return dropResult(messages, contextTokens, budgetRatio);
    }

    previousSummary = summarized.summary;
    coveredTurns = start + newOldTurns.length;
    options.onSummaryChange?.({ summary: previousSummary, summarizedTurns: coveredTurns });
    const recentTurns = turns.slice(oldEnd);

    const resultMessages: Message[] = system.map(cloneMessage);
    resultMessages.push(summaryMessage(previousSummary, coveredTurns));
    for (const turn of recentTurns) {
      for (const message of turn) {
        resultMessages.push(cloneMessage(message));
      }
    }

    // 摘要 + 最近轮仍超预算（例如最近轮本身极长）：沿用 v0.1 的截断兜底。
    let truncated = false;
    if (estimateMessagesTokens(resultMessages) > budget && recentTurns.length > 0) {
      const latestTurn = recentTurns[recentTurns.length - 1]!;
      const truncatedTurn = truncateTurn(latestTurn, {});
      if (truncatedTurn.changed) {
        const tailStart = resultMessages.length - latestTurn.length;
        resultMessages.splice(tailStart, latestTurn.length, ...truncatedTurn.messages);
        truncated = true;
      }
    }

    return {
      messages: resultMessages,
      droppedTurns: oldEnd,
      keptTurns: recentTurns.length,
      beforeTokens,
      afterTokens: estimateMessagesTokens(resultMessages),
      truncated,
      strategy: "summary",
      summarizedTurns: newOldTurns.length,
      summary: previousSummary,
      summaryChars: Array.from(previousSummary).length,
    };
  };
}
