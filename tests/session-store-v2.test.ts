// V2-2-1 多会话存储：索引、迁移、标题、原子写与重启复用的测试。
//
// 不依赖真实 TUI / LLM：会话文件都在 mkdtemp 临时工作区；摘要复用假 LlmClient。

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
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
  SESSION_INDEX_VERSION,
  SESSION_VERSION,
  TITLE_MAX_CHARS,
  deriveTitle,
  listSessions,
  loadLatestSession,
  loadSessionById,
  resolveIndexPath,
  resolveLegacyBackupPath,
  resolveLegacySessionPath,
  resolveSessionFilePath,
  resolveSessionsDir,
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
    "- 验证多会话存储与重启复用",
    "## 约束",
    "- 核心自研",
    "## 决策",
    "- sessions/<id>.json + index.json",
    "## 文件",
    "- src/session/store.ts",
    "## 待办",
    "- 继续 V2-2-2",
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

/** 构造 n 轮对话历史（内容足够长以触发压缩）。 */
function history(turnCount: number): Message[] {
  const messages: Message[] = [];
  for (let index = 1; index <= turnCount; index += 1) {
    messages.push({
      role: "user",
      content: `第 ${index} 轮：请说明会话存储、索引与重启复用的实现细节。`.repeat(2),
    });
    messages.push({
      role: "assistant",
      content: `第 ${index} 轮回复：事实来源是 sessions/<id>.json，索引可重建。`.repeat(2),
      toolCalls: [],
    });
  }
  return messages;
}

function readJson(filePath: string): Record<string, unknown> {
  return JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
}

function writeJsonFile(filePath: string, value: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(value, null, 2), "utf8");
}

function writeLegacyFile(payload: Record<string, unknown>): string {
  const filePath = resolveLegacySessionPath(workspace);
  writeJsonFile(filePath, payload);
  return filePath;
}

function savedSessionId(messages: readonly Message[] = SAMPLE): string {
  const saved = saveSession(workspace, "deepseek-chat", messages);
  assert.equal(saved.ok, true);
  if (!saved.ok) {
    throw new Error("保存会话失败");
  }
  return saved.id;
}

test("多会话：按 updatedAt 倒序列出，读取最新/按 id 读取", () => {
  const first = saveSession(workspace, "m", SAMPLE, {
    now: new Date("2026-11-30T01:00:00.000Z"),
  });
  const second = saveSession(workspace, "m", [
    { role: "user", content: "第二个会话" },
    { role: "assistant", content: "好的", toolCalls: [] },
  ], { now: new Date("2026-11-30T02:00:00.000Z") });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  if (!first.ok || !second.ok) return;

  const { sessions, rebuilt } = listSessions(workspace);
  assert.equal(rebuilt, false);
  assert.deepEqual(
    sessions.map((entry) => entry.id),
    [second.id, first.id],
  );
  assert.equal(sessions[0]?.title, "第二个会话");
  assert.equal(sessions[0]?.messageCount, 2);
  assert.equal(sessions[1]?.title, "读一下 README");
  assert.equal(sessions[1]?.messageCount, SAMPLE.length);

  const latest = loadLatestSession(workspace);
  assert.equal(latest.kind, "loaded");
  if (latest.kind !== "loaded") return;
  assert.equal(latest.id, second.id);

  const byId = loadSessionById(workspace, first.id);
  assert.equal(byId.kind, "loaded");
  if (byId.kind !== "loaded") return;
  assert.deepEqual(byId.messages, SAMPLE);
});

test("索引：文件结构符合 v1（id/title/createdAt/updatedAt/messageCount）", () => {
  const id = savedSessionId();
  const index = readJson(resolveIndexPath(workspace));
  assert.equal(index["version"], SESSION_INDEX_VERSION);
  const entries = index["sessions"];
  assert.ok(Array.isArray(entries));
  assert.equal(entries.length, 1);
  const entry = entries[0] as Record<string, unknown>;
  assert.equal(entry["id"], id);
  assert.equal(entry["title"], "读一下 README");
  assert.equal(entry["messageCount"], SAMPLE.length);
  assert.equal(typeof entry["createdAt"], "string");
  assert.equal(typeof entry["updatedAt"], "string");
});

test("索引缺失：扫描目录重建，会话不丢", () => {
  const first = savedSessionId();
  const second = savedSessionId([
    { role: "user", content: "第二个会话" },
    { role: "assistant", content: "好的", toolCalls: [] },
  ]);
  rmSync(resolveIndexPath(workspace), { force: true });

  const { sessions, rebuilt } = listSessions(workspace);
  assert.equal(rebuilt, true);
  assert.deepEqual(
    sessions.map((entry) => entry.id).sort(),
    [first, second].sort(),
  );
  assert.equal(existsSync(resolveIndexPath(workspace)), true);

  const latest = loadLatestSession(workspace);
  assert.equal(latest.kind, "loaded");
});

test("索引损坏：自动重建，不阻塞加载", () => {
  const id = savedSessionId();
  writeFileSync(resolveIndexPath(workspace), "{ 坏掉的索引", "utf8");

  const { sessions, rebuilt } = listSessions(workspace);
  assert.equal(rebuilt, true);
  assert.deepEqual(sessions.map((entry) => entry.id), [id]);
  assert.equal(loadLatestSession(workspace).kind, "loaded");
});

test("索引过期（引用了已删除会话）：重建后不再出现", () => {
  const first = savedSessionId();
  const second = savedSessionId([
    { role: "user", content: "第二个会话" },
    { role: "assistant", content: "好的", toolCalls: [] },
  ]);
  rmSync(resolveSessionFilePath(workspace, first), { force: true });

  const { sessions, rebuilt } = listSessions(workspace);
  assert.equal(rebuilt, true);
  assert.deepEqual(sessions.map((entry) => entry.id), [second]);
});

test("标题：首条 user 消息折叠空白，超过 60 字加省略号", () => {
  assert.equal(deriveTitle(SAMPLE), "读一下 README");
  assert.equal(
    deriveTitle([{ role: "user", content: "  第一行\n\t第二行   第三行  " }]),
    "第一行 第二行 第三行",
  );
  assert.equal(deriveTitle([{ role: "assistant", content: "没有用户消息", toolCalls: [] }]), "新会话");

  const long = "很长的标题".repeat(40);
  const title = deriveTitle([{ role: "user", content: long }]);
  assert.equal(Array.from(title).length, TITLE_MAX_CHARS);
  assert.equal(title.endsWith("…"), true);
});

test("v1 旧文件：迁移到 sessions/<id>.json，消息完整，原文件改名 .bak，不重复迁移", () => {
  const legacyPath = writeLegacyFile({
    version: LEGACY_SESSION_VERSION,
    workspace: path.resolve(workspace),
    model: "deepseek-chat",
    createdAt: "2026-11-30T00:00:00.000Z",
    updatedAt: "2026-11-30T01:00:00.000Z",
    messages: SAMPLE,
  });
  const original = readFileSync(legacyPath, "utf8");

  const loaded = loadLatestSession(workspace);
  assert.equal(loaded.kind, "loaded");
  if (loaded.kind !== "loaded") return;
  assert.deepEqual(loaded.messages, SAMPLE);
  assert.equal(loaded.createdAt, "2026-11-30T00:00:00.000Z");
  assert.match(loaded.id, /^\d{8}-\d{6}-[0-9a-f]{4}$/);

  // 源文件已改名 .bak，内容与原文件一致。
  assert.equal(existsSync(legacyPath), false);
  const backupPath = resolveLegacyBackupPath(workspace);
  assert.equal(existsSync(backupPath), true);
  assert.equal(readFileSync(backupPath, "utf8"), original);

  // 新位置是 v2 文件，且保留 updatedAt 与标题。
  const migrated = readJson(resolveSessionFilePath(workspace, loaded.id));
  assert.equal(migrated["version"], SESSION_VERSION);
  assert.equal(migrated["id"], loaded.id);
  assert.equal(migrated["title"], "读一下 README");
  assert.equal(migrated["updatedAt"], "2026-11-30T01:00:00.000Z");
  assert.deepEqual(migrated["messages"], SAMPLE);

  // 第二次启动：不重复迁移（会话数不变，.bak 不变）。
  const dirAfterFirst = readdirSync(resolveSessionsDir(workspace)).sort();
  const second = loadLatestSession(workspace);
  assert.equal(second.kind, "loaded");
  if (second.kind !== "loaded") return;
  assert.equal(second.id, loaded.id);
  assert.deepEqual(readdirSync(resolveSessionsDir(workspace)).sort(), dirAfterFirst);
  assert.equal(readFileSync(backupPath, "utf8"), original);
});

test("v2 旧文件（带摘要字段）：迁移并保留 summary / summarizedTurns", () => {
  writeLegacyFile({
    version: SESSION_VERSION,
    workspace: path.resolve(workspace),
    model: "deepseek-chat",
    createdAt: "2026-11-30T00:00:00.000Z",
    updatedAt: "2026-11-30T02:00:00.000Z",
    title: "旧标题",
    summary: "## 目标\n- 迁移摘要\n",
    summarizedTurns: 4,
    messages: SAMPLE,
  });

  const loaded = loadLatestSession(workspace);
  assert.equal(loaded.kind, "loaded");
  if (loaded.kind !== "loaded") return;
  assert.equal(loaded.title, "旧标题");
  assert.equal(loaded.summary, "## 目标\n- 迁移摘要");
  assert.equal(loaded.summarizedTurns, 4);
  assert.deepEqual(loaded.messages, SAMPLE);
});

test("损坏的旧文件：corrupt 降级、源文件不被覆盖、保留 .bak", () => {
  const legacyPath = writeLegacyFile({
    version: LEGACY_SESSION_VERSION,
    messages: [{ role: "tool", content: "没有 toolCallId" }],
  });
  const original = readFileSync(legacyPath, "utf8");

  const loaded = loadLatestSession(workspace);
  assert.equal(loaded.kind, "corrupt");
  if (loaded.kind !== "corrupt") return;
  assert.match(loaded.reason, /第 1 条消息结构无效/);

  // 源文件保留原样（不覆盖、不删除）；同时留下 .bak 副本。
  assert.equal(existsSync(legacyPath), true);
  assert.equal(readFileSync(legacyPath, "utf8"), original);
  assert.equal(readFileSync(resolveLegacyBackupPath(workspace), "utf8"), original);
  assert.deepEqual(listSessions(workspace).sessions, []);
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
  const saved = saveSession(workspace, "m", messages, {
    summary: state.summary,
    summarizedTurns: state.summarizedTurns,
  });
  assert.equal(saved.ok, true);
  if (!saved.ok) return;

  const reloaded = loadSessionById(workspace, saved.id);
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

test("续写已有会话：索引 messageCount 更新且不产生重复条目", () => {
  const id = savedSessionId();
  const longer: Message[] = [...SAMPLE, { role: "user", content: "再读一下 package.json" }];
  const second = saveSession(workspace, "m", longer, { id });
  assert.equal(second.ok, true);

  const { sessions } = listSessions(workspace);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]?.messageCount, longer.length);
});

test("会话 id 不合法时保存失败（不写文件）", () => {
  const result = saveSession(workspace, "m", SAMPLE, { id: "../../evil" });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.match(result.reason, /非法会话 id/);
  assert.equal(existsSync(resolveSessionsDir(workspace)), false);
});

test("原子写：保存后 sessions/ 里只有会话文件与 index.json", () => {
  const id = savedSessionId();
  const names = readdirSync(resolveSessionsDir(workspace)).sort();
  assert.deepEqual(names, [`${id}.json`, "index.json"]);
  const raw = readFileSync(resolveSessionFilePath(workspace, id), "utf8");
  assert.doesNotThrow(() => JSON.parse(raw) as unknown);
  assert.equal(raw.endsWith("\n"), true);
});

test("保存成功返回派生标题（供 UI header 展示）", () => {
  const result = saveSession(workspace, "m", SAMPLE);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.title, deriveTitle(SAMPLE));
});

test("索引一致时 listSessions 仍探测文件：损坏条目带 corrupt，修复后消失且不落盘", () => {
  const first = saveSession(workspace, "m", SAMPLE);
  const second = saveSession(workspace, "m", [{ role: "user", content: "第二个会话" }]);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  if (!first.ok || !second.ok) return;

  // 先列一次：此时索引与目录一致，走 cached 分支也不应误报损坏。
  const healthy = listSessions(workspace);
  assert.equal(healthy.sessions.every((entry) => entry.corrupt === undefined), true);

  writeFileSync(resolveSessionFilePath(workspace, second.id), "{ 坏 json", "utf8");
  const broken = listSessions(workspace);
  const brokenEntry = broken.sessions.find((entry) => entry.id === second.id);
  assert.equal(brokenEntry?.corrupt, "会话文件损坏或无法读取。");
  assert.equal(broken.sessions.find((entry) => entry.id === first.id)?.corrupt, undefined);

  // 损坏标记只是运行时信息，index.json 里不能出现。
  const indexRaw = readFileSync(resolveIndexPath(workspace), "utf8");
  assert.equal(indexRaw.includes("corrupt"), false);

  // 修复文件后标记消失。
  const repaired = saveSession(workspace, "m", SAMPLE, { id: second.id });
  assert.equal(repaired.ok, true);
  const after = listSessions(workspace);
  assert.equal(after.sessions.find((entry) => entry.id === second.id)?.corrupt, undefined);
});
