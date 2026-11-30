// V2-1-3：Agent Loop 注入异步压缩（摘要策略）的边界测试。
//
// 覆盖 testing.md "V2-1-3 Loop 注入异步压缩" 的 A 级项：
// - 注入的压缩函数被 await，且返回的副本用于请求（历史不被改写）；
// - 压缩失败/超时回退 v0.1 规则压缩，整轮不中断；
// - 压缩期间 abort（抛 AbortError / 忽略 signal 但已置 aborted）均收敛为 turn_end(aborted)；
// - 未注入 compress 时行为与 v0.1 一致（同步规则压缩）；
// - 多步循环中每轮请求前都会压缩。

import assert from "node:assert/strict";
import { test } from "node:test";

import { runAgent } from "../src/agent/loop.js";
import type { AgentLoopOptions } from "../src/agent/loop.js";
import { compressMessages } from "../src/context/compress.js";
import type { CompressFn, CompressResult } from "../src/context/compress.js";
import { ToolRegistry } from "../src/tools/registry.js";
import type {
  AgentEvent,
  LlmChatOptions,
  LlmChatResult,
  LlmClient,
  Message,
  ToolCall,
  ToolResult,
  ToolSpec,
} from "../src/types.js";

const WORKSPACE = "D:/workplace/testbed";
const SYSTEM_PROMPT = "你是测试用 MewAgent。";

interface ChatCall {
  readonly messages: readonly Message[];
  readonly tools: readonly ToolSpec[];
  readonly opts: LlmChatOptions | undefined;
}

interface ScriptedTurn {
  readonly content?: string;
  readonly toolCalls?: readonly ToolCall[];
  readonly finishReason?: string;
}

/** 按剧本依次返回的假 LLM；剧本用尽即抛错，避免意外多跑。 */
function createScriptedLlm(turns: readonly ScriptedTurn[]): LlmClient & { calls: ChatCall[] } {
  const calls: ChatCall[] = [];
  return {
    calls,
    async chat(messages, tools, opts): Promise<LlmChatResult> {
      calls.push({ messages: [...messages], tools, opts });
      const turn = turns[calls.length - 1];
      if (turn === undefined) {
        throw new Error(`剧本超出：第 ${calls.length} 次 chat 没有预设响应。`);
      }
      const toolCalls = [...(turn.toolCalls ?? [])];
      return {
        content: turn.content ?? "",
        toolCalls,
        finishReason: turn.finishReason ?? (toolCalls.length > 0 ? "tool_calls" : "stop"),
      };
    },
  };
}

function toolCall(id: string, name: string, args: Record<string, unknown>): ToolCall {
  return { id, name, arguments: JSON.stringify(args) };
}

function createEchoTool(): ToolResult {
  return { ok: true, output: "echo:hi" };
}

const echoTool = {
  name: "echo",
  description: "回显参数，仅用于测试。",
  parameters: { type: "object", properties: { text: { type: "string" } } },
  readOnly: true,
  run: async (): Promise<ToolResult> => createEchoTool(),
};

function collectEvents(): { events: AgentEvent[]; emit: (event: AgentEvent) => void } {
  const events: AgentEvent[] = [];
  return { events, emit: (event) => events.push(event) };
}

function eventTypes(events: readonly AgentEvent[]): string[] {
  return events.map((event) => event.type);
}

function baseOptions(
  llm: LlmClient,
  overrides: Partial<AgentLoopOptions> = {},
): AgentLoopOptions {
  return {
    llm,
    tools: new ToolRegistry(),
    workspace: WORKSPACE,
    systemPrompt: SYSTEM_PROMPT,
    messages: [{ role: "user", content: "你好" }],
    ...overrides,
  };
}

/** 摘要策略的压缩结果：请求副本被换成「历史摘要 + 最近一轮」。 */
function summaryCompressResult(overrides: Partial<CompressResult> = {}): CompressResult {
  return {
    messages: [
      { role: "system", content: "【历史摘要】（已汇总 3 轮旧对话）\n## 目标\n完成 V2-1-3" },
      { role: "user", content: "你好" },
    ],
    droppedTurns: 3,
    keptTurns: 1,
    beforeTokens: 900,
    afterTokens: 120,
    truncated: false,
    strategy: "summary",
    summarizedTurns: 3,
    summary: "## 目标\n完成 V2-1-3",
    summaryChars: 14,
    ...overrides,
  };
}

/** 构造一段必然超过预算（contextTokens=60 → budget=42）的旧历史。 */
function longHistory(): Message[] {
  return [
    { role: "user", content: "a".repeat(400) },
    { role: "assistant", content: "ok1", toolCalls: [] },
    { role: "user", content: "b".repeat(400) },
    { role: "assistant", content: "ok2", toolCalls: [] },
    { role: "user", content: "latest" },
  ];
}

function abortError(): Error {
  return Object.assign(new Error("压缩已被中断。"), { name: "AbortError" });
}

test("loop：注入 compress 时被 await，副本用于请求且历史不被改写", async () => {
  const llm = createScriptedLlm([{ content: "完成" }]);
  const order: string[] = [];
  const compressCalls: Array<{ messages: readonly Message[]; contextTokens: number; signal?: AbortSignal }> = [];
  const controller = new AbortController();
  const compressedStats: CompressResult[] = [];
  const compress: CompressFn = async (messages, contextTokens, signal) => {
    order.push("compress:start");
    compressCalls.push({ messages, contextTokens, signal });
    await new Promise((resolve) => setTimeout(resolve, 1));
    order.push("compress:end");
    return summaryCompressResult();
  };
  const { events, emit } = collectEvents();

  const result = await runAgent(
    baseOptions(llm, {
      messages: [{ role: "user", content: "你好" }],
      contextTokens: 100,
      compress,
      signal: controller.signal,
      onCompress: (info) => compressedStats.push(info),
      emit,
    }),
  );
  order.push("llm");

  assert.deepEqual(order, ["compress:start", "compress:end", "llm"], "compress 必须先 await 完成");
  assert.equal(compressCalls.length, 1);
  assert.equal(compressCalls[0]?.contextTokens, 100);
  assert.equal(compressCalls[0]?.signal, controller.signal, "signal 必须透传给压缩函数");
  // 发给 LLM 的是压缩副本（含【历史摘要】），不是原始历史。
  assert.deepEqual(
    llm.calls[0]?.messages.map((message) => message.content),
    summaryCompressResult().messages.map((message) => message.content),
  );
  // onCompress 收到带摘要信息的统计。
  assert.equal(compressedStats.length, 1);
  assert.equal(compressedStats[0]?.strategy, "summary");
  assert.equal(compressedStats[0]?.summarizedTurns, 3);
  assert.equal(compressedStats[0]?.summaryChars, 14);
  // 返回给调用方的历史仍是完整版（system + user + assistant），不含摘要消息。
  assert.deepEqual(
    result.messages.map((message) => message.role),
    ["system", "user", "assistant"],
  );
  assert.equal(result.messages[0]?.content, SYSTEM_PROMPT);
  assert.equal(result.stopReason, "stop");
  assert.deepEqual(eventTypes(events), ["assistant_text", "turn_end"]);
});

test("loop：compress 抛普通错误 → 回退规则压缩，整轮不中断", async () => {
  const llm = createScriptedLlm([{ content: "继续" }]);
  const compressedStats: CompressResult[] = [];
  const { emit } = collectEvents();
  const compress: CompressFn = async () => {
    throw new Error("摘要服务崩了");
  };

  const result = await runAgent(
    baseOptions(llm, {
      messages: longHistory(),
      contextTokens: 60,
      compress,
      onCompress: (info) => compressedStats.push(info),
      emit,
    }),
  );

  assert.equal(result.stopReason, "stop");
  assert.equal(result.finishReason, "stop");
  // 回退到 v0.1 规则压缩：system + 最新 user。
  assert.deepEqual(
    llm.calls[0]?.messages.map((message) => message.role),
    ["system", "user"],
  );
  assert.equal(llm.calls[0]?.messages[1]?.content, "latest");
  assert.equal(compressedStats.length, 1);
  assert.equal(compressedStats[0]?.strategy, "drop");
  assert.equal(compressedStats[0]?.droppedTurns, 2);
  // 历史完整保留（含本轮新 assistant）。
  assert.deepEqual(
    result.messages.map((message) => message.role),
    ["system", "user", "assistant", "user", "assistant", "user", "assistant"],
  );
});

test("loop：compress 抛 AbortError → turn_end(aborted)，不调用 LLM", async () => {
  const llm = createScriptedLlm([{ content: "不应发生" }]);
  const { events, emit } = collectEvents();
  const compress: CompressFn = async () => {
    throw abortError();
  };

  const result = await runAgent(
    baseOptions(llm, {
      messages: longHistory(),
      contextTokens: 60,
      compress,
      emit,
    }),
  );

  assert.equal(llm.calls.length, 0, "压缩中断后不应请求 LLM");
  assert.equal(result.stopReason, "aborted");
  assert.equal(result.steps, 0);
  assert.deepEqual(
    result.messages.map((message) => message.role),
    ["system", "user", "assistant", "user", "assistant", "user"],
  );
  assert.deepEqual(eventTypes(events), ["turn_end"]);
  const last = events[0];
  assert.ok(last !== undefined && last.type === "turn_end");
  assert.equal(last.reason, "aborted");
});

test("loop：压缩进行中 abort（压缩函数响应 signal）→ 请求取消、收敛 aborted", async () => {
  const llm = createScriptedLlm([{ content: "不应发生" }]);
  const { events, emit } = collectEvents();
  const controller = new AbortController();
  const compress: CompressFn = async (_messages, _contextTokens, signal) => {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 50);
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          reject(abortError());
        },
        { once: true },
      );
    });
    return summaryCompressResult();
  };
  setTimeout(() => controller.abort(), 5);

  const result = await runAgent(
    baseOptions(llm, {
      contextTokens: 100,
      compress,
      signal: controller.signal,
      emit,
    }),
  );

  assert.equal(llm.calls.length, 0, "中断后不应请求 LLM");
  assert.equal(result.stopReason, "aborted");
  assert.equal(result.steps, 0);
  assert.deepEqual(
    result.messages.map((message) => message.role),
    ["system", "user"],
  );
  assert.deepEqual(eventTypes(events), ["turn_end"]);
  const last = events[0];
  assert.ok(last !== undefined && last.type === "turn_end");
  assert.equal(last.reason, "aborted");
});

test("loop：compress 忽略 signal 返回但已被 abort → 仍不再请求 LLM", async () => {
  const llm = createScriptedLlm([{ content: "不应发生" }]);
  const { events, emit } = collectEvents();
  const controller = new AbortController();
  const compress: CompressFn = async () => {
    controller.abort();
    await Promise.resolve();
    return summaryCompressResult();
  };

  const result = await runAgent(
    baseOptions(llm, {
      contextTokens: 100,
      compress,
      signal: controller.signal,
      emit,
    }),
  );

  assert.equal(llm.calls.length, 0);
  assert.equal(result.stopReason, "aborted");
  assert.deepEqual(eventTypes(events), ["turn_end"]);
});

test("loop：未注入 compress 且有 contextTokens → 行为与 v0.1 规则压缩一致", async () => {
  const llm = createScriptedLlm([{ content: "v0.1" }]);
  const compressedStats: CompressResult[] = [];
  const history = longHistory();
  const expected = compressMessages(
    [{ role: "system", content: SYSTEM_PROMPT }, ...history],
    { contextTokens: 60 },
  );

  const result = await runAgent(
    baseOptions(llm, {
      messages: history,
      contextTokens: 60,
      onCompress: (info) => compressedStats.push(info),
    }),
  );

  assert.deepEqual(llm.calls[0]?.messages, expected.messages);
  assert.equal(compressedStats[0]?.strategy, "drop");
  assert.equal(result.stopReason, "stop");
});

test("loop：注入 compress 但未设 contextTokens → 不压缩、不调用压缩函数", async () => {
  let compressCalls = 0;
  const compress: CompressFn = async () => {
    compressCalls += 1;
    return summaryCompressResult();
  };
  const llm = createScriptedLlm([{ content: "ok" }]);

  const result = await runAgent(
    baseOptions(llm, { messages: [{ role: "user", content: "hi" }], compress }),
  );

  assert.equal(compressCalls, 0, "未设 contextTokens 时不应触发压缩");
  assert.deepEqual(
    llm.calls[0]?.messages.map((message) => message.role),
    ["system", "user"],
  );
  assert.equal(result.stopReason, "stop");
});

test("loop：多步工具循环中每轮 LLM 请求前都会 await 压缩", async () => {
  const llm = createScriptedLlm([
    { toolCalls: [toolCall("call_1", "echo", { text: "hi" })] },
    { content: "完成" },
  ]);
  const calls: Array<{ count: number; contextTokens: number }> = [];
  const compress: CompressFn = async (messages, contextTokens) => {
    calls.push({ count: messages.length, contextTokens });
    await Promise.resolve();
    // 模拟摘要策略：保留 system 摘要 + 最新一轮，但这里返回完整历史即可（LLM 是剧本假实现）。
    return summaryCompressResult({ messages: [...messages] });
  };
  const { events, emit } = collectEvents();

  const result = await runAgent(
    baseOptions(llm, {
      tools: new ToolRegistry([{ ...echoTool }]),
      contextTokens: 100,
      compress,
      emit,
    }),
  );

  assert.equal(calls.length, 2, "两步各压缩一次");
  assert.equal(calls[0]?.contextTokens, 100);
  assert.equal(calls[1]?.contextTokens, 100);
  assert.ok((calls[1]?.count ?? 0) > (calls[0]?.count ?? 0), "第二步历史更长");
  assert.equal(result.steps, 2);
  assert.equal(result.toolCallCount, 1);
  assert.equal(result.stopReason, "stop");
  assert.deepEqual(eventTypes(events), ["tool_start", "tool_end", "assistant_text", "turn_end"]);
});
