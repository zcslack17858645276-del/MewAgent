// V3-2-7：markdown 行级渲染与主题测试（方案 §3.6；testing.md V3-2-7 A 级）。
//
// 这些用例只断言"渲染结果的结构"（文本/颜色/加粗），不依赖 Ink 的 ANSI 输出，
// 因此不用起终端：renderMarkdown 是纯函数，主题是纯 token。

import assert from "node:assert/strict";
import { test } from "node:test";

import type { MarkdownSegment } from "../src/ui/markdown.js";
import { markdownToText, normalizeCodeLanguage, renderMarkdown } from "../src/ui/markdown.js";
import { DEFAULT_THEME, PLAIN_THEME, createTheme, resolveThemeMode } from "../src/ui/theme.js";

function joined(line: { readonly segments: readonly MarkdownSegment[] }): string {
  return line.segments.map((segment) => segment.text).join("");
}

function allSegments(lines: readonly { readonly segments: readonly MarkdownSegment[] }[]): MarkdownSegment[] {
  return lines.flatMap((line) => [...line.segments]);
}

test("标题：去掉 # 前缀并加粗着色", () => {
  const lines = renderMarkdown("## 安装", DEFAULT_THEME);
  assert.equal(lines.length, 1);
  const [line] = lines;
  assert.ok(line !== undefined);
  assert.equal(joined(line), "安装");
  const [segment] = line.segments;
  assert.equal(segment?.bold, true);
  assert.equal(segment?.color, DEFAULT_THEME.heading);
});

test("列表：无序与有序都保留缩进并换成符号", () => {
  const lines = renderMarkdown("- 第一步\n1. 第二步", DEFAULT_THEME);
  assert.equal(joined(lines[0] ?? { segments: [] }), "• 第一步");
  assert.equal(joined(lines[1] ?? { segments: [] }), "1. 第二步");
  assert.equal(lines[0]?.segments[0]?.color, DEFAULT_THEME.accent);
});

test("引用：前缀 │ 并整体变暗", () => {
  const lines = renderMarkdown("> 注意这里", DEFAULT_THEME);
  const [line] = lines;
  assert.ok(line !== undefined);
  assert.equal(joined(line), "│ 注意这里");
  assert.equal(line.segments[0]?.color, DEFAULT_THEME.quote);
});

test("代码块：围栏换成边框并保留语言标签，正文有高亮", () => {
  const lines = renderMarkdown("```ts\nconst answer = 42;\n```", DEFAULT_THEME);
  assert.equal(lines.length, 3);
  assert.equal(joined(lines[0] ?? { segments: [] }), "┏ ts");
  assert.equal(joined(lines[1] ?? { segments: [] }), "┃ const answer = 42;");
  assert.equal(joined(lines[2] ?? { segments: [] }), "┗");

  const keyword = lines[1]?.segments.find((segment) => segment.text === "const");
  assert.equal(keyword?.bold, true);
  assert.equal(keyword?.color, DEFAULT_THEME.heading);
});

test("行内 code：反色显示且不残留反引号", () => {
  const lines = renderMarkdown("请用 `npm test` 运行", DEFAULT_THEME);
  const [line] = lines;
  assert.ok(line !== undefined);
  assert.equal(joined(line), "请用 npm test 运行");
  const code = line.segments.find((segment) => segment.text === "npm test");
  assert.ok(code !== undefined);
  assert.equal(code.inverse, true);
  assert.equal(code.color, DEFAULT_THEME.code);
});

test("未知语言：保留边框与原文，不做任何着色", () => {
  const lines = renderMarkdown("```brainfuck\n+++[>+<-]\n```", DEFAULT_THEME);
  assert.equal(joined(lines[0] ?? { segments: [] }), "┏ brainfuck");
  const body = lines[1]?.segments ?? [];
  // 第一段是边框前缀，其余段全部无色。
  for (const segment of body.slice(1)) {
    assert.equal(segment.color, undefined);
    assert.equal(segment.bold, undefined);
  }
});

test("中文与超长行：内容原样，不按字节切分、不提前折行", () => {
  const long = "长".repeat(500);
  const lines = renderMarkdown(`### 中文标题\n${long}`, DEFAULT_THEME);
  assert.equal(joined(lines[0] ?? { segments: [] }), "中文标题");
  assert.equal(joined(lines[1] ?? { segments: [] }), long);
  assert.equal(lines.length, 2);
});

test("plain 主题：不产生颜色/加粗/反色/变暗（无 ANSI 来源）", () => {
  const source = ["## 标题", "- 列表", "> 引用", "```ts", "const a = 1;", "```", "行内 `code`"].join("\n");
  const segments = allSegments(renderMarkdown(source, PLAIN_THEME));

  assert.ok(segments.length > 0);
  for (const segment of segments) {
    assert.equal(segment.color, undefined);
    assert.equal(segment.bold, undefined);
    assert.equal(segment.inverse, undefined);
    assert.equal(segment.dim, undefined);
  }
});

test("plain 主题的 markdownToText 与普通主题文本一致", () => {
  const source = "## 标题\n- 列表\n```ts\nconst a = 1;\n```";
  assert.equal(
    markdownToText(renderMarkdown(source, PLAIN_THEME)),
    markdownToText(renderMarkdown(source, DEFAULT_THEME)),
  );
});

test("语言别名归一化与未知语言", () => {
  assert.equal(normalizeCodeLanguage("TS"), "ts");
  assert.equal(normalizeCodeLanguage("typescript"), "ts");
  assert.equal(normalizeCodeLanguage("sh"), "bash");
  assert.equal(normalizeCodeLanguage("py"), "python");
  assert.equal(normalizeCodeLanguage("markdown"), "md");
  assert.equal(normalizeCodeLanguage(" brainfuck "), undefined);
  assert.equal(normalizeCodeLanguage(""), undefined);
});

test("resolveThemeMode：MEWCODE_THEME=plain 优先，NO_COLOR 存在即 plain，未知值回默认", () => {
  assert.equal(resolveThemeMode({ MEWCODE_THEME: "plain" }), "plain");
  assert.equal(resolveThemeMode({ NO_COLOR: "" }), "plain");
  assert.equal(resolveThemeMode({ NO_COLOR: "1" }), "plain");
  assert.equal(resolveThemeMode({}), "default");
  assert.equal(resolveThemeMode({ MEWCODE_THEME: "fancy" }), "default");
  // NO_COLOR 是全局偏好，存在即禁色，连显式 default 也不覆盖（除非 MEWCODE_THEME=plain 是先手）。
  assert.equal(resolveThemeMode({ MEWCODE_THEME: "default", NO_COLOR: "1" }), "plain");
});

test("createTheme：plain 全部关闭样式，default 有颜色", () => {
  const plain = createTheme("plain");
  assert.equal(plain.mode, "plain");
  assert.equal(plain.dim, false);
  for (const value of [plain.accent, plain.heading, plain.code, plain.quote, plain.error]) {
    assert.equal(value, undefined);
  }

  const colored = createTheme("default");
  assert.equal(colored.mode, "default");
  assert.equal(colored.dim, true);
  assert.ok(typeof colored.accent === "string");
});
