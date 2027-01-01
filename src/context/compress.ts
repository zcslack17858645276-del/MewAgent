
import type { LlmClient, Message } from "../types.js";
import {
  computeBudgetTokens,
  DEFAULT_CONTEXT_TOKENS,
  estimateMessageTokens,
  estimateMessagesTokens,
} from "./tokens.js";
import { SUMMARY_MAX_CHARS, summarizeTurns } from "./summarize.js";

export const MAX_TOOL_CONTENT_CHARS = 2_000;

export const MAX_ASSISTANT_CONTENT_CHARS = 4_000;

/** 截断标记：让模型/用户知道这里被裁剪过。 */
export const TRUNCATED_SUFFIX = "…（已截断）";

/** `compressMessages` 的可选项。 */
export interface CompressOptions {
  /** 去掉 system 后，用户消息位于当前逻辑轮的补充位置。 */
  readonly isSupplement?: (position: number) => boolean;
  /** 上下文窗口 token 数；缺省 {@link DEFAULT_CONTEXT_TOKENS}。 */
  readonly contextTokens?: number;
  /** 预算比例；缺省 0.7。 */
  readonly budgetRatio?: number;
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
  /** 最新一轮或独立任务的摘要是否发生内容截断。 */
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

export type CompressFn = (
  messages: readonly Message[],
  contextTokens: number,
  signal?: AbortSignal,
) => Promise<CompressResult>;

/** `createCompressor` 的可选项。 */
export interface CompressorOptions {
  /** 独立任务按剩余预算注入通用对话摘要。既有会话继续使用五节摘要。 */
  readonly generalSummary?: boolean;
  readonly isSupplement?: CompressOptions["isSupplement"];
  /** 预算比例；缺省 0.7。 */
  readonly budgetRatio?: number;
  /** 保留最近多少轮原文；缺省 {@link DEFAULT_KEEP_RECENT_TURNS}。 */
  readonly keepRecentTurns?: number;
  /** 摘要正文上限；缺省 {@link SUMMARY_MAX_CHARS}。 */
  readonly maxSummaryChars?: number;
  /** 单次摘要超时；缺省 15s。 */
  readonly summarizeTimeoutMs?: number;
  readonly previousSummary?: string;
  readonly initialCoveredTurns?: number;
  /** 手动摘要只强制汇总旧轮，不用缩小预算触发截断。 */
  readonly manual?: boolean;
  /** 在预算内也用已确认的摘要替代其覆盖的原文。 */
  readonly injectSummaryWhenUnderBudget?: boolean;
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
export function groupIntoTurns(messages: readonly Message[], isSupplement?: CompressOptions["isSupplement"]): {
  readonly system: Message[];
  readonly turns: readonly (readonly Message[])[];
} {
  const system: Message[] = [];
  const turns: Message[][] = [];
  let current: Message[] | null = null;
  let position = -1;
  for (const message of messages) {
    if (message.role === "system") {
      system.push(message);
      continue;
    }
    position++;
    if (current === null || (message.role === "user" && !isSupplement?.(position))) {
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
  const { system, turns } = groupIntoTurns(messages, options.isSupplement);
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
  isSupplement?: CompressOptions["isSupplement"],
): CompressResult {
  return compressMessages(messages, { contextTokens, budgetRatio, isSupplement });
}

/** 构造注入请求的摘要 system 消息（不写回历史）。 */
function summaryMessage(summary: string, summarizedTurns: number): Message {
  // 兼容旧版仅保留摘要、覆盖数为零的会话。
  const label = summarizedTurns > 0 ? `已汇总 ${summarizedTurns} 轮旧对话` : "已汇总更早的对话";
  return {
    role: "system",
    content: `${SUMMARY_MESSAGE_PREFIX}（${label}）\n${summary}`,
  };
}

/** 摘要标记与正文合计占用剩余预算。按码点找最长前缀，不拆分代理对。 */
function fitSummary(summary: string, turns: number, room: number): string {
  const fits = (text: string) => estimateMessageTokens(summaryMessage(text, turns)) <= room;
  if (fits(summary)) return summary;
  const points = Array.from(summary);
  let low = 0;
  let high = points.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(points.slice(0, mid).join("") + "…")) low = mid;
    else high = mid - 1;
  }
  return points.slice(0, low).join("") + "…";
}

/** 识别 AbortError：用户取消要穿透，不能当摘要失败回退。 */
function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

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
  let coveredTurns =
    previousSummary === ""
      ? 0
      : Math.max(0, Math.floor(options.initialCoveredTurns ?? 0));

  return async (messages, contextTokens, signal) => {
    const budget = computeBudgetTokens(contextTokens, budgetRatio);
    const beforeTokens = estimateMessagesTokens(messages);

    const { system, turns } = groupIntoTurns(messages, options.isSupplement);
    let oldEnd = Math.max(0, turns.length - keepRecentTurns);
    let summaryRoom = budget;
    if (options.generalSummary && beforeTokens > budget && !options.manual) {
      // 优先保留最近两轮。连摘要标记与一个码点也放不下时，把更早的一整轮并入摘要。
      summaryRoom -= estimateMessagesTokens(system);
      for (let i = turns.length - 1; i >= oldEnd; i--) {
        const remaining = summaryRoom - estimateMessagesTokens(turns[i]!);
        if (remaining < estimateMessageTokens(summaryMessage("摘…", i))) {
          // 系统提示和最新一轮不能换成摘要。没有可用空间就避免产生无效的模型请求。
          if (i === turns.length - 1) return dropResult(messages, contextTokens, budgetRatio, options.isSupplement);
          oldEnd = i + 1;
          break;
        }
        summaryRoom = remaining;
      }
    }
    // v3 的 summarizedTurns 计 user 消息。以完整逻辑轮为单位恢复覆盖边界。
    const counts = [0];
    for (const turn of turns) counts.push(counts.at(-1)! + turn.filter(m => m.role === "user").length);
    let start = 0;
    if (options.isSupplement) {
      const available = options.manual ? turns.length : Math.max(0, turns.length - 1);
      while (start < available && counts[start + 1]! <= coveredTurns) start++;
    } else start = Math.min(coveredTurns, oldEnd);
    // 按实际待发送的内容核算预算，避免会话全量历史反复触发摘要。
    if (!options.manual) {
      const inject = options.injectSummaryWhenUnderBudget && previousSummary !== "";
      const active = inject
        ? [...system, summaryMessage(previousSummary, start), ...turns.slice(start).flat()]
        : messages;
      const activeTokens = estimateMessagesTokens(active);
      if (activeTokens <= budget) {
        if (!inject) return dropResult(messages, contextTokens, budgetRatio, options.isSupplement);
        return {
          messages: active.map(cloneMessage),
          droppedTurns: 0,
          keptTurns: turns.length - start,
          beforeTokens: activeTokens,
          afterTokens: activeTokens,
          truncated: false,
          strategy: "summary",
          summarizedTurns: 0,
          summary: previousSummary,
          summaryChars: Array.from(previousSummary).length,
        };
      }
    }
    const newOldTurns = turns.slice(start, oldEnd);

    // 没有可摘要的旧轮，也没有上一版摘要：只能退回 v0.1 的整轮丢弃。
    if (newOldTurns.length === 0 && previousSummary.length === 0) {
      return dropResult(messages, contextTokens, budgetRatio, options.isSupplement);
    }

    if (options.isSupplement && !newOldTurns.length && previousSummary) {
      const recent = turns.slice(start);
      const active = [...system, summaryMessage(previousSummary, start), ...recent.flat()].map(cloneMessage);
      options.onSummaryChange?.({ summary: previousSummary, summarizedTurns: coveredTurns });
      return { messages: active, strategy: "summary", droppedTurns: start, keptTurns: recent.length,
        beforeTokens, afterTokens: estimateMessagesTokens(active), truncated: false, summarizedTurns: 0,
        summary: previousSummary, summaryChars: Array.from(previousSummary).length };
    }
    let summarized;
    try {
      summarized = await summarizeTurns(client, newOldTurns, {
        generalSummary: options.generalSummary,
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
      return dropResult(messages, contextTokens, budgetRatio, options.isSupplement);
    }

    if (!summarized.ok) {
      options.debug?.(
        `摘要失败（${summarized.failure}）：${summarized.error}；已回退整轮丢弃。`,
      );
      return dropResult(messages, contextTokens, budgetRatio, options.isSupplement);
    }

    signal?.throwIfAborted();
    previousSummary = summarized.summary;
    const boundary = start + newOldTurns.length;
    coveredTurns = options.isSupplement ? counts[boundary]! : boundary;
    options.onSummaryChange?.({ summary: previousSummary, summarizedTurns: coveredTurns });
    const recentTurns = turns.slice(boundary);

    const summary = options.generalSummary && !options.manual
      ? fitSummary(previousSummary, boundary, summaryRoom)
      : previousSummary;
    const resultMessages: Message[] = system.map(cloneMessage);
    resultMessages.push(summaryMessage(summary, boundary));
    for (const turn of recentTurns) {
      for (const message of turn) {
        resultMessages.push(cloneMessage(message));
      }
    }

    // 摘要 + 最近轮仍超预算（例如最近轮本身极长）：沿用 v0.1 的截断兜底。
    let truncated = options.generalSummary === true && (summarized.truncated || summary !== previousSummary);
    if (!options.manual && estimateMessagesTokens(resultMessages) > budget && recentTurns.length > 0) {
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
      summary,
      summaryChars: Array.from(summary).length,
    };
  };
}
