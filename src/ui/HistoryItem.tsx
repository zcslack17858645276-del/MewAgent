// 已提交历史的单项渲染：只做展示，不持有状态、不发请求。
//
// 用 <Static> 承载这些条目：它们渲染一次后不再重绘，从而让动态区（流式文本、
// 输入框）的刷新不会带着历史一起闪（方案 §6.9）。
//
// S4-1：新增 `diff` 条目（edit_file 的改动按红绿渲染，见 `diff-view.ts`）。
// V3-2-7：新增 `tool` 条目（输出 >8 行折叠，Ctrl+O 展开，见 `tool-display.ts`）；
// `assistant` / `stream` 走 `markdown.ts` 的行级渲染；所有颜色取自 `Theme`，
// plain 主题下不产生任何 ANSI 序列。

import { Box, Text } from "ink";
import type { ReactElement } from "react";

import { clampDiffLines, type ParsedDiff, type ParsedDiffLineKind } from "./diff-view.js";
import type { MarkdownLine, MarkdownSegment } from "./markdown.js";
import { renderMarkdown, renderMarkdownLine } from "./markdown.js";
import { DEFAULT_THEME, type Theme } from "./theme.js";
import { foldToolOutput } from "./tool-display.js";

export type HistoryEntryKind =
  | "user"
  | "assistant"
  | "stream"
  | "info"
  | "error"
  | "diff"
  | "tool";

/** 流式行在代码块里的位置（由 App 维护状态；渲染时据此加边框）。 */
export type StreamFence = "open" | "close" | "inside";

export interface HistoryEntry {
  readonly id: number;
  readonly kind: HistoryEntryKind;
  readonly text: string;
  /** kind === "diff" 时存在：解析好的 diff 行。 */
  readonly diff?: ParsedDiff;
  /** kind === "tool" 时存在：完整工具输出（折叠逻辑在渲染时做）。 */
  readonly output?: string;
  /** kind === "stream" 且处于代码块时存在。 */
  readonly fence?: StreamFence;
}

/** 根据 kind 构造条目，避免调用方到处写判别联合字面量（diff 走 createDiffEntry）。 */
export function createHistoryEntry(
  id: number,
  kind: Exclude<HistoryEntryKind, "diff" | "tool">,
  text: string,
): HistoryEntry {
  switch (kind) {
    case "user":
      return { id, kind, text };
    case "assistant":
      return { id, kind, text };
    case "stream":
      return { id, kind, text };
    case "info":
      return { id, kind, text };
    case "error":
      return { id, kind, text };
  }
}

/** V3-2-7：流式行 + 代码块上下文。 */
export function createStreamEntry(id: number, text: string, fence?: StreamFence): HistoryEntry {
  return fence === undefined ? { id, kind: "stream", text } : { id, kind: "stream", text, fence };
}

/** S4-1：构造 diff 历史条目（标题 + 解析后的红绿行）。 */
export function createDiffEntry(id: number, text: string, diff: ParsedDiff): HistoryEntry {
  return { id, kind: "diff", text, diff };
}

/** V3-2-7：构造工具结果条目（一行摘要 + 可折叠输出体）。 */
export function createToolEntry(id: number, text: string, output: string): HistoryEntry {
  return { id, kind: "tool", text, output };
}

export interface HistoryItemProps {
  readonly entry: HistoryEntry;
  /** V3-2-7：Ctrl+O 展开状态（只对 tool 条目有意义）。 */
  readonly expanded?: boolean;
  /** V3-2-7：颜色 token；缺省用默认主题（测试里可直接传 plain）。 */
  readonly theme?: Theme;
}

/** diff 行 → 颜色：新增绿、删除红、hunk 青色、文件头暗色、原样默认色。 */
function diffLineColor(kind: ParsedDiffLineKind, theme: Theme): string | undefined {
  switch (kind) {
    case "added":
      return theme.success;
    case "removed":
      return theme.error;
    case "hunk":
      return theme.accent;
    case "header":
      return undefined;
    case "context":
      return undefined;
  }
}

function renderSegments(segments: readonly MarkdownSegment[]): ReactElement[] {
  return segments.map((segment, index) => (
    <Text
      key={index}
      bold={segment.bold}
      color={segment.color}
      dimColor={segment.dim}
      inverse={segment.inverse}
    >
      {segment.text}
    </Text>
  ));
}

function renderMarkdownLines(lines: readonly MarkdownLine[]): ReactElement[] {
  return lines.map((line, index) => <Text key={index}>{renderSegments(line.segments)}</Text>);
}

/** 代码围栏行 → `┏ ts` / `┗`；正文行 → `┃ 内容`。 */
function renderFenceLine(entry: HistoryEntry, theme: Theme): ReactElement {
  if (entry.fence === "open") {
    const label = /^\s*```\s*(\S*)/.exec(entry.text)?.[1] ?? "";
    return (
      <Text color={theme.code} dimColor={theme.dim}>
        {`┏ ${label === "" ? "code" : label}`}
      </Text>
    );
  }

  if (entry.fence === "close") {
    return (
      <Text color={theme.code} dimColor={theme.dim}>
        ┗
      </Text>
    );
  }

  return (
    <Text color={theme.code} dimColor={theme.dim}>
      {`┃ ${entry.text}`}
    </Text>
  );
}

export function HistoryItem({ entry, expanded = false, theme = DEFAULT_THEME }: HistoryItemProps): ReactElement {
  switch (entry.kind) {
    case "user":
      return (
        <Box marginTop={1}>
          <Text color={theme.accent}>❯ </Text>
          <Text>{renderSegments(renderMarkdownLine(entry.text, theme))}</Text>
        </Box>
      );
    case "assistant":
      return (
        <Box marginTop={1} flexDirection="column">
          {renderMarkdownLines(renderMarkdown(entry.text, theme))}
        </Box>
      );
    case "stream": {
      // 流式文本按行提交：行与行之间不额外留空，空行用单个空格占位以保留原始排版。
      if (entry.fence !== undefined) {
        return <Box>{renderFenceLine(entry, theme)}</Box>;
      }
      return (
        <Box>
          <Text>
            {entry.text === "" ? " " : renderSegments(renderMarkdownLine(entry.text, theme))}
          </Text>
        </Box>
      );
    }
    case "error":
      return (
        <Box marginTop={1}>
          <Text color={theme.error}>{entry.text}</Text>
        </Box>
      );
    case "info":
      return (
        <Box>
          <Text dimColor={theme.dim}>{entry.text}</Text>
        </Box>
      );
    case "tool": {
      const fold = foldToolOutput(entry.output ?? "", expanded);
      return (
        <Box flexDirection="column">
          <Text color={theme.tool}>{entry.text}</Text>
          {fold.visible.map((line, index) => (
            <Text key={`${entry.id}-${index}`} dimColor={theme.dim}>
              {`  ${line}`}
            </Text>
          ))}
          {fold.hint !== null ? (
            <Text dimColor={theme.dim}>{`  ${fold.hint}`}</Text>
          ) : null}
        </Box>
      );
    }
    case "diff": {
      const diff = entry.diff;
      if (diff === undefined) {
        return (
          <Box marginTop={1}>
            <Text dimColor={theme.dim}>{entry.text}</Text>
          </Box>
        );
      }
      const clamped = clampDiffLines(diff.lines);
      return (
        <Box marginTop={1} flexDirection="column">
          <Text dimColor={theme.dim}>{entry.text}</Text>
          {clamped.lines.map((line, index) => (
            <Text
              key={`${entry.id}-${index}`}
              color={diffLineColor(line.kind, theme)}
              dimColor={line.kind === "header" ? theme.dim : false}
            >
              {line.text}
            </Text>
          ))}
          {clamped.hidden > 0 ? (
            <Text dimColor={theme.dim}>{`…（还有 ${clamped.hidden} 行 diff 未显示）`}</Text>
          ) : null}
        </Box>
      );
    }
  }
}
