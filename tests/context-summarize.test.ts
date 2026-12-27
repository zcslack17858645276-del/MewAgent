import assert from "node:assert/strict";
import { test } from "node:test";

import {
  MAX_SUMMARY_MESSAGE_CHARS,
  SUMMARY_MAX_CHARS,
  SUMMARY_SECTIONS,
  SUMMARY_TIMEOUT_MS,
  SUMMARY_TRUNCATED_SUFFIX,
  buildSummarizeMessages,
  normalizeSummary,
  summarizeTurns,
} from "../src/context/summarize.js";
import type { LlmChatResult, LlmClient, Message, ToolSpec } from "../src/types.js";

/** 一份结构完整的摘要样本（与 normalizeSummary 的规范输出格式一致）。 */
const GOOD_SUMMARY = [
  "## 目标",
  "做 v0.2 的 LLM 摘要压缩",
  "",
  "## 约束",
  "不引入新依赖；核心自研、周边用库",
  "",
  "## 决策",
  "滚动摘要，不做全量重摘要",
  "",
  "## 文件",
  "src/context/summarize.ts",
  "",
  "## 待办",
  "V2-1-2 接入 compress",
].join("\n");

interface ChatCall {
  readonly messages: Message[];
  readonly tools: ToolSpec[];
  readonly signal: AbortSignal | undefined;
}

function chatPair(userContent: string, answer = "好的"): Message[] {
  return [
    { role: "user", content: userContent },
    { role: "assistant", content: answer, toolCalls: [] },
  ];
}

/** 返回固定文本的假客户端，同时记录每次调用的入参。 */
function recordingClient(
  content: string | (() => string),
): { readonly client: LlmClient; readonly calls: ChatCall[] } {
  const calls: ChatCall[] = [];
  const client: LlmClient = {
    async chat(messages, tools, opts) {
      calls.push({ messages, tools, signal: opts?.signal });
      const text = typeof content === "function" ? content() : content;
      return { content: text, toolCalls: [], finishReason: "stop" };
    },
  };
  return { client, calls };
}

/** 抛错的假客户端（模拟网络/API 失败）。 */
function throwingClient(error: Error): LlmClient {
  return {
    async chat() {
      throw error;
    },
  };
}

/** 永不 resolve 的假客户端（模拟超时不响应 signal）。 */
function hangingClient(): LlmClient {
  return {
    chat() {
      return new Promise<LlmChatResult>(() => {
        // 故意不 resolve，也不监听 signal：验证超时由 summarizeTurns 兜底。
      });
    },
  };
}

/** 在外部 abort 时 reject 的假客户端（模拟真实 fetch 的 AbortSignal 透传）。 */
function abortAwareClient(): LlmClient {
  return {
    chat(_messages, _tools, opts) {
      return new Promise<LlmChatResult>((_resolve, reject) => {
        opts?.signal?.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      });
    },
  };
}

function charCount(text: string): number {
  return Array.from(text).length;
}

// ---------------------------------------------------------------- 正常路径

test("summarize：正常返回五小节，顺序固定且内容保留", async () => {
  const { client, calls } = recordingClient(GOOD_SUMMARY);
  const result = await summarizeTurns(client, [chatPair("做 v0.2 的摘要压缩")]);

  assert.equal(result.ok, true);
  if (!result.ok) {
    return;
  }
  assert.equal(result.truncated, false);
  const indexes = SUMMARY_SECTIONS.map((section) => result.summary.indexOf(`## ${section}`));
  assert.ok(indexes.every((index) => index >= 0), "五小节必须齐全");
  assert.deepEqual(
    [...indexes].sort((left, right) => left - right),
    indexes,
    "小节顺序必须为目标/约束/决策/文件/待办",
  );
  assert.ok(result.summary.includes("滚动摘要，不做全量重摘要"));
  assert.ok(result.summary.includes("src/context/summarize.ts"));

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.tools.length, 0, "摘要调用不携带工具声明");
  assert.equal(calls[0]!.signal?.aborted, false);
});

test("summarize：prompt 含上一版摘要、旧轮转录与五小节要求", async () => {
  const { client, calls } = recordingClient(GOOD_SUMMARY);
  await summarizeTurns(client, [chatPair("旧话题 A", "旧回答 A")], {
    previousSummary: GOOD_SUMMARY,
  });

  const messages = calls[0]!.messages;
  assert.deepEqual(
    messages.map((message) => message.role),
    ["system", "user"],
  );
  assert.ok(messages[0]!.content.includes("## 目标"));
  assert.ok(messages[0]!.content.includes("## 待办"));
  const user = messages[1]!.content;
  assert.ok(user.includes("已有摘要"));
  assert.ok(user.includes("滚动摘要，不做全量重摘要"));
  assert.ok(user.includes("旧话题 A"));
  assert.ok(user.includes("旧回答 A"));
});

test("summarize：模型漏小节时自动补齐「（暂无）」并归位", async () => {
  const { client } = recordingClient("## 目标\n只做压缩\n## 决策\n滚动摘要");
  const result = await summarizeTurns(client, [chatPair("继续")]);

  assert.equal(result.ok, true);
  if (!result.ok) {
    return;
  }
  for (const section of SUMMARY_SECTIONS) {
    assert.ok(result.summary.includes(`## ${section}`), `缺少小节 ${section}`);
  }
  assert.ok(result.summary.includes("## 约束\n（暂无）"));
  assert.ok(result.summary.includes("## 待办\n（暂无）"));
});

// ---------------------------------------------------------------- 长度控制

test("summarize：超过 SUMMARY_MAX_CHARS 截断并加标记", async () => {
  const long = "## 目标\n" + "长".repeat(SUMMARY_MAX_CHARS + 500);
  const { client } = recordingClient(long);
  const result = await summarizeTurns(client, [chatPair("继续")]);

  assert.equal(result.ok, true);
  if (!result.ok) {
    return;
  }
  assert.equal(result.truncated, true);
  assert.ok(result.summary.endsWith(SUMMARY_TRUNCATED_SUFFIX));
  assert.ok(charCount(result.summary) <= SUMMARY_MAX_CHARS + charCount(SUMMARY_TRUNCATED_SUFFIX));
});

test("summarize：maxChars 可通过选项覆盖（测试友好）", async () => {
  const { client } = recordingClient(GOOD_SUMMARY);
  const result = await summarizeTurns(client, [chatPair("继续")], { maxChars: 40 });

  assert.equal(result.ok, true);
  if (!result.ok) {
    return;
  }
  assert.equal(result.truncated, true);
  assert.ok(result.summary.endsWith(SUMMARY_TRUNCATED_SUFFIX));
  assert.ok(charCount(result.summary) <= 40 + charCount(SUMMARY_TRUNCATED_SUFFIX));
});

test("summarize：旧轮转录超长时截断，输入保持有界", async () => {
  const hugeTurns: Message[][] = [];
  for (let turn = 0; turn < 6; turn += 1) {
    hugeTurns.push([
      { role: "user", content: `第${turn}轮需求`.padEnd(MAX_SUMMARY_MESSAGE_CHARS + 500, "甲") },
      {
        role: "assistant",
        content: `第${turn}轮回答`.padEnd(MAX_SUMMARY_MESSAGE_CHARS + 500, "乙"),
        toolCalls: [],
      },
    ]);
  }
  const messages = buildSummarizeMessages(undefined, hugeTurns);
  const user = messages[1]!.content;
  assert.ok(user.includes("（转录已截断）"));
  // 5 小节要求 + 已有摘要 + 截断后的转录，总量远小于原始 6 轮 × 2 条 × 2500 字符。
  assert.ok(charCount(user) < 6 * 2 * MAX_SUMMARY_MESSAGE_CHARS);
});

// ---------------------------------------------------------------- 失败分类

test("summarize：模型返回空内容 → failure=empty", async () => {
  const { client } = recordingClient("   \n\t");
  const result = await summarizeTurns(client, [chatPair("继续")]);

  assert.equal(result.ok, false);
  if (result.ok) {
    return;
  }
  assert.equal(result.failure, "empty");
  assert.ok(result.error.length > 0);
});

test("summarize：调用抛错 → failure=error（可读原因）", async () => {
  const result = await summarizeTurns(throwingClient(new Error("网络炸了")), [chatPair("继续")]);

  assert.equal(result.ok, false);
  if (result.ok) {
    return;
  }
  assert.equal(result.failure, "error");
  assert.ok(result.error.includes("网络炸了"));
});

test("summarize：客户端不响应 signal 也会按超时返回，不悬挂", async () => {
  const startedAt = Date.now();
  const result = await summarizeTurns(hangingClient(), [chatPair("继续")], { timeoutMs: 30 });
  const elapsed = Date.now() - startedAt;

  assert.equal(result.ok, false);
  if (result.ok) {
    return;
  }
  assert.equal(result.failure, "timeout");
  assert.ok(result.error.includes("超时"));
  assert.ok(elapsed < 2_000, `超时应在约 30ms 内返回，实际 ${elapsed}ms`);
  assert.equal(SUMMARY_TIMEOUT_MS, 15_000);
});

test("summarize：外部 signal 已中断 → 抛 AbortError（不当作摘要失败回退）", async () => {
  const controller = new AbortController();
  controller.abort();

  await assert.rejects(
    summarizeTurns(recordingClient(GOOD_SUMMARY).client, [chatPair("继续")], {
      signal: controller.signal,
    }),
    (error: unknown) => error instanceof Error && error.name === "AbortError",
  );
});

test("summarize：调用中途外部中断 → 抛 AbortError", async () => {
  const controller = new AbortController();
  const pending = summarizeTurns(abortAwareClient(), [chatPair("继续")], {
    signal: controller.signal,
  });
  setTimeout(() => {
    controller.abort();
  }, 10);

  await assert.rejects(
    pending,
    (error: unknown) => error instanceof Error && error.name === "AbortError",
  );
});

// ---------------------------------------------------------------- 无旧轮边界

test("summarize：没有旧轮但有上一版摘要 → 直接归一返回，不调用模型", async () => {
  const { client, calls } = recordingClient(GOOD_SUMMARY);
  const result = await summarizeTurns(client, [], { previousSummary: GOOD_SUMMARY });

  assert.equal(result.ok, true);
  if (!result.ok) {
    return;
  }
  assert.equal(result.truncated, false);
  assert.equal(calls.length, 0);
  assert.ok(result.summary.includes("## 目标"));
});

test("summarize：没有旧轮也没有摘要 → failure=empty，不调用模型", async () => {
  const { client, calls } = recordingClient(GOOD_SUMMARY);
  const result = await summarizeTurns(client, []);

  assert.equal(result.ok, false);
  if (result.ok) {
    return;
  }
  assert.equal(result.failure, "empty");
  assert.equal(calls.length, 0);
});

// ---------------------------------------------------------------- 归一化

test("summarize：normalizeSummary 兼容「已做决定/涉及文件/未完成项」等别名", () => {
  const normalized = normalizeSummary(
    ["## 目标", "目标内容", "## 已做决定", "决策内容", "## 涉及文件", "文件内容", "## 未完成项", "待办内容"].join(
      "\n",
    ),
  );

  assert.equal(normalized.truncated, false);
  assert.ok(normalized.summary.includes("## 决策\n决策内容"));
  assert.ok(normalized.summary.includes("## 文件\n文件内容"));
  assert.ok(normalized.summary.includes("## 待办\n待办内容"));
  assert.ok(normalized.summary.includes("## 约束\n（暂无）"));
});

test("summarize：完全没有标题时正文归入「目标」，不丢内容", () => {
  const normalized = normalizeSummary("随手写的一段摘要，没有小节标题。");
  assert.ok(normalized.summary.startsWith("## 目标"));
  assert.ok(normalized.summary.includes("随手写的一段摘要"));
  assert.ok(normalized.summary.includes("## 约束\n（暂无）"));
});

test("自动摘要仅计费一次，主请求失败仍保留已用量，缺 usage 时按摘要请求估算", async (t) => {
  const { captureTui, reply, turnOptions } = await import("./tui-fixture.js");
  const { estimateMessagesTokens, estimateTextTokens } = await import("../src/context/tokens.js");
  const first = chatPair("旧".repeat(100_000));
  const history: Message[] = [...first, ...chatPair("第二轮"), { role: "user", content: "第三轮" }];
  for (const estimated of [false, true]) {
    const requests: string[] = [];
    const tui = await captureTui(t, async (_url, init) => {
      requests.push(init.body);
      if (requests.length === 1) {
        return reply(GOOD_SUMMARY, estimated ? undefined : { prompt_tokens: 11, completion_tokens: 9 });
      }
      if (requests.length === 2) return new Response("fixture", { status: 400 });
      return reply("完成", { prompt_tokens: 3, completion_tokens: 2 });
    });
    const input = estimated ? estimateMessagesTokens(buildSummarizeMessages(undefined, [first])) : 11;
    const output = estimated ? estimateTextTokens(GOOD_SUMMARY) : 9;
    const mark = estimated ? "≈" : "";
    const checkCost = async (prompt: number, completion: number) => {
      const cost = await tui.slash?.("/cost", history);
      assert.ok(cost);
      assert.match(cost.text, new RegExp(`输入 ${mark}${prompt} / 输出 ${mark}${completion} token（含 ${Number(estimated)} 轮估算）`));
      assert.match(cost.text, new RegExp(`合计 ${mark}${prompt + completion} token`));
    };
    await assert.rejects(tui.runTurn(history, turnOptions()), /HTTP 400/);
    assert.match(requests[0]!, /新增旧轮/);
    assert.match(requests[1]!, /滚动摘要，不做全量重摘要/);
    await checkCost(input, output);
    await tui.runTurn(history, turnOptions());
    assert.equal(requests.length, 3);
    assert.match(requests[2]!, /滚动摘要，不做全量重摘要/);
    await checkCost(input + 3, output + 2);
  }
});
