import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

import {
  HOOKS_FILE_NAME,
  isHooksEnabled,
  isProjectHooksEnabled,
  loadHooks,
  parseHooksConfig,
  resolveHooksPath,
  type HookDefinition,
} from "../src/hooks/config.js";
import { hookFailureWarnings, runHook, runHooks, selectHooks, type HookPayload } from "../src/hooks/runner.js";

const workspace = path.join(tmpdir(), "mewcode-hooks-workspace");
const userDir = path.join(tmpdir(), "mewcode-hooks-user");

const hooksFile = (scope: "user" | "project"): string =>
  resolveHooksPath(scope, workspace, { MEWCODE_HOME: userDir });

const loadWithFiles = (files: Record<string, string>, env: Record<string, string | undefined> = {}) => {
  const paths = new Set(Object.keys(files));
  return loadHooks({
    workspace,
    env: { MEWCODE_HOME: userDir, ...env },
    readFile: (filePath) => {
      const text = files[filePath];
      if (text === undefined) throw new Error(`unexpected read: ${filePath}`);
      return text;
    },
    existsSync: (filePath) => paths.has(filePath),
  });
};

const validConfig = JSON.stringify({
  hooks: {
    before_tool: [{ match: "^(write|edit)$", command: "node check.mjs" }],
    session_end: [{ command: "node done.mjs", timeoutMs: 1000 }],
  },
});

describe("Hook 配置：加载与校验", () => {
  it("加载用户级 hooks.json，保留事件与顺序", () => {
    const result = loadWithFiles({ [hooksFile("user")]: validConfig });
    assert.equal(result.enabled, true);
    assert.equal(result.hooks.length, 2);
    assert.deepEqual(
      result.hooks.map((hook) => [hook.event, hook.command, hook.match, hook.source]),
      [
        ["before_tool", "node check.mjs", "^(write|edit)$", "user"],
        ["session_end", "node done.mjs", undefined, "user"],
      ],
    );
    assert.equal(result.notice, "Hook：已加载 2 个");
    assert.deepEqual(result.warnings, []);
  });

  it("hooks.json 带 UTF-8 BOM 时仍能解析（Windows 记事本/PowerShell 常见）", () => {
    const result = loadWithFiles({ [hooksFile("user")]: "\uFEFF" + validConfig });
    assert.equal(result.hooks.length, 2);
    assert.deepEqual(result.warnings, []);
  });

  it("没有配置文件时不报错、不加载", () => {
    const result = loadWithFiles({});
    assert.equal(result.enabled, true);
    assert.equal(result.hooks.length, 0);
    assert.equal(result.notice, undefined);
  });

  it("MEWCODE_HOOKS=0 时完全不读文件", () => {
    let reads = 0;
    const result = loadHooks({
      workspace,
      env: { MEWCODE_HOME: userDir, MEWCODE_HOOKS: "0" },
      readFile: () => {
        reads += 1;
        return validConfig;
      },
      existsSync: () => true,
    });
    assert.equal(result.enabled, false);
    assert.equal(result.hooks.length, 0);
    assert.equal(reads, 0);
    assert.equal(isHooksEnabled({ MEWCODE_HOOKS: "off" }), false);
    assert.equal(isHooksEnabled({}), true);
  });

  it("坏 JSON 只降级为 notice", () => {
    const result = loadWithFiles({ [hooksFile("user")]: "{ nope" });
    assert.equal(result.hooks.length, 0);
    assert.match(result.notice ?? "", /不是合法 JSON/);
  });

  it("未知 event 给出可读错误", () => {
    const result = loadWithFiles({
      [hooksFile("user")]: JSON.stringify({ hooks: { git_push: [{ command: "echo" }] } }),
    });
    assert.match(result.notice ?? "", /未知 event git_push（支持 session_start \/ before_tool \/ after_tool \/ session_end）/);
  });

  it("缺 command、非法 timeoutMs、非法 match 都有原因", () => {
    const result = loadWithFiles({
      [hooksFile("user")]: JSON.stringify({
        hooks: {
          before_tool: [{ match: "write" }, { command: "x", timeoutMs: "1000" }, { command: "y", match: "([a-z" }],
        },
      }),
    });
    assert.equal(result.hooks.length, 0);
    const notice = result.notice ?? "";
    assert.match(notice, /command 必须是非空字符串/);
    assert.match(notice, /timeoutMs 必须是 1–120000 的整数/);
    assert.match(notice, /match 不是合法正则/);
  });

  it("顶层多余字段会被拒绝", () => {
    const parsed = parseHooksConfig(JSON.stringify({ hooks: {}, version: 1 }));
    assert.equal(parsed.hooks.length, 0);
    assert.match(parsed.problems.join("；"), /顶层只允许 hooks 字段/);
  });

  it("也接受顶层直接写事件的简写形式", () => {
    const parsed = parseHooksConfig(JSON.stringify({ session_start: [{ command: "node hello.mjs" }] }));
    assert.equal(parsed.hooks.length, 1);
    assert.equal(parsed.hooks[0]?.event, "session_start");
  });

  it("项目级默认不加载，开启后合并并有警告", () => {
    const files = {
      [hooksFile("user")]: validConfig,
      [hooksFile("project")]: JSON.stringify({ hooks: { after_tool: [{ command: "node after.mjs" }] } }),
    };
    const disabled = loadWithFiles(files);
    assert.equal(disabled.hooks.length, 2);
    assert.deepEqual(disabled.warnings, []);
    assert.equal(isProjectHooksEnabled({}), false);

    const enabled = loadWithFiles(files, { MEWCODE_PROJECT_HOOKS: "1" });
    assert.equal(enabled.hooks.length, 3);
    assert.equal(enabled.hooks[2]?.source, "project");
    assert.equal(enabled.warnings.length, 1);
    assert.match(enabled.warnings[0] ?? "", /已启用项目级扩展（来源：.*hooks\.json），内容随仓库分发，请确认可信/);
  });

  it("文件路径符合目录约定", () => {
    assert.equal(hooksFile("user"), path.join(userDir, HOOKS_FILE_NAME));
    assert.equal(hooksFile("project"), path.join(workspace, ".mewcode", HOOKS_FILE_NAME));
  });
});

// ---------------------------------------------------------------------------
// 执行器：用真实 node 脚本跑，验证 stdin/stdout/stderr/超时/截断/拦截语义。
// ---------------------------------------------------------------------------

const dir = mkdtempSync(path.join(tmpdir(), "mewcode-hooks-run-"));
let scriptIndex = 0;

const makeScript = (body: string): string => {
  scriptIndex += 1;
  const file = path.join(dir, `hook-${scriptIndex}.mjs`);
  writeFileSync(file, body, "utf8");
  return `node "${file}"`;
};

const hook = (command: string, event: HookDefinition["event"] = "before_tool"): HookDefinition => ({
  event,
  command,
  source: "user",
  path: path.join(dir, "hooks.json"),
});

const toolPayload = (name = "write"): HookPayload => ({
  event: "before_tool",
  tool: { name, arguments: { file_path: "a.ts" } },
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("Hook 执行器", () => {
  it("把 payload 以 JSON 写进 stdin，退出码 0 视为成功", async () => {
    const command = makeScript(
      'let input = ""; process.stdin.on("data", (chunk) => (input += chunk)); process.stdin.on("end", () => { console.log(input.trim()); });',
    );
    const outcome = await runHook(hook(command), toolPayload());
    assert.equal(outcome.ok, true);
    assert.equal(outcome.blocked, false);
    assert.equal(outcome.code, 0);
    const received = JSON.parse(outcome.stdout) as { event: string; tool: { name: string } };
    assert.equal(received.event, "before_tool");
    assert.equal(received.tool.name, "write");
    assert.doesNotMatch(outcome.stdout, /MEWCODE_API_KEY|apiKey/);
  });

  it("before_tool 退出码 2 拦截并给出 stderr 原因", async () => {
    const command = makeScript('process.stderr.write("禁止写入该路径\\n"); process.exit(2);');
    const result = await runHooks([hook(command)], toolPayload());
    assert.equal(result.blocked, true);
    assert.equal(result.reason, "禁止写入该路径");
    assert.equal(result.outcomes[0]?.blocked, true);
  });

  it("退出码 2 但无 stderr 时给默认原因", async () => {
    const result = await runHooks([hook(makeScript("process.exit(2);"))], toolPayload());
    assert.equal(result.blocked, true);
    assert.match(result.reason ?? "", /脚本以退出码 2 结束但未输出原因/);
  });

  it("非 before_tool 事件的退出码 2 不拦截", async () => {
    const result = await runHooks([hook(makeScript("process.exit(2);"), "after_tool")], {
      event: "after_tool",
      tool: { name: "write", arguments: {} },
      result: { ok: true, output: "ok" },
    });
    assert.equal(result.blocked, false);
    assert.equal(result.outcomes[0]?.blocked, false);
  });

  it("退出码 1 只告警，不阻断", async () => {
    const command = makeScript('process.stderr.write("lint 失败"); process.exit(1);');
    const result = await runHooks([hook(command)], toolPayload());
    assert.equal(result.blocked, false);
    assert.equal(result.outcomes[0]?.ok, false);
    const warnings = hookFailureWarnings(result);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? "", /Hook 告警：before_tool 退出码 1——lint 失败/);
  });

  it("超时会终止脚本并标记 timedOut", async () => {
    const command = makeScript("setTimeout(() => {}, 5000);");
    const outcome = await runHook(hook(command), toolPayload(), { timeoutMs: 150 });
    assert.equal(outcome.timedOut, true);
    assert.equal(outcome.blocked, false);
    assert.ok(outcome.durationMs >= 100);
  });

  it("stdout/stderr 各截 2KB", async () => {
    const command = makeScript('process.stdout.write("x".repeat(6000)); process.stderr.write("y".repeat(6000));');
    const outcome = await runHook(hook(command), toolPayload());
    assert.equal(Buffer.byteLength(outcome.stdout, "utf8") <= 2048, true);
    assert.equal(Buffer.byteLength(outcome.stderr, "utf8") <= 2048, true);
    assert.equal(outcome.stdoutTruncated, true);
    assert.equal(outcome.stderrTruncated, true);
  });

  it("拦截原因超过 500 字会被截断", async () => {
    const command = makeScript('process.stderr.write("错".repeat(800)); process.exit(2);');
    const result = await runHooks([hook(command)], toolPayload());
    assert.equal(result.blocked, true);
    assert.equal((result.reason ?? "").length, 501);
    assert.equal((result.reason ?? "").endsWith("…"), true);
  });

  it("按 match 正则与事件筛选", () => {
    const writeOnly = hook("node write.mjs");
    const withMatch: HookDefinition = { ...writeOnly, match: "^(write|edit)$" };
    assert.deepEqual(selectHooks([withMatch], "before_tool", "write"), [withMatch]);
    assert.deepEqual(selectHooks([withMatch], "before_tool", "read"), []);
    assert.deepEqual(selectHooks([withMatch], "after_tool", "write"), []);
  });

  it("多个 hook 顺序执行，第一个拦截即整体 blocked", async () => {
    const first = makeScript('process.stderr.write("先拦"); process.exit(2);');
    const second = makeScript('console.log("second ran");');
    const result = await runHooks([hook(first), hook(second)], toolPayload());
    assert.equal(result.blocked, true);
    assert.equal(result.reason, "先拦");
    assert.equal(result.outcomes.length, 1);
  });
});
