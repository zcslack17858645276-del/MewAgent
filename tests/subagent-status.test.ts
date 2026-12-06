import assert from "node:assert/strict";
import { test } from "node:test";

import { createSubagentTool } from "../src/tools/subagent.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { addUsage } from "../src/agent/loop.js";
import type { UsageSummary } from "../src/agent/loop.js";
import { SUBAGENT_STATUS_TEXT, createSubagentStatusController } from "../src/ui/subagent-status.js";

const emptyUsage = (): UsageSummary => ({
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
  estimatedTurns: 0,
});

test("subagent-status：start/end 各通知一次，重复调用不抖动", () => {
  const controller = createSubagentStatusController();
  let notifications = 0;
  controller.subscribe(() => {
    notifications += 1;
  });

  assert.equal(controller.current(), false);
  controller.start();
  assert.equal(controller.current(), true);
  controller.start();
  assert.equal(notifications, 1);
  controller.end();
  assert.equal(controller.current(), false);
  controller.end();
  assert.equal(notifications, 2);
  controller.clear();
  assert.equal(notifications, 2);
});

test("subagent-status：退订后不再收到通知", () => {
  const controller = createSubagentStatusController();
  let notifications = 0;
  const unsubscribe = controller.subscribe(() => {
    notifications += 1;
  });
  unsubscribe();
  controller.start();
  controller.end();
  assert.equal(notifications, 0);
});

test("subagent-status：清空后从运行态回到空闲", () => {
  const controller = createSubagentStatusController();
  controller.start();
  controller.clear();
  assert.equal(controller.current(), false);
});

test("subagent-status：状态行文案固定", () => {
  assert.equal(SUBAGENT_STATUS_TEXT, "子代理运行中…");
});

test("addUsage：累加四个字段且不改原对象", () => {
  const total = { promptTokens: 10, completionTokens: 5, totalTokens: 15, estimatedTurns: 1 };
  const next = addUsage(total, { promptTokens: 100, completionTokens: 20, totalTokens: 120, estimatedTurns: 0 });
  assert.deepEqual(next, { promptTokens: 110, completionTokens: 25, totalTokens: 135, estimatedTurns: 1 });
  assert.deepEqual(total, { promptTokens: 10, completionTokens: 5, totalTokens: 15, estimatedTurns: 1 });
});

test("子代理用量回传：onUsage 累加后 /cost 口径包含子代理", async () => {
  const llm = {
    async chat() {
      return {
        content: "结论",
        toolCalls: [],
        finishReason: "stop",
        usage: { promptTokens: 200, completionTokens: 50, totalTokens: 250, estimatedTurns: 0 },
      };
    },
  };
  let totals = emptyUsage();
  const phases: string[] = [];
  const tool = createSubagentTool({
    llm,
    baseTools: new ToolRegistry([]),
    onUsage: (usage) => {
      totals = addUsage(totals, usage);
    },
    onProgress: (phase) => phases.push(phase),
  });

  const before = await tool.run({ task: "给个结论" }, { workspace: process.cwd() });
  assert.equal(before.ok, true);
  assert.deepEqual(totals, { promptTokens: 200, completionTokens: 50, totalTokens: 250, estimatedTurns: 0 });
  assert.deepEqual(phases, ["start", "end"]);
});

test("子代理失败时 onProgress 仍然以 end 收尾", async () => {
  const llm = {
    async chat() {
      throw new Error("network down");
    },
  };
  const phases: string[] = [];
  const tool = createSubagentTool({
    llm,
    baseTools: new ToolRegistry([]),
    onProgress: (phase) => phases.push(phase),
  });
  const result = await tool.run({ task: "会失败" }, { workspace: process.cwd() });
  assert.equal(result.ok, false);
  assert.deepEqual(phases, ["start", "end"]);
});

test("子代理工具是 readOnly：请求权限时按只读处理", () => {
  const tool = createSubagentTool({ llm: { chat: async () => ({ content: "", toolCalls: [], finishReason: "stop" }) }, baseTools: new ToolRegistry([]) });
  assert.equal(tool.readOnly, true);
});
