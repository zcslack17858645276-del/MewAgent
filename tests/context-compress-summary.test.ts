// V2-1-2 摘要压缩策略：createCompressor 的单测。
//
// 覆盖：未超预算不摘要、超预算保留最近 2 轮并摘要旧轮、滚动合并、失败/超时/空回退
// drop、abort 穿透、摘要注入不写回历史、工具配对不被破坏、统计字段。

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_KEEP_RECENT_TURNS,
  SUMMARY_MESSAGE_PREFIX,
  compressMessages,
  createCompressor,
} from "../src/context/compress.js";
import type {
  LlmChatOptions,
  LlmChatResult,
  LlmClient,
  Message,
  ToolSpec,
} from "../src/types.js";

const SYSTEM: Message = { role: "system", content: "sys" };

interface ChatCall {
  readonly messages: readonly Message[];
  readonly tools: readonly ToolSpec[];
  readonly signal: AbortSignal | undefined;
}

const SUMMARY_TEXT = [
  "## 目标",
  "完成 v0.2 摘要压缩",
  "## 约束",
  "核心自研，不改契约",
  "## 决策",
  "滚动摘要 + 失败回退 drop",
  "## 文件",
  "src/context/summarize.ts",
  "## 待办",
  "接入 loop",
].join("\n");

const SECOND_SUMMARY_TEXT = SUMMARY_TEXT.replace("接入 loop", "接入 loop 并落盘");

function fakeClient(
  handler: (call: ChatCall, callIndex: number) => Promise<LlmChatResult>,
): LlmClient & { readonly calls: ChatCall[] } {
  const calls: ChatCall[] = [];
  return {
    calls,
    async chat(
      messages: Message[],
      tools: ToolSpec[],
      opts?: LlmChatOptions,
    ): Promise<LlmChatResult> {
      calls.push({ messages, tools, signal: opts?.signal });
      return handler(calls[calls.length - 1]!, calls.length - 1);
    },
  };
}

function summaryClient(
  content: string | ((callIndex: number, call: ChatCall) => string),
): LlmClient & { readonly calls: ChatCall[] } {
  return fakeClient(async (call, index) => {
    const text = typeof content === "string" ? content : content(index, call);
    return { content: text, toolCalls: [], finishReason: "stop" };
  });
}

function turn(userContent: string, answer = "ok"): Message[] {
  return [
    { role: "user", content: userContent },
    { role: "assistant", content: answer, toolCalls: [] },
  ];
}

function history(...turns: Message[][]): Message[] {
  return [SYSTEM, ...turns.flat()];
}

/** 2 个"很旧且很长"的轮 + 2 个"最近且很短"的轮，用来稳定触发摘要路径。 */
function overBudgetHistory(): Message[] {
  return history(
    turn("old1 " + "a".repeat(1500)),
    turn("old2 " + "b".repeat(1500)),
    turn("recent3"),
    turn("recent4"),
  );
}

const CONTEXT_TOKENS = 400; // 预算 280：旧轮远大于预算，摘要 + 最近轮可放下

// ------------------------------------------------------------ 策略与统计

test("createCompressor：未超预算时不摘要，行为与 v0.1 一致", async () => {
  const client = summaryClient(SUMMARY_TEXT);
  const compress = createCompressor(client);
  const messages = history(turn("a"), turn("b"));

  const result = await compress(messages, 100_000);

  assert.equal(result.strategy, "drop");
  assert.equal(result.summary, undefined);
  assert.equal(result.summarizedTurns, 0);
  assert.equal(result.summaryChars, 0);
  assert.equal(client.calls.length, 0, "未超预算不应调用摘要模型");
  assert.deepEqual(result.messages, messages);
  assert.equal(result.droppedTurns, 0);
});

test("createCompressor：超预算时保留最近 2 轮原文、旧轮摘要并注入 system", async () => {
  const client = summaryClient(SUMMARY_TEXT);
  const compress = createCompressor(client);
  const messages = overBudgetHistory();

  const result = await compress(messages, CONTEXT_TOKENS);

  assert.equal(result.strategy, "summary");
  assert.equal(DEFAULT_KEEP_RECENT_TURNS, 2);
  assert.equal(result.keptTurns, 2);
  assert.equal(result.droppedTurns, 2);
  assert.equal(result.summarizedTurns, 2);
  assert.ok(result.summary !== undefined);
  assert.equal(result.summaryChars, Array.from(result.summary ?? "").length);
  assert.equal(result.beforeTokens, result.beforeTokens); // 便于阅读：统计存在
  assert.ok(result.afterTokens < result.beforeTokens);
  assert.ok(result.afterTokens <= 280);

  // 最近 2 轮原样保留，旧轮从请求副本里消失。
  assert.deepEqual(
    result.messages.map((message) => message.role),
    ["system", "system", "user", "assistant", "user", "assistant"],
  );
  const injected = result.messages[1]!;
  assert.equal(injected.role, "system");
  assert.ok(injected.content.startsWith(SUMMARY_MESSAGE_PREFIX));
  assert.ok(injected.content.includes("## 目标"));
  assert.equal(result.messages[2]!.role === "user" && result.messages[2]!.content, "recent3");
  assert.equal(result.messages[4]!.role === "user" && result.messages[4]!.content, "recent4");
  assert.ok(!result.messages.some((message) => message.content.includes("old1")));

  // 摘要不写回历史：原数组不被改动。
  assert.equal(messages.length, 9);
  assert.ok(!messages.some((message) => message.content.startsWith(SUMMARY_MESSAGE_PREFIX)));

  // 摘要 prompt 携带旧轮与"已有摘要"占位。
  assert.equal(client.calls.length, 1);
  const prompt = client.calls[0]!.messages.map((message) => message.content).join("\n");
  assert.ok(prompt.includes("历史") || prompt.includes("摘要"));
  assert.ok(prompt.includes("old1"));
  assert.ok(prompt.includes("old2"));
});

test("createCompressor：滚动合并只把新掉出窗口的旧轮并入上一版摘要", async () => {
  const client = summaryClient((index) =>
    index === 0 ? SUMMARY_TEXT : SECOND_SUMMARY_TEXT,
  );
  const compress = createCompressor(client);
  const first = overBudgetHistory();

  await compress(first, CONTEXT_TOKENS);
  const second = [...first, ...turn("newest5")];

  const result = await compress(second, CONTEXT_TOKENS);

  assert.equal(client.calls.length, 2);
  assert.equal(result.strategy, "summary");
  assert.equal(result.summarizedTurns, 1, "只应摘要新掉出保留窗口的 1 轮");
  assert.equal(result.keptTurns, 2);
  assert.equal(result.droppedTurns, 3);
  assert.ok(result.summary?.includes("接入 loop 并落盘"));

  // 第二次摘要 prompt 带着上一版摘要，而不是从零重摘。
  const secondPrompt = client.calls[1]!.messages.map((message) => message.content).join("\n");
  assert.ok(secondPrompt.includes("已有摘要"));
  assert.ok(secondPrompt.includes("完成 v0.2 摘要压缩"));
  assert.ok(secondPrompt.includes("recent3"));
  assert.ok(!secondPrompt.includes("old1"), "已摘要过的旧轮不应再次进入 prompt");

  // 已摘要的 recent3 被移出原文，最近两轮 newest5/recent4 保留。
  assert.ok(result.messages.some((message) => message.content === "newest5"));
  assert.ok(result.messages.some((message) => message.content === "recent4"));
  assert.ok(!result.messages.some((message) => message.content === "recent3"));
});

// ------------------------------------------------------------ 回退与中断

test("createCompressor：摘要抛错时回退 drop，消息仍可发送", async () => {
  const client = fakeClient(async () => {
    throw new Error("boom");
  });
  const debugMessages: string[] = [];
  const compress = createCompressor(client, {
    debug: (message) => debugMessages.push(message),
  });

  const result = await compress(overBudgetHistory(), CONTEXT_TOKENS);

  assert.equal(result.strategy, "drop");
  assert.equal(result.summary, undefined);
  assert.equal(result.summarizedTurns, 0);
  assert.equal(result.summaryChars, 0);
  assert.ok(result.messages.length >= 2);
  assert.equal(result.messages[0]!.role, "system");
  assert.ok(!result.messages.some((message) => message.role === "tool"));
  assert.equal(debugMessages.length, 1);
  assert.ok(debugMessages[0]!.includes("回退"));
});

test("createCompressor：摘要超时回退 drop", async () => {
  const client = fakeClient(() => new Promise<LlmChatResult>(() => {}));
  const debugMessages: string[] = [];
  const compress = createCompressor(client, {
    summarizeTimeoutMs: 20,
    debug: (message) => debugMessages.push(message),
  });

  const result = await compress(overBudgetHistory(), CONTEXT_TOKENS);

  assert.equal(result.strategy, "drop");
  assert.equal(result.summary, undefined);
  assert.equal(debugMessages.length, 1);
  assert.ok(debugMessages[0]!.includes("timeout"));
});

test("createCompressor：摘要模型返回空内容回退 drop", async () => {
  const client = summaryClient("   \n  ");
  const debugMessages: string[] = [];
  const compress = createCompressor(client, {
    debug: (message) => debugMessages.push(message),
  });

  const result = await compress(overBudgetHistory(), CONTEXT_TOKENS);

  assert.equal(result.strategy, "drop");
  assert.equal(result.summary, undefined);
  assert.equal(debugMessages.length, 1);
  assert.ok(debugMessages[0]!.includes("empty"));
});

test("createCompressor：外部 abort 直接穿透，不按摘要失败回退", async () => {
  const client = summaryClient(SUMMARY_TEXT);
  const compress = createCompressor(client);
  const controller = new AbortController();
  controller.abort();

  await assert.rejects(
    compress(overBudgetHistory(), CONTEXT_TOKENS, controller.signal),
    (error: unknown) => (error as Error).name === "AbortError",
  );
  assert.equal(client.calls.length, 0, "已中断时不应再调用摘要模型");
});

// ------------------------------------------------------------ 边界

test("createCompressor：只有一个超长轮时退回 v0.1 截断兜底", async () => {
  const client = summaryClient(SUMMARY_TEXT);
  const compress = createCompressor(client);
  const messages = history(turn("run", "y".repeat(10_000)));

  const result = await compress(messages, 200);

  assert.equal(result.strategy, "drop");
  assert.equal(result.summary, undefined);
  assert.equal(result.summarizedTurns, 0);
  assert.equal(result.truncated, true);
  const sentAssistant = result.messages.find((message) => message.role === "assistant");
  assert.ok(sentAssistant !== undefined && sentAssistant.role === "assistant");
  assert.ok(sentAssistant.content.length < 4_100);
});

test("createCompressor：摘要时旧轮里的工具配对整轮移除，不产生悬空 tool", async () => {
  const toolTurn: Message[] = [
    { role: "user", content: "old-tool " + "z".repeat(1500) },
    {
      role: "assistant",
      content: "调用工具",
      toolCalls: [{ id: "call_1", name: "read_file", arguments: '{"path":"a.ts"}' }],
    },
    { role: "tool", toolCallId: "call_1", content: "tool output" },
  ];
  const messages = history(
    turn("old1 " + "a".repeat(1500)),
    toolTurn,
    turn("recent3"),
    turn("recent4"),
  );
  const client = summaryClient(SUMMARY_TEXT);
  const compress = createCompressor(client);

  const result = await compress(messages, CONTEXT_TOKENS);

  assert.equal(result.strategy, "summary");
  assert.ok(!result.messages.some((message) => message.role === "tool"));
  assert.equal(result.messages[2]!.role, "user");
  assert.equal(result.messages[2]!.content, "recent3");
});

test("createCompressor：keepRecentTurns 可配置", async () => {
  const client = summaryClient(SUMMARY_TEXT);
  const compress = createCompressor(client, { keepRecentTurns: 1 });
  const messages = history(
    turn("old1 " + "a".repeat(1500)),
    turn("old2 " + "b".repeat(1500)),
    turn("recent3"),
    turn("recent4"),
  );

  const result = await compress(messages, CONTEXT_TOKENS);

  assert.equal(result.strategy, "summary");
  assert.equal(result.keptTurns, 1);
  assert.equal(result.summarizedTurns, 3);
  assert.ok(result.messages.some((message) => message.content === "recent4"));
  assert.ok(!result.messages.some((message) => message.content === "recent3"));
});

test("compressMessages（v0.1 纯函数）：新增统计字段为 drop 默认值", () => {
  const messages = history(turn("a"), turn("b"));
  const result = compressMessages(messages);

  assert.equal(result.strategy, "drop");
  assert.equal(result.summarizedTurns, 0);
  assert.equal(result.summaryChars, 0);
  assert.equal(result.summary, undefined);
});
