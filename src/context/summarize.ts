// V2-1-1 滚动摘要器（plan §3.1 / D1–D3）
//
// 目的：把"即将被丢弃的旧轮"和"上一版摘要"交给同一个 LlmClient，生成一份
// 结构化摘要（目标/约束/决策/文件/待办）。摘要本身不进入消息历史，由 loop
// 以 system 消息注入请求（见 plan §5.2）。
//
// 边界（§3.1）：纯逻辑模块，不做 I/O 决策、不打印、不碰会话存储；失败只分类
// 返回，不抛给主流程——摘要失败必须回退到 v0.1 丢弃策略（D3）。
//
// 为什么在代码里再补一次五小节：模型不保证每次都吐全标题；缺节时补「（暂无）」
// 能让下游 prompt 结构稳定，也便于测试固定验收（testing.md V2-1-1 P1 A）。

import type { LlmClient, Message } from "../types.js";

/** 摘要正文上限（plan D2：2,000 字符）。 */
export const SUMMARY_MAX_CHARS = 2_000;

/** 摘要调用默认超时（plan D3：15s），超时回退丢弃策略。 */
export const SUMMARY_TIMEOUT_MS = 15_000;

/**
 * `MEWCODE_SUMMARY_TIMEOUT_MS` 的可配下限（V3-2-4 / D7）。
 * 再小会把正常但稍慢的摘要调用误判为超时，反而让压缩失效。
 */
export const SUMMARY_TIMEOUT_MIN_MS = 500;

/** `MEWCODE_SUMMARY_TIMEOUT_MS` 的可配上限（V3-2-4 / D7）：超过 2 分钟用户会以为卡死。 */
export const SUMMARY_TIMEOUT_MAX_MS = 120_000;

/** `MEWCODE_SUMMARY_TIMEOUT_MS` 的解析结果。 */
export interface SummaryTimeoutResolution {
  /** 生效的超时毫秒数。 */
  readonly timeoutMs: number;
  /** 非 undefined 表示环境变量非法或越界被夹取，入口应提示一次。 */
  readonly notice?: string;
}

/**
 * 解析 `MEWCODE_SUMMARY_TIMEOUT_MS`（V3-2-4 / D7）：缺省 15s，夹取 500–120000ms。
 *
 * 非法值回落默认、越界值夹取到边界，并附带一次性提示——静默改值会让用户
 * 以为"配了但没生效"，下一次排障又要重新猜一遍。
 */
export function resolveSummaryTimeoutEnv(raw: string | undefined): SummaryTimeoutResolution {
  if (raw === undefined || raw.trim() === "") {
    return { timeoutMs: SUMMARY_TIMEOUT_MS };
  }

  const value = Number(raw.trim());
  if (!Number.isFinite(value) || value <= 0) {
    return {
      timeoutMs: SUMMARY_TIMEOUT_MS,
      notice: `MEWCODE_SUMMARY_TIMEOUT_MS=${raw} 不是有效毫秒数，已回落 ${SUMMARY_TIMEOUT_MS}ms。`,
    };
  }

  if (value < SUMMARY_TIMEOUT_MIN_MS) {
    return {
      timeoutMs: SUMMARY_TIMEOUT_MIN_MS,
      notice: `MEWCODE_SUMMARY_TIMEOUT_MS=${raw} 过小，已夹取到 ${SUMMARY_TIMEOUT_MIN_MS}ms。`,
    };
  }

  if (value > SUMMARY_TIMEOUT_MAX_MS) {
    return {
      timeoutMs: SUMMARY_TIMEOUT_MAX_MS,
      notice: `MEWCODE_SUMMARY_TIMEOUT_MS=${raw} 过大，已夹取到 ${SUMMARY_TIMEOUT_MAX_MS}ms。`,
    };
  }

  return { timeoutMs: Math.floor(value) };
}

/** 摘要被截断时追加的标记（与 v0.1 的截断风格保持一致）。 */
export const SUMMARY_TRUNCATED_SUFFIX = "…（摘要已截断）";

/** 单条消息进入摘要 prompt 的字符上限，避免一条超长工具输出撑爆输入。 */
export const MAX_SUMMARY_MESSAGE_CHARS = 2_000;

/** 旧轮转录进入 prompt 的总字符上限（滚动摘要输入应保持稳定，D1）。 */
export const MAX_SUMMARY_TRANSCRIPT_CHARS = 8_000;

/** 摘要必须包含的五个小节（顺序固定；middle 层只接受这一种结构）。 */
export const SUMMARY_SECTIONS = ["目标", "约束", "决策", "文件", "待办"] as const;

/** 五个小节的名称。 */
export type SummarySection = (typeof SUMMARY_SECTIONS)[number];

/** 摘要失败分类：超时 / 调用报错 / 返回空（D3 回退触发条件）。 */
export type SummarizeFailure = "timeout" | "error" | "empty";

/** 摘要结果：成功带摘要与是否截断；失败带分类与可读原因。 */
export type SummarizeResult =
  | { readonly ok: true; readonly summary: string; readonly truncated: boolean }
  | { readonly ok: false; readonly failure: SummarizeFailure; readonly error: string };

/** `summarizeTurns` 的可选项。 */
export interface SummarizeOptions {
  /** 上一版摘要；首次摘要为空。 */
  readonly previousSummary?: string;
  /** 正文上限覆盖（测试用）；缺省 {@link SUMMARY_MAX_CHARS}。 */
  readonly maxChars?: number;
  /** 超时覆盖（测试用）；缺省 {@link SUMMARY_TIMEOUT_MS}。 */
  readonly timeoutMs?: number;
  /** 外部中断（Esc / 轮次取消），必须透传给 LLM 调用。 */
  readonly signal?: AbortSignal;
}

/** 摘要系统的固定指令：只输出五小节，保留可执行细节。 */
const SUMMARY_SYSTEM_PROMPT = [
  "你是 MewAgent 的会话摘要器。把「已有摘要」与「新增旧轮」合并成一份新的结构化摘要，供后续对话继续使用。",
  "",
  "要求：",
  "1. 只输出摘要正文，不要解释、不要客套、不要代码块围栏。",
  "2. 必须恰好包含以下五个二级标题小节，顺序固定：",
  "## 目标",
  "## 约束",
  "## 决策",
  "## 文件",
  "## 待办",
  "3. 每节用简洁条目列出；确实没有内容的节写「（暂无）」。",
  "4. 保留可执行细节：目标、否决过的方案及原因、权限/流程顺序、文件名与路径、未完成项；文件名优先写完整相对路径。",
  "5. 不要编造对话中没有的信息；不确定的细节宁可省略。",
  // 模型实测会压着上限写、再被 normalizeSummary 截掉尾部小节；留 10% 余量并把「五节齐全」提到
  // 长度约束之前，保证「文件」「待办」不被截断（V2-1-5 验收发现）。
  `6. 全文（含五个小节标题）不超过 ${Math.floor(SUMMARY_MAX_CHARS * 0.9)} 字符；每节最多 6 条、每条一行；宁可压缩措辞，也不得省略或合并小节。`,
].join("\n");

/** 小节的常见别名：模型可能写成「已做决定」「涉及文件」「未完成项」等。 */
const SECTION_ALIASES: Readonly<Record<SummarySection, readonly string[]>> = {
  目标: ["目标", "目的"],
  约束: ["约束", "限制", "前提"],
  决策: ["决策", "已做决定", "决定", "结论"],
  文件: ["文件", "涉及文件", "路径"],
  待办: ["待办", "未完成项", "下一步", "TODO"],
};

const ROLE_LABELS: Readonly<Record<Message["role"], string>> = {
  system: "系统",
  user: "用户",
  assistant: "助手",
  tool: "工具结果",
};

/** 按码点截断文本（不切坏代理对），超限时追加截断标记。 */
function clipText(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) {
    return text;
  }
  return `${chars.slice(0, maxChars).join("")}…（已截断）`;
}

/** 把一轮消息渲染成可读转录（tool_calls 只记工具名，arguments 不展开）。 */
function renderTurn(messages: readonly Message[]): string {
  const lines: string[] = [];
  for (const message of messages) {
    const content = clipText(message.content, MAX_SUMMARY_MESSAGE_CHARS);
    if (message.role === "assistant") {
      const toolNames = message.toolCalls.map((call) => call.name).join(", ");
      lines.push(toolNames.length > 0 ? `助手：${content}（工具调用：${toolNames}）` : `助手：${content}`);
      continue;
    }
    lines.push(`${ROLE_LABELS[message.role]}：${content}`);
  }
  return lines.join("\n");
}

/** 渲染旧轮转录：轮间空行分隔，总量超限时截断并标记（D1 输入稳定）。 */
function renderTurns(turns: readonly (readonly Message[])[]): string {
  const chunks = turns.filter((turn) => turn.length > 0).map(renderTurn);
  const transcript = chunks.join("\n\n");
  const chars = Array.from(transcript);
  if (chars.length <= MAX_SUMMARY_TRANSCRIPT_CHARS) {
    return transcript;
  }
  return `${chars.slice(0, MAX_SUMMARY_TRANSCRIPT_CHARS).join("")}…（转录已截断）`;
}

/** 去掉模型可能加的 ``` 围栏（不影响其它内容）。 */
function stripCodeFences(text: string): string {
  if (!text.startsWith("```")) {
    return text;
  }
  return text.replace(/^```[^\n]*\n?/, "").replace(/\n?```\s*$/, "");
}

/** 标题归一化：去掉 markdown 修饰后匹配小节别名。 */
function matchSection(heading: string): SummarySection | undefined {
  const normalized = heading.replace(/[*#:：\s]/g, "");
  for (const section of SUMMARY_SECTIONS) {
    for (const alias of SECTION_ALIASES[section]) {
      if (normalized.includes(alias)) {
        return section;
      }
    }
  }
  return undefined;
}

/** 解析「## 标题 + 正文」结构；同一小节多次出现时保留第一份非空正文。 */
function parseSections(text: string): Map<SummarySection, string> {
  const sections = new Map<SummarySection, string>();
  let current: SummarySection | undefined;
  let buffer: string[] = [];
  const flush = (): void => {
    if (current === undefined || sections.has(current)) {
      return;
    }
    const body = buffer.join("\n").trim();
    if (body.length > 0) {
      sections.set(current, body);
    }
  };
  for (const line of text.split(/\r?\n/)) {
    const match = /^#{1,4}\s*(.+?)\s*$/.exec(line.trim());
    const section = match === null ? undefined : matchSection(match[1] ?? "");
    if (section !== undefined) {
      flush();
      current = section;
      buffer = [];
      continue;
    }
    if (current !== undefined) {
      buffer.push(line);
    }
  }
  flush();
  return sections;
}

/** 截断整理后的摘要（超限时保留前 N 字符并加标记）。 */
function truncateSummary(
  text: string,
  maxChars: number,
): { readonly summary: string; readonly truncated: boolean } {
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : SUMMARY_MAX_CHARS;
  const chars = Array.from(text);
  if (chars.length <= limit) {
    return { summary: text, truncated: false };
  }
  return { summary: `${chars.slice(0, limit).join("")}${SUMMARY_TRUNCATED_SUFFIX}`, truncated: true };
}

/**
 * 把任意摘要文本归一成「五个小节、固定顺序」的结构。
 *
 * - 缺节补「（暂无）」；
 * - 完全没有标题时，把正文整体归入「目标」（避免丢内容）；
 * - 超过 maxChars 时截断并标记。
 */
export function normalizeSummary(
  text: string,
  maxChars: number = SUMMARY_MAX_CHARS,
): { readonly summary: string; readonly truncated: boolean } {
  const cleaned = stripCodeFences(text.trim()).trim();
  const sections = parseSections(cleaned);
  if (sections.size === 0 && cleaned.length > 0) {
    sections.set("目标", cleaned);
  }
  const blocks = SUMMARY_SECTIONS.map(
    (section) => `## ${section}\n${sections.get(section) ?? "（暂无）"}`,
  );
  return truncateSummary(blocks.join("\n\n"), maxChars);
}

/**
 * 构造摘要调用的消息：system=固定指令，user=上一版摘要 + 新增旧轮转录。
 *
 * 结构固定便于测试断言，也便于在 debug 日志里定位 prompt。
 */
export function buildSummarizeMessages(
  previousSummary: string | undefined,
  turns: readonly (readonly Message[])[],
): Message[] {
  const previous = previousSummary?.trim() ?? "";
  const userContent = [
    "## 已有摘要（可能为空）",
    previous.length > 0 ? previous : "（无，这是第一版摘要）",
    "",
    "## 新增旧轮（按时间顺序）",
    renderTurns(turns),
  ].join("\n");
  return [
    { role: "system", content: SUMMARY_SYSTEM_PROMPT },
    { role: "user", content: userContent },
  ];
}

/** 超时错误（只用于 Promise.race 的拒绝原因）。 */
function timeoutError(): Error {
  const error = new Error("摘要超时");
  error.name = "TimeoutError";
  return error;
}

/** 读中断状态：包成函数避免 TS 把早先的 `aborted === true` 检查当成不变式。 */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** 外部中断错误：与 mock/fetch 的 AbortError 约定保持一致。 */
function abortError(reason: unknown): Error {
  const message =
    typeof reason === "string" && reason.length > 0 ? reason : "摘要调用已中断（AbortSignal）。";
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

/** 错误转可读文本（分类结果里给调用方记日志用）。 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 解析超时参数：非法值回退默认值。 */
function resolveTimeoutMs(timeoutMs: number | undefined): number {
  return timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0
    ? Math.floor(timeoutMs)
    : SUMMARY_TIMEOUT_MS;
}

/**
 * 滚动摘要：把旧轮并入上一版摘要，返回结构化摘要或失败分类。
 *
 * 失败语义（D3）：
 * - 调用报错 → `failure: "error"`；
 * - 内部超时 → `failure: "timeout"`（即使客户端不响应 signal，也会按超时返回）；
 * - 返回空白 → `failure: "empty"`。
 * 外部 signal 已中断时**抛 AbortError**（这是用户主动取消，不是摘要失败，不应被
 * 当作"回退 drop"继续跑）。
 *
 * 没有旧轮时：有上一版摘要就直接归一返回（不调模型）；两者都没有返回 empty。
 */
export async function summarizeTurns(
  client: LlmClient,
  turns: readonly (readonly Message[])[],
  options: SummarizeOptions = {},
): Promise<SummarizeResult> {
  if (isAborted(options.signal)) {
    throw abortError(options.signal?.reason);
  }

  const previousSummary = options.previousSummary?.trim() ?? "";
  const hasTurns = turns.some((turn) => turn.length > 0);
  if (!hasTurns) {
    if (previousSummary.length === 0) {
      return { ok: false, failure: "empty", error: "没有可摘要的旧轮，也没有上一版摘要。" };
    }
    const normalized = normalizeSummary(previousSummary, options.maxChars);
    return { ok: true, summary: normalized.summary, truncated: normalized.truncated };
  }

  const controller = new AbortController();
  const onExternalAbort = (): void => {
    controller.abort();
  };
  options.signal?.addEventListener("abort", onExternalAbort, { once: true });
  const timeoutMs = resolveTimeoutMs(options.timeoutMs);
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(timeoutError());
    }, timeoutMs);
  });

  try {
    const result = await Promise.race([
      client.chat(buildSummarizeMessages(previousSummary, turns), [], {
        signal: controller.signal,
      }),
      timeout,
    ]);
    const content = result.content.trim();
    if (content.length === 0) {
      return { ok: false, failure: "empty", error: "摘要模型返回了空内容。" };
    }
    const normalized = normalizeSummary(content, options.maxChars);
    return { ok: true, summary: normalized.summary, truncated: normalized.truncated };
  } catch (error) {
    if (isAborted(options.signal)) {
      throw abortError(options.signal?.reason);
    }
    if (timedOut) {
      return {
        ok: false,
        failure: "timeout",
        error: `摘要超时（>${timeoutMs}ms），已回退丢弃策略。`,
      };
    }
    return { ok: false, failure: "error", error: errorMessage(error) };
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}
