import { captureTui, reply, toolReply, turnOptions } from "./tui-fixture.js";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { describe, it } from "node:test";

import { main } from "../src/index.js";
import type { LlmClient, Message } from "../src/types.js";
import {
  BUSY_SLASH_MESSAGE,
  createSlashContext,
  createSlashModelController,
  executeSlash,
  applySlashSuggestion,
  getSlashSuggestions,
  isExactSlashSuggestion,
  parseSlash,
  routeSubmit,
  SLASH_COMMAND_NAMES,
  SLASH_HELP_TEXT,
  SLASH_SUGGESTIONS,
} from "../src/ui/commands.js";
import type { SlashContext, SlashModelController } from "../src/ui/commands.js";
import type { StartTuiOptions } from "../src/ui/start-tui.js";
import { resolveSessionFilePath } from "../src/session/store.js";

function makeTempDir(): string {
  return mkdtempSync(path.join(tmpdir(), "mewagent-slash-"));
}

function removeTempDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

/** 最小可用的 LlmClient 假实现：只在 controller 测试里用来观察"是否重建"。 */
function fakeClient(label: string): LlmClient {
  return {
    chat: async () => ({ content: label, toolCalls: [], finishReason: "stop" }),
  };
}

interface StubContext {
  readonly context: SlashContext;
  readonly calls: { switchModel: string[]; clearSession: number };
}

function makeContextStub(): StubContext {
  const calls: { switchModel: string[]; clearSession: number } = {
    switchModel: [],
    clearSession: 0,
  };
  const context: SlashContext = {
    currentModel: "mock",
    switchModel: (model) => {
      calls.switchModel.push(model);
      return { ok: true, model };
    },
    clearSession: () => {
      calls.clearSession += 1;
      return { id: "20261130-120000-abcd", title: "新会话" };
    },
    // V3-2-2：/cost 只读快照；这里给全零，便于断言不影响其它命令。
    cost: () => ({
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      estimatedTurns: 0,
    }),
  };
  return { context, calls };
}

describe("parseSlash：非命令输入", () => {
  it("不以 ASCII / 开头的行都按普通消息（返回 undefined）", () => {
    const inputs = [
      "",
      "   ",
      "你好",
      "hello /help",
      " /help", // 前导空格：整行不以 / 开头
      "\t/help",
      "😀/help",
      "／help", // 全角斜杠不是命令
    ];
    for (const input of inputs) {
      assert.equal(parseSlash(input), undefined, `input=${JSON.stringify(input)}`);
    }
  });

  it("普通消息里出现 /clear 也不算命令", () => {
    assert.equal(parseSlash("请先 /clear 再继续"), undefined);
    assert.equal(parseSlash("为什么 /model 没生效？"), undefined);
  });
});

describe("parseSlash：/help", () => {
  it("无参数", () => {
    assert.deepEqual(parseSlash("/help"), { kind: "help", args: [] });
  });

  it("大小写不敏感", () => {
    assert.deepEqual(parseSlash("/HELP"), { kind: "help", args: [] });
    assert.deepEqual(parseSlash("/Help"), { kind: "help", args: [] });
  });

  it("多余空格被折叠、尾部空白被忽略", () => {
    assert.deepEqual(parseSlash("/help   "), { kind: "help", args: [] });
    assert.deepEqual(parseSlash("/  help"), { kind: "help", args: [] });
  });

  it("多余参数原样保留（执行层决定是否忽略）", () => {
    assert.deepEqual(parseSlash("/help extra"), { kind: "help", args: ["extra"] });
    assert.deepEqual(parseSlash("/help   a\t b"), { kind: "help", args: ["a", "b"] });
  });
});

describe("parseSlash：/clear", () => {
  it("无参数与带参数都有确定结果", () => {
    assert.deepEqual(parseSlash("/clear"), { kind: "clear", args: [] });
    assert.deepEqual(parseSlash("/clear now"), { kind: "clear", args: ["now"] });
  });
});

describe("parseSlash：/model", () => {
  it("无参数（查看当前模型）", () => {
    assert.deepEqual(parseSlash("/model"), { kind: "model", args: [] });
  });

  it("带模型名", () => {
    assert.deepEqual(parseSlash("/model deepseek-chat"), {
      kind: "model",
      args: ["deepseek-chat"],
    });
  });

  it("多参数原样保留，由执行层报用法", () => {
    assert.deepEqual(parseSlash("/model a b"), { kind: "model", args: ["a", "b"] });
  });

  it("中文参数原样保留", () => {
    assert.deepEqual(parseSlash("/model 模型-甲"), { kind: "model", args: ["模型-甲"] });
  });
});

describe("parseSlash：未知命令", () => {
  it("空 / 返回未知命令（name 为空）", () => {
    assert.deepEqual(parseSlash("/"), {
      kind: "unknown",
      raw: "/",
      name: "",
      args: [],
    });
  });

  it("未知英文命令保留原名", () => {
    assert.deepEqual(parseSlash("/unknown"), {
      kind: "unknown",
      raw: "/unknown",
      name: "unknown",
      args: [],
    });
    assert.deepEqual(parseSlash("/unknown  x"), {
      kind: "unknown",
      raw: "/unknown  x",
      name: "unknown",
      args: ["x"],
    });
  });

  it("双斜杠按未知命令处理", () => {
    assert.deepEqual(parseSlash("//help"), {
      kind: "unknown",
      raw: "//help",
      name: "/help",
      args: [],
    });
  });

  it("中文命令名按未知命令处理", () => {
    assert.deepEqual(parseSlash("/帮助"), {
      kind: "unknown",
      raw: "/帮助",
      name: "帮助",
      args: [],
    });
  });
});

describe("parseSlash：边界与确定性", () => {
  it("同一输入重复解析结果一致", () => {
    const input = "/model   deepseek-chat  ";
    assert.deepEqual(parseSlash(input), parseSlash(input));
  });

  it("命令参数中的中文与 emoji 不影响解析", () => {
    assert.deepEqual(parseSlash("/model 🐱"), { kind: "model", args: ["🐱"] });
    assert.deepEqual(parseSlash("/help 你好"), { kind: "help", args: ["你好"] });
  });

  it("超过两段空白仍只折叠为一个分隔", () => {
    assert.deepEqual(parseSlash("/model \t  a"), { kind: "model", args: ["a"] });
  });
});

describe("帮助文本", () => {
  it("包含四条命令", () => {
    for (const name of SLASH_COMMAND_NAMES) {
      assert.ok(SLASH_HELP_TEXT.includes(`/${name}`), `缺少 /${name}`);
    }
  });

  it("包含快捷键说明 Esc / Ctrl+C / Shift+Enter", () => {
    assert.ok(SLASH_HELP_TEXT.includes("Esc"));
    assert.ok(SLASH_HELP_TEXT.includes("Ctrl+C"));
    assert.ok(SLASH_HELP_TEXT.includes("Shift+Enter"));
  });

  it("命令名为九条且顺序稳定（V4-2-2 扩到 /skill）", () => {
    assert.deepEqual(
      [...SLASH_COMMAND_NAMES],
      ["help", "clear", "model", "plan", "cost", "compact", "init", "memory", "skill", "mcp"],
    );
  });
});

describe("routeSubmit：提交前路由（V2-3-3）", () => {
  it("空输入忽略", () => {
    assert.deepEqual(routeSubmit("", { busy: false }), { kind: "ignore" });
    assert.deepEqual(routeSubmit("   ", { busy: false }), { kind: "ignore" });
  });

  it("普通文本走模型", () => {
    assert.deepEqual(routeSubmit(" 你好 ", { busy: false }), { kind: "run", prompt: "你好" });
    assert.deepEqual(routeSubmit("请先 /clear 再继续", { busy: false }), {
      kind: "run",
      prompt: "请先 /clear 再继续",
    });
  });

  it("空闲时命令与未知命令都路由到执行器（不发给模型）", () => {
    for (const line of ["/help", "/clear", "/model", "/model deepseek-chat", "/unknown", "/"]) {
      assert.deepEqual(routeSubmit(`  ${line}  `, { busy: false }), { kind: "slash", line });
    }
  });

  it("生成中 slash 一律拒绝并说明 Esc 中断", () => {
    for (const line of ["/help", "/clear", "/model", "/unknown"]) {
      const route = routeSubmit(line, { busy: true });
      assert.equal(route.kind, "reject");
      if (route.kind === "reject") {
        assert.equal(route.message, BUSY_SLASH_MESSAGE);
        assert.ok(route.message.includes("Esc"));
      }
    }
  });

  it("生成中普通文本仍可排队（不拒绝）", () => {
    assert.deepEqual(routeSubmit("下一题", { busy: true }), { kind: "run", prompt: "下一题" });
  });
});

function parsedCommand(line: string) {
  const parsed = parseSlash(line);
  assert.ok(parsed !== undefined, `应解析为命令：${line}`);
  return parsed;
}

describe("executeSlash：执行层", () => {
  it("/help 返回帮助文本与当前模型", () => {
    const { context } = makeContextStub();
    const outcome = executeSlash(parsedCommand("/help"), context);
    assert.equal(outcome.kind, "message");
    if (outcome.kind !== "message") return;
    assert.ok(outcome.text.includes(SLASH_HELP_TEXT));
    assert.ok(outcome.text.includes("当前模型：mock"));
  });

  it("/clear 调用 clearSession 并返回新会话，不产生模型切换", () => {
    const { context, calls } = makeContextStub();
    const outcome = executeSlash(parsedCommand("/clear"), context);
    assert.equal(outcome.kind, "clear");
    assert.equal(calls.clearSession, 1);
    assert.deepEqual(calls.switchModel, []);
    if (outcome.kind !== "clear") return;
    assert.equal(outcome.session.id, "20261130-120000-abcd");
    assert.ok(outcome.text.includes("已清空上下文并开启新会话"));
    assert.ok(outcome.text.includes("20261130-120000-abcd"));
  });

  it("/model 无参显示当前模型与用法", () => {
    const { context, calls } = makeContextStub();
    const outcome = executeSlash(parsedCommand("/model"), context);
    assert.equal(outcome.kind, "message");
    if (outcome.kind !== "message") return;
    assert.ok(outcome.text.includes("当前模型：mock"));
    assert.ok(outcome.text.includes("用法：/model [name]"));
    assert.deepEqual(calls.switchModel, []);
  });

  it("/model 与当前模型相同不触发切换", () => {
    const { context, calls } = makeContextStub();
    const outcome = executeSlash(parsedCommand("/model mock"), context);
    assert.equal(outcome.kind, "message");
    if (outcome.kind !== "message") return;
    assert.ok(outcome.text.includes("当前已在使用模型：mock"));
    assert.deepEqual(calls.switchModel, []);
  });

  it("/model <name> 触发切换并显示前后模型", () => {
    const { context, calls } = makeContextStub();
    const outcome = executeSlash(parsedCommand("/model deepseek-chat"), context);
    assert.equal(outcome.kind, "message");
    if (outcome.kind !== "message") return;
    assert.deepEqual(calls.switchModel, ["deepseek-chat"]);
    assert.ok(outcome.text.includes("已切换模型：mock → deepseek-chat"));
    assert.ok(outcome.text.includes("只影响本次运行"));
  });

  it("/model 多参数不切换并提示用法", () => {
    const { context, calls } = makeContextStub();
    const outcome = executeSlash(parsedCommand("/model a b"), context);
    assert.equal(outcome.kind, "message");
    if (outcome.kind !== "message") return;
    assert.ok(outcome.text.includes("用法：/model [name]"));
    assert.deepEqual(calls.switchModel, []);
  });

  it("/model 切换失败显示原因与下一步", () => {
    const { context } = makeContextStub();
    const failing: SlashContext = {
      get currentModel() {
        return "mock";
      },
      switchModel: () => ({ ok: false, reason: "接口不支持该模型" }),
      clearSession: () => ({ id: "unused", title: "unused" }),
      cost: () => ({ promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedTurns: 0 }),
    };
    const outcome = executeSlash(parsedCommand("/model other"), failing);
    assert.equal(outcome.kind, "message");
    if (outcome.kind !== "message") return;
    assert.ok(outcome.text.includes("模型切换失败"));
    assert.ok(outcome.text.includes("接口不支持该模型"));
    assert.ok(outcome.text.includes("下一步"));
    assert.equal(context.currentModel, "mock");
  });

  it("未知命令与空命令给出提示", () => {
    const { context } = makeContextStub();
    const unknown = executeSlash(parsedCommand("/unknown"), context);
    assert.equal(unknown.kind, "message");
    if (unknown.kind === "message") {
      assert.ok(unknown.text.includes("未知命令：/unknown"));
      assert.ok(unknown.text.includes("/help"));
    }

    const empty = executeSlash(parsedCommand("/"), context);
    assert.equal(empty.kind, "message");
    if (empty.kind === "message") {
      assert.ok(empty.text.includes("未输入命令名"));
    }
  });
});

describe("createSlashModelController：模型切换", () => {
  it("初始化时只创建一次客户端并记录模型", () => {
    const created: string[] = [];
    const controller = createSlashModelController({
      initialModel: "mock",
      createClient: (model) => {
        created.push(model);
        return fakeClient(model);
      },
    });
    assert.deepEqual(created, ["mock"]);
    assert.equal(controller.currentModel, "mock");
  });

  it("切换成功后重建客户端、更新当前模型并回调", () => {
    const created: string[] = [];
    const clients: LlmClient[] = [];
    const changed: string[] = [];
    const controller: SlashModelController = createSlashModelController({
      initialModel: "mock",
      createClient: (model) => {
        created.push(model);
        const next = fakeClient(model);
        clients.push(next);
        return next;
      },
      onModelChanged: (model) => {
        changed.push(model);
      },
    });

    const result = controller.switchModel("deepseek-chat");
    assert.deepEqual(result, { ok: true, model: "deepseek-chat" });
    assert.deepEqual(created, ["mock", "deepseek-chat"]);
    assert.equal(controller.currentModel, "deepseek-chat");
    assert.equal(controller.client, clients[1]);
    assert.deepEqual(changed, ["deepseek-chat"]);
  });

  it("空名与超长名被拒绝且不创建客户端", () => {
    const created: string[] = [];
    const controller = createSlashModelController({
      initialModel: "mock",
      maxModelNameLength: 5,
      createClient: (model) => {
        created.push(model);
        return fakeClient(model);
      },
    });

    const empty = controller.switchModel("   ");
    assert.equal(empty.ok, false);
    if (!empty.ok) assert.ok(empty.reason.includes("不能为空"));

    const tooLong = controller.switchModel("abcdef");
    assert.equal(tooLong.ok, false);
    if (!tooLong.ok) assert.ok(tooLong.reason.includes("过长"));

    assert.deepEqual(created, ["mock"]);
    assert.equal(controller.currentModel, "mock");
  });

  it("工厂抛错时返回失败且状态不变", () => {
    let calls = 0;
    const controller = createSlashModelController({
      initialModel: "mock",
      createClient: (model) => {
        calls += 1;
        if (model === "broken") throw new Error("客户端初始化失败");
        return fakeClient(model);
      },
    });

    const result = controller.switchModel("broken");
    assert.equal(result.ok, false);
    if (!result.ok) assert.ok(result.reason.includes("客户端初始化失败"));
    assert.equal(calls, 2);
    assert.equal(controller.currentModel, "mock");
  });

  it("createSlashContext 转发当前模型、切换与清空", () => {
    const controller: SlashModelController = createSlashModelController({
      initialModel: "mock",
      createClient: (model) => fakeClient(model),
    });
    const context = createSlashContext(
      controller,
      () => ({ id: "new-id", title: "新会话" }),
      () => ({ promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedTurns: 0 }),
    );

    assert.equal(context.currentModel, "mock");
    assert.deepEqual(context.switchModel("deepseek-chat"), { ok: true, model: "deepseek-chat" });
    assert.equal(context.currentModel, "deepseek-chat");
    assert.deepEqual(context.clearSession(), { id: "new-id", title: "新会话" });
    assert.equal(context.cost().totalTokens, 0);
  });
});

interface RunMockTuiResult {
  readonly workspace: string;
  readonly options: StartTuiOptions;
}

/** 用假 startTui 跑一遍 `main --mock`，返回 App 实际收到的选项。 */
async function runMockTui(workspace: string): Promise<RunMockTuiResult> {
  const captured: StartTuiOptions[] = [];
  const errors: string[] = [];
  const code = await main(["--mock", "--workspace", workspace], {
    env: { ...process.env, MEWCODE_HOME: path.join(workspace, ".home") },
    cwd: workspace,
    stdinIsTTY: true,
    stdoutIsTTY: true,
    loadDotEnv: () => {},
    write: () => {},
    writeError: (text) => {
      errors.push(text);
    },
    startTui: async (options) => {
      captured.push(options);
    },
    startSessionPicker: async () => ({ kind: "cancelled" }),
  });

  assert.equal(code, 0, `main 退出码=${code}，stderr=${errors.join("")}`);
  const options = captured[0];
  assert.ok(options !== undefined, "startTui 未被调用");
  return { workspace, options };
}

describe("main 集成：slash 路由", () => {
  it("/model 切换后，会话文件记录新模型；非命令返回 undefined", async () => {
    const workspace = makeTempDir();
    try {
      const { options } = await runMockTui(workspace);
      const slash = options.slash;
      assert.equal(typeof slash, "function");
      if (slash === undefined) return;

      // V3-2-6：slash 现在接收 (line, messages)，/compact 才返回 Promise；其余命令保持同步。
      const runSlash = (line: string, messages: readonly Message[] = []) => {
        const outcome = slash(line, messages);
        assert.ok(outcome !== undefined && !(outcome instanceof Promise), `命令 ${line} 应同步返回`);
        return outcome as Exclude<typeof outcome, Promise<unknown> | undefined>;
      };

      assert.equal(slash("你好，这不是命令", []), undefined);

      const help = runSlash("/help");
      assert.ok(help !== undefined);
      assert.equal(help.kind, "message");
      if (help.kind === "message") {
        assert.ok(help.text.includes(SLASH_HELP_TEXT));
      }

      const switched = runSlash("/model deepseek-chat");
      assert.ok(switched !== undefined);
      assert.equal(switched.kind, "message");
      if (switched.kind === "message") {
        assert.ok(
          switched.text.includes("已切换模型：mock → deepseek-chat"),
          switched.text,
        );
      }

      const messages: Message[] = [{ role: "user", content: "hi" }];
      const info = options.persistMessages?.(messages);
      assert.ok(info !== undefined, "persistMessages 未返回会话信息");

      const file = resolveSessionFilePath(workspace, info.id);
      const saved = JSON.parse(readFileSync(file, "utf8")) as { model: string };
      assert.equal(saved.model, "deepseek-chat");
    } finally {
      removeTempDir(workspace);
    }
  });
});

describe("slash 候选补全（V2-3-3b，纯逻辑）", () => {
  it("getSlashSuggestions：仅行首 / 且尚未开始输参数时给候选", () => {
    assert.deepEqual(getSlashSuggestions(""), []);
    assert.deepEqual(getSlashSuggestions("你好"), []);
    assert.deepEqual(getSlashSuggestions(" /h"), []);
    assert.deepEqual(getSlashSuggestions("/model deepseek"), []);
    assert.deepEqual(getSlashSuggestions("/unknown"), []);
    assert.deepEqual(getSlashSuggestions("/help\nx"), []);
    assert.deepEqual(
      getSlashSuggestions("/").map((suggestion) => suggestion.name),
      ["help", "clear", "model", "plan", "cost", "compact", "init", "memory", "skill", "mcp"],
    );
    assert.deepEqual(
      getSlashSuggestions("/h").map((suggestion) => suggestion.name),
      ["help"],
    );
    assert.deepEqual(
      getSlashSuggestions("/HE").map((suggestion) => suggestion.name),
      ["help"],
    );
    assert.deepEqual(
      getSlashSuggestions("/c").map((suggestion) => suggestion.name),
      ["clear", "cost", "compact"],
    );
    assert.deepEqual(
      getSlashSuggestions("/m").map((suggestion) => suggestion.name),
      ["model", "memory", "mcp"],
    );
    assert.deepEqual(
      getSlashSuggestions("/p").map((suggestion) => suggestion.name),
      ["plan"],
    );
  });

  it("applySlashSuggestion：help/clear 不带空格，model 补一个空格", () => {
    const help = SLASH_SUGGESTIONS.find((suggestion) => suggestion.name === "help");
    const clear = SLASH_SUGGESTIONS.find((suggestion) => suggestion.name === "clear");
    const model = SLASH_SUGGESTIONS.find((suggestion) => suggestion.name === "model");
    assert.ok(help !== undefined && clear !== undefined && model !== undefined);

    assert.deepEqual(applySlashSuggestion(help), { value: "/help", cursorOffset: 5 });
    assert.deepEqual(applySlashSuggestion(clear), { value: "/clear", cursorOffset: 6 });
    assert.deepEqual(applySlashSuggestion(model), { value: "/model ", cursorOffset: 7 });
  });

  it("isExactSlashSuggestion：已把命令名输全才返回 true（Enter 直接执行）", () => {
    const help = SLASH_SUGGESTIONS.find((suggestion) => suggestion.name === "help");
    assert.ok(help !== undefined);

    assert.equal(isExactSlashSuggestion("/help", help), true);
    assert.equal(isExactSlashSuggestion("/HELP", help), true);
    assert.equal(isExactSlashSuggestion("/help ", help), true);
    assert.equal(isExactSlashSuggestion("/h", help), false);
    assert.equal(isExactSlashSuggestion("/help me", help), false);
    assert.equal(isExactSlashSuggestion(" /help", help), false);
  });
});

describe("自定义命令（V4-1-2）", () => {
  const custom = [{ name: "review", description: "审查改动" }] as const;

  function customContextStub(expanded: string | undefined): SlashContext {
    const { context } = makeContextStub();
    return {
      ...context,
      customCommands: custom,
      expandCommand: (name, args) =>
        name === "review" && expanded !== undefined
          ? `${expanded}${args.length === 0 ? "" : ` ${args.join(" ")}`}`
          : undefined,
    };
  }

  it("未知命令命中自定义命令时返回 prompt（不写历史区、按普通消息入队）", () => {
    const outcome = executeSlash(parsedCommand("/review src/index.ts"), customContextStub("请审查"));
    assert.deepEqual(outcome, {
      kind: "prompt",
      text: "请审查 src/index.ts",
      name: "review",
    });
  });

  it("没有命中自定义命令时仍是未知命令提示，并说明自定义命令放哪", () => {
    const outcome = executeSlash(parsedCommand("/missing"), customContextStub("不会命中"));
    assert.equal(outcome.kind, "message");
    if (outcome.kind !== "message") {
      return;
    }
    assert.ok(outcome.text.includes("未知命令：/missing"));
    assert.ok(outcome.text.includes(".mewcode/commands/"));
  });

  it("/help 追加自定义命令清单；没有自定义命令时输出与 v0.3 一致", () => {
    const withCustom = executeSlash(parsedCommand("/help"), customContextStub("x"));
    assert.equal(withCustom.kind, "message");
    if (withCustom.kind === "message") {
      assert.ok(withCustom.text.includes("自定义命令（~/.mewcode/commands/）："));
      assert.ok(withCustom.text.includes("/review  审查改动"));
    }

    const withoutCustom = executeSlash(parsedCommand("/help"), makeContextStub().context);
    assert.equal(withoutCustom.kind, "message");
    if (withoutCustom.kind === "message") {
      assert.ok(!withoutCustom.text.includes("自定义命令"));
    }
  });

  it("补全候选把自定义命令排在内置之后，并按前缀过滤", () => {
    assert.deepEqual(
      getSlashSuggestions("/r", custom).map((suggestion) => suggestion.name),
      ["review"],
    );
    assert.deepEqual(
      getSlashSuggestions("/re", custom).map((suggestion) => suggestion.usage),
      ["/review"],
    );
    assert.deepEqual(getSlashSuggestions("/rev "), []);
  });
});

it("切换模型、非法切换和切回时主请求、子请求、续答始终一致", async (t) => {
  const models: string[] = [];
  const tui = await captureTui(t, async (_url, { body }) => {
    const request: unknown = JSON.parse(body);
    assert.ok(request && typeof request === "object" && "model" in request && typeof request.model === "string");
    models.push(request.model);
    return models.length % 3 === 1 ? toolReply("subagent", { task: "检查" }) : reply();
  });
  for (const name of ["B", "x".repeat(101), "A"]) {
    const outcome = await tui.slash?.("/model " + name, []);
    assert.ok(outcome?.kind === "message");
    if (name.length > 100) assert.match(outcome.text, /过长/);
    await tui.runTurn([{ role: "user", content: "检查" }], turnOptions());
  }
  assert.deepEqual(models, ["B", "B", "B", "B", "B", "B", "A", "A", "A"]);
});
