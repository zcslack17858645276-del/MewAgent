// V3-2-1：SSE usage 解析。
//
// 覆盖 8 种流形态 + 宽松解析边界：usage 在末块、中间块为 null、全程缺失、跨多行 data、
// [DONE] 前缺失、坏 JSON、重复块取最后、空 choices 的独立 usage 块，以及字段类型非法时
// 不抛错。全部离线：假 fetch 喂内存 SSE 流。

import assert from "node:assert/strict";
import test from "node:test";

import { createOpenAiLlmClient, toUsage } from "../src/llm/openai.js";
import type { FetchLike } from "../src/llm/openai.js";
import type { LlmChatResult, Message, Usage } from "../src/types.js";

const messages: Message[] = [{ role: "user", content: "你好" }];

function sseStream(chunks: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

function data(payload: unknown): string {
  return `data: ${typeof payload === "string" ? payload : JSON.stringify(payload)}\n\n`;
}

function contentChunk(text: string, finishReason?: string): string {
  const choice: Record<string, unknown> = { delta: { content: text } };
  if (finishReason !== undefined) choice["finish_reason"] = finishReason;
  return data({ choices: [choice] });
}

function usageChunk(usage: Record<string, number> | null): string {
  return data({ choices: [], usage });
}

interface Stub {
  fetchImpl: FetchLike;
  bodies: string[];
}

function createStub(chunks: readonly string[]): Stub {
  const bodies: string[] = [];
  const fetchImpl: FetchLike = async (_url, init) => {
    bodies.push(init.body);
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      text: async () => "",
      body: sseStream(chunks),
    };
  };
  return { fetchImpl, bodies };
}

async function chat(chunks: readonly string[]): Promise<LlmChatResult> {
  const stub = createStub(chunks);
  const client = createOpenAiLlmClient({
    baseUrl: "https://api.example.com",
    apiKey: "test-key",
    model: "test-model",
    fetchImpl: stub.fetchImpl,
  });
  return client.chat(messages, []);
}

test("usage：正常末块（choices 为空 + usage）解析为契约字段", async () => {
  const result = await chat([
    contentChunk("你"),
    contentChunk("好", "stop"),
    usageChunk({ prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 }),
    data("[DONE]"),
  ]);

  assert.equal(result.content, "你好");
  assert.equal(result.finishReason, "stop");
  assert.deepEqual(result.usage, { promptTokens: 12, completionTokens: 5, totalTokens: 17 });
  assert.equal(result.usage?.estimated, undefined, "供应商给的用量不能标 estimated");
});

test("usage：中间块 usage 为 null 时忽略，最终块生效", async () => {
  const result = await chat([
    contentChunk("a"),
    usageChunk(null),
    contentChunk("b"),
    usageChunk({ prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 }),
    data("[DONE]"),
  ]);

  assert.equal(result.content, "ab");
  assert.deepEqual(result.usage, { promptTokens: 3, completionTokens: 4, totalTokens: 7 });
});

test("usage：全程没有 usage 时结果不带该键（不是 0）", async () => {
  const result = await chat([
    contentChunk("只有文本", "stop"),
    data("[DONE]"),
  ]);

  assert.equal(result.content, "只有文本");
  assert.equal(result.usage, undefined);
  assert.equal(Object.hasOwn(result, "usage"), false, "缺省时不能写 undefined 键");
});

test("usage：JSON 跨多条 data 行时先拼行再解析", async () => {
  const result = await chat([
    contentChunk("x", "stop"),
    // SSE 规范：同一事件的多条 data 用换行拼接；这里把 usage 对象拆成两段。
    'data: {"choices":[],"usage":{"prompt_tokens":8,\n',
    'data: "completion_tokens":2,"total_tokens":10}}\n\n',
    data("[DONE]"),
  ]);

  assert.equal(result.content, "x");
  assert.deepEqual(result.usage, { promptTokens: 8, completionTokens: 2, totalTokens: 10 });
});

test("usage：[DONE] 前没有任何 usage 块时为 undefined（流仍正常结束）", async () => {
  const result = await chat([
    contentChunk("hi"),
    data({ choices: [{ delta: {}, finish_reason: "stop" }] }),
    data("[DONE]"),
  ]);

  assert.equal(result.content, "hi");
  assert.equal(result.finishReason, "stop");
  assert.equal(result.usage, undefined);
});

test("usage：坏 JSON 仍然抛可读错误（不因统计字段而静默跳过）", async () => {
  await assert.rejects(chat([data("{oops}"), data("[DONE]")]), /不是合法 JSON/);
});

test("usage：重复 usage 块取最后一块", async () => {
  const result = await chat([
    contentChunk("y", "stop"),
    usageChunk({ prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }),
    usageChunk({ prompt_tokens: 9, completion_tokens: 6, total_tokens: 15 }),
    data("[DONE]"),
  ]);

  assert.deepEqual(result.usage, { promptTokens: 9, completionTokens: 6, totalTokens: 15 });
});

test("usage：choices 为空的独立块（无 finish_reason）也能解析，文本不受影响", async () => {
  const result = await chat([
    contentChunk("先文本后用量"),
    usageChunk({ prompt_tokens: 21, completion_tokens: 7, total_tokens: 28 }),
  ]);

  assert.equal(result.content, "先文本后用量");
  assert.equal(result.finishReason, "stop", "没有 finish_reason 时仍回落 stop");
  assert.deepEqual(result.usage, { promptTokens: 21, completionTokens: 7, totalTokens: 28 });
});

test("usage：tool_calls 轮次同样携带 usage", async () => {
  const result = await chat([
    data({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "call_1",
                function: { name: "read_file", arguments: '{"path":"a.txt"}' },
              },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
    }),
    usageChunk({ prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 }),
    data("[DONE]"),
  ]);

  assert.equal(result.finishReason, "tool_calls");
  assert.deepEqual(result.toolCalls, [
    { id: "call_1", name: "read_file", arguments: '{"path":"a.txt"}' },
  ]);
  assert.deepEqual(result.usage, { promptTokens: 30, completionTokens: 10, totalTokens: 40 });
});

test("usage：字段类型非法时当作没有 usage，不抛错、不影响文本", async () => {
  const result = await chat([
    contentChunk("文本完好", "stop"),
    usageChunk({ prompt_tokens: "12" as unknown as number, completion_tokens: 5, total_tokens: 17 }),
    data("[DONE]"),
  ]);

  assert.equal(result.content, "文本完好");
  assert.equal(result.usage, undefined);
});

test("usage：total_tokens 缺失时用输入 + 输出补齐", async () => {
  const result = await chat([
    contentChunk("补总量", "stop"),
    data({ choices: [], usage: { prompt_tokens: 4, completion_tokens: 6 } }),
    data("[DONE]"),
  ]);

  assert.deepEqual(result.usage, { promptTokens: 4, completionTokens: 6, totalTokens: 10 });
});

test("usage：请求体带 stream_options.include_usage = true", async () => {
  const stub = createStub([contentChunk("ok", "stop"), data("[DONE]")]);
  const client = createOpenAiLlmClient({
    baseUrl: "https://api.example.com/",
    apiKey: "test-key",
    model: "test-model",
    fetchImpl: stub.fetchImpl,
  });
  await client.chat(messages, []);

  const body = stub.bodies[0];
  assert.ok(body !== undefined);
  const parsed = JSON.parse(body) as Record<string, unknown>;
  assert.deepEqual(parsed["stream_options"], { include_usage: true });
  assert.equal(parsed["stream"], true);
});

test("toUsage：宽松解析边界（null / 数组 / 负数 / 小数 / 非对象）", () => {
  const cases: readonly [unknown, Usage | null][] = [
    [null, null],
    [undefined, null],
    [[], null],
    ["12", null],
    [{}, null],
    [{ prompt_tokens: -1, completion_tokens: 2 }, null],
    [{ prompt_tokens: 1.9, completion_tokens: 2.9, total_tokens: 4.8 }, { promptTokens: 1, completionTokens: 2, totalTokens: 4 }],
    [{ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }, { promptTokens: 0, completionTokens: 0, totalTokens: 0 }],
  ];
  for (const [input, expected] of cases) {
    assert.deepEqual(toUsage(input), expected);
  }
});
