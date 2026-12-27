import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { main } from "../src/index.js";
import type { FetchLike } from "../src/llm/openai.js";
import type { StartTuiOptions } from "../src/ui/start-tui.js";

export function reply(content = "完成", usage?: { prompt_tokens: number; completion_tokens: number }) {
  return frame({ content }, usage);
}

export function toolReply(name: string, args: Record<string, unknown>, id = "call_1", usage?: { prompt_tokens: number; completion_tokens: number }) {
  return frame({ tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] }, usage);
}

function frame(delta: unknown, usage?: unknown) {
  const data = JSON.stringify({ choices: [{ delta }], usage });
  return new Response(`data: ${data}\n\ndata: [DONE]\n\n`);
}

/** 捕获 CLI 的实际交互回调，所有请求只走内存中的测试服务。 */
export async function captureTui(t: TestContext, fetchImpl: FetchLike, workspace?: string, argv: string[] = []) {
  const root = mkdtempSync(path.join(tmpdir(), "mewagent-tui-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = workspace ?? root;
  let tui: StartTuiOptions | undefined;
  let error = "";
  const code = await main(argv, {
    cwd, stdinIsTTY: true, stdoutIsTTY: true,
    env: {
      MEWCODE_HOME: path.join(root, "home"), MEWCODE_MODEL: "A", MEWCODE_API_KEY: "fixture",
      MEWCODE_BASE_URL: "https://fixture.invalid", MEWCODE_RETRY_MAX: "0",
    },
    loadDotEnv: () => {}, write: () => {}, writeError: (text) => { error += text; },
    startTui: async (options) => { tui = options; }, fetchImpl,
  });
  assert.equal(code, 0, error);
  assert.ok(tui);
  return tui;
}

export const turnOptions = () => ({ signal: new AbortController().signal, emit: () => {} });
