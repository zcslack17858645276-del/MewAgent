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

export function createStreamEntry(id: number, text: string, fence?: StreamFence): HistoryEntry {
  return fence === undefined ? { id, kind: "stream", text } : { id, kind: "stream", text, fence };
}

export function createDiffEntry(id: number, text: string, diff: ParsedDiff): HistoryEntry {
  return { id, kind: "diff", text, diff };
}

export function createToolEntry(id: number, text: string, output: string): HistoryEntry {
  return { id, kind: "tool", text, output };
}

export interface HistoryItemProps {
  readonly entry: HistoryEntry;
  readonly expanded?: boolean;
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
