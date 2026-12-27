// V2-2-4：会话生命周期贯通（header / `--clear` 换会话 / 每轮写正确文件 / 损坏降级）。
//
// 注入 startTui 捕获入口，Ink 交互用内存流，不访问真实终端或网络。

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { captureTui, reply, toolReply, turnOptions } from "./tui-fixture.js";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";
import { PassThrough } from "node:stream";
import { setImmediate as tick } from "node:timers/promises";
import { createElement } from "react";
import { render } from "ink";
import { App } from "../src/ui/App.js";

/** 指向不存在的路径，避免测试读到开发者本机的 `~/.mewcode/config.json`。 */
const TEST_HOME_DIR = path.join(tmpdir(), `mewagent-test-home-lifecycle-${process.pid}`);

import { main } from "../src/index.js";
import { loadSessionById, listSessions, saveSession } from "../src/session/store.js";
import type { Message } from "../src/types.js";
import type { SetupOutcome, SetupWizardRequest } from "../src/ui/start-setup.js";
import type { StartTuiOptions } from "../src/ui/start-tui.js";
import type {
  SessionPickResult,
  StartSessionPickerOptions,
} from "../src/ui/start-session-picker.js";

function makeTempDir(): string {
  return mkdtempSync(path.join(tmpdir(), "mewagent-lifecycle-"));
}

function removeTempDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

interface RunOptions {
  cwd?: string;
  startTui?: (options: StartTuiOptions) => Promise<void>;
  startSessionPicker?: (options: StartSessionPickerOptions) => Promise<SessionPickResult>;
}

interface RunResult {
  code: number;
  out: string;
  err: string;
}

/** 用注入的 IO 跑一次 `main()`；测试里不碰真实 stdout/stderr/.env。 */
async function runCli(argv: string[], options: RunOptions = {}): Promise<RunResult> {
  let out = "";
  let err = "";
  const code = await main(argv, {
    env: { MEWCODE_HOME: TEST_HOME_DIR },
    cwd: options.cwd,
    stdinIsTTY: true,
    stdoutIsTTY: true,
    readStdin: () => "",
    loadDotEnv: () => {
      // 测试要完全确定：不读真实 .env。
    },
    write: (text: string) => {
      out += text;
    },
    writeError: (text: string) => {
      err += text;
    },
    startTui: options.startTui ?? (async () => {}),
    startSessionPicker:
      options.startSessionPicker ??
      (async (): Promise<SessionPickResult> => ({ kind: "cancelled" })),
    runSetupWizard: async (_request: SetupWizardRequest): Promise<SetupOutcome> => ({ kind: "cancelled" }),
  });
  // 用 getter 返回：TUI 分支可能在 main 返回后（测试手动调 persistMessages）才写 stderr。
  return {
    get code() {
      return code;
    },
    get out() {
      return out;
    },
    get err() {
      return err;
    },
  };
}

const OLDER: readonly Message[] = [
  { role: "user", content: "旧问题" },
  { role: "assistant", content: "旧回答", toolCalls: [] },
];

const NEWER: readonly Message[] = [
  { role: "user", content: "最新问题" },
  { role: "assistant", content: "最新回答", toolCalls: [] },
];

function tuiOf(captured: readonly StartTuiOptions[]): StartTuiOptions {
  const tui = captured[0];
  assert.ok(tui !== undefined, "应启动 TUI");
  return tui;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

test("启动时 header 拿到已加载会话的 id/标题", async () => {
  const cwd = makeTempDir();
  try {
    const saved = saveSession(cwd, "deepseek-chat", OLDER);
    assert.equal(saved.ok, true);
    if (!saved.ok) return;

    const captured: StartTuiOptions[] = [];
    const result = await runCli(["--mock"], {
      cwd,
      startTui: async (options) => {
        captured.push(options);
      },
    });

    assert.equal(result.code, 0);
    const tui = tuiOf(captured);
    assert.deepEqual(tui.sessionInfo, { id: saved.id, title: saved.title });
    assert.equal(tui.restoredMessageCount, OLDER.length);
  } finally {
    removeTempDir(cwd);
  }
});

test("新工作区：header 占位；首轮保存返回 id/标题；/clear 后旧文件保留、重启进入新会话", async () => {
  const cwd = makeTempDir();
  try {
    const captured: StartTuiOptions[] = [];
    const result = await runCli(["--mock"], {
      cwd,
      startTui: async (options) => {
        captured.push(options);
      },
    });
    assert.equal(result.code, 0);

    const tui = tuiOf(captured);
    assert.equal(tui.sessionInfo, undefined, "新会话没有 id/标题");
    assert.ok(tui.persistMessages !== undefined);
    assert.ok(tui.onClearSession !== undefined);

    const firstMessages: Message[] = [
      { role: "user", content: "新会话第一问" },
      { role: "assistant", content: "第一答", toolCalls: [] },
    ];
    const firstSaved = tui.persistMessages?.(firstMessages);
    assert.ok(firstSaved !== undefined, "首轮保存应返回会话信息");
    assert.equal(firstSaved?.title, "新会话第一问");
    assert.equal(listSessions(cwd).sessions.length, 1);

    // 换会话：/clear 返回新 id；下一次保存写到新文件，旧文件保持原样。
    const cleared = tui.onClearSession?.();
    assert.ok(cleared !== undefined);
    assert.notEqual(cleared?.id, firstSaved?.id);
    await delay(5); // 让 updatedAt 有可区分的顺序

    const secondMessages: Message[] = [
      { role: "user", content: "清空后第一问" },
      { role: "assistant", content: "清空后第一答", toolCalls: [] },
    ];
    const secondSaved = tui.persistMessages?.(secondMessages);
    assert.equal(secondSaved?.id, cleared?.id);
    assert.equal(secondSaved?.title, "清空后第一问");

    assert.equal(listSessions(cwd).sessions.length, 2, "旧会话文件必须保留");
    const older = loadSessionById(cwd, firstSaved?.id ?? "");
    assert.equal(older.kind, "loaded", "旧会话仍可加载");
    if (older.kind === "loaded") {
      assert.deepEqual(older.messages, firstMessages);
    }

    // 重启：默认进入最新（/clear 后的）会话。
    const restarted: StartTuiOptions[] = [];
    const secondRun = await runCli(["--mock"], {
      cwd,
      startTui: async (options) => {
        restarted.push(options);
      },
    });
    assert.equal(secondRun.code, 0);
    assert.equal(tuiOf(restarted).sessionInfo?.id, cleared?.id);
  } finally {
    removeTempDir(cwd);
  }
});

test("保存失败（.mewcode 是普通文件）时给可读警告，UI 不崩", async () => {
  const cwd = makeTempDir();
  try {
    writeFileSync(path.join(cwd, ".mewcode"), "不是目录", "utf8");
    const captured: StartTuiOptions[] = [];
    const result = await runCli(["--mock"], {
      cwd,
      startTui: async (options) => {
        captured.push(options);
      },
    });

    assert.equal(result.code, 0, "保存失败不应让进程退出");
    const saved = tuiOf(captured).persistMessages?.([
      { role: "user", content: "第一问" },
      { role: "assistant", content: "第一答", toolCalls: [] },
    ]);
    assert.equal(saved, undefined);
    assert.match(result.err, /警告：会话保存失败/);
    assert.match(result.err, /会话保存失败：/);
  } finally {
    removeTempDir(cwd);
  }
});

test("--list：损坏会话显示（损坏）标记且不影响其它会话", async () => {
  const cwd = makeTempDir();
  try {
    saveSession(cwd, "deepseek-chat", OLDER);
    const newer = saveSession(cwd, "deepseek-chat", NEWER);
    assert.equal(newer.ok, true);
    if (!newer.ok) return;
    writeFileSync(path.join(cwd, ".mewcode", "sessions", `${newer.id}.json`), "{ 坏 json", "utf8");

    const result = await runCli(["--list"], { cwd });
    assert.equal(result.code, 0);
    assert.ok(result.out.includes("（损坏）"));
    assert.ok(result.out.includes("旧问题") || result.out.includes("旧会话"));
  } finally {
    removeTempDir(cwd);
  }
});

test("--resume 无 id：选择器收到损坏标记，选合法会话仍可恢复", async () => {
  const cwd = makeTempDir();
  try {
    // 用 saveSession 正常落盘（含索引），再模拟「文件被外部改坏」。
    const older = saveSession(cwd, "deepseek-chat", OLDER);
    await delay(5);
    const newer = saveSession(cwd, "deepseek-chat", NEWER);
    assert.equal(older.ok, true);
    assert.equal(newer.ok, true);
    if (!older.ok || !newer.ok) return;
    writeFileSync(path.join(cwd, ".mewcode", "sessions", `${newer.id}.json`), "{ 坏 json", "utf8");

    const picked: StartSessionPickerOptions[] = [];
    const captured: StartTuiOptions[] = [];
    const result = await runCli(["--mock", "--resume"], {
      cwd,
      startSessionPicker: async (options) => {
        picked.push(options);
        return { kind: "selected", id: older.id };
      },
      startTui: async (options) => {
        captured.push(options);
      },
    });

    assert.equal(result.code, 0);
    const picker = picked[0];
    assert.ok(picker !== undefined, "应打开选择器");
    assert.equal(picker.sessions.length, 2);
    const broken = picker.sessions.find((entry) => entry.id === newer.id);
    assert.ok(broken !== undefined);
    assert.equal(broken.corrupt, "会话文件损坏或无法读取。");
    const healthy = picker.sessions.find((entry) => entry.id === older.id);
    assert.equal(healthy?.corrupt, undefined);

    assert.deepEqual(tuiOf(captured).initialMessages, OLDER);
  } finally {
    removeTempDir(cwd);
  }
});

for (const childFirst of [false, true]) {
  test(`/clear 后${childFirst ? "子" : "主"}代理重新审批，保留 Plan，同会话双向共享 a`, async (t) => {
    const frames: Response[] = [];
    const tui = await captureTui(t, async () => {
      const next = frames.shift();
      assert.ok(next);
      return next;
    });
    const { approvals, slash } = tui;
    assert.ok(approvals && slash);
    const requests: string[] = [];
    approvals.subscribe(() => {
      const pending = approvals.current();
      if (pending) {
        requests.push(pending.toolName);
        approvals.respond(requests.length === 1 ? "a" : "n");
      }
    });
    const file = path.join(tui.config.workspace, "result.txt");
    async function write(child: boolean, content: string) {
      if (child) frames.push(toolReply("subagent", { task: "写入" }, "child"));
      frames.push(toolReply("write_file", { path: "result.txt", content }), reply());
      if (child) frames.push(reply());
      await tui.runTurn([{ role: "user", content }], turnOptions());
      assert.equal(frames.length, 0);
      return readFileSync(file, "utf8");
    }
    assert.equal(await write(childFirst, "1"), "1");
    assert.equal(await write(!childFirst, "2"), "2");
    assert.deepEqual(requests, ["write_file"]);
    await slash("/plan on", []);
    assert.equal((await slash("/clear", []))?.kind, "clear");
    assert.equal(tui.planMode?.current(), true);
    assert.equal(await write(childFirst, "plan"), "2");
    assert.equal(requests.length, 1);
    await slash("/plan off", []);
    const after = await write(childFirst, "3");
    assert.deepEqual(requests, ["write_file", "write_file"]);
    assert.equal(after, "2");
  });
}

for (const scenario of ["HTTP 400", "压缩后流内错误"] as const) {
  test(`Ink 工具完成后 ${scenario} 保留配对与用量，恢复续答不重放`, { timeout: 15000 }, async (t) => {
    const compact = scenario === "压缩后流内错误";
    const history: Message[] = compact ? [
      ...OLDER, ...NEWER, { role: "user", content: "第三轮" },
      { role: "assistant", content: "第三轮回答", toolCalls: [] },
    ] : [];
    const call = {
      id: "write_once", index: 0,
      function: { name: "write_file", arguments: JSON.stringify({ path: "marker.txt", content: "first" }) },
    };
    const data = JSON.stringify({
      choices: [{ delta: { tool_calls: [call] } }],
      usage: { prompt_tokens: 12, completion_tokens: 5 },
    });
    const frames = [
      new Response("data: " + data + "\n\ndata: [DONE]\n\n"),
      compact ? new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\ndata: {"error":{"message":"broken"}}\n\ndata: [DONE]')
        : new Response("fixture-bad-request", { status: 400 }),
      reply("继续完成", { prompt_tokens: 8, completion_tokens: 3 }),
    ];
    const requests: string[] = [];
    const fetchImpl = async (_url: string, init: { body: string }) => {
      requests.push(init.body);
      const next = frames.shift();
      assert.ok(next);
      return next;
    };
    const tui = await captureTui(t, fetchImpl);
    if (compact) {
      frames.unshift(reply("previous-summary", { prompt_tokens: 11, completion_tokens: 9 }));
      await tui.slash?.("/model B", history);
      const outcome = await tui.slash?.("/compact", history);
      assert.ok(outcome?.kind === "compact");
      tui.persistMessages?.(outcome.messages);
    }
    const { workspace, model } = tui.config;
    const file = path.join(workspace, "marker.txt");
    const { approvals } = tui;
    assert.ok(approvals);
    approvals.subscribe(() => {
      if (approvals.current()) approvals.respond("y");
    });

    const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {} });
    const stdout = new PassThrough();
    let output = "";
    stdout.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
    let saved!: () => void;
    const persisted = new Promise<void>((resolve) => { saved = resolve; });
    const view = render(createElement(App, {
      ...tui, workspace, model, mock: false, initialMessages: history,
      persistMessages: (history) => {
        const session = tui.persistMessages?.(history);
        saved();
        return session;
      },
    }), {
      stdin, stdout, stderr: stdout, patchConsole: false, exitOnCtrlC: false,
      interactive: true, kittyKeyboard: { mode: "disabled" },
    });
    t.after(() => view.cleanup());
    await view.waitUntilRenderFlush();
    stdin.write("write");
    await tick();
    await view.waitUntilRenderFlush();
    stdin.write("\r");
    await persisted;
    await view.waitUntilRenderFlush();
    view.unmount();
    await view.waitUntilExit();
    assert.match(output, compact ? /未完成/ : /HTTP 400/);
    assert.equal(readFileSync(file, "utf8"), "first");
    const session = listSessions(workspace).sessions[0];
    assert.ok(session);
    const loaded = loadSessionById(workspace, session.id);
    assert.ok(loaded.kind === "loaded");
    assert.deepEqual(loaded.messages.slice(0, history.length), history);
    assert.deepEqual(loaded.messages.slice(history.length).map((m) => m.role), ["user", "assistant", "tool"]);
    const [, assistant, result] = loaded.messages.slice(history.length);
    assert.ok(assistant?.role === "assistant" && assistant.toolCalls[0]?.id === call.id);
    assert.ok(result?.role === "tool" && result.toolCallId === call.id);
    assert.match(result.content, /marker\.txt/);
    if (compact) {
      assert.match(loaded.summary ?? "", /previous-summary/);
      assert.equal(loaded.summarizedTurns, 1);
      assert.equal(loaded.usage?.totalTokens, 37);
      assert.ok(requests.every((body) => body.includes('"model":"B"')));
    } else assert.deepEqual(loaded.usage, { promptTokens: 12, completionTokens: 5, totalTokens: 17, estimatedTurns: 0 });

    writeFileSync(file, "keep");
    const resumed = await captureTui(t, fetchImpl, workspace, ["--resume", session.id]);
    assert.deepEqual(resumed.initialMessages, loaded.messages);
    const continued = await resumed.runTurn([...loaded.messages, { role: "user", content: "continue" }], turnOptions());
    assert.equal(continued.toolCallCount, 0);
    assert.equal(readFileSync(file, "utf8"), "keep");
    assert.equal(requests.length, compact ? 4 : 3);
    if (compact) {
      assert.match(requests.at(-1)!, /previous-summary/);
      assert.doesNotMatch(requests.at(-1)!, /旧问题|partial/);
    }
    assert.match(requests.at(-1)!, /"tool_calls":\[\{"id":"write_once".*"tool_call_id":"write_once".*marker\.txt.*continue/);
    assert.equal(resumed.persistMessages?.(continued.messages)?.id, session.id);
    const after = loadSessionById(workspace, session.id);
    assert.ok(after.kind === "loaded");
    assert.deepEqual(after.usage, compact
      ? { promptTokens: 31, completionTokens: 17, totalTokens: 48, estimatedTurns: 0 }
      : { promptTokens: 20, completionTokens: 8, totalTokens: 28, estimatedTurns: 0 });
  });
}
