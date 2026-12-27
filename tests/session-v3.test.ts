// V3-2-3 会话 v3：usage 汇总、v2→v3 升级留 .bak、v1 双跳、损坏/未知版本降级与索引重建。
//
// 全部在 mkdtemp 临时工作区里手写会话文件，不依赖真实 TUI / LLM。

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

import {
  EMPTY_SESSION_USAGE,
  PREVIOUS_SESSION_VERSION,
  SESSION_VERSION,
  listSessions,
  loadSessionById,
  resolveIndexPath,
  resolveLegacyBackupPath,
  resolveLegacySessionPath,
  resolveSessionBackupPath,
  resolveSessionFilePath,
  resolveSessionsDir,
  saveSession,
} from "../src/session/store.js";
import { captureTui, reply, turnOptions } from "./tui-fixture.js";
import type { Message } from "../src/types.js";

const root = mkdtempSync(path.join(tmpdir(), "mewagent-session-v3-"));
let workspace = "";

beforeEach(() => {
  workspace = mkdtempSync(path.join(root, "ws-"));
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

const SAMPLE: readonly Message[] = [
  { role: "user", content: "读一下 README" },
  { role: "assistant", content: "README 只有一行标题", toolCalls: [] },
];

const SESSION_ID = "20261204-120000-abcd";

function writeSessionsFile(content: unknown, id: string = SESSION_ID): string {
  const dir = resolveSessionsDir(workspace);
  mkdirSync(dir, { recursive: true });
  const filePath = resolveSessionFilePath(workspace, id);
  writeFileSync(filePath, JSON.stringify(content), "utf8");
  return filePath;
}

/** 0.2.0 时期的 v2 读取逻辑摘要：版本不等于 2 即判 corrupt。 */
function legacyV2LoadReason(filePath: string): string {
  const parsed = JSON.parse(readFileSync(filePath, "utf8")) as { version?: unknown };
  if (parsed["version"] !== PREVIOUS_SESSION_VERSION) {
    return `不支持的会话版本：${String(parsed["version"])}（期望 ${PREVIOUS_SESSION_VERSION}）。`;
  }
  return "loaded";
}

test("v3：保存带 usage 的会话，文件与读回都保留汇总", () => {
  const usage = { promptTokens: 120, completionTokens: 30, totalTokens: 150, estimatedTurns: 0 };
  const saved = saveSession(workspace, "deepseek-chat", SAMPLE, { usage });
  assert.equal(saved.ok, true);
  if (!saved.ok) {
    return;
  }

  const raw = JSON.parse(readFileSync(resolveSessionFilePath(workspace, saved.id), "utf8")) as Record<
    string,
    unknown
  >;
  assert.equal(raw["version"], SESSION_VERSION);
  assert.deepEqual(raw["usage"], usage);

  const loaded = loadSessionById(workspace, saved.id);
  assert.equal(loaded.kind, "loaded");
  if (loaded.kind !== "loaded") {
    return;
  }
  assert.deepEqual(loaded.usage, usage);
});

test("v2 → v3：读入即升级，写 .bak、usage 补零、摘要字段保留", () => {
  const filePath = writeSessionsFile({
    version: 2,
    id: SESSION_ID,
    title: "旧标题",
    workspace: path.resolve(workspace),
    model: "deepseek-chat",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T01:00:00.000Z",
    summary: "## 目标\n- 旧摘要",
    summarizedTurns: 4,
    messages: SAMPLE,
  });
  const original = readFileSync(filePath, "utf8");

  const loaded = loadSessionById(workspace, SESSION_ID);
  assert.equal(loaded.kind, "loaded");
  if (loaded.kind !== "loaded") {
    return;
  }
  assert.deepEqual(loaded.usage, EMPTY_SESSION_USAGE);
  assert.equal(loaded.summary, "## 目标\n- 旧摘要");
  assert.equal(loaded.summarizedTurns, 4);

  const migrated = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
  assert.equal(migrated["version"], SESSION_VERSION);
  assert.deepEqual(migrated["usage"], EMPTY_SESSION_USAGE);
  assert.equal(migrated["title"], "旧标题");

  const backupPath = resolveSessionBackupPath(workspace, SESSION_ID);
  assert.equal(existsSync(backupPath), true);
  assert.equal(readFileSync(backupPath, "utf8"), original);
});

test("v2 → v3：已存在的 .bak 不被覆盖（保住最早一次升级前内容）", () => {
  const filePath = writeSessionsFile({
    version: 2,
    id: SESSION_ID,
    title: "旧标题",
    workspace: path.resolve(workspace),
    model: "deepseek-chat",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T01:00:00.000Z",
    messages: SAMPLE,
  });
  const backupPath = resolveSessionBackupPath(workspace, SESSION_ID);
  writeFileSync(backupPath, "最早备份", "utf8");

  assert.equal(loadSessionById(workspace, SESSION_ID).kind, "loaded");
  assert.equal(readFileSync(backupPath, "utf8"), "最早备份");
  assert.equal((JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>)["version"], 3);
});

test("v1 单文件：双跳迁移到 v3，usage 为零，session.json.bak 保留原文", () => {
  const legacyPath = resolveLegacySessionPath(workspace);
  const original = JSON.stringify({ version: 1, model: "deepseek-chat", messages: SAMPLE });
  mkdirSync(path.dirname(legacyPath), { recursive: true });
  writeFileSync(legacyPath, original, "utf8");

  const listed = listSessions(workspace);
  assert.equal(listed.sessions.length, 1);
  const id = listed.sessions[0]?.id;
  assert.ok(id !== undefined && id !== "");

  const raw = JSON.parse(readFileSync(resolveSessionFilePath(workspace, id), "utf8")) as Record<
    string,
    unknown
  >;
  assert.equal(raw["version"], SESSION_VERSION);
  assert.deepEqual(raw["usage"], EMPTY_SESSION_USAGE);
  assert.equal(readFileSync(resolveLegacyBackupPath(workspace), "utf8"), original);
  assert.equal(existsSync(legacyPath), false);
});

test("损坏 JSON：返回可读原因，不改写现场文件", () => {
  const dir = resolveSessionsDir(workspace);
  mkdirSync(dir, { recursive: true });
  const filePath = resolveSessionFilePath(workspace, SESSION_ID);
  writeFileSync(filePath, "{ not json", "utf8");
  const loaded = loadSessionById(workspace, SESSION_ID);
  assert.equal(loaded.kind, "corrupt");
  if (loaded.kind !== "corrupt") {
    return;
  }
  assert.match(loaded.reason, /不是合法 JSON/);
  assert.equal(readFileSync(filePath, "utf8"), "{ not json");
});

test("未知版本：corrupt 且报「不支持的会话版本：4（期望 3）」，文件不动", () => {
  const content = { version: 4, id: SESSION_ID, messages: SAMPLE };
  const filePath = writeSessionsFile(content);
  const before = readFileSync(filePath, "utf8");

  const loaded = loadSessionById(workspace, SESSION_ID);
  assert.equal(loaded.kind, "corrupt");
  if (loaded.kind !== "corrupt") {
    return;
  }
  assert.equal(loaded.reason, "不支持的会话版本：4（期望 3）。");
  assert.equal(readFileSync(filePath, "utf8"), before);
});

test("反向读取：0.2.0 的 v2 逻辑读 v3 文件报「期望 2」，不崩溃也不删文件", () => {
  const saved = saveSession(workspace, "deepseek-chat", SAMPLE, { usage: EMPTY_SESSION_USAGE });
  assert.equal(saved.ok, true);
  if (!saved.ok) {
    return;
  }
  const filePath = resolveSessionFilePath(workspace, saved.id);

  assert.equal(legacyV2LoadReason(filePath), "不支持的会话版本：3（期望 2）。");
  assert.equal(existsSync(filePath), true);
});

test("索引重建：v2 文件不被升级也能列出，标题/时间与 messageCount 不变", () => {
  writeSessionsFile({
    version: 2,
    id: SESSION_ID,
    title: "旧标题",
    workspace: path.resolve(workspace),
    model: "deepseek-chat",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T01:00:00.000Z",
    messages: SAMPLE,
  });

  const listed = listSessions(workspace);
  assert.equal(listed.rebuilt, true);
  assert.deepEqual(
    listed.sessions.map((entry) => entry.id),
    [SESSION_ID],
  );
  const entry = listed.sessions[0];
  assert.equal(entry?.title, "旧标题");
  assert.equal(entry?.createdAt, "2026-12-01T00:00:00.000Z");
  assert.equal(entry?.updatedAt, "2026-12-01T01:00:00.000Z");
  assert.equal(entry?.messageCount, SAMPLE.length);
  assert.equal(existsSync(resolveIndexPath(workspace)), true);

  // 列表只读，不触发升级；真正加载时才升 v3。
  const raw = JSON.parse(readFileSync(resolveSessionFilePath(workspace, SESSION_ID), "utf8")) as Record<
    string,
    unknown
  >;
  assert.equal(raw["version"], 2);
});

test("usage 字段非法：corrupt 且原因可读", () => {
  writeSessionsFile({
    version: 3,
    id: SESSION_ID,
    title: "标题",
    workspace: path.resolve(workspace),
    model: "deepseek-chat",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T01:00:00.000Z",
    messages: SAMPLE,
    usage: { promptTokens: -1, completionTokens: 0, totalTokens: 0, estimatedTurns: 0 },
  });

  const loaded = loadSessionById(workspace, SESSION_ID);
  assert.equal(loaded.kind, "corrupt");
  if (loaded.kind !== "corrupt") {
    return;
  }
  assert.match(loaded.reason, /usage\.promptTokens 不是非负整数/);
});

test("v3 但缺 usage：可读，读回补空汇总", () => {
  writeSessionsFile({
    version: 3,
    id: SESSION_ID,
    title: "标题",
    workspace: path.resolve(workspace),
    model: "deepseek-chat",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T01:00:00.000Z",
    messages: SAMPLE,
  });

  const loaded = loadSessionById(workspace, SESSION_ID);
  assert.equal(loaded.kind, "loaded");
  if (loaded.kind !== "loaded") {
    return;
  }
  assert.deepEqual(loaded.usage, EMPTY_SESSION_USAGE);
  assert.deepEqual(readdirSync(resolveSessionsDir(workspace)).sort(), [`${SESSION_ID}.json`]);
});

const longHistory: Message[] = [
  { role: "user", content: "OLD-1" },
  { role: "assistant", content: "回答一", toolCalls: [] },
  { role: "user", content: "OLD-2" },
  { role: "assistant", content: "回答二", toolCalls: [] },
  { role: "user", content: "LAST-3" },
  { role: "assistant", content: "", toolCalls: [{ id: "read", name: "read_file", arguments: "{}" }] },
  { role: "tool", content: "文".repeat(2500) + "TOOL-END", toolCallId: "read" },
  { role: "assistant", content: "x".repeat(5000) + "ANSWER-END", toolCalls: [] },
];

test("/compact 同 ID 恢复完整历史，模型只见摘要与未覆盖原文，重复操作不重算", async (t) => {
  const bodies: string[] = [];
  const fetchImpl = async (_url: string, init: { body: string }) => {
    bodies.push(init.body);
    return reply("SUMMARY-" + bodies.length);
  };
  const tui = await captureTui(t, fetchImpl, workspace);
  const saved = tui.persistMessages?.(longHistory);
  assert.ok(saved);
  const result = await tui.slash?.("/compact", longHistory);
  assert.ok(result?.kind === "compact");
  assert.equal(tui.persistMessages?.(result.messages)?.id, saved.id);
  const loaded = loadSessionById(workspace, saved.id);
  assert.ok(loaded.kind === "loaded");
  assert.equal(loaded.messages.length, longHistory.length);
  assert.deepEqual(loaded.messages, longHistory);
  assert.equal(loaded.summarizedTurns, 1);
  assert.match(loaded.summary ?? "", /SUMMARY-1/);
  await tui.slash?.("/compact", longHistory);
  const resumed = await captureTui(t, fetchImpl, workspace, ["--resume", saved.id]);
  assert.deepEqual(resumed.initialMessages, longHistory);
  await resumed.slash?.("/model B", longHistory);
  await resumed.slash?.("/compact", longHistory);
  assert.equal(bodies.length, 1);
  const next = await resumed.runTurn([...longHistory, { role: "user", content: "NEXT" }], turnOptions());
  assert.doesNotMatch(bodies[1]!, /OLD-1/);
  assert.match(bodies[1]!, /SUMMARY-1.*OLD-2.*LAST-3.*TOOL-END.*ANSWER-END.*NEXT/);
  const second = await resumed.slash?.("/compact", next.messages);
  assert.ok(second?.kind === "compact");
  assert.equal(bodies.length, 3);
  assert.match(bodies[2]!, /SUMMARY-1.*OLD-2/);
  assert.doesNotMatch(bodies[2]!, /OLD-1|LAST-3/);
  resumed.persistMessages?.(second.messages);
  const updated = loadSessionById(workspace, saved.id);
  assert.ok(updated.kind === "loaded");
  assert.equal(updated.summarizedTurns, 2);
});

test("/compact 一至两轮不请求摘要，失败或取消保留完整记录", async (t) => {
  let count = 0;
  const tui = await captureTui(t, async () => { count++; return new Response("bad", { status: 400 }); }, workspace);
  for (const len of [2, 4]) assert.equal((await tui.slash?.("/compact", longHistory.slice(0, len)))?.kind, "message");
  assert.equal(count, 0);
  const saved = tui.persistMessages?.(longHistory);
  assert.ok(saved);
  assert.equal((await tui.slash?.("/compact", longHistory))?.kind, "message");
  assert.equal(count, 1);
  await assert.rejects(async () => tui.slash?.("/compact", longHistory, AbortSignal.abort()), { name: "AbortError" });
  const loaded = loadSessionById(workspace, saved.id);
  assert.ok(loaded.kind === "loaded");
  assert.deepEqual(loaded.messages, longHistory);
  assert.equal(loaded.summary, undefined);
});

test("/compact 期间清空会话，迟到的摘要不能写入新会话", async (t) => {
  let resolve!: (response: Response) => void;
  const pending = new Promise<Response>((done) => { resolve = done; });
  const tui = await captureTui(t, async () => pending, workspace);
  const compact = tui.slash?.("/compact", longHistory);
  await tui.slash?.("/clear", []);
  resolve(reply("stale"));
  assert.equal((await compact)?.kind, "message");
  const saved = tui.persistMessages?.(SAMPLE);
  assert.ok(saved);
  const loaded = loadSessionById(workspace, saved.id);
  assert.ok(loaded.kind === "loaded");
  assert.equal(loaded.summary, undefined);
});

test("手动摘要返回空白但有用量，直接恢复时保留旧摘要、原文和新增用量", async (t) => {
  const history: Message[] = [...longHistory, { role: "user", content: "four" }];
  const saved = saveSession(workspace, "A", history, { summary: "previous", summarizedTurns: 1 });
  assert.ok(saved.ok);
  const tui = await captureTui(t, async () => reply(" ", { prompt_tokens: 11, completion_tokens: 9 }),
    workspace, ["--resume", saved.id]);
  assert.equal((await tui.slash?.("/compact", history))?.kind, "message");
  const loaded = loadSessionById(workspace, saved.id);
  assert.ok(loaded.kind === "loaded");
  assert.equal(loaded.summary, "previous");
  assert.equal(loaded.summarizedTurns, 1);
  assert.deepEqual(loaded.messages, history);
  assert.equal(loaded.usage?.totalTokens, 20);
});
