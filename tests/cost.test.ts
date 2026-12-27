import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { captureTui, reply, toolReply, turnOptions } from "./tui-fixture.js";
import { runAgent } from "../src/agent/loop.js";
import { estimateMessagesTokens, estimateTextTokens } from "../src/context/tokens.js";
import { ToolRegistry } from "../src/tools/registry.js";
import {
  SLASH_COMMAND_NAMES,
  SLASH_HELP_TEXT,
  formatCostReport,
  parseSlash,
  executeSlash,
} from "../src/ui/commands.js";
import type { CostSnapshot, SlashContext } from "../src/ui/commands.js";
import type {
  AgentEvent,
  LlmChatResult,
  LlmClient,
  Message,
  ToolCall,
  ToolDefinition,
  Usage,
} from "../src/types.js";

const WORKSPACE = "D:/workplace/testbed";
const SYSTEM_PROMPT = "你是测试用 MewAgent。";

interface ScriptedTurn {
  readonly content?: string;
  readonly usage?: Usage;
  readonly toolCalls?: readonly ToolCall[];
  readonly error?: unknown;
}

interface ScriptedLlm extends LlmClient {
  readonly calls: (readonly Message[])[];
}

/** 按剧本依次返回的假 LLM；`usage` 省略即模拟"供应商没给用量"。 */
function createScriptedLlm(turns: readonly ScriptedTurn[]): ScriptedLlm {
  const calls: (readonly Message[])[] = [];
  return {
    calls,
    async chat(messages): Promise<LlmChatResult> {
      calls.push([...messages]);
      const turn = turns[calls.length - 1];
      if (turn === undefined) {
        throw new Error(`剧本超出：第 ${calls.length} 次 chat 没有预设响应。`);
      }
      if (turn.error !== undefined) {
        throw turn.error;
      }
      const toolCalls = [...(turn.toolCalls ?? [])];
      return {
        content: turn.content ?? "好的",
        toolCalls,
        finishReason: toolCalls.length > 0 ? "tool_calls" : "stop",
        ...(turn.usage !== undefined ? { usage: turn.usage } : {}),
      };
    },
  };
}

/** 最小工具：让第一轮可以带 tool_calls，从而进入第二轮（否则 loop 一轮就结束）。 */
function createEchoTool(): ToolDefinition {
  return {
    name: "echo",
    description: "假回声工具。",
    parameters: { type: "object", properties: { text: { type: "string" } } },
    readOnly: true,
    run: async (args): Promise<{ ok: true; output: string }> => ({
      ok: true,
      output: `echo:${String(args["text"] ?? "")}`,
    }),
  };
}

function toolCall(id: string, name: string, args: Record<string, unknown>): ToolCall {
  return { id, name, arguments: JSON.stringify(args) };
}

function usage(promptTokens: number, completionTokens: number): Usage {
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
  };
}

function abortError(): Error {
  const error = new Error("已中断");
  error.name = "AbortError";
  return error;
}

async function runScripted(
  turns: readonly ScriptedTurn[],
): Promise<{ llm: ScriptedLlm; events: AgentEvent[]; result: Awaited<ReturnType<typeof runAgent>> }> {
  const llm = createScriptedLlm(turns);
  const events: AgentEvent[] = [];
  const result = await runAgent({
    llm,
    tools: new ToolRegistry([createEchoTool()]),
    workspace: WORKSPACE,
    systemPrompt: SYSTEM_PROMPT,
    messages: [{ role: "user", content: "你好" }],
    emit: (event) => {
      events.push(event);
    },
  });
  return { llm, events, result };
}

function zeroSnapshot(overrides: Partial<CostSnapshot> = {}): CostSnapshot {
  return {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    estimatedTurns: 0,
    ...overrides,
  };
}

function contextWithCost(cost: CostSnapshot): SlashContext {
  return {
    currentModel: "mock",
    switchModel: () => ({ ok: false, reason: "测试不切换模型。" }),
    clearSession: () => ({ id: "20261204-120000-abcd", title: "新会话" }),
    cost: () => cost,
  };
}

describe("loop：用量聚合（V3-2-2）", () => {
  it("两步都带 usage 时按真值累加，estimatedTurns 为 0", async () => {
    const { result } = await runScripted([
      { toolCalls: [toolCall("call-1", "echo", { text: "a" })], usage: usage(100, 20) },
      { usage: usage(30, 7) },
    ]);
    assert.equal(result.stopReason, "stop");
    assert.equal(result.steps, 2);
    assert.deepEqual(result.usage, {
      promptTokens: 130,
      completionTokens: 27,
      totalTokens: 157,
      estimatedTurns: 0,
    });
  });

  it("两步都缺 usage 时按字符估算，并如实记录估算轮次", async () => {
    const echoCall = toolCall("call-1", "echo", { text: "a" });
    const { llm, result } = await runScripted([
      { content: "你好", toolCalls: [echoCall] },
      { content: "再见" },
    ]);
    assert.equal(result.steps, 2);
    assert.equal(result.usage?.estimatedTurns, 2);

    const expectedPrompt =
      estimateMessagesTokens(llm.calls[0] ?? []) + estimateMessagesTokens(llm.calls[1] ?? []);
    assert.equal(result.usage?.promptTokens, expectedPrompt);
    // 估算口径：正文 + 工具调用的 id/name/arguments 都算输出 token（见 loop.ts recordUsage）。
    const expectedCompletion =
      estimateTextTokens("你好") +
      estimateTextTokens(echoCall.id) +
      estimateTextTokens(echoCall.name) +
      estimateTextTokens(echoCall.arguments) +
      estimateTextTokens("再见");
    assert.equal(result.usage?.completionTokens, expectedCompletion);
    assert.equal(
      result.usage?.totalTokens,
      result.usage?.promptTokens !== undefined && result.usage.completionTokens !== undefined
        ? result.usage.promptTokens + result.usage.completionTokens
        : -1,
    );
  });

  it("真假混用时真值 + 估算相加，estimatedTurns 只数缺 usage 的步", async () => {
    const { result } = await runScripted([
      { toolCalls: [toolCall("call-1", "echo", { text: "a" })], usage: usage(50, 10) },
      { content: "好" },
    ]);
    assert.equal(result.steps, 2);
    assert.equal(result.usage?.estimatedTurns, 1);
    assert.ok((result.usage?.promptTokens ?? 0) > 50);
    assert.ok((result.usage?.completionTokens ?? 0) > 10);
  });

  it("第一轮请求中就被中断时结果不带 usage 字段（保持旧形状）", async () => {
    const { result } = await runScripted([{ error: abortError() }]);
    assert.equal(result.stopReason, "aborted");
    assert.equal(Object.hasOwn(result, "usage"), false);
  });
});

describe("formatCostReport：/cost 文本（V3-2-2）", () => {
  it("零值样例精确匹配验收文案", () => {
    const report = formatCostReport(zeroSnapshot());
    assert.ok(
      report.includes("输入 0 / 输出 0 token（含 0 轮估算）"),
      `实际输出：\n${report}`,
    );
    assert.ok(report.includes("合计 0 token"));
  });

  it("子代理用量单独一行，且已并进合计", () => {
    const report = formatCostReport(
      zeroSnapshot({
        promptTokens: 1500,
        completionTokens: 300,
        totalTokens: 1800,
        subagent: { promptTokens: 500, completionTokens: 100, totalTokens: 600, estimatedTurns: 0 },
      }),
    );
    assert.ok(report.includes("其中子代理：输入 500 / 输出 100 token（合计 600）"), `实际输出：\n${report}`);
    assert.ok(report.includes("合计 1800 token"));
  });

  it("子代理为 0 时不显示该行", () => {
    const report = formatCostReport(
      zeroSnapshot({ subagent: { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedTurns: 0 } }),
    );
    assert.equal(report.includes("其中子代理"), false);
  });

  it("子代理带估算轮次时显示「≈」", () => {
    const report = formatCostReport(
      zeroSnapshot({ subagent: { promptTokens: 5, completionTokens: 1, totalTokens: 6, estimatedTurns: 1 } }),
    );
    assert.ok(report.includes("其中子代理：输入 ≈5 / 输出 ≈1 token（合计 ≈6）"), `实际输出：\n${report}`);
  });
  it("两个价格都配置时显示金额（两位小数）", () => {
    const report = formatCostReport(
      zeroSnapshot({
        promptTokens: 1_000_000,
        completionTokens: 2_000_000,
        totalTokens: 3_000_000,
        priceInputPerMillion: 1,
        priceOutputPerMillion: 2,
      }),
    );
    assert.ok(report.includes("金额：约 $5.00"), `实际输出：\n${report}`);
    assert.ok(report.includes("MEWCODE_PRICE_INPUT=$1.00/百万"));
  });

  it("小额金额用六位小数，避免显示成 $0.00", () => {
    const report = formatCostReport(
      zeroSnapshot({ promptTokens: 12, totalTokens: 12, priceInputPerMillion: 1, priceOutputPerMillion: 1 }),
    );
    assert.ok(report.includes("金额：约 $0.000012"), `实际输出：\n${report}`);
  });

  it("只配一个价格时提示缺哪个变量，不显示金额", () => {
    const onlyInput = formatCostReport(zeroSnapshot({ priceInputPerMillion: 1 }));
    assert.ok(onlyInput.includes("缺少 MEWCODE_PRICE_OUTPUT"), onlyInput);
    assert.ok(!onlyInput.includes("金额：约 $"), onlyInput);

    const onlyOutput = formatCostReport(zeroSnapshot({ priceOutputPerMillion: 2 }));
    assert.ok(onlyOutput.includes("缺少 MEWCODE_PRICE_INPUT"), onlyOutput);
  });

  it("两个都没配时说明需要同时设置", () => {
    const report = formatCostReport(zeroSnapshot());
    assert.ok(report.includes("MEWCODE_PRICE_INPUT 与 MEWCODE_PRICE_OUTPUT"), report);
  });

  it("有估算轮次时数据行带 ≈ 并注明非账单", () => {
    const report = formatCostReport(zeroSnapshot({ promptTokens: 100, totalTokens: 100, estimatedTurns: 1 }));
    assert.ok(report.includes("输入 ≈100 / 输出 ≈0 token（含 1 轮估算）"), report);
    assert.ok(report.includes("≈ 为字符估算"), report);
  });
});

describe("/cost 命令接入（V3-2-2）", () => {
  it("parseSlash 识别 /cost 且大小写不敏感", () => {
    assert.deepEqual(parseSlash("/cost"), { kind: "cost", args: [] });
    assert.deepEqual(parseSlash("/COST"), { kind: "cost", args: [] });
  });

  it("executeSlash 返回 message 类型，含用量行与金额提示", () => {
    const outcome = executeSlash({ kind: "cost", args: [] }, contextWithCost(zeroSnapshot()));
    assert.equal(outcome.kind, "message");
    if (outcome.kind !== "message") return;
    assert.ok(outcome.text.includes("成本统计（本会话累计）"), outcome.text);
    assert.ok(outcome.text.includes("输入 0 / 输出 0 token（含 0 轮估算）"), outcome.text);
  });

  it("命令名顺序稳定，且 /help 含 /cost 一行", () => {
    assert.deepEqual(
      [...SLASH_COMMAND_NAMES],
      ["help", "clear", "model", "plan", "cost", "compact", "init", "memory", "skill", "mcp"],
    );
    assert.ok(SLASH_HELP_TEXT.includes("/cost"));
  });

  it("未知命令提示里列出 /cost", () => {
    const outcome = executeSlash({ kind: "unknown", raw: "/nope", name: "nope", args: [] }, contextWithCost(zeroSnapshot()));
    assert.equal(outcome.kind, "message");
    if (outcome.kind !== "message") return;
    assert.ok(
      outcome.text.includes("/help /clear /model /plan /cost /compact /init /memory /skill /mcp"),
      outcome.text,
    );
  });
});

it("手动摘要 11+9 只记一次，主子代理总数与子项均可恢复，/clear 归零", async (t) => {
  const history: Message[] = ["old", "recent", "last"].map((content) => ({ role: "user", content }));
  const frames = [
    reply("summary", { prompt_tokens: 11, completion_tokens: 9 }),
    toolReply("subagent", { task: "检查" }, "child", { prompt_tokens: 3, completion_tokens: 1 }),
    reply("child", { prompt_tokens: 5, completion_tokens: 2 }),
    reply("ok", { prompt_tokens: 6, completion_tokens: 3 }),
    reply("next", { prompt_tokens: 2, completion_tokens: 1 }),
  ];
  const fetchImpl = async () => {
    const response = frames.shift();
    assert.ok(response);
    return response;
  };
  const tui = await captureTui(t, fetchImpl);
  await tui.slash?.("/compact", history);
  await tui.slash?.("/compact", history);
  assert.match((await tui.slash?.("/cost", []))!.text, /输入 11 .*输出 9 .*\n合计 20 token/);
  const turn = await tui.runTurn(history, turnOptions());
  const saved = tui.persistMessages?.(turn.messages);
  assert.ok(saved);
  const resumed = await captureTui(t, fetchImpl, tui.config.workspace, ["--resume", saved.id]);
  for (const session of [tui, resumed]) {
    const text = (await session.slash?.("/cost", []))!.text;
    assert.match(text, /输入 25 .*输出 15 .*\n合计 40 token/);
    assert.match(text, /其中子代理：输入 5 .*输出 2 .*合计 7/);
  }
  await resumed.runTurn([...turn.messages, { role: "user", content: "again" }], turnOptions());
  assert.match((await resumed.slash?.("/cost", []))!.text, /合计 43 token/);
  await resumed.slash?.("/clear", []);
  const cleared = (await resumed.slash?.("/cost", []))!.text;
  assert.match(cleared, /合计 0 token/);
  assert.doesNotMatch(cleared, /其中子代理/);
  assert.equal(frames.length, 0);
});

it("子代理工具执行后异常仍回传已完成步骤的用量", async (t) => {
  const usage = { prompt_tokens: 3, completion_tokens: 1 };
  const responses = [
    toolReply("subagent", { task: "检查" }, "child", usage),
    toolReply("glob", { pattern: "*.txt" }, "files", usage),
    new Response("fixture", { status: 400 }), reply("ok", usage),
  ];
  const tui = await captureTui(t, async () => responses.shift()!);
  await tui.runTurn([{ role: "user", content: "检查" }], turnOptions());
  const text = (await tui.slash?.("/cost", []))!.text;
  assert.match(text, /合计 12 token/);
  assert.match(text, /其中子代理：输入 3 .*输出 1 .*合计 4/);
});

it("手动摘要无用量时标记一轮估算，复用不增加", async (t) => {
  const tui = await captureTui(t, async () => reply("done"));
  const history: Message[] = ["old", "two", "three"].map((content) => ({ role: "user", content }));
  await tui.slash?.("/compact", history);
  await tui.slash?.("/compact", history);
  assert.match((await tui.slash?.("/cost", []))!.text, /含 1 轮估算.*\n合计 ≈[1-9]/);
});

it("切换模型并摘要后派发子代理，主代理续答失败仍按请求恢复用量", async (t) => {
  const history: Message[] = ["old", "recent", "last"].map((content) => ({ role: "user", content }));
  const frames = [
    reply("summary", { prompt_tokens: 11, completion_tokens: 9 }),
    toolReply("subagent", { task: "检查" }, "child", { prompt_tokens: 3, completion_tokens: 1 }),
    reply("child-done", { prompt_tokens: 5, completion_tokens: 2 }),
    new Response("fixture", { status: 400 }),
  ];
  const requests: string[] = [];
  const tui = await captureTui(t, async (_url, init) => {
    requests.push(init.body);
    const frame = frames.shift();
    assert.ok(frame);
    return frame;
  });
  await tui.slash?.("/model B", history);
  await tui.slash?.("/compact", history);
  let id: string | undefined;
  await assert.rejects(tui.runTurn([...history, { role: "user", content: "检查" }], {
    ...turnOptions(),
    onFailure: (messages) => {
      id = tui.persistMessages?.(messages.filter((message) => message.role !== "system"))?.id;
    },
  }), /400/);
  assert.ok(id);
  assert.equal(requests.length, 4);
  assert.ok(requests.every((body) => body.includes('"model":"B"')));
  assert.match(requests[3]!, /child-done/);
  const resumed = await captureTui(t, async () => assert.fail("恢复不应自动发起请求"),
    tui.config.workspace, ["--resume", id]);
  assert.equal(resumed.initialMessages?.at(-1)?.role, "tool");
  for (const current of [tui, resumed]) {
    const cost = (await current.slash?.("/cost", []))!.text;
    assert.match(cost, /输入 19 .*输出 12 .*\n合计 31 token/);
    assert.match(cost, /其中子代理：输入 5 .*输出 2 .*合计 7/);
  }
});
