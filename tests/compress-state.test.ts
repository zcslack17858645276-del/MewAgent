// V3-2-4：压缩状态与摘要超时配置的验收测试。
//
// 覆盖三块纯逻辑：
// 1. `MEWCODE_SUMMARY_TIMEOUT_MS` 的解析/夹取/非法回落（D7）；
// 2. 压缩状态桥的 start/end/clear 与订阅通知；
// 3. 压缩结束系统消息的格式化（无实际压缩时不刷屏）。
// 再加一条 loop 集成：start/end 成对出现、中断路径 end 无结果。

import assert from "node:assert/strict";
import { test } from "node:test";

import { runAgent } from "../src/agent/loop.js";
import type { AgentLoopOptions } from "../src/agent/loop.js";
import type { CompressResult } from "../src/context/compress.js";
import {
  SUMMARY_TIMEOUT_MAX_MS,
  SUMMARY_TIMEOUT_MIN_MS,
  SUMMARY_TIMEOUT_MS,
  resolveSummaryTimeoutEnv,
} from "../src/context/summarize.js";
import {
  COMPRESS_STATUS_TEXT,
  createCompressStatusController,
  formatCompressSummary,
} from "../src/ui/compress-status.js";
import { ToolRegistry } from "../src/tools/registry.js";
import type { LlmChatOptions, LlmChatResult, LlmClient, Message, ToolSpec } from "../src/types.js";

const WORKSPACE = "D:/workplace/testbed";
const SYSTEM_PROMPT = "你是测试用 MewAgent。";

interface ChatCall {
  readonly messages: readonly Message[];
  readonly tools: readonly ToolSpec[];
  readonly opts: LlmChatOptions | undefined;
}

/** 固定返回同一答复的假 LLM；记录调用以便断言"没有再请求"。 */
function createStubLlm(content = "好的"): LlmClient & { calls: ChatCall[] } {
  const calls: ChatCall[] = [];
  return {
    calls,
    async chat(messages, tools, opts): Promise<LlmChatResult> {
      calls.push({ messages: [...messages], tools, opts });
      return { content, toolCalls: [], finishReason: "stop" };
    },
  };
}

function makeCompressResult(overrides: Partial<CompressResult> = {}): CompressResult {
  return {
    messages: [{ role: "user", content: "旧问题" }],
    droppedTurns: 1,
    keptTurns: 2,
    beforeTokens: 9_000,
    afterTokens: 3_000,
    truncated: false,
    strategy: "summary",
    summarizedTurns: 2,
    summary: "摘要正文",
    summaryChars: 4,
    ...overrides,
  };
}

function baseOptions(llm: LlmClient, overrides: Partial<AgentLoopOptions> = {}): AgentLoopOptions {
  return {
    llm,
    tools: new ToolRegistry(),
    workspace: WORKSPACE,
    systemPrompt: SYSTEM_PROMPT,
    messages: [{ role: "user", content: "你好" }],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. MEWCODE_SUMMARY_TIMEOUT_MS
// ---------------------------------------------------------------------------

test("resolveSummaryTimeoutEnv：未设置/空串用默认 15s 且不提示", () => {
  for (const raw of [undefined, "", "   "]) {
    const resolved = resolveSummaryTimeoutEnv(raw);
    assert.equal(resolved.timeoutMs, SUMMARY_TIMEOUT_MS);
    assert.equal(resolved.notice, undefined);
  }
});

test("resolveSummaryTimeoutEnv：合法值原样生效（向下取整）", () => {
  assert.equal(resolveSummaryTimeoutEnv("3000").timeoutMs, 3_000);
  assert.equal(resolveSummaryTimeoutEnv(" 3000 ").timeoutMs, 3_000);
  assert.equal(resolveSummaryTimeoutEnv("3000.9").timeoutMs, 3_000);
  assert.equal(resolveSummaryTimeoutEnv("3000").notice, undefined);
});

test("resolveSummaryTimeoutEnv：过小夹取到 500ms 并提示一次", () => {
  const resolved = resolveSummaryTimeoutEnv("100");
  assert.equal(resolved.timeoutMs, SUMMARY_TIMEOUT_MIN_MS);
  assert.match(resolved.notice ?? "", /过小/);
  assert.match(resolved.notice ?? "", /100/);
});

test("resolveSummaryTimeoutEnv：过大夹取到 120000ms 并提示一次", () => {
  const resolved = resolveSummaryTimeoutEnv("999999");
  assert.equal(resolved.timeoutMs, SUMMARY_TIMEOUT_MAX_MS);
  assert.match(resolved.notice ?? "", /过大/);
});

test("resolveSummaryTimeoutEnv：非法值回落默认并提示一次", () => {
  for (const raw of ["abc", "0", "-5", "NaN"]) {
    const resolved = resolveSummaryTimeoutEnv(raw);
    assert.equal(resolved.timeoutMs, SUMMARY_TIMEOUT_MS);
    assert.match(resolved.notice ?? "", /不是有效毫秒数/);
  }
});

// ---------------------------------------------------------------------------
// 2. 压缩状态桥
// ---------------------------------------------------------------------------

test("压缩状态桥：start → running，end 带结果/不带结果，clear 归零", () => {
  const controller = createCompressStatusController();
  let notifications = 0;
  const unsubscribe = controller.subscribe(() => {
    notifications += 1;
  });

  assert.equal(controller.current(), null);
  controller.start();
  assert.deepEqual(controller.current(), { running: true });

  const info = makeCompressResult();
  controller.end(info);
  assert.deepEqual(controller.current(), { running: false, info });

  controller.end();
  assert.deepEqual(controller.current(), { running: false, info: undefined });

  controller.clear();
  assert.equal(controller.current(), null);

  // clear 在空闲态不重复通知，避免 UI 无谓重绘。
  const before = notifications;
  controller.clear();
  assert.equal(notifications, before);

  unsubscribe();
  controller.start();
  assert.equal(notifications, before);
});

test("压缩状态桥：状态行文案固定", () => {
  assert.equal(COMPRESS_STATUS_TEXT, "正在压缩上下文（Esc 取消）");
});

// ---------------------------------------------------------------------------
// 3. 压缩结束系统消息
// ---------------------------------------------------------------------------

test("formatCompressSummary：摘要策略列出轮次与释放的 token", () => {
  const summary = formatCompressSummary(makeCompressResult());
  assert.equal(
    summary,
    "已压缩 3 轮（摘要 2 轮，丢弃 1 轮，≈6000 token 已释放；保留最近 2 轮）",
  );
});

test("formatCompressSummary：纯丢弃策略不写摘要", () => {
  const summary = formatCompressSummary(
    makeCompressResult({ strategy: "drop", summarizedTurns: 0, summaryChars: 0, summary: undefined }),
  );
  assert.equal(summary, "已压缩 1 轮（丢弃 1 轮，≈6000 token 已释放；保留最近 2 轮）");
});

test("formatCompressSummary：未超预算的空操作不产生消息", () => {
  const summary = formatCompressSummary(
    makeCompressResult({
      strategy: "drop",
      droppedTurns: 0,
      summarizedTurns: 0,
      summaryChars: 0,
      summary: undefined,
      beforeTokens: 1_000,
      afterTokens: 1_000,
    }),
  );
  assert.equal(summary, null);
});

test("formatCompressSummary：只截断最新轮也能说明", () => {
  const summary = formatCompressSummary(
    makeCompressResult({
      strategy: "drop",
      droppedTurns: 0,
      summarizedTurns: 0,
      summaryChars: 0,
      summary: undefined,
      truncated: true,
      beforeTokens: 5_000,
      afterTokens: 4_800,
    }),
  );
  assert.equal(summary, "最新一轮超预算，已截断内容（≈200 token 已释放）");
});

// ---------------------------------------------------------------------------
// 4. loop 集成：start/end 成对、中断时 end 无结果
// ---------------------------------------------------------------------------

test("onCompressPhase：正常压缩依次收到 start/end，end 带结果", async () => {
  const phases: Array<{ phase: "start" | "end"; hasInfo: boolean }> = [];
  const compressed = makeCompressResult();
  const result = await runAgent(
    baseOptions(createStubLlm(), {
      contextTokens: 100,
      compress: async () => compressed,
      onCompressPhase: (phase, info) => {
        phases.push({ phase, hasInfo: info !== undefined });
      },
    }),
  );

  assert.equal(result.stopReason, "stop");
  assert.deepEqual(phases, [
    { phase: "start", hasInfo: false },
    { phase: "end", hasInfo: true },
  ]);
});

test("onCompressPhase：压缩中 Esc → end 无结果且不再请求 LLM", async () => {
  const phases: Array<"start" | "end"> = [];
  let markStarted: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const controller = new AbortController();
  const llm = createStubLlm();

  const run = runAgent(
    baseOptions(llm, {
      contextTokens: 100,
      signal: controller.signal,
      compress: (_messages, _contextTokens, signal) =>
        new Promise<CompressResult>((_resolve, reject) => {
          markStarted();
          signal?.addEventListener("abort", () => {
            const error = new Error("摘要调用已中断");
            error.name = "AbortError";
            reject(error);
          });
        }),
      onCompressPhase: (phase) => {
        phases.push(phase);
      },
    }),
  );

  await started;
  controller.abort();
  const result = await run;

  assert.equal(result.stopReason, "aborted");
  assert.deepEqual(phases, ["start", "end"]);
  assert.equal(llm.calls.length, 0, "中断后不应再请求 LLM");
});

test("onCompressPhase：未设置 contextTokens 时不触发（与 v0.2 行为一致）", async () => {
  const phases: string[] = [];
  await runAgent(
    baseOptions(createStubLlm(), {
      onCompressPhase: (phase) => {
        phases.push(phase);
      },
    }),
  );
  assert.deepEqual(phases, []);
});
