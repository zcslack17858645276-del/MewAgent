// V4-5-1：计划模式的控制器、system prompt 段与 /plan 命令。
//
// 只测纯逻辑（不渲染 Ink）：控制器状态机、prompt 追加段、命令解析与执行。
// 权限闸包装在 V4-5-2 的 plan-mode-gate.test.ts 单独覆盖。

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  PLAN_MODE_SECTION_TITLE,
  PLAN_MODE_STATUS_SUFFIX,
  createPlanModeController,
} from "../src/agent/plan-mode.js";
import { buildSystemPrompt } from "../src/agent/prompt.js";
import {
  SLASH_SUGGESTIONS,
  createSlashContext,
  executeSlash,
  getSlashSuggestions,
  parseSlash,
  routeSubmit,
} from "../src/ui/commands.js";
import type { SlashContext, SlashModelController, CostSnapshot } from "../src/ui/commands.js";

const basePrompt = (): string =>
  buildSystemPrompt({ workspace: "/tmp/ws", toolNames: ["read_file"] });

const planPrompt = (): string =>
  buildSystemPrompt({ workspace: "/tmp/ws", toolNames: ["read_file"], planMode: true });

function makeController(): SlashModelController {
  return {
    currentModel: "mock-model",
    client: { chat: async () => ({ content: "", toolCalls: [], finishReason: "stop" }) },
    switchModel: () => ({ ok: true, model: "mock-model" }),
  };
}

const emptyCost: CostSnapshot = {
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
  estimatedTurns: 0,
};

function makeContext(initial = false): { context: SlashContext; state: { enabled: boolean } } {
  const state = { enabled: initial };
  const context: SlashContext = {
    ...createSlashContext(makeController(), () => ({ id: "s1", title: "t" }), () => emptyCost, {
      planMode: () => state.enabled,
      setPlanMode: (enabled) => {
        state.enabled = enabled;
      },
    }),
  };
  return { context, state };
}

describe("计划模式控制器", () => {
  it("默认关闭；set/toggle 返回新状态并通知订阅者", () => {
    const controller = createPlanModeController();
    assert.equal(controller.current(), false);
    const seen: boolean[] = [];
    controller.subscribe((enabled) => seen.push(enabled));
    controller.set(true);
    assert.equal(controller.current(), true);
    assert.equal(controller.toggle(), false);
    assert.deepEqual(seen, [true, false]);
  });

  it("set 到相同值不通知（避免状态行无谓重渲染）", () => {
    const controller = createPlanModeController(false);
    let calls = 0;
    controller.subscribe(() => {
      calls += 1;
    });
    controller.set(false);
    controller.set(true);
    controller.set(true);
    assert.equal(calls, 1);
  });

  it("退订后不再通知；重复退订安全", () => {
    const controller = createPlanModeController();
    let calls = 0;
    const unsubscribe = controller.subscribe(() => {
      calls += 1;
    });
    controller.set(true);
    unsubscribe();
    unsubscribe();
    controller.set(false);
    assert.equal(calls, 1);
  });

  it("多个订阅者各自收到通知，状态行后缀常量固定", () => {
    const controller = createPlanModeController();
    const first: boolean[] = [];
    const second: boolean[] = [];
    controller.subscribe((enabled) => first.push(enabled));
    controller.subscribe((enabled) => second.push(enabled));
    controller.set(true);
    assert.deepEqual(first, [true]);
    assert.deepEqual(second, [true]);
    assert.equal(PLAN_MODE_STATUS_SUFFIX, "[计划模式]");
  });
});

describe("计划模式的 system prompt", () => {
  it("关闭或未提供时与不带计划模式的 prompt 逐字节一致", () => {
    assert.equal(buildSystemPrompt({ workspace: "/tmp/ws", toolNames: ["read_file"], planMode: false }), basePrompt());
  });

  it("开启时追加「## 计划模式」段并强调只读与先给计划", () => {
    const prompt = planPrompt();
    assert.ok(prompt.startsWith(basePrompt()));
    assert.ok(prompt.includes(`\n\n${PLAN_MODE_SECTION_TITLE}\n`));
    assert.ok(prompt.includes("只做只读调查"));
    assert.ok(prompt.includes("分步计划"));
    assert.ok(prompt.includes("/plan"));
  });
});

describe("/plan 命令", () => {
  it("解析：大小写不敏感，参数原样保留", () => {
    assert.deepEqual(parseSlash("/plan"), { kind: "plan", args: [] });
    assert.deepEqual(parseSlash("/PLAN on"), { kind: "plan", args: ["on"] });
  });

  it("不带参数切换；on/off 幂等设置", () => {
    const { context, state } = makeContext(false);
    const entered = executeSlash({ kind: "plan", args: [] }, context);
    assert.equal(state.enabled, true);
    assert.ok(entered.kind === "message" && entered.text.includes("已进入计划模式"));

    const exited = executeSlash({ kind: "plan", args: [] }, context);
    assert.equal(state.enabled, false);
    assert.ok(exited.kind === "message" && exited.text.includes("已退出计划模式"));

    executeSlash({ kind: "plan", args: ["on"] }, context);
    assert.equal(state.enabled, true);
    executeSlash({ kind: "plan", args: ["off"] }, context);
    assert.equal(state.enabled, false);
  });

  it("非法参数给出用法且不改变状态", () => {
    const { context, state } = makeContext(false);
    const outcome = executeSlash({ kind: "plan", args: ["maybe"] }, context);
    assert.ok(outcome.kind === "message" && outcome.text.startsWith("用法：/plan"));
    assert.equal(state.enabled, false);
  });

  it("未接线时给出明确提示而不是崩溃", () => {
    const context: SlashContext = {
      ...createSlashContext(makeController(), () => ({ id: "s1", title: "t" }), () => emptyCost),
    };
    const outcome = executeSlash({ kind: "plan", args: [] }, context);
    assert.ok(outcome.kind === "message" && outcome.text.includes("不支持 /plan"));
  });

  it("生成中提交 /plan 被 routeSubmit 拒绝（BUSY_SLASH_MESSAGE）", () => {
    const route = routeSubmit("/plan", { busy: true });
    assert.equal(route.kind, "reject");
    if (route.kind === "reject") {
      assert.ok(route.message.includes("生成中不能执行命令"));
    }
    assert.equal(routeSubmit("/plan", { busy: false }).kind, "slash");
  });

  it("help、候选与未知命令提示都包含 /plan", () => {
    const { context } = makeContext();
    const help = executeSlash({ kind: "help", args: [] }, context);
    assert.ok(help.kind === "message" && help.text.includes("/plan [on|off]"));

    assert.ok(SLASH_SUGGESTIONS.some((suggestion) => suggestion.name === "plan"));
    assert.deepEqual(
      getSlashSuggestions("/p").map((suggestion) => suggestion.name),
      ["plan"],
    );

    const unknown = executeSlash({ kind: "unknown", raw: "/nope", name: "nope", args: [] }, context);
    assert.ok(unknown.kind === "message" && unknown.text.includes("/plan"));
  });
});
