// V2-2-3：启动会话选择器的测试。
// 纯逻辑（可见条数/光标移动/时间格式）+ 入口接线（选择器结果如何影响 TUI 初始会话）。
// 不渲染真实 Ink（选择器组件本身走 B 级手测）；不联网、不碰真实 stdout/.env。

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";

const TEST_HOME_DIR = path.join(tmpdir(), `mewagent-test-home-picker-${process.pid}`);

import { main } from "../src/index.js";
import type { SessionIndexEntry } from "../src/session/store.js";
import type { Message } from "../src/types.js";
import type { SessionPickResult, StartSessionPickerOptions } from "../src/ui/start-session-picker.js";
import {
  SESSION_PICKER_LIMIT,
  formatPickerTime,
  moveCursor,
  selectVisibleSessions,
} from "../src/ui/session-picker-state.js";
import type { StartTuiOptions } from "../src/ui/start-tui.js";

function makeTempDir(): string {
  return mkdtempSync(path.join(tmpdir(), "mewagent-picker-"));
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
      // 测试不读真实 .env。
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
    runSetupWizard: async () => ({ kind: "cancelled" }),
  });
  return { code, out, err };
}

function writeSessionFile(
  cwd: string,
  id: string,
  title: string,
  messages: readonly Message[],
  updatedAt: string,
): void {
  const dir = path.join(cwd, ".mewcode", "sessions");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, `${id}.json`),
    JSON.stringify({
      version: 2,
      id,
      title,
      workspace: path.resolve(cwd),
      model: "deepseek-chat",
      createdAt: updatedAt,
      updatedAt,
      messages,
    }),
    "utf8",
  );
}

function makeEntry(id: string, updatedAt: string): SessionIndexEntry {
  return {
    id,
    title: `标题 ${id}`,
    createdAt: updatedAt,
    updatedAt,
    messageCount: 2,
  };
}

function tuiOf(captured: readonly StartTuiOptions[]): StartTuiOptions {
  const tui = captured[0];
  assert.ok(tui !== undefined, "应启动 TUI");
  return tui;
}

const OLDER: readonly Message[] = [
  { role: "user", content: "旧问题" },
  { role: "assistant", content: "旧回答", toolCalls: [] },
];

const NEWER: readonly Message[] = [
  { role: "user", content: "最新问题" },
  { role: "assistant", content: "最新回答", toolCalls: [] },
];

test("selectVisibleSessions：只取最近 10 条且保持倒序", () => {
  const sessions = Array.from({ length: 12 }, (_, index) =>
    makeEntry(`20261130-1400${String(index).padStart(2, "0")}-aaaa`, `2026-11-30T0${index}:00:00.000Z`),
  );
  const visible = selectVisibleSessions(sessions);
  assert.equal(visible.length, SESSION_PICKER_LIMIT);
  assert.equal(visible[0]?.id, sessions[0]?.id, "最新的仍在最上");
  assert.equal(visible[9]?.id, sessions[9]?.id);

  assert.equal(selectVisibleSessions(sessions, 3).length, 3);
  assert.equal(selectVisibleSessions(sessions, 0).length, 0);
  assert.equal(selectVisibleSessions([], 10).length, 0);
});

test("moveCursor：上下移动并在边界停住", () => {
  assert.equal(moveCursor(0, 1, 3), 1);
  assert.equal(moveCursor(1, -1, 3), 0);
  assert.equal(moveCursor(0, -1, 3), 0, "顶部继续向上应停在 0");
  assert.equal(moveCursor(2, 1, 3), 2, "底部继续向下应停在最后一条");
  assert.equal(moveCursor(0, 1, 0), 0);
  assert.equal(moveCursor(5, 1, 3), 2, "越界输入也收敛到合法范围");
});

test("formatPickerTime：固定格式，非法值原样返回", () => {
  const formatted = formatPickerTime("2026-11-30T06:05:00.000Z");
  assert.match(formatted, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.equal(formatPickerTime("不是时间"), "不是时间");
});

test("main：--resume 打开选择器并进入选中的会话", async () => {
  const cwd = makeTempDir();
  try {
    writeSessionFile(cwd, "20261130-100000-aaaa", "旧会话", OLDER, "2026-11-30T02:00:00.000Z");
    writeSessionFile(cwd, "20261130-140000-bbbb", "最新会话", NEWER, "2026-11-30T06:00:00.000Z");

    const picked: StartSessionPickerOptions[] = [];
    const captured: StartTuiOptions[] = [];
    const result = await runCli(["--mock", "--resume"], {
      cwd,
      startSessionPicker: async (options) => {
        picked.push(options);
        return { kind: "selected", id: "20261130-100000-aaaa" };
      },
      startTui: async (options) => {
        captured.push(options);
      },
    });

    assert.equal(result.code, 0);
    const picker = picked[0];
    assert.ok(picker !== undefined, "应打开选择器");
    assert.equal(picker.sessions.length, 2);
    assert.equal(picker.sessions[0]?.id, "20261130-140000-bbbb", "选择器收到的是倒序列表");
    assert.deepEqual(tuiOf(captured).initialMessages, OLDER, "应进入选中的旧会话");
  } finally {
    removeTempDir(cwd);
  }
});

test("main：--resume 空工作区不打开选择器，直接新会话", async () => {
  const cwd = makeTempDir();
  try {
    let pickerOpened = false;
    const captured: StartTuiOptions[] = [];
    const result = await runCli(["--mock", "--resume"], {
      cwd,
      startSessionPicker: async () => {
        pickerOpened = true;
        return { kind: "cancelled" };
      },
      startTui: async (options) => {
        captured.push(options);
      },
    });

    assert.equal(result.code, 0);
    assert.equal(pickerOpened, false, "没有会话时不应打开选择器");
    assert.deepEqual(tuiOf(captured).initialMessages, []);
    assert.match(tuiOf(captured).sessionNotice ?? "", /没有可恢复的会话/);
  } finally {
    removeTempDir(cwd);
  }
});

test("main：会话超过 10 条时选择器仍拿到全部、展示只取 10 条", async () => {
  const cwd = makeTempDir();
  try {
    for (let index = 0; index < 12; index += 1) {
      const suffix = String(index).padStart(2, "0");
      writeSessionFile(
        cwd,
        `20261130-1400${suffix}-aaaa`,
        `会话 ${index}`,
        OLDER,
        `2026-11-30T0${String(index % 10)}:00:00.000Z`,
      );
    }
    let pickerSessions: readonly SessionIndexEntry[] = [];
    await runCli(["--mock", "--resume"], {
      cwd,
      startSessionPicker: async (options) => {
        pickerSessions = options.sessions;
        return { kind: "cancelled" };
      },
    });

    assert.equal(pickerSessions.length, 12, "入口传入全部会话，截断由组件负责");
    assert.equal(selectVisibleSessions(pickerSessions).length, 10);
  } finally {
    removeTempDir(cwd);
  }
});

test("main：选中损坏会话时降级为新会话并提示原因（不中断启动）", async () => {
  const cwd = makeTempDir();
  try {
    writeSessionFile(cwd, "20261130-140000-bbbb", "正常会话", NEWER, "2026-11-30T06:00:00.000Z");
    const dir = path.join(cwd, ".mewcode", "sessions");
    writeFileSync(path.join(dir, "20261130-100000-aaaa.json"), "{ 坏 json", "utf8");

    const captured: StartTuiOptions[] = [];
    const result = await runCli(["--mock", "--resume"], {
      cwd,
      startSessionPicker: async () => ({ kind: "selected", id: "20261130-100000-aaaa" }),
      startTui: async (options) => {
        captured.push(options);
      },
    });

    assert.equal(result.code, 0, "选择器已拦损坏条目，加载竞态只降级不中断");
    const tui = captured[0];
    assert.ok(tui !== undefined);
    assert.match(tui.sessionNotice ?? "", /恢复会话失败/);
    assert.match(tui.sessionNotice ?? "", /已按新会话启动/);
    assert.deepEqual(tui.initialMessages, []);
  } finally {
    removeTempDir(cwd);
  }
});
