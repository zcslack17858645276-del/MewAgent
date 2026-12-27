// V4-4-1 子代理工具：两轮 loop、递归防护、步数夹取、abort、截断、用量回传。
//
// 这里用「剧本 LLM + 假工具」驱动真实 `runAgent`，不依赖网络与真实模型。

import assert from "node:assert/strict";
import { test } from "node:test";

import type { LlmChatResult, LlmClient, Message, ToolCall, ToolDefinition, ToolSpec, Usage } from "../src/types.js";
import { ToolRegistry } from "../src/tools/registry.js";
import {
  createSubagentTool,
  resolveMaxSteps,
  truncateSubagentResult,
  withoutSubagent,
  SUBAGENT_DEFAULT_MAX_STEPS,
  SUBAGENT_MAX_STEPS_LIMIT,
  SUBAGENT_RESULT_MAX_BYTES,
} from "../src/tools/subagent.js";

interface ScriptedTurn {
  readonly content?: string;
  readonly toolCalls?: readonly ToolCall[];
  readonly usage?: Usage;
}

interface ChatCall {
  readonly messages: readonly Message[];
  readonly tools: readonly ToolSpec[];
}

function createScriptedLlm(turns: readonly ScriptedTurn[]): LlmClient & { calls: ChatCall[] } {
  const calls: ChatCall[] = [];
  return {
    calls,
    async chat(messages, tools): Promise<LlmChatResult> {
      calls.push({ messages: [...messages], tools });
      const turn = turns[calls.length - 1];
      if (turn === undefined) {
        throw new Error(`剧本超出：第 ${calls.length} 次 chat 没有预设响应。`);
      }
      const toolCalls = [...(turn.toolCalls ?? [])];
      return {
        content: turn.content ?? "",
        toolCalls,
        finishReason: toolCalls.length > 0 ? "tool_calls" : "stop",
        ...(turn.usage === undefined ? {} : { usage: turn.usage }),
      };
    },
  };
}

function toolCall(id: string, name: string, args: Record<string, unknown> = {}): ToolCall {
  return { id, name, arguments: JSON.stringify(args) };
}

const usage = (promptTokens: number, completionTokens: number): Usage => ({
  promptTokens,
  completionTokens,
  totalTokens: promptTokens + completionTokens,
});

function countingTool(name: string, counter: { count: number }): ToolDefinition {
  return {
    name,
    description: "测试工具：只计数。",
    parameters: { type: "object", properties: {} },
    readOnly: true,
    async run() {
      counter.count += 1;
      return { ok: true, output: `${name} 已执行` };
    },
  };
}

test("readOnly 为 true，参数要求 task", () => {
  const tool = createSubagentTool({ llm: createScriptedLlm([]), baseTools: new ToolRegistry([]) });
  assert.equal(tool.name, "subagent");
  assert.equal(tool.readOnly, true);
  assert.deepEqual(tool.parameters["required"], ["task"]);
});

test("两轮（工具 → 文本）跑通，结果含步数与用量", async () => {
  const counter = { count: 0 };
  const llm = createScriptedLlm([
    { toolCalls: [toolCall("c1", "note")], usage: usage(100, 50) },
    { content: "结论：模块没问题。", usage: usage(120, 30) },
  ]);
  const tool = createSubagentTool({ llm, baseTools: new ToolRegistry([countingTool("note", counter)]) });
  const result = await tool.run({ task: "读一下模块" }, { workspace: "D:/work" });

  assert.equal(result.ok, true);
  assert.equal(counter.count, 1);
  assert.match(result.output, /^子代理完成（2 步，300 token）：/);
  assert.match(result.output, /结论：模块没问题。/);
});

test("嵌套 registry 不含 subagent 自身", async () => {
  const counter = { count: 0 };
  const llm = createScriptedLlm([{ content: "完成" }]);
  const base = new ToolRegistry([countingTool("note", counter), countingTool("subagent", counter)]);
  const tool = createSubagentTool({ llm, baseTools: base });
  await tool.run({ task: "任务" }, { workspace: "D:/work" });

  const names = (llm.calls[0]?.tools ?? []).map((spec) => spec.function.name);
  assert.deepEqual(names, ["note"]);
  assert.deepEqual(withoutSubagent(base).names(), ["note"]);
});

test("maxSteps 夹取：1–15，非数字走默认", () => {
  assert.equal(resolveMaxSteps(0), 1);
  assert.equal(resolveMaxSteps(-5), 1);
  assert.equal(resolveMaxSteps(3.9), 3);
  assert.equal(resolveMaxSteps(99), SUBAGENT_MAX_STEPS_LIMIT);
  assert.equal(resolveMaxSteps("abc"), SUBAGENT_DEFAULT_MAX_STEPS);
  assert.equal(resolveMaxSteps(undefined), SUBAGENT_DEFAULT_MAX_STEPS);
  assert.equal(resolveMaxSteps(99, 2), SUBAGENT_MAX_STEPS_LIMIT);
});

test("always 工具调用时在 15 步停下，仍返回 ok:true", async () => {
  const counter = { count: 0 };
  const llm = createScriptedLlm(
    Array.from({ length: SUBAGENT_MAX_STEPS_LIMIT }, (_, index) => ({
      toolCalls: [toolCall(`c${index}`, "note")],
      usage: usage(10, 10),
    })),
  );
  const tool = createSubagentTool({ llm, baseTools: new ToolRegistry([countingTool("note", counter)]) });
  const result = await tool.run({ task: "循环", maxSteps: 99 }, { workspace: "D:/work" });

  assert.equal(result.ok, true);
  assert.match(result.output, /达到步数上限（15 步上限，已停止）/);
  assert.equal(counter.count, SUBAGENT_MAX_STEPS_LIMIT);
});

test("maxSteps=0 被夹到 1", async () => {
  const counter = { count: 0 };
  const llm = createScriptedLlm([{ toolCalls: [toolCall("c1", "note")], usage: usage(5, 5) }]);
  const tool = createSubagentTool({ llm, baseTools: new ToolRegistry([countingTool("note", counter)]) });
  const result = await tool.run({ task: "一步", maxSteps: 0 }, { workspace: "D:/work" });

  assert.match(result.output, /达到步数上限（1 步上限，已停止）/);
  assert.equal(counter.count, 1);
});

test("signal 已中断时返回中止且 ok:true", async () => {
  const controller = new AbortController();
  controller.abort();
  const llm = createScriptedLlm([]);
  const tool = createSubagentTool({ llm, baseTools: new ToolRegistry([]), signal: controller.signal });
  const result = await tool.run({ task: "任务" }, { workspace: "D:/work" });

  assert.equal(result.ok, true);
  assert.match(result.output, /子代理已中止/);
  assert.equal(llm.calls.length, 0);
});

test("getSignal 优先于固定 signal", async () => {
  const controller = new AbortController();
  controller.abort();
  const llm = createScriptedLlm([]);
  const tool = createSubagentTool({
    llm,
    baseTools: new ToolRegistry([]),
    signal: new AbortController().signal,
    getSignal: () => controller.signal,
  });
  const result = await tool.run({ task: "任务" }, { workspace: "D:/work" });
  assert.match(result.output, /子代理已中止/);
});

test("结果超过 30KB 时截断并带标记", async () => {
  const llm = createScriptedLlm([{ content: "x".repeat(40_000), usage: usage(10, 10) }]);
  const tool = createSubagentTool({ llm, baseTools: new ToolRegistry([]) });
  const result = await tool.run({ task: "长结果" }, { workspace: "D:/work" });

  assert.equal(result.ok, true);
  assert.ok(Buffer.byteLength(result.output) <= SUBAGENT_RESULT_MAX_BYTES, `长度 ${result.output.length}`);
  assert.match(result.output, /已截断/);
});

test("用量通过 onUsage 回传，超过 40k 追加提示", async () => {
  const received: number[] = [];
  const llm = createScriptedLlm([{ content: "完成", usage: usage(40_000, 10_000) }]);
  const tool = createSubagentTool({
    llm,
    baseTools: new ToolRegistry([]),
    onUsage: (item) => received.push(item.totalTokens),
  });
  const result = await tool.run({ task: "大任务" }, { workspace: "D:/work" });

  assert.deepEqual(received, [50_000]);
  assert.match(result.output, /50000 token/);
  assert.match(result.output, /已超过单次建议上限/);
});

test("gate 拒绝时工具不执行且不崩", async () => {
  const counter = { count: 0 };
  const gated: string[] = [];
  const llm = createScriptedLlm([
    { toolCalls: [toolCall("c1", "note")], usage: usage(10, 10) },
    { content: "写操作被拒绝，改为只读结论。", usage: usage(10, 10) },
  ]);
  const tool = createSubagentTool({
    llm,
    baseTools: new ToolRegistry([countingTool("note", counter)]),
    gate: async (call) => {
      gated.push(call.name);
      return { allow: false, reason: "写操作需要审批" };
    },
  });
  const result = await tool.run({ task: "写文件" }, { workspace: "D:/work" });

  assert.equal(result.ok, true);
  assert.deepEqual(gated, ["note"]);
  assert.equal(counter.count, 0);
  assert.match(result.output, /写操作被拒绝/);
});

test("onProgress 依次收到 start/end，异常也会 end", async () => {
  const phases: string[] = [];
  const llm = createScriptedLlm([{ content: "完成" }]);
  const tool = createSubagentTool({
    llm,
    baseTools: new ToolRegistry([]),
    onProgress: (phase) => phases.push(phase),
  });
  await tool.run({ task: "任务" }, { workspace: "D:/work" });
  assert.deepEqual(phases, ["start", "end"]);

  const failing = createScriptedLlm([]);
  const failingTool = createSubagentTool({
    llm: failing,
    baseTools: new ToolRegistry([]),
    onProgress: (phase) => phases.push(phase),
  });
  const failed = await failingTool.run({ task: "任务" }, { workspace: "D:/work" });
  assert.equal(failed.ok, false);
  assert.deepEqual(phases, ["start", "end", "start", "end"]);
});

test("空 task 直接返回可操作错误", async () => {
  const llm = createScriptedLlm([]);
  const tool = createSubagentTool({ llm, baseTools: new ToolRegistry([]) });
  const result = await tool.run({ task: "  " }, { workspace: "D:/work" });

  assert.equal(result.ok, false);
  assert.match(result.output, /^Error: 任务描述 task 不能为空/);
  assert.equal(llm.calls.length, 0);
});

test("嵌套 LLM 抛错时收敛为 ok:false 并带原因", async () => {
  const llm = createScriptedLlm([]);
  const tool = createSubagentTool({ llm, baseTools: new ToolRegistry([]) });
  const result = await tool.run({ task: "任务" }, { workspace: "D:/work" });

  assert.equal(result.ok, false);
  assert.match(result.output, /^Error: 子代理执行失败：剧本超出/);
});

test("system prompt = 主 prompt + 子代理段", async () => {
  const llm = createScriptedLlm([{ content: "完成" }]);
  const tool = createSubagentTool({
    llm,
    baseTools: new ToolRegistry([]),
    systemPrompt: "你是主代理提示词。",
  });
  await tool.run({ task: "任务" }, { workspace: "D:/work" });

  const system = llm.calls[0]?.messages.find((message) => message.role === "system");
  assert.equal(system?.role, "system");
  assert.match(system?.content ?? "", /你是主代理提示词。/);
  assert.match(system?.content ?? "", /## 子代理/);
});

test("truncateSubagentResult 不超上限且保留标记", () => {
  const long = "y".repeat(SUBAGENT_RESULT_MAX_BYTES + 100);
  const trimmed = truncateSubagentResult(long);
  assert.ok(Buffer.byteLength(trimmed) <= SUBAGENT_RESULT_MAX_BYTES);
  assert.match(trimmed, /已截断/);
  assert.equal(truncateSubagentResult("短文本"), "短文本");
});

for (const content of ["a".repeat(30720), "a".repeat(30721), "中".repeat(20000), "A🙂中文".repeat(5000)]) {
  test("子代理按 UTF-8 截断：" + Buffer.byteLength(content), () => {
    const output = truncateSubagentResult(content);
    assert.ok(Buffer.byteLength(output) <= 30720);
    assert.ok(!output.includes("�"));
    if (Buffer.byteLength(content) <= 30720) assert.equal(output, content);
    else assert.match(output, /已截断/);
  });
}

test("超长子代理回答保留标题、截断标记和高用量提示，异常同样受限", async () => {
  const content = "🙂".repeat(30000);
  for (const llm of [createScriptedLlm([{ content, usage: usage(40000, 1) }]),
    { chat: async () => { throw new Error(content); } }]) {
    const tool = createSubagentTool({ llm, baseTools: new ToolRegistry([]) });
    const { ok, output } = await tool.run({ task: "检查" }, { workspace: "D:/work" });
    assert.ok(Buffer.byteLength(output) <= 30720);
    assert.match(output, /已截断/);
    assert.equal(Buffer.from(output).toString(), output);
    if (ok) assert.match(output, /^子代理完成.*40001 token[\s\S]*已超过单次建议上限/);
    else assert.match(output, /^Error:/);
  }
});
