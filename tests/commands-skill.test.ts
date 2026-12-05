// V4-2-2 单测：/skill 命令（列表 / 激活 / 关闭）与 skill-status 桥。
//
// 纯函数 + 假 catalog，不读写真实磁盘、不依赖 Ink。

import test from "node:test";
import assert from "node:assert/strict";

import type { SkillCatalog, SkillDefinition } from "../src/context/skills.js";
import {
  SLASH_COMMAND_NAMES,
  SLASH_HELP_TEXT,
  SLASH_SUGGESTIONS,
  createSlashContext,
  executeSlash,
  getSlashSuggestions,
  parseSlash,
  type SkillActivateResult,
  type SlashContext,
} from "../src/ui/commands.js";
import {
  createSkillStatusController,
  formatSkillStatus,
} from "../src/ui/skill-status.js";

function skill(name: string, overrides: Partial<SkillDefinition> = {}): SkillDefinition {
  return {
    name,
    description: `${name} 的说明`,
    body: `${name} 正文`,
    source: "user",
    path: `C:\\Users\\demo\\.mewcode\\skills\\${name}\\SKILL.md`,
    truncated: false,
    ...overrides,
  };
}

function catalog(
  skills: readonly SkillDefinition[],
  enabled = true,
): SkillCatalog {
  return { enabled, skills };
}

/** 最小上下文：只保留 /skill 需要的字段。 */
function context(options: {
  catalog?: SkillCatalog;
  active?: string | null;
  activate?: (name: string | null) => SkillActivateResult;
}): {
  context: SlashContext;
  calls: (string | null)[];
} {
  const calls: (string | null)[] = [];
  const activate =
    options.activate ??
    ((name: string | null): SkillActivateResult => {
      calls.push(name);
      return { ok: true, name, description: "已激活" };
    });
  const stub = {
    currentModel: "mock-model",
    switchModel: () => ({ ok: true as const, model: "mock-model" }),
    clearSession: () => ({ id: "s1", title: "新会话" }),
    cost: () => ({ promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedTurns: 0 }),
    skills: () => options.catalog ?? catalog([]),
    activeSkill: () => options.active ?? null,
    activateSkill: activate,
  } satisfies SlashContext;
  return { context: stub, calls };
}

test("parseSlash：/skill 解析为 skill 命令，参数原样保留", () => {
  assert.deepEqual(parseSlash("/skill"), { kind: "skill", args: [] });
  assert.deepEqual(parseSlash("/SKILL release"), { kind: "skill", args: ["release"] });
  assert.deepEqual(parseSlash("/skill off"), { kind: "skill", args: ["off"] });
});

test("命令名与 help/候选：/skill 在 /memory 之后、/mcp 之前", () => {
  const names = [...SLASH_COMMAND_NAMES];
  assert.deepEqual(names.slice(-3), ["memory", "skill", "mcp"]);
  assert.ok(SLASH_HELP_TEXT.includes("/skill"));
  assert.deepEqual(
    SLASH_SUGGESTIONS.find((suggestion) => suggestion.name === "skill"),
    {
      name: "skill",
      usage: "/skill [name|off]",
      description: "查看/激活技能（正文注入 system prompt）",
    },
  );
  assert.deepEqual(
    getSlashSuggestions("/s").map((suggestion) => suggestion.name),
    ["skill"],
  );
});

test("/skill：未接入加载器时给出明确提示", () => {
  const stub = {
    currentModel: "mock-model",
    switchModel: () => ({ ok: true as const, model: "mock-model" }),
    clearSession: () => ({ id: "s1", title: "新会话" }),
    cost: () => ({ promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedTurns: 0 }),
  } satisfies SlashContext;
  const outcome = executeSlash({ kind: "skill", args: [] }, stub);
  assert.equal(outcome.kind, "message");
  assert.match(outcome.text, /未接入技能加载器/);
});

test("/skill：关闭时说明开关与恢复方式", () => {
  const { context: ctx } = context({ catalog: catalog([], false) });
  const outcome = executeSlash({ kind: "skill", args: [] }, ctx);
  assert.match(outcome.text, /已关闭（MEWCODE_SKILLS=0）/);
});

test("/skill：没有技能时给出放置路径与项目级开关", () => {
  const { context: ctx } = context({ catalog: catalog([]) });
  const outcome = executeSlash({ kind: "skill", args: [] }, ctx);
  assert.match(outcome.text, /未加载到任何技能/);
  assert.match(outcome.text, /SKILL\.md/);
  assert.match(outcome.text, /MEWCODE_PROJECT_SKILLS=1/);
});

test("/skill：列表显示数量、来源、当前激活与截断标记", () => {
  const { context: ctx } = context({
    catalog: catalog([
      skill("release"),
      skill("docs", { source: "project", truncated: true, description: "写文档" }),
    ]),
    active: "release",
  });
  const outcome = executeSlash({ kind: "skill", args: [] }, ctx);
  assert.match(outcome.text, /技能（2 个，当前：release）/);
  assert.match(outcome.text, /- release（用户级）（当前） — release 的说明/);
  assert.match(outcome.text, /- docs（项目级） \[正文已截断\] — 写文档/);
  assert.match(outcome.text, /\/skill <name> 激活/);
});

test("/skill <name>：成功时提示已注入 system prompt", () => {
  const { context: ctx, calls } = context({ catalog: catalog([skill("release")]) });
  const outcome = executeSlash({ kind: "skill", args: ["release"] }, ctx);
  assert.deepEqual(calls, ["release"]);
  assert.match(outcome.text, /已激活技能：release（已激活）/);
  assert.match(outcome.text, /注入 system prompt/);
  assert.match(outcome.text, /\/skill off 关闭/);
});

test("/skill <name>：失败时转述原因并给出下一步", () => {
  const { context: ctx } = context({
    catalog: catalog([skill("release")]),
    activate: (name) => ({ ok: false, reason: `没有名为 ${String(name)} 的技能。可用技能：release` }),
  });
  const outcome = executeSlash({ kind: "skill", args: ["missing"] }, ctx);
  assert.match(outcome.text, /没有名为 missing 的技能/);
  assert.match(outcome.text, /下一步：\/skill 查看可用技能名/);
});

test("/skill off：调用 activate(null) 并说明影响", () => {
  const { context: ctx, calls } = context({ active: "release" });
  const outcome = executeSlash({ kind: "skill", args: ["off"] }, ctx);
  assert.deepEqual(calls, [null]);
  assert.match(outcome.text, /已关闭当前技能/);
  assert.match(outcome.text, /不再注入技能正文/);
});

test("/skill：参数过多时只给用法", () => {
  const { context: ctx, calls } = context({});
  const outcome = executeSlash({ kind: "skill", args: ["a", "b"] }, ctx);
  assert.deepEqual(calls, []);
  assert.match(outcome.text, /用法：\/skill/);
});

test("createSlashContext：透传 skills / activeSkill / activateSkill", () => {
  const result = createSlashContext(
    {
      currentModel: "m",
      switchModel: () => ({ ok: true as const, model: "m" }),
      client: { chat: async () => ({ content: "", toolCalls: [], finishReason: "stop" }) },
    },
    () => ({ id: "s1", title: "新会话" }),
    () => ({ promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedTurns: 0 }),
    {
      skills: () => catalog([skill("release")]),
      activeSkill: () => "release",
      activateSkill: () => ({ ok: true, name: "release", description: "已激活" }),
    },
  );
  assert.equal(result.skills?.().skills[0]?.name, "release");
  assert.equal(result.activeSkill?.(), "release");
  assert.deepEqual(result.activateSkill?.("release"), {
    ok: true,
    name: "release",
    description: "已激活",
  });
});

test("skill-status：set/clear 通知，同名不重复通知", () => {
  const controller = createSkillStatusController();
  let notified = 0;
  const unsubscribe = controller.subscribe(() => {
    notified += 1;
  });

  controller.set("release");
  assert.equal(controller.current(), "release");
  controller.set("release");
  controller.clear();
  assert.equal(controller.current(), null);
  controller.clear();

  unsubscribe();
  controller.set("docs");
  assert.equal(notified, 2);
  assert.equal(formatSkillStatus(null), "");
  assert.equal(formatSkillStatus("release"), "技能: release");
});
