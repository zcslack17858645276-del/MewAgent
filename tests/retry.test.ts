// V3-1-1/V3-1-2：网络错误重试的自动化验收（docs/v0.3/testing.md §3）。
//
// 全部用假 fetch + 注入时钟：不碰网络、不真实 sleep，断言"调用次数 / 退避毫秒 / 是否重试"。
// 覆盖 plan §3.1 的幂等边界：未输出才重试；已吐 delta 或已收 tool_calls 一律不重试。

import assert from "node:assert/strict";
import { test } from "node:test";

import { LlmHttpError, createOpenAiLlmClient } from "../src/llm/openai.js";
import type { FetchLike } from "../src/llm/openai.js";
import {
  clampRetryMax,
  computeBackoffDelay,
  parseRetryAfter,
  resolveRetryPolicy,
  withRetry,
} from "../src/llm/retry.js";
import type { RetryAttemptInfo, RetryPolicy } from "../src/llm/retry.js";
import type { LlmClient } from "../src/types.js";

// ---------------------------------------------------------------- 测试脚手架

interface Clock {
  now(): number;
  advance(ms: number): void;
}

/** 从整秒开始，`Retry-After` 的 HTTP 日期才能精确往返。 */
function createClock(start = 1_700_000_000_000): Clock {
  let current = start;
  return {
    now: () => current,
    advance: (ms) => {
      current += ms;
    },
  };
}

interface FetchCall {
  at: number;
  url: string;
  init: Parameters<FetchLike>[1];
}

interface PlannedResponse {
  ok?: boolean;
  status?: number;
  statusText?: string;
  /** 读 `Retry-After` 用；只有错误响应需要。 */
  retryAfter?: string;
  /** 默认给 200 的 SSE 载荷；错误响应可以不给。 */
  chunks?: readonly string[];
  /** fetch 本身抛错（连接失败/被重置）。 */
  failWith?: Error;
  /** 流读到一半报错（模拟断流）。 */
  streamError?: Error;
  text?: string;
}

function streamOf(chunks: readonly string[], error: Error | undefined): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[index];
      if (chunk !== undefined) {
        index += 1;
        controller.enqueue(encoder.encode(chunk));
        return;
      }
      if (error !== undefined) {
        controller.error(error);
        return;
      }
      controller.close();
    },
  });
}

function deltaChunk(text: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`;
}

function toolCallChunk(): string {
  return `data: ${JSON.stringify({
    choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "read_file", arguments: "{}" } }] } }],
  })}\n\n`;
}

const DONE = "data: [DONE]\n\n";

interface HarnessOptions {
  maxRetries?: number;
  random?: () => number;
  totalBudgetMs?: number;
  baseDelayMs?: number;
  signal?: AbortSignal;
  /** 每次决定重试时额外执行（例如在退避前 abort）。 */
  onRetry?: (info: RetryAttemptInfo) => void;
}

interface Harness {
  client: LlmClient;
  calls: FetchCall[];
  retries: RetryAttemptInfo[];
  sleeps: number[];
  clock: Clock;
}

function createHarness(plan: readonly PlannedResponse[], options: HarnessOptions = {}): Harness {
  const clock = createClock();
  const calls: FetchCall[] = [];
  const retries: RetryAttemptInfo[] = [];
  const sleeps: number[] = [];
  let index = 0;

  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ at: clock.now(), url, init });
    const step = plan[index] ?? plan[plan.length - 1];
    index += 1;
    if (step === undefined) throw new Error("测试计划已经用完");

    if (step.failWith !== undefined) throw step.failWith;

    const retryAfter = step.retryAfter;
    const headers =
      retryAfter === undefined
        ? undefined
        : {
            get: (name: string): string | null =>
              name.toLowerCase() === "retry-after" ? retryAfter : null,
          };

    const ok = step.ok ?? true;
    const status = step.status ?? (ok ? 200 : 500);
    return {
      ok,
      status,
      statusText: step.statusText ?? "",
      ...(headers === undefined ? {} : { headers }),
      text: async () => step.text ?? "",
      body: streamOf(step.chunks ?? [], step.streamError),
    };
  };

  const client = createOpenAiLlmClient({
    baseUrl: "https://example.test/v1",
    apiKey: "sk-test-secret",
    model: "test-model",
    fetchImpl,
    retry: {
      ...(options.maxRetries === undefined ? {} : { maxRetries: options.maxRetries }),
      ...(options.random === undefined ? {} : { random: options.random }),
      policy: {
        ...(options.totalBudgetMs === undefined ? {} : { totalBudgetMs: options.totalBudgetMs }),
        ...(options.baseDelayMs === undefined ? {} : { baseDelayMs: options.baseDelayMs }),
      },
      now: clock.now,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock.advance(ms);
      },
    },
    onRetry: (info) => {
      retries.push(info);
      options.onRetry?.(info);
    },
  });

  return { client, calls, retries, sleeps, clock };
}

const USER_MESSAGES = [{ role: "user" as const, content: "你好" }];

async function chatOnce(harness: Harness): Promise<{ content: string; deltas: string[] }> {
  const deltas: string[] = [];
  const result = await harness.client.chat(USER_MESSAGES, [], {
    onText: (delta) => deltas.push(delta),
  });
  return { content: result.content, deltas };
}

// ---------------------------------------------------------------- 成功路径

test("500 → 500 → 200：重试两次后成功，退避按 500ms/1000ms", async () => {
  const harness = createHarness(
    [
      { ok: false, status: 500, text: "upstream boom" },
      { ok: false, status: 500, text: "upstream boom" },
      { chunks: [deltaChunk("你"), deltaChunk("好"), DONE] },
    ],
    { random: () => 0.5 },
  );

  const { content } = await chatOnce(harness);

  assert.equal(content, "你好");
  assert.equal(harness.calls.length, 3);
  assert.deepEqual(harness.sleeps, [500, 1_000]);
  assert.equal(harness.retries.length, 2);
  assert.equal(harness.retries[0]?.attempt, 1);
  assert.equal(harness.retries[0]?.maxAttempts, 3);
  assert.equal(harness.retries[0]?.reason, "HTTP 500");
  assert.equal(harness.retries[0]?.status, 500);
});

test("ECONNRESET（TypeError / fetch failed）后重试一次成功", async () => {
  const harness = createHarness([
    { failWith: new TypeError("fetch failed") },
    { chunks: [deltaChunk("重试成功"), DONE] },
  ]);

  const { content } = await chatOnce(harness);

  assert.equal(content, "重试成功");
  assert.equal(harness.calls.length, 2);
  assert.equal(harness.retries.length, 1);
  assert.equal(harness.retries[0]?.reason, "网络错误");
});

test("429 + Retry-After: 2：第二次请求发生在 2 秒之后", async () => {
  const harness = createHarness([
    { ok: false, status: 429, retryAfter: "2", text: "rate limited" },
    { chunks: [deltaChunk("ok"), DONE] },
  ]);

  await chatOnce(harness);

  assert.equal(harness.sleeps.length, 1);
  assert.equal(harness.sleeps[0], 2_000, "429 必须优先采用 Retry-After，而不是指数退避");
  const gap = (harness.calls[1]?.at ?? 0) - (harness.calls[0]?.at ?? 0);
  assert.ok(gap >= 2_000 && gap <= 2_200, `第二次调用间隔 ${gap}ms 应在 2000–2200ms`);
});

test("Retry-After 的 HTTP 日期同样生效", async () => {
  const clock = createClock();
  const at = new Date(clock.now() + 3_000).toUTCString();
  const harness = createHarness(
    [
      { ok: false, status: 429, retryAfter: at },
      { chunks: [deltaChunk("ok"), DONE] },
    ],
    { random: () => 0.5 },
  );

  await chatOnce(harness);

  assert.equal(harness.sleeps[0], 3_000);
});

test("Retry-After 过长时按单次上限 30 秒夹取", async () => {
  const harness = createHarness([
    { ok: false, status: 429, retryAfter: "120" },
    { chunks: [deltaChunk("ok"), DONE] },
  ]);

  await chatOnce(harness);

  assert.equal(harness.sleeps[0], 30_000);
});

// ---------------------------------------------------------------- 不可重试路径

test("400/401/403/404/422：不重试，立即抛出带状态码的错误", async () => {
  for (const status of [400, 401, 403, 404, 422]) {
    const harness = createHarness([
      { ok: false, status, text: `bad ${status}` },
      { chunks: [deltaChunk("不该走到这里"), DONE] },
    ]);

    await assert.rejects(
      () => chatOnce(harness),
      (error: unknown) => {
        assert.ok(error instanceof LlmHttpError);
        assert.equal(error.status, status);
        assert.match(error.message, new RegExp(`HTTP ${status}`));
        return true;
      },
    );
    assert.equal(harness.calls.length, 1, `${status} 不应重试`);
    assert.equal(harness.retries.length, 0);
  }
});

test("已吐出首个 delta 后断流：不重试、不重复文本", async () => {
  const harness = createHarness([
    { chunks: [deltaChunk("你")], streamError: new TypeError("terminated") },
    { chunks: [deltaChunk("不该走到这里"), DONE] },
  ]);

  const deltas: string[] = [];
  await assert.rejects(
    () =>
      harness.client.chat(USER_MESSAGES, [], {
        onText: (delta) => deltas.push(delta),
      }),
    (error: unknown) => {
      assert.ok(error instanceof TypeError);
      assert.match(error.message, /未完成.*terminated/);
      return true;
    },
  );

  assert.equal(harness.calls.length, 1);
  assert.deepEqual(deltas, ["你"], "已输出的文本只能出现一次");
  assert.equal(harness.retries.length, 0);
});

test("已收到 tool_calls 后断流：不重试，避免工具被重复执行", async () => {
  const harness = createHarness([
    { chunks: [toolCallChunk()], streamError: new TypeError("socket hang up") },
    { chunks: [deltaChunk("不该走到这里"), DONE] },
  ]);

  await assert.rejects(() => chatOnce(harness), (error: unknown) => {
    assert.ok(error instanceof Error);
    return true;
  });

  assert.equal(harness.calls.length, 1);
  assert.equal(harness.retries.length, 0);
});

test("MEWCODE_RETRY_MAX=0 等价于 maxRetries 0：只调一次", async () => {
  const harness = createHarness([{ ok: false, status: 503, text: "unavailable" }], { maxRetries: 0 });

  await assert.rejects(() => chatOnce(harness), (error: unknown) => {
    assert.ok(error instanceof LlmHttpError);
    assert.equal(error.status, 503);
    assert.doesNotMatch(error.message, /已重试/);
    return true;
  });

  assert.equal(harness.calls.length, 1);
  assert.equal(harness.sleeps.length, 0);
});

// ---------------------------------------------------------------- 放弃与中断

test("连续失败到上限：三次尝试后放弃，错误含「已重试 2 次」与原始状态码", async () => {
  const harness = createHarness([
    { ok: false, status: 500 },
    { ok: false, status: 502 },
    { ok: false, status: 503 },
    { chunks: [deltaChunk("不该走到这里"), DONE] },
  ]);

  await assert.rejects(() => chatOnce(harness), (error: unknown) => {
    assert.ok(error instanceof LlmHttpError);
    assert.equal(error.status, 503);
    assert.match(error.message, /已重试 2 次后仍失败/);
    assert.match(error.message, /HTTP 503/);
    return true;
  });

  assert.equal(harness.calls.length, 3);
  assert.equal(harness.retries.length, 2);
});

test("退避等待中 abort：立即退出，不再发请求", async () => {
  const controller = new AbortController();
  const harness = createHarness([{ ok: false, status: 500 }], {
    signal: controller.signal,
    onRetry: () => controller.abort(),
  });

  await assert.rejects(
    () => harness.client.chat(USER_MESSAGES, [], { signal: controller.signal }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.name, "AbortError");
      return true;
    },
  );

  assert.equal(harness.calls.length, 1);
  assert.equal(harness.sleeps.length, 0, "abort 后不应真的进入 sleep");
});

test("调用前已 abort：不发请求", async () => {
  const controller = new AbortController();
  controller.abort();
  const harness = createHarness([{ chunks: [DONE] }], { signal: controller.signal });

  await assert.rejects(
    () => harness.client.chat(USER_MESSAGES, [], { signal: controller.signal }),
    { name: "AbortError" },
  );
  assert.equal(harness.calls.length, 0);
});

test("总预算用尽：不再等待，错误标注已重试次数", async () => {
  const harness = createHarness(
    [{ ok: false, status: 500 }, { ok: false, status: 500 }, { ok: false, status: 500 }],
    { baseDelayMs: 800, totalBudgetMs: 1_000, random: () => 0.5, maxRetries: 5 },
  );

  await assert.rejects(() => chatOnce(harness), (error: unknown) => {
    assert.ok(error instanceof LlmHttpError);
    assert.match(error.message, /已重试 1 次后仍失败/);
    return true;
  });

  assert.equal(harness.calls.length, 2);
  assert.deepEqual(harness.sleeps, [800]);
});

// ---------------------------------------------------------------- 纯函数

test("computeBackoffDelay：500ms/1000ms 起步、抖动 ±20%、上限 8s 后不再翻倍", () => {
  assert.equal(computeBackoffDelay(1, resolveRetryPolicy(), () => 0.5), 500);
  assert.equal(computeBackoffDelay(2, resolveRetryPolicy(), () => 0.5), 1_000);
  assert.equal(computeBackoffDelay(1, resolveRetryPolicy(), () => 0), 400);
  assert.equal(computeBackoffDelay(1, resolveRetryPolicy(), () => 1), 600);
  assert.equal(computeBackoffDelay(2, resolveRetryPolicy(), () => 0), 800);
  assert.ok(computeBackoffDelay(10, resolveRetryPolicy(), () => 1) <= 9_600);
  assert.ok(computeBackoffDelay(10, resolveRetryPolicy(), () => 0.5) <= 8_000);
});

test("策略夹取：MEWCODE_RETRY_MAX 越界/非法都收口到 0–5", () => {
  assert.equal(clampRetryMax(0), 0);
  assert.equal(clampRetryMax(2), 2);
  assert.equal(clampRetryMax(9), 5, "超过 5 次没有意义");
  assert.equal(clampRetryMax(-3), 0, "负数当关闭");
  assert.equal(clampRetryMax(Number.NaN), 2, "非法值回默认");

  const policy: RetryPolicy = resolveRetryPolicy({ maxRetries: 9 });
  assert.equal(policy.maxRetries, 5);
  assert.equal(resolveRetryPolicy({ maxRetries: Number.POSITIVE_INFINITY }).maxRetries, 2);
});

test("parseRetryAfter：秒数 / HTTP 日期 / 非法值", () => {
  const now = Date.UTC(2026, 0, 1, 0, 0, 0);
  assert.equal(parseRetryAfter("2"), 2_000);
  assert.equal(parseRetryAfter("0.5"), 500);
  assert.equal(parseRetryAfter(new Date(now + 3_000).toUTCString(), now), 3_000);
  assert.equal(parseRetryAfter(new Date(now - 3_000).toUTCString(), now), 0, "过期时间不产生负等待");
  assert.equal(parseRetryAfter("abc"), null);
  assert.equal(parseRetryAfter(""), null);
  assert.equal(parseRetryAfter(null), null);
});

test("withRetry：可注入 isRetryable/annotate，失败次数与错误包装可控", async () => {
  let attempts = 0;
  const seen: number[] = [];
  await assert.rejects(
    () =>
      withRetry(
        async (attempt) => {
          attempts += 1;
          seen.push(attempt);
          throw new Error("boom");
        },
        {
          policy: { maxRetries: 2 },
          sleep: async () => {},
          isRetryable: () => true,
          annotate: (error, retries) => new Error(`${(error as Error).message}/retries=${retries}`),
        },
      ),
    /boom\/retries=2/,
  );

  assert.equal(attempts, 3);
  assert.deepEqual(seen, [1, 2, 3]);
});

const streamFailure = 'data: {"error":{"message":"backend sk-test-secret","code":503}}\n\n';
for (const [label, first] of [["文字", deltaChunk("partial")], ["工具", toolCallChunk()]] as const) {
  test(label + "后 HTTP 200 内部错误不重试，不返回残缺回答", async () => {
    const harness = createHarness([{ chunks: [first, streamFailure, DONE] }]);
    await assert.rejects(chatOnce(harness), (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /未完成.*backend/);
      assert.doesNotMatch(err.message, /sk-test-secret/);
      return true;
    });
    assert.equal(harness.calls.length, 1);
  });
}
test("首帧可重试的流内错误与不可重试错误分开处理", async () => {
  const temporary = createHarness([{ chunks: [streamFailure] }, { chunks: [deltaChunk("ok"), DONE] }]);
  assert.equal((await chatOnce(temporary)).content, "ok");
  assert.equal(temporary.calls.length, 2);
  const permanent = createHarness([{ chunks: [streamFailure.replace("503", "400")] }]);
  await assert.rejects(chatOnce(permanent), /未完成/);
  assert.equal(permanent.calls.length, 1);
});
test("无结束标记的半段响应报错，明确 finish_reason 可独立结束", async () => {
  const partial = createHarness([{ chunks: [deltaChunk("partial")] }]);
  await assert.rejects(chatOnce(partial), /未完成/);
  assert.equal(partial.calls.length, 1);
  const valid = createHarness([{ chunks: [deltaChunk("ok"), 'data: {"choices":[{"finish_reason":"stop"}]}'] }]);
  assert.equal((await chatOnce(valid)).content, "ok");
});

for (const [name, response] of [
  ["非用户取消", { chunks: [deltaChunk("partial")], streamError: Object.assign(new Error("transport"), { name: "AbortError" }) }],
  ["异常结束原因", { chunks: [deltaChunk("partial"), 'data: {"choices":[{"finish_reason":"error"}]}\n\n', DONE] }],
  ["非独立 usage 帧", { chunks: [deltaChunk("partial"), 'data: {"choices":[{"delta":{}}],"usage":{"prompt_tokens":1,"completion_tokens":2}}\n\n'] }],
] as const) {
  test("异常断流不误判成功或取消：" + name, async () => {
    const harness = createHarness([response]);
    await assert.rejects(chatOnce(harness), { name: "LlmStreamError", message: /未完成/ });
    assert.equal(harness.calls.length, 1);
  });
}
