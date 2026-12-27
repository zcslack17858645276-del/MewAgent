// V2-2-2：`--resume` / `--list` / 参数冲突的自动化测试。
// 覆盖：参数解析（含可选 id、=` 写法、冲突报错）、`--list` 非交互表格、`--resume <id>`
// 与无 id 的降级行为、坏 id / 坏会话文件的可操作报错。全程不联网、不进入 Ink 渲染。

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";

/** 指向不存在的路径，避免测试读到开发者本机的 `~/.mewcode/config.json`。 */
const TEST_HOME_DIR = path.join(tmpdir(), `mewagent-test-home-resume-${process.pid}`);

import { CliError, parseArgs } from "../src/config.js";
import { loadLatestSession, saveSession } from "../src/session/store.js";
import { main } from "../src/index.js";
import type { Message } from "../src/types.js";
import type { SetupOutcome, SetupWizardRequest } from "../src/ui/start-setup.js";
import type { StartTuiOptions } from "../src/ui/start-tui.js";
import type {
  SessionPickResult,
  StartSessionPickerOptions,
} from "../src/ui/start-session-picker.js";

function makeTempDir(): string {
  return mkdtempSync(path.join(tmpdir(), "mewagent-resume-"));
}

function removeTempDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

interface RunOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  stdinIsTTY?: boolean;
  stdoutIsTTY?: boolean;
  startTui?: (options: StartTuiOptions) => Promise<void>;
  startSessionPicker?: (options: StartSessionPickerOptions) => Promise<SessionPickResult>;
}

interface RunResult {
  code: number;
  out: string;
  err: string;
}

/** 用注入的 IO 跑一次 `main()`，测试里不碰真实 stdout/stderr/.env。 */
async function runCli(argv: string[], options: RunOptions = {}): Promise<RunResult> {
  let out = "";
  let err = "";
  const code = await main(argv, {
    env: { MEWCODE_HOME: TEST_HOME_DIR, ...(options.env ?? {}) },
    cwd: options.cwd,
    stdinIsTTY: options.stdinIsTTY ?? false,
    stdoutIsTTY: options.stdoutIsTTY ?? false,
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
  return { code, out, err };
}

/** 直接写一个 v2 会话文件（不写索引，让 `listSessions` 走扫描重建分支）。 */
function writeSessionFile(
  cwd: string,
  id: string,
  title: string,
  messages: readonly Message[],
  updatedAt: string,
): void {
  const dir = path.join(cwd, ".mewcode", "sessions");
  mkdirSync(dir, { recursive: true });
  const stored = {
    version: 2,
    id,
    title,
    workspace: path.resolve(cwd),
    model: "deepseek-chat",
    createdAt: updatedAt,
    updatedAt,
    messages,
  };
  writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(stored), "utf8");
}

const OLDER: readonly Message[] = [
  { role: "user", content: "旧问题" },
  { role: "assistant", content: "旧回答", toolCalls: [] },
];

/** 取第一个捕获的 TUI 选项；没启动 TUI 时直接失败。 */
function tuiOf(captured: readonly StartTuiOptions[]): StartTuiOptions {
  const tui = captured[0];
  assert.ok(tui !== undefined);
  return tui;
}

const NEWER: readonly Message[] = [
  { role: "user", content: "最新问题" },
  { role: "assistant", content: "最新回答", toolCalls: [] },
  { role: "user", content: "最新追问" },
  { role: "assistant", content: "最新补充", toolCalls: [] },
];

test("parseArgs：--resume 支持无 id、空格 id 与 = 写法", () => {
  assert.equal(parseArgs(["--resume"]).resumeSessionId, "");
  assert.equal(parseArgs(["--resume", "20261130-140000-a1b2"]).resumeSessionId, "20261130-140000-a1b2");
  assert.equal(parseArgs(["--resume=20261130-140000-a1b2"]).resumeSessionId, "20261130-140000-a1b2");
  // 紧跟另一个选项时不能被误当成 id。
  const withMock = parseArgs(["--resume", "--mock"]);
  assert.equal(withMock.resumeSessionId, "");
  assert.equal(withMock.mock, true);
  // 未出现 --resume 时字段为 undefined，调用方可区分「不恢复」。
  assert.equal(parseArgs([]).resumeSessionId, undefined);
});

test("parseArgs：--list 是独立布尔开关", () => {
  const options = parseArgs(["--list"]);
  assert.equal(options.listSessions, true);
  assert.equal(options.resumeSessionId, undefined);
  assert.equal(options.newSession, false);
});

test("parseArgs：--resume 缺值 / 组合冲突都抛可操作的 CliError", () => {
  assert.throws(
    () => parseArgs(["--resume="]),
    (error: unknown) =>
      error instanceof CliError && error.message.includes("--resume 缺少值"),
  );

  const conflicts: readonly (readonly string[])[] = [
    ["--resume", "--new"],
    ["--resume", "--print", "hi"],
    ["--list", "--resume"],
    ["--list", "--new"],
    ["--list", "--print", "hi"],
    ["--list", "--setup"],
  ];
  for (const argv of conflicts) {
    assert.throws(
      () => parseArgs(argv),
      (error: unknown) =>
        error instanceof CliError &&
        error.message.includes("参数冲突") &&
        error.message.includes("下一步：") &&
        error.exitCode === 2,
      `应拒绝冲突参数：${argv.join(" ")}`,
    );
  }
});

test("main --list：非交互输出会话表、退出码 0、不启动 TUI", async () => {
  const cwd = makeTempDir();
  try {
    writeSessionFile(cwd, "20261130-100000-aaaa", "旧会话", OLDER, "2026-11-30T02:00:00.000Z");
    writeSessionFile(cwd, "20261130-140000-bbbb", "最新会话", NEWER, "2026-11-30T06:00:00.000Z");

    let tuiStarted = false;
    const result = await runCli(["--list"], {
      cwd,
      startTui: async () => {
        tuiStarted = true;
      },
    });

    assert.equal(result.code, 0);
    assert.equal(tuiStarted, false, "--list 不应启动 TUI");
    assert.ok(result.out.includes("会话列表"));
    assert.ok(result.out.includes("20261130-100000-aaaa"));
    assert.ok(result.out.includes("20261130-140000-bbbb"));
    assert.ok(result.out.includes("旧会话"));
    assert.ok(result.out.includes("最新会话"));
    assert.ok(result.out.includes("共 2 个会话"));
    // 索引已按 updatedAt 倒序：最新的排在前面。
    assert.ok(
      result.out.indexOf("20261130-140000-bbbb") < result.out.indexOf("20261130-100000-aaaa"),
    );
  } finally {
    removeTempDir(cwd);
  }
});

test("main --list：空工作区提示还没有会话", async () => {
  const cwd = makeTempDir();
  try {
    const result = await runCli(["--list"], { cwd });
    assert.equal(result.code, 0);
    assert.ok(result.out.includes("还没有会话"));
  } finally {
    removeTempDir(cwd);
  }
});

test("main：--resume <id> 直接恢复指定会话", async () => {
  const cwd = makeTempDir();
  try {
    writeSessionFile(cwd, "20261130-100000-aaaa", "旧会话", OLDER, "2026-11-30T02:00:00.000Z");
    writeSessionFile(cwd, "20261130-140000-bbbb", "最新会话", NEWER, "2026-11-30T06:00:00.000Z");

    const captured: StartTuiOptions[] = [];
    const result = await runCli(["--mock", "--resume", "20261130-100000-aaaa"], {
      cwd,
      stdinIsTTY: true,
      stdoutIsTTY: true,
      startTui: async (options) => {
        captured.push(options);
      },
    });

    assert.equal(result.code, 0);
    const tui = captured[0];
    assert.ok(tui !== undefined);
    assert.deepEqual(tui.initialMessages, OLDER, "应进入 id 指定的会话而不是最近会话");
    assert.equal(tui.restoredMessageCount, 2);
    assert.equal(tui.sessionNotice, undefined);
  } finally {
    removeTempDir(cwd);
  }
});

test("main：--resume 无 id 进入选择器，取消后按新会话启动", async () => {
  const cwd = makeTempDir();
  try {
    writeSessionFile(cwd, "20261130-100000-aaaa", "旧会话", OLDER, "2026-11-30T02:00:00.000Z");
    writeSessionFile(cwd, "20261130-140000-bbbb", "最新会话", NEWER, "2026-11-30T06:00:00.000Z");

    const picked: StartSessionPickerOptions[] = [];
    const captured: StartTuiOptions[] = [];
    const result = await runCli(["--mock", "--resume"], {
      cwd,
      stdinIsTTY: true,
      stdoutIsTTY: true,
      startSessionPicker: async (options) => {
        picked.push(options);
        return { kind: "cancelled" };
      },
      startTui: async (options) => {
        captured.push(options);
      },
    });

    assert.equal(result.code, 0);
    const picker = picked[0];
    assert.ok(picker !== undefined, "空列表之外应打开选择器");
    assert.equal(picker.sessions.length, 2);
    assert.deepEqual(tuiOf(captured).initialMessages, [], "取消恢复应按新会话启动");
    assert.match(tuiOf(captured).sessionNotice ?? "", /取消/);
  } finally {
    removeTempDir(cwd);
  }
});

test("main：--resume 坏 id 报可操作错误且退出码非 0", async () => {
  const cwd = makeTempDir();
  try {
    writeSessionFile(cwd, "20261130-100000-aaaa", "旧会话", OLDER, "2026-11-30T02:00:00.000Z");
    const result = await runCli(["--mock", "--resume", "不存在的id"], {
      cwd,
      stdinIsTTY: true,
      stdoutIsTTY: true,
    });
    assert.notEqual(result.code, 0);
    assert.ok(result.err.includes("不存在"));
    assert.ok(result.err.includes("下一步："));
    assert.ok(result.err.includes("--list"));
  } finally {
    removeTempDir(cwd);
  }
});

test("main：--resume 指向损坏会话文件时报损坏原因", async () => {
  const cwd = makeTempDir();
  try {
    const dir = path.join(cwd, ".mewcode", "sessions");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "20261130-100000-aaaa.json"), "{ 坏 json", "utf8");
    const result = await runCli(["--mock", "--resume", "20261130-100000-aaaa"], {
      cwd,
      stdinIsTTY: true,
      stdoutIsTTY: true,
    });
    assert.notEqual(result.code, 0);
    assert.ok(result.err.includes("会话文件损坏"));
    assert.ok(result.err.includes("下一步："));
  } finally {
    removeTempDir(cwd);
  }
});

function snapshot(cwd: string) {
  return ["", ...readdirSync(cwd, { recursive: true, encoding: "utf8" }).sort()].map((name) => {
    const file = path.join(cwd, name);
    const stat = statSync(file, { bigint: true });
    return [name, stat.mtimeNs, stat.isFile() ? readFileSync(file) : null];
  });
}

for (const mode of ["empty", "no-index", "bad-index", "legacy", "broken-legacy", "normal", "broken"]) {
  test("--list 只读快照 " + mode, async (t) => {
    const cwd = makeTempDir();
    t.after(() => removeTempDir(cwd));
    const root = path.join(cwd, ".mewcode");
    const dir = path.join(root, "sessions");
    if (mode.endsWith("legacy")) {
      mkdirSync(root);
      writeFileSync(path.join(root, "session.json"), mode === "legacy"
        ? JSON.stringify({ version: 1, messages: OLDER }) : "{broken");
    } else if (mode === "normal") {
      const saved = saveSession(cwd, "fixture", NEWER, { summary: "old", summarizedTurns: 1 });
      assert.ok(saved.ok);
    } else if (mode !== "empty") {
      writeSessionFile(cwd, "20261130-100000-aaaa", "最新问题", NEWER, "2026-11-30T02:00:00.000Z");
      if (mode === "bad-index") writeFileSync(path.join(dir, "index.json"), "{broken");
      if (mode === "broken") writeFileSync(path.join(dir, "20261130-140000-bbbb.json"), "{broken");
    }
    const before = snapshot(cwd);
    const result = await runCli(["--list"], { cwd });
    assert.equal(result.code, 0);
    assert.deepEqual(snapshot(cwd), before);
    if (mode === "empty") assert.match(result.out, /还没有会话/);
    else if (mode === "legacy") {
      assert.match(result.out, /旧问题/);
      assert.match(result.out, /迁移/);
      assert.equal(loadLatestSession(cwd).kind, "loaded");
      assert.ok(statSync(path.join(root, "session.json.bak")).isFile());
    } else if (mode === "broken-legacy") assert.match(result.out, /损坏/);
    else {
      assert.match(result.out, /最新问题/);
      if (mode === "broken") assert.match(result.out, /20261130-140000-bbbb.*损坏/);
      if (mode === "normal") {
        const loaded = loadLatestSession(cwd);
        assert.ok(loaded.kind === "loaded");
        assert.equal(loaded.summary, "old");
        assert.deepEqual(loaded.messages, NEWER);
      }
    }
  });
}
