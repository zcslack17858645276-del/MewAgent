// V4-1-1：自定义命令加载器的验收测试。
//
// 覆盖：用户级默认加载、项目级默认关/开关打开、`MEWCODE_COMMANDS=0` 全关、
// 名字非法、超过 8KB、坏 frontmatter、读失败/目录读失败、同名去重（项目级覆盖用户级）、
// 排序与 `description` 缺省。

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  COMMAND_DIR_NAME,
  COMMAND_MAX_BYTES,
  expandCommandTemplate,
  isCommandsEnabled,
  isProjectCommandsEnabled,
  loadCustomCommands,
} from "../src/commands/custom.js";

interface Sandbox {
  readonly workspace: string;
  readonly home: string;
  readonly env: NodeJS.ProcessEnv;
}

function makeSandbox(env: NodeJS.ProcessEnv = {}): Sandbox {
  const root = mkdtempSync(path.join(tmpdir(), "mewagent-commands-"));
  const workspace = path.join(root, "workspace");
  const home = path.join(root, "home");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(home, { recursive: true });
  return { workspace, home, env };
}

function commandPath(sandbox: Sandbox, source: "user" | "project", fileName: string): string {
  const base =
    source === "user"
      ? path.join(sandbox.home, COMMAND_DIR_NAME)
      : path.join(sandbox.workspace, ".mewcode", COMMAND_DIR_NAME);
  mkdirSync(base, { recursive: true });
  return path.join(base, fileName);
}

function writeCommand(sandbox: Sandbox, source: "user" | "project", fileName: string, text: string): void {
  writeFileSync(commandPath(sandbox, source, fileName), text, "utf8");
}

test("用户级命令默认加载，按名字排序且 description 可为空", () => {
  const sandbox = makeSandbox();
  writeCommand(sandbox, "user", "review.md", "---\ndescription: 审查改动\n---\n请审查：$ARGUMENTS");
  writeCommand(sandbox, "user", "bugfix.md", "修 bug：$1");

  const result = loadCustomCommands({ workspace: sandbox.workspace, env: sandbox.env, userConfigDir: sandbox.home });

  assert.equal(result.enabled, true);
  assert.deepEqual(
    result.commands.map((command) => command.name),
    ["bugfix", "review"],
  );
  assert.equal(result.commands[1]?.description, "审查改动");
  assert.equal(result.commands[0]?.description, "");
  assert.equal(result.commands[0]?.source, "user");
  assert.match(result.commands[0]?.body ?? "", /修 bug：\$1/);
});

test("项目级默认不加载；MEWCODE_PROJECT_COMMANDS=1 才加载", () => {
  const sandbox = makeSandbox();
  writeCommand(sandbox, "user", "review.md", "用户级正文");
  writeCommand(sandbox, "project", "deploy.md", "项目级正文");

  const disabled = loadCustomCommands({ workspace: sandbox.workspace, env: sandbox.env, userConfigDir: sandbox.home });
  assert.deepEqual(disabled.commands.map((command) => command.name), ["review"]);
  assert.match(disabled.notice ?? "", /项目级 commands\/ 存在但未启用/);

  const enabledEnv = { MEWCODE_PROJECT_COMMANDS: "1" };
  const enabled = loadCustomCommands({ workspace: sandbox.workspace, env: enabledEnv, userConfigDir: sandbox.home });
  assert.deepEqual(enabled.commands.map((command) => command.name), ["deploy", "review"]);
  assert.equal(enabled.commands[0]?.source, "project");
});

test("MEWCODE_COMMANDS=0 时完全跳过读取", () => {
  const sandbox = makeSandbox();
  writeCommand(sandbox, "user", "review.md", "正文");
  let listed = 0;
  const result = loadCustomCommands({
    workspace: sandbox.workspace,
    env: { MEWCODE_COMMANDS: "0" },
    userConfigDir: sandbox.home,
    listDir: () => {
      listed += 1;
      return [];
    },
  });
  assert.equal(result.enabled, false);
  assert.deepEqual(result.commands, []);
  assert.equal(listed, 0);
});

test("开关解析：只有明确的 0/false/off/no 关闭，项目级只有 1/true/on/yes 开启", () => {
  assert.equal(isCommandsEnabled({}), true);
  assert.equal(isCommandsEnabled({ MEWCODE_COMMANDS: "0" }), false);
  assert.equal(isCommandsEnabled({ MEWCODE_COMMANDS: " OFF " }), false);
  assert.equal(isProjectCommandsEnabled({}), false);
  assert.equal(isProjectCommandsEnabled({ MEWCODE_PROJECT_COMMANDS: "1" }), true);
  assert.equal(isProjectCommandsEnabled({ MEWCODE_PROJECT_COMMANDS: "yes" }), true);
});

test("文件名非法时跳过并汇总原因", () => {
  const sandbox = makeSandbox();
  writeCommand(sandbox, "user", "Review.md", "正文");
  writeCommand(sandbox, "user", "9lives.md", "正文");
  writeCommand(sandbox, "user", "ok.md", "正文");

  const result = loadCustomCommands({ workspace: sandbox.workspace, env: sandbox.env, userConfigDir: sandbox.home });

  assert.deepEqual(result.commands.map((command) => command.name), ["ok"]);
  assert.match(result.notice ?? "", /跳过 2 项/);
  assert.match(result.notice ?? "", /Review\.md：文件名不合规/);
});

test("超过 8KB 的命令文件被跳过并给出字节数", () => {
  const sandbox = makeSandbox();
  writeCommand(sandbox, "user", "big.md", "x".repeat(COMMAND_MAX_BYTES + 1));
  writeCommand(sandbox, "user", "small.md", "正常正文");

  const result = loadCustomCommands({ workspace: sandbox.workspace, env: sandbox.env, userConfigDir: sandbox.home });

  assert.deepEqual(result.commands.map((command) => command.name), ["small"]);
  assert.match(result.notice ?? "", /big\.md：超过 8KB/);
});

test("frontmatter 缺结束符或行不合法时跳过", () => {
  const sandbox = makeSandbox();
  writeCommand(sandbox, "user", "unclosed.md", "---\ndescription: x\n正文");
  writeCommand(sandbox, "user", "broken.md", "---\n这是非法行\n---\n正文");
  writeCommand(sandbox, "user", "empty.md", "---\ndescription: x\n---\n   ");

  const result = loadCustomCommands({ workspace: sandbox.workspace, env: sandbox.env, userConfigDir: sandbox.home });

  assert.deepEqual(result.commands, []);
  assert.match(result.notice ?? "", /unclosed\.md：frontmatter 缺少结束/);
  assert.match(result.notice ?? "", /broken\.md：frontmatter 行不合法/);
  assert.match(result.notice ?? "", /empty\.md：正文为空/);
});

test("未知 frontmatter 键被忽略，只取 description", () => {
  const sandbox = makeSandbox();
  writeCommand(
    sandbox,
    "user",
    "review.md",
    "---\nmodel: gpt\n  \ndescription: '报价审查'\n---\n正文 $ARGUMENTS",
  );

  const result = loadCustomCommands({ workspace: sandbox.workspace, env: sandbox.env, userConfigDir: sandbox.home });

  assert.equal(result.commands[0]?.description, "报价审查");
  assert.equal(result.commands[0]?.body, "正文 $ARGUMENTS");
});

test("单文件读失败不中断其它命令", () => {
  const sandbox = makeSandbox();
  writeCommand(sandbox, "user", "good.md", "正文");
  writeCommand(sandbox, "user", "locked.md", "正文");

  const result = loadCustomCommands({
    workspace: sandbox.workspace,
    env: sandbox.env,
    userConfigDir: sandbox.home,
    readFile: (filePath) => {
      if (filePath.endsWith("locked.md")) {
        throw new Error("EACCES: permission denied");
      }
      return "正文";
    },
  });

  assert.deepEqual(result.commands.map((command) => command.name), ["good"]);
  // 注入的 readFile 对 good.md 返回正文，locked.md 被跳过。
  assert.match(result.notice ?? "", /locked\.md：读取失败/);
});

test("目录读失败（非 ENOENT）只降级为一条原因", () => {
  const sandbox = makeSandbox();
  const result = loadCustomCommands({
    workspace: sandbox.workspace,
    env: sandbox.env,
    userConfigDir: sandbox.home,
    listDir: () => {
      throw new Error("EACCES: permission denied");
    },
  });

  assert.deepEqual(result.commands, []);
  assert.match(result.notice ?? "", /用户级命令目录读取失败/);
});

test("目录不存在时不报错也不产生 notice", () => {
  const sandbox = makeSandbox();
  const result = loadCustomCommands({ workspace: sandbox.workspace, env: sandbox.env, userConfigDir: sandbox.home });
  assert.deepEqual(result.commands, []);
  // 项目级目录不存在时不再提示开关，避免每次启动多一行无关说明。
  assert.equal(result.notice, undefined);
});

test("项目级同名命令覆盖用户级并提示", () => {
  const sandbox = makeSandbox();
  writeCommand(sandbox, "user", "review.md", "用户级");
  writeCommand(sandbox, "project", "review.md", "项目级");

  const result = loadCustomCommands({
    workspace: sandbox.workspace,
    env: { MEWCODE_PROJECT_COMMANDS: "1" },
    userConfigDir: sandbox.home,
  });

  assert.equal(result.commands.length, 1);
  assert.equal(result.commands[0]?.source, "project");
  assert.match(result.notice ?? "", /review：项目级覆盖用户级同名命令/);
});

test("非 .md 文件被忽略", () => {
  const sandbox = makeSandbox();
  writeCommand(sandbox, "user", "notes.txt", "正文");
  writeCommand(sandbox, "user", "real.md", "正文");

  const result = loadCustomCommands({ workspace: sandbox.workspace, env: sandbox.env, userConfigDir: sandbox.home });
  assert.deepEqual(result.commands.map((command) => command.name), ["real"]);
});

test("expandCommandTemplate：$ARGUMENTS 整行、$1..$9 按空白、无占位符时追加参数", () => {
  assert.equal(expandCommandTemplate("审查 $ARGUMENTS 的改动", ["src", "a.ts"]), "审查 src a.ts 的改动");
  assert.equal(expandCommandTemplate("$1 -> $2", ["a", "b"]), "a -> b");
  assert.equal(expandCommandTemplate("$2 / $9", ["a"]), " / ");
  assert.equal(expandCommandTemplate("只读检查", []), "只读检查");
  assert.equal(expandCommandTemplate("只读检查", ["src"]), "只读检查\n\nsrc");
});

test("expandCommandTemplate：参数里的 `$&`/`$1` 原样保留，不会被二次当作占位符", () => {
  assert.equal(expandCommandTemplate("$ARGUMENTS", ["a$&b$1c"]), "a$&b$1c");
});

test("expandCommandTemplate：占位符存在时不再追加参数（避免重复）", () => {
  assert.equal(expandCommandTemplate("前缀 $1", ["x"]), "前缀 x");
});
