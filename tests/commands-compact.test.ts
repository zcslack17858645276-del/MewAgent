// V3-2-6：`/compact` `/init` `/memory` 的验收测试。
//
// 三层各测一部分：
// 1. 命令层（commands.ts）：解析、接线缺失时的降级文案、同步/异步返回、格式化；
// 2. 压缩层（compress.ts）：`injectSummaryWhenUnderBudget` 在未超预算时补回摘要；
// 3. 文件层（memory.ts）：`initMemoryFile` 生成四节模板、已存在不覆盖。

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { PassThrough } from "node:stream";
import { setImmediate as tick } from "node:timers/promises";
import { createElement } from "react";
import { render } from "ink";
import { App } from "../src/ui/App.js";

import { createCompressor } from "../src/context/compress.js";
import { initMemoryFile, loadMemory } from "../src/context/memory.js";
import type { LlmClient, Message } from "../src/types.js";
import {
  SLASH_COMMAND_NAMES,
  SLASH_HELP_TEXT,
  SLASH_SUGGESTIONS,
  executeSlash,
  formatCompactText,
  formatMemoryReport,
  parseSlash,
} from "../src/ui/commands.js";
import type { CompactRunResult, SlashContext, SlashOutcome } from "../src/ui/commands.js";

function makeContext(overrides: Partial<SlashContext> = {}): SlashContext {
  return {
    currentModel: "mock",
    switchModel: () => ({ ok: true, model: "mock" }),
    clearSession: () => ({ id: "session-1", title: "新会话" }),
    cost: () => ({ promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedTurns: 0 }),
    ...overrides,
  };
}

/** 把「可能是 Promise」的结果收成同步结果，顺带断言它确实没有异步（普通命令不该异步）。 */
function syncOutcome(outcome: SlashOutcome | Promise<SlashOutcome>): SlashOutcome {
  assert.ok(!(outcome instanceof Promise), "非 /compact 命令应同步返回");
  return outcome as SlashOutcome;
}

describe("/compact（V3-2-6）", () => {
  it("解析为 compact；带参数时提示用法", () => {
    const parsed = parseSlash("/compact");
    assert.equal(parsed?.kind, "compact");

    const outcome = syncOutcome(
      executeSlash({ kind: "compact", args: ["now"] }, makeContext(), []),
    );
    assert.equal(outcome.kind, "message");
    if (outcome.kind === "message") {
      assert.ok(outcome.text.includes("用法：/compact"), outcome.text);
    }
  });

  it("未接压缩器时给出明确提示，不抛错", () => {
    const outcome = syncOutcome(executeSlash({ kind: "compact", args: [] }, makeContext(), []));
    assert.equal(outcome.kind, "message");
    if (outcome.kind === "message") {
      assert.ok(outcome.text.includes("当前环境不支持 /compact"), outcome.text);
    }
  });

  it("没有历史时不触发压缩器", async () => {
    let called = false;
    const context = makeContext({
      compact: async () => {
        called = true;
        return undefined;
      },
    });
    const outcome = await executeSlash({ kind: "compact", args: [] }, context, []);
    assert.equal(called, false);
    assert.equal(outcome.kind, "message");
  });

  it("压缩器返回 undefined 时提示「没有可压缩的早期对话」", async () => {
    const context = makeContext({ compact: async () => undefined });
    const outcome = await executeSlash({ kind: "compact", args: [] }, context, [
      { role: "user", content: "hi" },
    ]);
    assert.equal(outcome.kind, "message");
    if (outcome.kind === "message") {
      assert.ok(outcome.text.includes("没有可压缩的早期对话"), outcome.text);
    }
  });

  it("把 AbortSignal 传给压缩器（V4-1-3：Esc 才能取消等待中的摘要）", async () => {
    let received: AbortSignal | undefined;
    const context = makeContext({
      compact: (_messages, signal) => {
        received = signal;
        return Promise.resolve(undefined);
      },
    });
    const controller = new AbortController();
    await executeSlash(
      { kind: "compact", args: [] },
      context,
      [{ role: "user", content: "hi" }],
      controller.signal,
    );
    assert.equal(received, controller.signal);
  });

  it("压缩被取消时 Promise 以 AbortError 拒绝，交给 UI 提示「已取消」", async () => {
    const context = makeContext({
      compact: (_messages, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () => {
              const error = new Error("已取消");
              error.name = "AbortError";
              reject(error);
            },
            { once: true },
          );
        }),
    });
    const controller = new AbortController();
    const pending = executeSlash(
      { kind: "compact", args: [] },
      context,
      [{ role: "user", content: "hi" }],
      controller.signal,
    );
    controller.abort();
    assert.ok(pending instanceof Promise, "/compact 应返回 Promise");
    await assert.rejects(
      pending,
      (error: unknown) => error instanceof Error && error.name === "AbortError",
    );
  });

  it("成功时返回 compact 结果：保留完整历史 + 说清释放了多少 token", async () => {
    const messages: readonly Message[] = [
      { role: "user", content: "旧问题" },
      { role: "assistant", content: "旧回答", toolCalls: [] },
      { role: "user", content: "新问题" },
    ];
    let received: readonly Message[] = [];
    const compactResult: CompactRunResult = {
      droppedTurns: 4,
      keptTurns: 2,
      summarizedTurns: 2,
      beforeTokens: 1000,
      afterTokens: 400,
      messages,
    };
    const context = makeContext({
      compact: async (input) => {
        received = input;
        return compactResult;
      },
    });

    const outcome = await executeSlash({ kind: "compact", args: [] }, context, messages);
    assert.deepEqual(received, messages);
    assert.equal(outcome.kind, "compact");
    if (outcome.kind === "compact") {
      assert.deepEqual(outcome.messages, compactResult.messages);
      assert.ok(outcome.text.includes("已手动压缩上下文"), outcome.text);
      assert.ok(outcome.text.includes("保留最近 2 轮原文"), outcome.text);
      assert.ok(outcome.text.includes("释放 ≈600 token"), outcome.text);
    }
  });

  it("formatCompactText 包含汇总/覆盖/保留/释放四项", () => {
    const text = formatCompactText({
      droppedTurns: 6,
      keptTurns: 2,
      summarizedTurns: 3,
      beforeTokens: 2000,
      afterTokens: 500,
      messages: [],
    });
    assert.ok(text.includes("汇总 3 轮"), text);
    assert.ok(text.includes("累计覆盖 6 轮"), text);
    assert.ok(text.includes("保留最近 2 轮"), text);
    assert.ok(text.includes("≈2000 → ≈500 token"), text);
    assert.ok(text.includes("释放 ≈1500 token"), text);
  });
});

describe("/init（V3-2-6）", () => {
  function makeWorkspace(): string {
    return mkdtempSync(path.join(tmpdir(), "mewagent-init-"));
  }

  it("生成四节模板，并把 package.json / README 里的信息写进去", () => {
    const workspace = makeWorkspace();
    writeFileSync(
      path.join(workspace, "package.json"),
      JSON.stringify(
        {
          name: "demo-app",
          description: "演示项目",
          engines: { node: ">=22" },
          dependencies: { ink: "8.0.0", react: "19.3.1" },
          devDependencies: { typescript: "7.0.2" },
          scripts: { test: "node --test", typecheck: "tsc --noEmit", build: "tsc" },
        },
        null,
        2,
      ),
      "utf8",
    );
    writeFileSync(path.join(workspace, "README.md"), "# Demo CLI\n\n正文\n", "utf8");
    mkdirSync(path.join(workspace, "src"), { recursive: true });

    const result = initMemoryFile(workspace, { MEWCODE_HOME: workspace });
    assert.equal(result.kind, "created");
    if (result.kind !== "created") return;

    const content = readFileSync(result.path, "utf8");
    assert.ok(content.includes("# 项目约定（memory.md）"), content);
    for (const section of ["项目简介", "技术栈", "约定", "禁区"]) {
      assert.ok(content.includes(`## ${section}`), `缺少 ${section}`);
    }
    assert.ok(content.includes("demo-app：演示项目"), content);
    assert.ok(content.includes("npm run test"), content);
    assert.ok(content.includes("Ink + React"), content);
    assert.ok(Array.from(content).length <= 4096, "模板不应超过 4KB");
  });

  it("已存在时不覆盖，返回 exists 与路径", () => {
    const workspace = makeWorkspace();
    const first = initMemoryFile(workspace, { MEWCODE_HOME: workspace });
    assert.equal(first.kind, "created");
    if (first.kind !== "created") return;

    writeFileSync(first.path, "手写内容", "utf8");
    const second = initMemoryFile(workspace, { MEWCODE_HOME: workspace });
    assert.equal(second.kind, "exists");
    assert.equal(readFileSync(first.path, "utf8"), "手写内容");
  });

  it("没有 package.json / README 时仍生成模板（通用建议兜底）", () => {
    const workspace = makeWorkspace();
    const result = initMemoryFile(workspace, { MEWCODE_HOME: workspace });
    assert.equal(result.kind, "created");
    if (result.kind !== "created") return;
    const content = readFileSync(result.path, "utf8");
    assert.ok(content.includes("说明主要语言、运行时版本与关键依赖"), content);
    assert.ok(result.suggestions >= 3, "至少三条建议");
  });

  it("执行层把 created / exists / error 转成可读文案", () => {
    const created = syncOutcome(
      executeSlash(
        { kind: "init", args: [] },
        makeContext({
          initMemory: () => ({ kind: "created", path: "/ws/.mewcode/memory.md", suggestions: 4 }),
        }),
        [],
      ),
    );
    assert.equal(created.kind, "message");
    if (created.kind === "message") {
      assert.ok(created.text.includes("已生成项目记忆"), created.text);
      assert.ok(created.text.includes("4 条建议"), created.text);
    }

    const exists = syncOutcome(
      executeSlash(
        { kind: "init", args: [] },
        makeContext({ initMemory: () => ({ kind: "exists", path: "/ws/.mewcode/memory.md" }) }),
        [],
      ),
    );
    if (exists.kind === "message") {
      assert.ok(exists.text.includes("未覆盖"), exists.text);
    }

    const error = syncOutcome(
      executeSlash(
        { kind: "init", args: [] },
        makeContext({
          initMemory: () => ({ kind: "error", path: "/ws/.mewcode/memory.md", reason: "EACCES" }),
        }),
        [],
      ),
    );
    if (error.kind === "message") {
      assert.ok(error.text.includes("EACCES"), error.text);
      assert.ok(error.text.includes("下一步："), error.text);
    }
  });
});

describe("/memory（V3-2-6）", () => {
  it("显示来源、字符数、截断与合计", () => {
    const text = formatMemoryReport({
      enabled: true,
      text: "abc",
      sources: [
        { scope: "project", path: "/ws/.mewcode/memory.md", chars: 3, truncated: false },
        { scope: "user", path: "/home/me/.mewcode/memory.md", chars: 10, truncated: true },
      ],
      chars: 13,
      truncated: true,
      paths: { project: "/ws/.mewcode/memory.md", user: "/home/me/.mewcode/memory.md" },
    });
    assert.ok(text.includes("记忆注入：已开启"), text);
    assert.ok(text.includes("项目级：/ws/.mewcode/memory.md（3 字符）"), text);
    assert.ok(text.includes("用户级：/home/me/.mewcode/memory.md（10 字符，已截断）"), text);
    assert.ok(text.includes("合计：13 字符，已截断"), text);
  });

  it("文件缺失时也显示路径（便于用户直接创建）", () => {
    const text = formatMemoryReport({
      enabled: true,
      text: "",
      sources: [],
      chars: 0,
      truncated: false,
      paths: { project: "/ws/.mewcode/memory.md", user: "/home/me/.mewcode/memory.md" },
    });
    assert.ok(text.includes("/ws/.mewcode/memory.md（未找到）"), text);
    assert.ok(text.includes("/home/me/.mewcode/memory.md（未找到）"), text);
  });

  it("关闭时说明原因与恢复方式", () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "mewagent-mem-off-"));
    const snapshot = loadMemory(workspace, { MEWCODE_HOME: workspace, MEWCODE_MEMORY: "0" });
    const text = formatMemoryReport(snapshot);
    assert.ok(text.includes("已关闭（MEWCODE_MEMORY=0）"), text);
    assert.ok(text.includes("删除该环境变量即可恢复"), text);
  });

  it("执行层未接线时给出提示", () => {
    const outcome = syncOutcome(executeSlash({ kind: "memory", args: [] }, makeContext(), []));
    assert.equal(outcome.kind, "message");
    if (outcome.kind === "message") {
      assert.ok(outcome.text.includes("当前环境不支持 /memory"), outcome.text);
    }
  });
});

describe("命令表与 help（V3-2-6）", () => {
  it("命令按 help 顺序出现，候选与 help 一致", () => {
    assert.deepEqual(
      [...SLASH_COMMAND_NAMES],
      ["help", "clear", "model", "plan", "cost", "compact", "init", "memory", "skill", "mcp"],
    );
    for (const name of ["compact", "init", "memory", "skill", "mcp"]) {
    // V4-5-1：/plan 独立覆盖在 plan-mode.test.ts，这里保持原有覆盖范围。
      assert.ok(SLASH_HELP_TEXT.includes(`/${name}`), `help 缺少 /${name}`);
      assert.ok(
        SLASH_SUGGESTIONS.some((suggestion) => suggestion.name === name),
        `候选缺少 /${name}`,
      );
    }
  });
});

describe("压缩器：手动压缩后补回摘要（V3-2-6）", () => {
  const fakeLlm: LlmClient = {
    chat: async () => ({ content: "新的摘要", toolCalls: [], finishReason: "stop" }),
  };

  const messages: readonly Message[] = [
    { role: "user", content: "第一轮问题" },
    { role: "assistant", content: "第一轮回答", toolCalls: [] },
    { role: "user", content: "第二轮问题" },
    { role: "assistant", content: "第二轮回答", toolCalls: [] },
  ];

  it("未超预算 + 开关打开时，把 previousSummary 补回请求副本", async () => {
    const compress = createCompressor(fakeLlm, {
      previousSummary: "更早的摘要内容",
      injectSummaryWhenUnderBudget: true,
    });
    const result = await compress([...messages], 1_000_000, undefined);

    assert.equal(result.strategy, "summary");
    assert.ok(result.summary?.includes("更早的摘要内容"), String(result.summary));
    const first = result.messages[0];
    assert.equal(first?.role, "system");
    assert.ok(first?.role === "system" && first.content.includes("【历史摘要】"), String(first));
    assert.ok(first?.role === "system" && first.content.includes("已汇总更早的对话"), String(first));
    assert.equal(result.messages.length, messages.length + 1);
  });

  it("开关关闭或没有摘要时保持原样（不注入）", async () => {
    const off = createCompressor(fakeLlm, { previousSummary: "旧摘要" });
    const offResult = await off([...messages], 1_000_000, undefined);
    assert.equal(offResult.messages.length, messages.length);
    assert.ok(offResult.messages.every((message) => message.role !== "system"));

    const empty = createCompressor(fakeLlm, { injectSummaryWhenUnderBudget: true });
    const emptyResult = await empty([...messages], 1_000_000, undefined);
    assert.equal(emptyResult.messages.length, messages.length);
  });
});

for (const mode of ["成功", "取消", "卸载"] as const) {
  it("/compact " + mode + "时只保存有效结果，排队消息最多发送一次", async (t) => {
    const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {} });
    const stdout = new PassThrough();
    stdout.resume();
    const original: Message[] = [{ role: "user", content: "原文" }];
    const turns: Message[][] = [];
    const saves: Message[][] = [];
    let signal: AbortSignal | undefined;
    let finish!: (result: SlashOutcome) => void;
    const pending = new Promise<SlashOutcome>((resolve) => { finish = resolve; });
    const view = render(createElement(App, {
      version: "test", model: "mock", mock: true, workspace: tmpdir(), toolNames: [],
      initialMessages: original,
      slash: (_line, _history, controller) => {
        signal = controller;
        return pending;
      },
      runTurn: async (messages) => {
        turns.push([...messages]);
        return {
          messages: [...messages], stopReason: "stop", finishReason: "stop",
          steps: 1, toolCallCount: 0, durationMs: 0,
        };
      },
      persistMessages: (messages) => {
        saves.push([...messages]);
        return undefined;
      },
    }), {
      stdin, stdout, stderr: stdout, patchConsole: false, exitOnCtrlC: false,
      interactive: true, kittyKeyboard: { mode: "disabled" },
    });
    t.after(() => view.cleanup());
    const press = async (key: string) => {
      stdin.write(key);
      await tick();
      await view.waitUntilRenderFlush();
    };
    await view.waitUntilRenderFlush();
    await press("/compact");
    await press("\r");
    assert.ok(signal);
    await press("queued");
    await press("\r");
    assert.equal(turns.length, 0);
    if (mode === "取消") await press("\x03");
    if (mode === "卸载") {
      view.unmount();
      await view.waitUntilExit();
    }
    // 模拟不响应取消、仍成功返回的服务。
    finish({ kind: "compact", text: "压缩完成", messages: original });
    await tick();
    assert.equal(signal.aborted, mode !== "成功");
    if (mode === "卸载") {
      assert.deepEqual(saves, []);
      assert.deepEqual(turns, []);
      return;
    }
    await view.waitUntilRenderFlush();
    const next = [...original, { role: "user", content: "queued" }];
    assert.deepEqual(turns, [next]);
    assert.deepEqual(saves, mode === "成功" ? [original, next] : [next]);
  });
}
