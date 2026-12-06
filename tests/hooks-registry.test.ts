import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

import type { HookDefinition } from "../src/hooks/config.js";
import { HookedToolRegistry, parseHookArguments, type HookNotice } from "../src/tools/hooked-registry.js";
import { ToolRegistry } from "../src/tools/registry.js";
import type { ToolCall } from "../src/types.js";

const dir = mkdtempSync(path.join(tmpdir(), "mewcode-hooks-registry-"));
after(() => {
  rmSync(dir, { recursive: true, force: true });
});

let scriptIndex = 0;

const makeScript = (body: string): string => {
  scriptIndex += 1;
  const file = path.join(dir, `hook-${scriptIndex}.mjs`);
  writeFileSync(file, body, "utf8");
  return `node "${file}"`;
};

const hook = (command: string, event: HookDefinition["event"] = "before_tool", match?: string): HookDefinition => ({
  event,
  command,
  ...(match === undefined ? {} : { match }),
  source: "user",
  path: path.join(dir, "hooks.json"),
});

/** 每次调用往共享日志追加一行，用来断言顺序。 */
const appendScript = (label: string, stream: "stdout" | "stderr" = "stdout"): string =>
  makeScript(
    `import { appendFileSync } from "node:fs";\n` +
      `appendFileSync(${JSON.stringify(path.join(dir, "order.log"))}, ${JSON.stringify(`${label}\n`)});\n` +
      (stream === "stdout" ? `process.stdout.write("${label} output\\n");` : ""),
  );

const call = (name: string, args: Record<string, unknown> = { path: "a.ts" }): ToolCall => ({
  id: "call-1",
  name,
  arguments: JSON.stringify(args),
});

interface Counter {
  runs: number;
}

const makeRegistry = (counter: Counter): ToolRegistry =>
  new ToolRegistry([
    {
      name: "write",
      description: "写文件（测试桩）",
      parameters: { type: "object", properties: { path: { type: "string" } } },
      readOnly: false,
      run: async (args) => {
        counter.runs += 1;
        appendFileSync(path.join(dir, "order.log"), "tool\n");
        return { ok: true, output: `wrote ${String(args["path"] ?? "")}` };
      },
    },
  ]);

const resetLog = (): void => {
  rmSync(path.join(dir, "order.log"), { force: true });
};

const readLog = (): string[] =>
  readFileSync(path.join(dir, "order.log"), "utf8").trim().split(/\r?\n/u);

describe("Hook 工具接线", () => {
  it("没有 hook 时与底层注册表行为一致", async () => {
    const counter: Counter = { runs: 0 };
    const base = makeRegistry(counter);
    const hooked = new HookedToolRegistry(base, []);
    const result = await hooked.run(call("write"), { workspace: dir });
    assert.deepEqual(result, { ok: true, output: "wrote a.ts" });
    assert.equal(counter.runs, 1);
  });

  it("按 before → 工具 → after 顺序执行", async () => {
    resetLog();
    const counter: Counter = { runs: 0 };
    const hooks = [hook(appendScript("before")), hook(appendScript("after"), "after_tool")];
    const hooked = new HookedToolRegistry(makeRegistry(counter), hooks);
    const result = await hooked.run(call("write"), { workspace: dir });
    assert.equal(result.ok, true);
    assert.deepEqual(readLog(), ["before", "tool", "after"]);
  });

  it("before_tool 退出码 2 时工具不执行，原因回填给模型", async () => {
    resetLog();
    const counter: Counter = { runs: 0 };
    const command = makeScript('process.stderr.write("路径不允许写入\\n"); process.exit(2);');
    const notices: HookNotice[] = [];
    const hooked = new HookedToolRegistry(makeRegistry(counter), [hook(command)], {
      onNotice: (notice) => notices.push(notice),
    });
    const result = await hooked.run(call("write"), { workspace: dir });
    assert.equal(result.ok, false);
    assert.match(result.output, /^Error: Hook 阻止了工具调用 write：路径不允许写入/u);
    assert.equal(counter.runs, 0);
    assert.equal(existsSync(path.join(dir, "order.log")), false);
    assert.equal(notices[0]?.kind, "blocked");
    assert.match(notices[0]?.text ?? "", /Hook 阻止了工具 write/u);
  });

  it("match 不匹配时不启动脚本，工具照常执行", async () => {
    resetLog();
    const counter: Counter = { runs: 0 };
    const hooked = new HookedToolRegistry(makeRegistry(counter), [hook(appendScript("never"), "before_tool", "^edit$")]);
    const result = await hooked.run(call("write"), { workspace: dir });
    assert.equal(result.ok, true);
    assert.deepEqual(readLog(), ["tool"]);
  });

  it("after_tool 能拿到工具的 ok 与输出", async () => {
    resetLog();
    const capture = path.join(dir, "after.json");
    const command = makeScript(
      `import { writeFileSync } from "node:fs";\n` +
        `let input = ""; process.stdin.on("data", (chunk) => (input += chunk)); process.stdin.on("end", () => {\n` +
        `  const payload = JSON.parse(input);\n` +
        `  writeFileSync(${JSON.stringify(capture)}, JSON.stringify(payload.result));\n` +
        `});`,
    );
    const counter: Counter = { runs: 0 };
    const hooked = new HookedToolRegistry(makeRegistry(counter), [hook(command, "after_tool")]);
    await hooked.run(call("write"), { workspace: dir });
    const captured = JSON.parse(readFileSync(capture, "utf8")) as { ok: boolean; output: string };
    assert.deepEqual(captured, { ok: true, output: "wrote a.ts" });
  });

  it("hook 失败只告警，不影响工具结果", async () => {
    resetLog();
    const counter: Counter = { runs: 0 };
    const command = makeScript('process.stderr.write("lint 失败"); process.exit(1);');
    const notices: HookNotice[] = [];
    const hooked = new HookedToolRegistry(makeRegistry(counter), [hook(command)], {
      onNotice: (notice) => notices.push(notice),
    });
    const result = await hooked.run(call("write"), { workspace: dir });
    assert.equal(result.ok, true);
    assert.equal(counter.runs, 1);
    assert.equal(notices.length, 1);
    assert.equal(notices[0]?.kind, "warning");
    assert.match(notices[0]?.text ?? "", /Hook 告警：before_tool 退出码 1——lint 失败/u);
  });

  it("成功的 hook 输出会变成一条 info 提示", async () => {
    resetLog();
    const counter: Counter = { runs: 0 };
    const notices: HookNotice[] = [];
    const hooked = new HookedToolRegistry(makeRegistry(counter), [hook(appendScript("before"))], {
      onNotice: (notice) => notices.push(notice),
    });
    await hooked.run(call("write"), { workspace: dir });
    assert.equal(notices.length, 1);
    assert.equal(notices[0]?.kind, "info");
    assert.equal(notices[0]?.text, "Hook before_tool：before output");
  });

  it("withoutHooks 返回底层注册表，绕过钩子", async () => {
    resetLog();
    const counter: Counter = { runs: 0 };
    const base = makeRegistry(counter);
    const hooked = new HookedToolRegistry(base, [hook(appendScript("before"))]);
    assert.equal(hooked.withoutHooks(), base);
    await hooked.withoutHooks().run(call("write"), { workspace: dir });
    assert.deepEqual(readLog(), ["tool"]);
  });

  it("未知工具不触发 hook，返回底层错误", async () => {
    resetLog();
    const counter: Counter = { runs: 0 };
    const hooked = new HookedToolRegistry(makeRegistry(counter), [hook(appendScript("never"))]);
    const result = await hooked.run(call("missing"), { workspace: dir });
    assert.equal(result.ok, false);
    assert.match(result.output, /未知工具/u);
    assert.equal(existsSync(path.join(dir, "order.log")), false);
  });

  it("参数解析：JSON 对象转成对象，坏 JSON 原样传字符串", () => {
    assert.deepEqual(parseHookArguments('{"path":"a.ts"}'), { path: "a.ts" });
    assert.equal(parseHookArguments("{bad"), "{bad");
    assert.deepEqual(parseHookArguments(""), {});
    assert.deepEqual(parseHookArguments("[1,2]"), "[1,2]");
  });
});
