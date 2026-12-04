// V3-2-7：工具输出折叠（方案 §3.6；testing.md V3-2-7 A 级）。
//
// 折叠规则是纯函数，测试直接断言行数/提示文案；终端里的 Ctrl+O 交互另做手工验收。

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  TOOL_OUTPUT_FOLD_THRESHOLD,
  TOOL_OUTPUT_PREVIEW_LINES,
  foldToolOutput,
} from "../src/ui/tool-display.js";

function lines(count: number): string {
  return Array.from({ length: count }, (_, index) => `第 ${index + 1} 行`).join("\n");
}

test("≤8 行：原样显示，不给提示", () => {
  const fold = foldToolOutput(lines(TOOL_OUTPUT_FOLD_THRESHOLD));
  assert.equal(fold.total, TOOL_OUTPUT_FOLD_THRESHOLD);
  assert.equal(fold.visible.length, TOOL_OUTPUT_FOLD_THRESHOLD);
  assert.equal(fold.hiddenCount, 0);
  assert.equal(fold.hint, null);
  assert.equal(fold.expanded, false);
});

test(">8 行：折叠为前 3 行并提示总行数", () => {
  const fold = foldToolOutput(lines(10));
  assert.equal(fold.total, 10);
  assert.equal(fold.visible.length, TOOL_OUTPUT_PREVIEW_LINES);
  assert.deepEqual(fold.visible, ["第 1 行", "第 2 行", "第 3 行"]);
  assert.equal(fold.hiddenCount, 7);
  assert.equal(fold.hint, "…（共 10 行，Ctrl+O 展开）");
});

test("展开：全部行可见并提示可折叠", () => {
  const fold = foldToolOutput(lines(10), true);
  assert.equal(fold.visible.length, 10);
  assert.equal(fold.hiddenCount, 0);
  assert.equal(fold.expanded, true);
  assert.equal(fold.hint, "…（共 10 行，Ctrl+O 折叠）");
});

test("末尾换行不算一行；空输出折叠为空数组", () => {
  assert.equal(foldToolOutput("a\nb\n").total, 2);
  assert.equal(foldToolOutput("").total, 0);
  assert.equal(foldToolOutput("\n").total, 0);
});

test("正好 9 行也折叠（阈值是 >8，不是 ≥8）", () => {
  const fold = foldToolOutput(lines(TOOL_OUTPUT_FOLD_THRESHOLD + 1));
  assert.equal(fold.total, TOOL_OUTPUT_FOLD_THRESHOLD + 1);
  assert.equal(fold.hiddenCount, TOOL_OUTPUT_FOLD_THRESHOLD + 1 - TOOL_OUTPUT_PREVIEW_LINES);
  assert.ok(fold.hint?.includes("Ctrl+O 展开") === true);
});

test("中文与制表符不被破坏", () => {
  const output = ["路径\t文件", "第二行", "第三行", "第四行", "第五行", "第六行", "第七行", "第八行", "第九行"].join(
    "\n",
  );
  const fold = foldToolOutput(output);
  assert.equal(fold.visible[0], "路径\t文件");
  assert.equal(fold.total, 9);
});
