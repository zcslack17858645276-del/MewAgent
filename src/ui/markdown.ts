// V3-2-7：行级 Markdown 渲染（不引入依赖、不做完整语法）。
//
// 为什么只做"行级"：
// - 终端里可用的结构就是行：标题、列表、引用、代码块、行内 code 已覆盖模型回复的
//   绝大多数排版；表格/脚注/嵌套列表/链接跳转在终端里没有稳定渲染，做了反而更乱；
// - 纯函数返回段落数组，不直接产出 React 节点：既能在测试里断言结构，也能让
//   HistoryItem 决定怎么包 <Text>（颜色、dim 都来自 Theme，plain 下无 ANSI）。
//
// 输出约定：每个 MarkdownLine 的分段顺序 = 终端里的顺序；缩进/边框用文本前缀表达，
// 不依赖 Ink 的布局，这样 40 列窄终端换行时也不会叠字。

import type { Theme } from "./theme.js";

/** 一段带样式的文本；字段缺省表示继承父级 <Text> 的样式。 */
export interface MarkdownSegment {
  readonly text: string;
  readonly bold?: boolean;
  readonly color?: string | undefined;
  readonly inverse?: boolean;
  readonly dim?: boolean;
}

/** 渲染后的一行：分段拼起来就是这一行的完整文本。 */
export interface MarkdownLine {
  readonly segments: readonly MarkdownSegment[];
}

/** 代码块边框前缀（中文环境下比 ``` 更省列宽，也避免被误读成交付内容）。 */
const FENCE_OPEN_PREFIX = "┏ ";
const FENCE_BODY_PREFIX = "┃ ";
const FENCE_CLOSE_PREFIX = "┗ ";
const QUOTE_PREFIX = "│ ";
const BULLET_PREFIX = "• ";

const FENCE_PATTERN = /^\s*```\s*([^\s`]*)\s*$/;
const HEADING_PATTERN = /^(#{1,6})\s+(.*)$/;
const QUOTE_PATTERN = /^\s*>\s?(.*)$/;
const LIST_PATTERN = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const INLINE_CODE_PATTERN = /`([^`]+)`/;

/** 语言别名 → 词表键；未知语言返回 undefined（不着色）。 */
const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  ts: "ts",
  tsx: "ts",
  typescript: "ts",
  js: "js",
  jsx: "js",
  javascript: "js",
  json: "json",
  bash: "bash",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  powershell: "bash",
  ps1: "bash",
  python: "python",
  py: "python",
  md: "md",
  markdown: "md",
};

const KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  ts: [
    "abstract", "as", "async", "await", "break", "case", "catch", "class", "const",
    "continue", "declare", "default", "delete", "do", "else", "enum", "export",
    "extends", "false", "finally", "for", "from", "function", "if", "implements",
    "import", "in", "instanceof", "interface", "keyof", "let", "new", "null",
    "private", "protected", "public", "readonly", "return", "satisfies", "static",
    "super", "switch", "this", "throw", "true", "try", "type", "typeof", "undefined",
    "var", "void", "while", "yield",
  ],
  js: [
    "async", "await", "break", "case", "catch", "class", "const", "continue",
    "default", "delete", "do", "else", "export", "extends", "false", "finally",
    "for", "from", "function", "if", "import", "in", "instanceof", "let", "new",
    "null", "of", "return", "static", "super", "switch", "this", "throw", "true",
    "try", "typeof", "undefined", "var", "void", "while", "yield",
  ],
  json: ["true", "false", "null"],
  bash: [
    "case", "do", "done", "elif", "else", "esac", "fi", "for", "function", "if",
    "in", "local", "return", "then", "until", "while", "export", "readonly",
  ],
  python: [
    "False", "None", "True", "and", "as", "assert", "async", "await", "break",
    "class", "continue", "def", "del", "elif", "else", "except", "finally", "for",
    "from", "global", "if", "import", "in", "is", "lambda", "nonlocal", "not",
    "or", "pass", "raise", "return", "try", "while", "with", "yield",
  ],
  md: [],
};

/** 注释前缀（按语言）；未列出的语言不识别注释。 */
const COMMENT_PREFIXES: Readonly<Record<string, readonly string[]>> = {
  ts: ["//"],
  js: ["//"],
  bash: ["#"],
  python: ["#"],
};

/** plain 主题连加粗都不给（bold 也是 ANSI SGR 序列）；返回 undefined 而不是 false，避免段对象出现无意义的布尔。 */
function boldFlag(theme: Theme): true | undefined {
  return theme.mode === "default" ? true : undefined;
}

/** 语言名归一化：小写、取别名；未知返回 undefined。 */
export function normalizeCodeLanguage(raw: string): string | undefined {
  const key = raw.trim().toLowerCase();
  if (key === "") {
    return undefined;
  }
  return LANGUAGE_ALIASES[key];
}

function isWordChar(char: string): boolean {
  return /[A-Za-z0-9_$]/.test(char);
}

/** 取从 index 开始的一个单词（调用方保证首字符是 word char）。 */
function readWord(line: string, index: number): { readonly word: string; readonly next: number } {
  let end = index;
  while (end < line.length) {
    const char = line[end];
    if (char === undefined || !isWordChar(char)) {
      break;
    }
    end += 1;
  }
  return { word: line.slice(index, end), next: end };
}

/**
 * 单行代码高亮：只区分关键字 / 字符串 / 注释三类（方案 §3.6 明确的范围）。
 * 不认识的语言也返回整行段落（调用方负责加边框前缀），只是不着色。
 */
export function highlightCodeLine(
  line: string,
  language: string | undefined,
  theme: Theme,
): MarkdownSegment[] {
  const segments: MarkdownSegment[] = [];
  const keywords = language === undefined ? undefined : KEYWORDS[language];
  const commentPrefixes = language === undefined ? undefined : COMMENT_PREFIXES[language];
  const keywordSet = keywords === undefined ? undefined : new Set(keywords);

  let index = 0;
  while (index < line.length) {
    const rest = line.slice(index);
    const comment = commentPrefixes?.find((prefix) => rest.startsWith(prefix));
    if (comment !== undefined) {
      segments.push({ text: rest, color: theme.quote, dim: theme.dim || undefined });
      break;
    }

    const char = line[index];
    if (char === undefined) {
      break;
    }

    if (char === '"' || char === "'" || char === "`") {
      const end = findStringEnd(line, index + 1, char);
      segments.push({ text: line.slice(index, end), color: theme.success });
      index = end;
      continue;
    }

    if (isWordChar(char)) {
      const { word, next } = readWord(line, index);
      const isKeyword = keywordSet?.has(word) === true;
      segments.push(
        isKeyword
          ? { text: word, bold: boldFlag(theme), color: theme.heading }
          : { text: word },
      );
      index = next;
      continue;
    }

    segments.push({ text: char });
    index += 1;
  }

  if (segments.length === 0) {
    segments.push({ text: "" });
  }
  return segments;
}

/** 找到字符串结束位置（含右引号）；同行为空时返回行尾（不跨行）。 */
function findStringEnd(line: string, from: number, quote: string): number {
  for (let index = from; index < line.length; index += 1) {
    const char = line[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === quote) {
      return index + 1;
    }
  }
  return line.length;
}

/** 行内 `code` → 反色段；其余文本原样。 */
function renderInline(text: string, theme: Theme): MarkdownSegment[] {
  const segments: MarkdownSegment[] = [];
  let index = 0;
  while (index < text.length) {
    const match = INLINE_CODE_PATTERN.exec(text.slice(index));
    if (match === null || match.index === undefined || match[1] === undefined) {
      pushPlain(segments, text.slice(index));
      break;
    }

    const start = index + match.index;
    if (start > index) {
      pushPlain(segments, text.slice(index, start));
    }
    segments.push({
      text: match[1],
      color: theme.code,
      // plain 下不给 inverse：inverse 也是 ANSI 序列。
      inverse: theme.mode === "default" ? true : undefined,
    });
    index = start + match[0].length;
  }

  if (segments.length === 0) {
    segments.push({ text: "" });
  }
  return segments;
}

function pushPlain(segments: MarkdownSegment[], text: string): void {
  if (text === "") {
    return;
  }
  segments.push({ text });
}

/**
 * 渲染 Markdown 文本为行数组。
 * - 围栏代码块按开/闭成对处理，未知语言不着色但保留边框；
 * - 中文原样透传（不按字节切分），超长行不折行（交给 Ink 按终端宽度换行）。
 */
export function renderMarkdown(text: string, theme: Theme): MarkdownLine[] {
  const lines = text.split("\n");
  const result: MarkdownLine[] = [];
  let inFence = false;
  let language: string | undefined;

  for (const line of lines) {
    const fenceMatch = FENCE_PATTERN.exec(line);
    if (fenceMatch !== null) {
      if (!inFence) {
        inFence = true;
        language = normalizeCodeLanguage(fenceMatch[1] ?? "");
        const label = fenceMatch[1]?.trim() ?? "";
        result.push({
          segments: [
            {
              text: `${FENCE_OPEN_PREFIX}${label === "" ? "code" : label}`,
              color: theme.code,
              dim: theme.dim || undefined,
            },
          ],
        });
      } else {
        inFence = false;
        language = undefined;
        result.push({
          segments: [{ text: FENCE_CLOSE_PREFIX.trimEnd(), color: theme.code, dim: theme.dim || undefined }],
        });
      }
      continue;
    }

    if (inFence) {
      result.push({
        segments: [
          { text: FENCE_BODY_PREFIX, color: theme.code, dim: theme.dim || undefined },
          ...highlightCodeLine(line, language, theme),
        ],
      });
      continue;
    }

    result.push({ segments: renderPlainLine(line, theme) });
  }

  return result;
}

/** 代码块之外的单行：标题 / 引用 / 列表 / 行内 code / 普通文本。 */
export function renderPlainLine(line: string, theme: Theme): MarkdownSegment[] {
  const heading = HEADING_PATTERN.exec(line);
  if (heading !== null && heading[2] !== undefined) {
    // plain 主题连加粗都不给：bold 也是 ANSI SGR 序列。
    return [{ text: heading[2], bold: boldFlag(theme), color: theme.heading }];
  }

  const quote = QUOTE_PATTERN.exec(line);
  if (quote !== null && quote[1] !== undefined) {
    return [
      { text: QUOTE_PREFIX, color: theme.quote, dim: theme.dim || undefined },
      ...renderInline(quote[1], theme).map((segment) => ({ ...segment, dim: theme.dim || undefined })),
    ];
  }

  const list = LIST_PATTERN.exec(line);
  if (list !== null && list[3] !== undefined) {
    const indent = list[1] ?? "";
    const marker = list[2] ?? "-";
    const bullet = /^\d/.test(marker) ? `${marker} ` : BULLET_PREFIX;
    return [
      { text: `${indent}${bullet}`, color: theme.accent },
      ...renderInline(list[3], theme),
    ];
  }

  if (line === "") {
    return [{ text: "" }];
  }

  return renderInline(line, theme);
}

/** 单行渲染（流式按行提交时用；代码块状态由调用方维护）。 */
export function renderMarkdownLine(line: string, theme: Theme): MarkdownSegment[] {
  return renderPlainLine(line, theme);
}

/** 把渲染结果拼回纯文本（测试与 plain 断言用：不含任何 ANSI 序列）。 */
export function markdownToText(lines: readonly MarkdownLine[]): string {
  return lines
    .map((line) => line.segments.map((segment) => segment.text).join(""))
    .join("\n");
}
