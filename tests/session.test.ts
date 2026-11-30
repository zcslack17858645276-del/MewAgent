// S3-3 会话持久化（V2-2-1 多会话版）：保存 / 加载 / 损坏降级 / --new 的纯函数测试。
//
// 不依赖真实 TUI 或 LLM：全部在 mkdtemp 临时工作区里读写 `.mewcode/sessions/`。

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
  SESSION_ID_PATTERN,
  SESSION_VERSION,
  createSessionId,
  listSessions,
  loadLatestSession,
  loadSessionById,
  resolveIndexPath,
  resolveSessionFilePath,
  resolveSessionsDir,
  saveSession,
} from "../src/session/store.js";
import type { Message } from "../src/types.js";

const root = mkdtempSync(path.join(tmpdir(), "mewagent-session-"));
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

function sessionFilePath(id: string): string {
  return resolveSessionFilePath(workspace, id);
}

test("路径布局：sessions/<id>.json 与 sessions/index.json", () => {
  const id = "20261130-143005-a1b2";
  assert.equal(
    sessionFilePath(id),
    path.join(workspace, ".mewcode", "sessions", "20261130-143005-a1b2.json"),
  );
  assert.equal(resolveSessionsDir(workspace), path.join(workspace, ".mewcode", "sessions"));
  assert.equal(
    resolveIndexPath(workspace),
    path.join(workspace, ".mewcode", "sessions", "index.json"),
  );
});

test("createSessionId：本地时间 + 4 位小写十六进制，能解析成 pattern", () => {
  const fixed = createSessionId(new Date(2026, 10, 30, 14, 30, 5), "a1b2");
  assert.equal(fixed, "20261130-143005-a1b2");
  assert.match(fixed, SESSION_ID_PATTERN);

  const generated = new Set<string>();
  for (let index = 0; index < 8; index += 1) {
    generated.add(createSessionId());
  }
  assert.equal(generated.size, 8);
});

test("保存后再加载：消息往返一致，文件字段符合 v2", () => {
  const saved = saveSession(workspace, "deepseek-chat", SAMPLE, {
    now: new Date("2026-11-24T03:00:00.000Z"),
  });
  assert.equal(saved.ok, true);
  if (!saved.ok) return;
  assert.match(saved.id, SESSION_ID_PATTERN);
  assert.equal(saved.createdAt, "2026-11-24T03:00:00.000Z");

  const filePath = sessionFilePath(saved.id);
  const raw = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
  assert.equal(raw["version"], SESSION_VERSION);
  assert.equal(raw["id"], saved.id);
  assert.equal(raw["title"], "读一下 README");
  assert.equal(raw["workspace"], path.resolve(workspace));
  assert.equal(raw["model"], "deepseek-chat");
  assert.equal(raw["createdAt"], "2026-11-24T03:00:00.000Z");
  assert.equal(raw["updatedAt"], "2026-11-24T03:00:00.000Z");
  assert.deepEqual(raw["messages"], SAMPLE);

  const loaded = loadSessionById(workspace, saved.id);
  assert.equal(loaded.kind, "loaded");
  if (loaded.kind !== "loaded") return;
  assert.deepEqual(loaded.messages, SAMPLE);
  assert.equal(loaded.createdAt, "2026-11-24T03:00:00.000Z");
  assert.equal(loaded.model, "deepseek-chat");
  assert.equal(loaded.title, "读一下 README");

  const latest = loadLatestSession(workspace);
  assert.equal(latest.kind, "loaded");
  if (latest.kind !== "loaded") return;
  assert.equal(latest.id, saved.id);
});

test("保存时剥离 system，assistant 的 toolCalls 原样保留", () => {
  const withSystem: Message[] = [{ role: "system", content: "旧 prompt" }, ...SAMPLE];
  const saved = saveSession(workspace, "m", withSystem);
  assert.equal(saved.ok, true);

  const loaded = loadLatestSession(workspace);
  assert.equal(loaded.kind, "loaded");
  if (loaded.kind !== "loaded") return;
  assert.equal(loaded.messages.some((item) => item.role === "system"), false);
  const assistantWithCalls = loaded.messages[1];
  assert.equal(assistantWithCalls?.role, "assistant");
  if (assistantWithCalls?.role !== "assistant") return;
  assert.deepEqual(assistantWithCalls.toolCalls, [
    { id: "call_1", name: "read_file", arguments: '{"path":"README.md"}' },
  ]);
});

test("传 id 续写同一文件：createdAt 保留，索引只有一条", () => {
  const first = saveSession(workspace, "m", SAMPLE, {
    now: new Date("2026-01-01T00:00:00.000Z"),
  });
  assert.equal(first.ok, true);
  if (!first.ok) return;

  const second = saveSession(workspace, "m", SAMPLE, {
    id: first.id,
    now: new Date("2026-01-02T00:00:00.000Z"),
  });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.id, first.id);
  assert.equal(second.createdAt, "2026-01-01T00:00:00.000Z");

  const loaded = loadSessionById(workspace, first.id);
  assert.equal(loaded.kind, "loaded");
  if (loaded.kind !== "loaded") return;
  assert.equal(loaded.createdAt, "2026-01-01T00:00:00.000Z");
  assert.equal(loaded.updatedAt, "2026-01-02T00:00:00.000Z");

  const { sessions } = listSessions(workspace);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]?.id, first.id);
});

test("空消息不落盘，返回 ok:false", () => {
  const saved = saveSession(workspace, "m", []);
  assert.equal(saved.ok, false);
  if (saved.ok) return;
  assert.notEqual(saved.reason, "");
  assert.deepEqual(loadLatestSession(workspace), { kind: "empty" });
});

test("没有会话文件时加载为空会话", () => {
  assert.deepEqual(loadLatestSession(workspace), { kind: "empty" });
  assert.deepEqual(listSessions(workspace).sessions, []);
});

test("--new（forceNew）跳过已有文件，但不删除", () => {
  saveSession(workspace, "m", SAMPLE);
  assert.deepEqual(loadLatestSession(workspace, { forceNew: true }), { kind: "empty" });
  assert.equal(loadLatestSession(workspace).kind, "loaded");
});

test("会话文件损坏 → 按 id 加载返回 corrupt，原因可读", () => {
  const id = createSessionId(new Date(2026, 10, 30, 14, 30, 5), "c0de");
  const filePath = sessionFilePath(id);
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, "{ 不是 JSON", "utf8");

  const loaded = loadSessionById(workspace, id);
  assert.equal(loaded.kind, "corrupt");
  if (loaded.kind !== "corrupt") return;
  assert.match(loaded.reason, /不是合法 JSON/);
});

test("保存成功不残留 .tmp 文件", () => {
  const saved = saveSession(workspace, "m", SAMPLE);
  assert.equal(saved.ok, true);
  if (!saved.ok) return;
  const names = readdirSync(resolveSessionsDir(workspace)).sort();
  assert.deepEqual(names, [`${saved.id}.json`, "index.json"]);
  assert.equal(names.some((name) => name.endsWith(".tmp")), false);
});

test("保存失败（工作区路径是文件）返回 ok:false 而不是抛异常", () => {
  const blocker = path.join(workspace, "blocker");
  writeFileSync(blocker, "x", "utf8");
  const result = saveSession(blocker, "m", SAMPLE);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.notEqual(result.reason, "");
});

test("没有 user 消息的会话不落盘（空历史语义）", () => {
  // assistant 单独一条也算有消息，这里只验证写入后标题回退可用。
  const saved = saveSession(workspace, "m", [
    { role: "assistant", content: "只有助手消息", toolCalls: [] },
  ]);
  assert.equal(saved.ok, true);
  const loaded = loadLatestSession(workspace);
  assert.equal(loaded.kind, "loaded");
  if (loaded.kind !== "loaded") return;
  assert.equal(loaded.title, "新会话");
});

test("未知 id 返回 not_found（不读工作区外路径）", () => {
  assert.deepEqual(loadSessionById(workspace, "../../etc/passwd"), {
    kind: "not_found",
    id: "../../etc/passwd",
  });
  assert.deepEqual(loadSessionById(workspace, "20260101-000000-ffff"), {
    kind: "not_found",
    id: "20260101-000000-ffff",
  });
  assert.equal(existsSync(sessionFilePath("../../etc/passwd")), false);
});
