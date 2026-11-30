// V2-1-4 会话存储 v2：v1→v2 迁移、摘要落盘、重启后不重复摘要的测试。
//
// 不依赖真实 TUI / LLM：会话文件都在 mkdtemp 临时工作区；摘要复用假 LlmClient。

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { createCompressor } from "../src/context/compress.js";
import {
  LEGACY_SESSION_VERSION,
  SESSION_VERSION,
  loadSession,
  resolveSessionBackupPath,
  resolveSessionPath,
  saveSession,
} from "../src/session/store.js";
import type { LlmClient, Message, ToolSpec } from "../src/types.js";

const root = mkdtempSync(path.join(tmpdir(), "mewagent-session-v2-"));
let workspace = "";

beforeEach(() => {
  workspace = mkdtempSync(path.join(root, "ws-"));
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

const SAMPLE: readonly Message[] = [
  { role: "user", content: "读一下 README" },
  {
    role: "assistant",
    content: "",
    toolCalls: [{ id: "call_1", name: "read_file", arguments: '{"path":"README.md"}' }],
  },
  { role: "tool", toolCallId: "call_1", content: "# MewAgent" },
  { role: "assistant", content: "README 只有一行标题", toolCalls: [] },
];

interface RecordedCall {
  readonly messages: Message[];
  readonly tools: ToolSpec[];
}

/** 记录调用的假 LLM；默认返回含五小节的结构化摘要。 */
function recordingClient(
  content = [
    "## 目标",
    "- 验证摘要落盘与重启复用",
    "## 约束",
    "- 核心自研",
    "## 决策",
    "- v2 文件增加 summary 字段",
    "## 文件",
    "- src/session/store.ts",
    "## 待办",
    "- 继续 V2-1-5",
  ].join("\n"),
): { readonly client: LlmClient; readonly calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const client: LlmClient = {
    async chat(messages, tools) {
      calls.push({ messages, tools });
      return { content, toolCalls: [], finishReason: "stop" };
    },
  };
  return { client, calls };
}

/** 构造 n 轮对话历史（每轮 user + assistant，内容足够长以触发压缩）。 */
function history(turnCount: number): Message[] {
  const messages: Message[] = [];
  for (let index = 1; index <= turnCount; index += 1) {
    messages.push({
      role: "user",
      content: `第 ${index} 轮：请说明压缩预算、滚动摘要与重启复用的实现细节。`.repeat(2),
    });
    messages.push({
      role: "assistant",
      content: `第 ${index} 轮回复：保留最近两轮原文，其余旧轮并入摘要。`.repeat(2),
      toolCalls: [],
    });
  }
  return messages;
}

function writeLegacyFile(payload: Record<string, unknown>): string {
  const filePath = resolveSessionPath(workspace);
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(payload, null, 2), "utf8");
  return filePath;
}

function readSessionJson(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolveSessionPath(workspace), "utf8")) as Record<
    string,
    unknown
  >;
}

test("v1 文件：自动迁移为 v2，消息不丢，原文件备份为 .bak", () => {
  const filePath = writeLegacyFile({
    version: LEGACY_SESSION_VERSION,
    workspace: path.resolve(workspace),
    model: "deepseek-chat",
    createdAt: "2026-11-30T00:00:00.000Z",
    updatedAt: "2026-11-30T01:00:00.000Z",
    messages: SAMPLE,
  });
  const before = readFileSync(filePath, "utf8");

  const loaded = loadSession(workspace);
  assert.equal(loaded.kind, "loaded");
  if (loaded.kind !== "loaded") return;
  assert.deepEqual(loaded.messages, SAMPLE);
  assert.equal(loaded.createdAt, "2026-11-30T00:00:00.000Z");
  assert.equal(loaded.model, "deepseek-chat");
  assert.equal(loaded.summary, undefined);

  const migrated = readSessionJson();
  assert.equal(migrated["version"], SESSION_VERSION);
  assert.equal(migrated["summary"], undefined);
  assert.equal(migrated["updatedAt"], "2026-11-30T01:00:00.000Z");
  assert.deepEqual(migrated["messages"], SAMPLE);

  const backupPath = resolveSessionBackupPath(workspace);
  assert.equal(existsSync(backupPath), true);
  assert.equal(readFileSync(backupPath, "utf8"), before);
});

test("损坏的 v1 文件：corrupt 降级、源文件不被覆盖、保留 .bak", () => {
  const filePath = writeLegacyFile({
    version: LEGACY_SESSION_VERSION,
    messages: [{ role: "tool", content: "没有 toolCallId" }],
  });
  const before = readFileSync(filePath, "utf8");

  const loaded = loadSession(workspace);
  assert.equal(loaded.kind, "corrupt");
  if (loaded.kind !== "corrupt") return;
  assert.match(loaded.reason, /第 1 条消息结构无效/);

  assert.equal(readFileSync(filePath, "utf8"), before);
  assert.equal(readSessionJson()["version"], LEGACY_SESSION_VERSION);
  assert.equal(readFileSync(resolveSessionBackupPath(workspace), "utf8"), before);
});

test("v2 保存摘要：summary 与 summarizedTurns 落盘并可加载", () => {
  const summary = "## 目标\n- 摘要落盘\n\n## 约束\n- （暂无）";
  const saved = saveSession(workspace, "deepseek-chat", SAMPLE, {
    summary,
    summarizedTurns: 3,
    now: new Date("2026-11-30T02:00:00.000Z"),
  });
  assert.deepEqual(saved, { ok: true });

  const raw = readSessionJson();
  assert.equal(raw["version"], SESSION_VERSION);
  assert.equal(raw["summary"], summary);
  assert.equal(raw["summarizedTurns"], 3);

  const loaded = loadSession(workspace);
  assert.equal(loaded.kind, "loaded");
  if (loaded.kind !== "loaded") return;
  assert.equal(loaded.summary, summary);
  assert.equal(loaded.summarizedTurns, 3);
  assert.deepEqual(loaded.messages, SAMPLE);
});

test("空摘要不写字段，加载时不返回摘要", () => {
  saveSession(workspace, "m", SAMPLE, { summary: "   " });
  const raw = readSessionJson();
  assert.equal(raw["summary"], undefined);
  assert.equal(raw["summarizedTurns"], undefined);

  const loaded = loadSession(workspace);
  assert.equal(loaded.kind, "loaded");
  if (loaded.kind !== "loaded") return;
  assert.equal(loaded.summary, undefined);
});

test("未知版本：corrupt 且保留 .bak 备份", () => {
  const filePath = writeLegacyFile({ version: 99, messages: [] });
  const before = readFileSync(filePath, "utf8");

  const loaded = loadSession(workspace);
  assert.equal(loaded.kind, "corrupt");
  if (loaded.kind !== "corrupt") return;
  assert.match(loaded.reason, /不支持的会话版本：99/);
  assert.equal(readFileSync(filePath, "utf8"), before);
  assert.equal(readFileSync(resolveSessionBackupPath(workspace), "utf8"), before);
});

test("summary 类型错误 → corrupt", () => {
  writeLegacyFile({
    version: SESSION_VERSION,
    summary: 42,
    messages: [{ role: "user", content: "你好" }],
  });
  const loaded = loadSession(workspace);
  assert.equal(loaded.kind, "corrupt");
  if (loaded.kind !== "corrupt") return;
  assert.match(loaded.reason, /summary 不是字符串/);
});

test("--new 不触发 v1 迁移，也不写 .bak", () => {
  writeLegacyFile({ version: LEGACY_SESSION_VERSION, messages: SAMPLE });
  assert.deepEqual(loadSession(workspace, { forceNew: true }), { kind: "empty" });
  assert.equal(readSessionJson()["version"], LEGACY_SESSION_VERSION);
  assert.equal(existsSync(resolveSessionBackupPath(workspace)), false);
});

test("摘要落盘后重启：不重复摘要同一批旧轮（不额外调用 LLM）", async () => {
  const { client, calls } = recordingClient();
  let state: { summary: string; summarizedTurns: number } | undefined;
  const first = createCompressor(client, {
    onSummaryChange: (next) => {
      state = next;
    },
  });

  const messages = history(10);
  const compressed = await first(messages, 100);
  assert.equal(compressed.strategy, "summary");
  assert.equal(calls.length, 1);
  assert.equal(compressed.summarizedTurns, 8);

  if (state === undefined) {
    throw new Error("onSummaryChange 没有被调用");
  }
  assert.ok(state.summary.length > 0);
  assert.equal(state.summarizedTurns, 8);

  const saved = saveSession(workspace, "m", messages, {
    summary: state.summary,
    summarizedTurns: state.summarizedTurns,
  });
  assert.deepEqual(saved, { ok: true });

  const reloaded = loadSession(workspace);
  assert.equal(reloaded.kind, "loaded");
  if (reloaded.kind !== "loaded") return;
  assert.equal(reloaded.summary, state.summary);
  assert.equal(reloaded.summarizedTurns, 8);

  // 模拟重启：用落盘状态恢复压缩器；同一批消息不应再调用摘要模型。
  const restored = createCompressor(client, {
    previousSummary: reloaded.summary,
    initialCoveredTurns: reloaded.summarizedTurns,
  });
  const again = await restored(messages, 100);
  assert.equal(calls.length, 1);
  assert.equal(again.strategy, "summary");
  assert.equal(again.summarizedTurns, 0);
  assert.equal(again.summary, state.summary);

  // 新一轮把最旧的一轮挤出保留窗口：只摘要新增的 1 轮。
  const grown = [...messages, ...history(11).slice(20)];
  const third = await restored(grown, 100);
  assert.equal(calls.length, 2);
  assert.equal(third.strategy, "summary");
  assert.equal(third.summarizedTurns, 1);
  const secondCallPrompt = calls[1]?.messages[1]?.content ?? "";
  assert.match(secondCallPrompt, /## 已有摘要/);
  assert.match(secondCallPrompt, /## 新增旧轮/);
});

test("无 previousSummary 时 initialCoveredTurns 被忽略（不会跳过旧轮）", async () => {
  const { client, calls } = recordingClient();
  const compress = createCompressor(client, { initialCoveredTurns: 5 });
  const compressed = await compress(history(10), 100);
  assert.equal(compressed.strategy, "summary");
  assert.equal(calls.length, 1);
  assert.equal(compressed.summarizedTurns, 8);
});
