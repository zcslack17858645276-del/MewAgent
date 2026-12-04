// V3-2-5：跨会话记忆 `memory.md` 的验收测试。
//
// 覆盖读取层（memory.ts）与注入层（agent/prompt.ts）：
// 1. 无文件 / 只有项目级 / 项目级 + 用户级（顺序）；
// 2. 4KB 截断、读失败提示、`MEWCODE_MEMORY=0` 关闭；
// 3. 中文 / CRLF / 无结尾换行三种形态的归一化；
// 4. prompt 段含标题、冲突说明，且无记忆时输出与 v0.2 完全一致。

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { buildSystemPrompt } from "../src/agent/prompt.js";
import {
  MEMORY_CONFLICT_NOTE,
  MEMORY_FILE_NAME,
  MEMORY_MAX_CHARS,
  MEMORY_SECTION_TITLE,
  isMemoryEnabled,
  loadMemory,
  resolveMemoryPath,
} from "../src/context/memory.js";

/** 每个用例一个独立工作区 + 独立 MEWCODE_HOME，避免读到本机真实 memory.md。 */
function makeSandbox(): { workspace: string; home: string; env: NodeJS.ProcessEnv } {
  const root = mkdtempSync(path.join(tmpdir(), "mewagent-memory-"));
  const workspace = path.join(root, "workspace");
  const home = path.join(root, "home");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(home, { recursive: true });
  return { workspace, home, env: { MEWCODE_HOME: home } };
}

function writeProjectMemory(workspace: string, content: string): string {
  const dir = path.join(workspace, ".mewcode");
  mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, MEMORY_FILE_NAME);
  writeFileSync(filePath, content, "utf8");
  return filePath;
}

function writeUserMemory(home: string, content: string): string {
  const filePath = path.join(home, MEMORY_FILE_NAME);
  writeFileSync(filePath, content, "utf8");
  return filePath;
}

test("loadMemory：没有 memory.md 时返回空快照", () => {
  const { workspace, env } = makeSandbox();
  const snapshot = loadMemory(workspace, env);

  assert.equal(snapshot.enabled, true);
  assert.equal(snapshot.text, "");
  assert.equal(snapshot.chars, 0);
  assert.equal(snapshot.truncated, false);
  assert.deepEqual(snapshot.sources, []);
  assert.equal(snapshot.notice, undefined);
});

test("loadMemory：项目级文件被注入，来源指向工作区路径", () => {
  const { workspace, env } = makeSandbox();
  const filePath = writeProjectMemory(workspace, "本项目用 npm 不用 pnpm。\n");

  const snapshot = loadMemory(workspace, env);

  assert.equal(snapshot.text, "本项目用 npm 不用 pnpm。");
  assert.equal(snapshot.chars, "本项目用 npm 不用 pnpm。".length);
  assert.equal(snapshot.truncated, false);
  assert.deepEqual(snapshot.sources, [
    { scope: "project", path: filePath, chars: snapshot.chars, truncated: false },
  ]);
  assert.equal(resolveMemoryPath("project", workspace, env), filePath);
});

test("loadMemory：项目级在前、用户级在后拼接", () => {
  const { workspace, home, env } = makeSandbox();
  writeProjectMemory(workspace, "项目约定：用 npm。");
  const userPath = writeUserMemory(home, "用户约定：回答用中文。");

  const snapshot = loadMemory(workspace, env);

  assert.equal(snapshot.text, "项目约定：用 npm。\n\n用户约定：回答用中文。");
  assert.deepEqual(
    snapshot.sources.map((source) => source.scope),
    ["project", "user"],
  );
  assert.equal(snapshot.sources[1]?.path, userPath);
});

test("loadMemory：超过 4096 字符时截断并带标记，总长不超过上限", () => {
  const { workspace, env } = makeSandbox();
  writeProjectMemory(workspace, "上".repeat(5_000));

  const snapshot = loadMemory(workspace, env);

  assert.equal(snapshot.truncated, true);
  assert.ok(Array.from(snapshot.text).length <= MEMORY_MAX_CHARS);
  assert.ok(snapshot.text.endsWith("已截断）"));
  assert.ok(snapshot.text.includes("超过 4KB"));
  assert.equal(snapshot.sources[0]?.truncated, true);
  assert.equal(snapshot.chars, Array.from(snapshot.text).length);
  assert.match(snapshot.notice ?? "", /memory\.md 超过 4KB，已截断/u);
});

test("loadMemory：MEWCODE_MEMORY=0 时完全不读取文件", () => {
  const { workspace, env } = makeSandbox();
  // 放一个内容明显可识别的文件：若被读取，text 不可能为空。
  writeProjectMemory(workspace, "不应被读取的内容");

  const snapshot = loadMemory(workspace, { ...env, MEWCODE_MEMORY: "0" });

  assert.equal(snapshot.enabled, false);
  assert.equal(snapshot.text, "");
  assert.deepEqual(snapshot.sources, []);
  assert.equal(snapshot.notice, undefined);
});

test("isMemoryEnabled：0/false/off/no 关闭，其余开启", () => {
  for (const value of ["0", "false", "OFF", " no "]) {
    assert.equal(isMemoryEnabled({ MEWCODE_MEMORY: value }), false, value);
  }
  for (const value of ["1", "true", "", undefined]) {
    assert.equal(isMemoryEnabled({ MEWCODE_MEMORY: value }), true, String(value));
  }
});

test("loadMemory：中文与 CRLF 归一化，无结尾换行也能注入", () => {
  const { workspace, env } = makeSandbox();
  writeProjectMemory(workspace, "第一行中文\r\n第二行中文\r\n\r\n无结尾换行");

  const snapshot = loadMemory(workspace, env);

  assert.equal(snapshot.text, "第一行中文\n第二行中文\n\n无结尾换行");
  // 归一化后不出现 \r，也不出现连续三行以上的空行。
  assert.ok(!snapshot.text.includes("\r"));
  assert.ok(!snapshot.text.includes("\n\n\n"));
});

test("loadMemory：读取失败只降级为提示，不抛异常", () => {
  const { workspace, env } = makeSandbox();
  // 把 memory.md 造成目录：readFileSync 抛 EISDIR，应转成提示而不是崩溃。
  mkdirSync(path.join(workspace, ".mewcode", MEMORY_FILE_NAME), { recursive: true });

  const snapshot = loadMemory(workspace, env);

  assert.equal(snapshot.text, "");
  assert.match(snapshot.notice ?? "", /读取 memory\.md 失败/u);
  assert.deepEqual(snapshot.sources, []);
});

test("buildSystemPrompt：无记忆时不出现「项目约定」段，且与 v0.2 文案一致", () => {
  const prompt = buildSystemPrompt({ workspace: "D:/work", toolNames: ["bash"] });

  assert.ok(!prompt.includes(MEMORY_SECTION_TITLE));
  assert.ok(!prompt.includes(MEMORY_CONFLICT_NOTE));
  assert.ok(prompt.endsWith("（确认由上层权限闸负责）。"));
});

test("buildSystemPrompt：有记忆时在末尾追加标题、冲突说明与正文", () => {
  const prompt = buildSystemPrompt({
    workspace: "D:/work",
    toolNames: [],
    memory: "  本项目用 npm 不用 pnpm。\n",
  });

  assert.ok(prompt.includes(`\n\n${MEMORY_SECTION_TITLE}\n${MEMORY_CONFLICT_NOTE}\n本项目用 npm 不用 pnpm。`));
  assert.ok(prompt.endsWith("本项目用 npm 不用 pnpm。"));
});

test("buildSystemPrompt：空白记忆等同于没有记忆", () => {
  const plain = buildSystemPrompt({ workspace: "D:/work" });
  const blank = buildSystemPrompt({ workspace: "D:/work", memory: "   \n\t " });

  assert.equal(blank, plain);
});
