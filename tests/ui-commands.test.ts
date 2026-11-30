import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  parseSlash,
  SLASH_COMMAND_NAMES,
  SLASH_HELP_TEXT,
} from "../src/ui/commands.js";

describe("parseSlash：非命令输入", () => {
  it("不以 ASCII / 开头的行都按普通消息（返回 undefined）", () => {
    const inputs = [
      "",
      "   ",
      "你好",
      "hello /help",
      " /help", // 前导空格：整行不以 / 开头
      "\t/help",
      "😀/help",
      "／help", // 全角斜杠不是命令
    ];
    for (const input of inputs) {
      assert.equal(parseSlash(input), undefined, `input=${JSON.stringify(input)}`);
    }
  });

  it("普通消息里出现 /clear 也不算命令", () => {
    assert.equal(parseSlash("请先 /clear 再继续"), undefined);
    assert.equal(parseSlash("为什么 /model 没生效？"), undefined);
  });
});

describe("parseSlash：/help", () => {
  it("无参数", () => {
    assert.deepEqual(parseSlash("/help"), { kind: "help", args: [] });
  });

  it("大小写不敏感", () => {
    assert.deepEqual(parseSlash("/HELP"), { kind: "help", args: [] });
    assert.deepEqual(parseSlash("/Help"), { kind: "help", args: [] });
  });

  it("多余空格被折叠、尾部空白被忽略", () => {
    assert.deepEqual(parseSlash("/help   "), { kind: "help", args: [] });
    assert.deepEqual(parseSlash("/  help"), { kind: "help", args: [] });
  });

  it("多余参数原样保留（执行层决定是否忽略）", () => {
    assert.deepEqual(parseSlash("/help extra"), { kind: "help", args: ["extra"] });
    assert.deepEqual(parseSlash("/help   a\t b"), { kind: "help", args: ["a", "b"] });
  });
});

describe("parseSlash：/clear", () => {
  it("无参数与带参数都有确定结果", () => {
    assert.deepEqual(parseSlash("/clear"), { kind: "clear", args: [] });
    assert.deepEqual(parseSlash("/clear now"), { kind: "clear", args: ["now"] });
  });
});

describe("parseSlash：/model", () => {
  it("无参数（查看当前模型）", () => {
    assert.deepEqual(parseSlash("/model"), { kind: "model", args: [] });
  });

  it("带模型名", () => {
    assert.deepEqual(parseSlash("/model deepseek-chat"), {
      kind: "model",
      args: ["deepseek-chat"],
    });
  });

  it("多参数原样保留，由执行层报用法", () => {
    assert.deepEqual(parseSlash("/model a b"), { kind: "model", args: ["a", "b"] });
  });

  it("中文参数原样保留", () => {
    assert.deepEqual(parseSlash("/model 模型-甲"), { kind: "model", args: ["模型-甲"] });
  });
});

describe("parseSlash：未知命令", () => {
  it("空 / 返回未知命令（name 为空）", () => {
    assert.deepEqual(parseSlash("/"), {
      kind: "unknown",
      raw: "/",
      name: "",
      args: [],
    });
  });

  it("未知英文命令保留原名", () => {
    assert.deepEqual(parseSlash("/unknown"), {
      kind: "unknown",
      raw: "/unknown",
      name: "unknown",
      args: [],
    });
    assert.deepEqual(parseSlash("/unknown  x"), {
      kind: "unknown",
      raw: "/unknown  x",
      name: "unknown",
      args: ["x"],
    });
  });

  it("双斜杠按未知命令处理", () => {
    assert.deepEqual(parseSlash("//help"), {
      kind: "unknown",
      raw: "//help",
      name: "/help",
      args: [],
    });
  });

  it("中文命令名按未知命令处理", () => {
    assert.deepEqual(parseSlash("/帮助"), {
      kind: "unknown",
      raw: "/帮助",
      name: "帮助",
      args: [],
    });
  });
});

describe("parseSlash：边界与确定性", () => {
  it("同一输入重复解析结果一致", () => {
    const input = "/model   deepseek-chat  ";
    assert.deepEqual(parseSlash(input), parseSlash(input));
  });

  it("命令参数中的中文与 emoji 不影响解析", () => {
    assert.deepEqual(parseSlash("/model 🐱"), { kind: "model", args: ["🐱"] });
    assert.deepEqual(parseSlash("/help 你好"), { kind: "help", args: ["你好"] });
  });

  it("超过两段空白仍只折叠为一个分隔", () => {
    assert.deepEqual(parseSlash("/model \t  a"), { kind: "model", args: ["a"] });
  });
});

describe("帮助文本", () => {
  it("包含三条命令", () => {
    for (const name of SLASH_COMMAND_NAMES) {
      assert.ok(SLASH_HELP_TEXT.includes(`/${name}`), `缺少 /${name}`);
    }
  });

  it("包含快捷键说明 Esc / Ctrl+C / Shift+Enter", () => {
    assert.ok(SLASH_HELP_TEXT.includes("Esc"));
    assert.ok(SLASH_HELP_TEXT.includes("Ctrl+C"));
    assert.ok(SLASH_HELP_TEXT.includes("Shift+Enter"));
  });

  it("命令名为 help/clear/model 且顺序稳定", () => {
    assert.deepEqual([...SLASH_COMMAND_NAMES], ["help", "clear", "model"]);
  });
});
