// Slash 命令解析与帮助文本（纯函数，不依赖 Ink / React）。
//
// 规划见 docs/v0.2/plan.md §3.3 与 D6：TUI 在提交前调用 parseSlash；
// 命中则本地执行、不进入 runTurn；生成中由 App 层直接拒绝。
// 本模块不做执行、不读配置，保证可单测、可被将来 Web/GUI 复用。

/** 三条内置命令名（顺序即 /help 展示顺序）。 */
export const SLASH_COMMAND_NAMES = ["help", "clear", "model"] as const;

export type SlashCommandName = (typeof SLASH_COMMAND_NAMES)[number];

/** 解析结果：三条内置命令 + 未知命令（未知命令同样返回结构化结果，便于提示且不发模型）。 */
export type SlashCommand =
  | { readonly kind: "help"; readonly args: readonly string[] }
  | { readonly kind: "clear"; readonly args: readonly string[] }
  | { readonly kind: "model"; readonly args: readonly string[] }
  | {
      readonly kind: "unknown";
      readonly raw: string;
      readonly name: string;
      readonly args: readonly string[];
    };

/** /help 的完整内容：三条命令 + 常用快捷键（不含 MCP 状态，MCP 接入后再补）。 */
export const SLASH_HELP_TEXT = [
  "可用命令：",
  "  /help            显示本帮助",
  "  /clear           清空当前上下文并开始新会话（旧会话文件保留）",
  "  /model [name]    查看当前模型；带名称则切换（如 /model deepseek-chat）",
  "",
  "快捷键：",
  "  Esc              空闲时清空输入；生成中中断当前回答",
  "  Ctrl+C           空闲时退出；生成中中断当前回答",
  "  Shift+Enter      换行（也可用 Ctrl+J）",
].join("\n");

function isKnownCommand(name: string): name is SlashCommandName {
  return (SLASH_COMMAND_NAMES as readonly string[]).includes(name);
}

/**
 * 解析整行输入。
 *
 * 规则（均为确定性行为）：
 * - 只有当行首第一个字符是 ASCII `/` 时才视为命令；前导空白、中文、emoji 开头都按普通消息返回 undefined。
 * - 命令名大小写不敏感（`/HELP` 等同 `/help`）。
 * - 命令名与参数之间、参数与参数之间的连续空白（空格/制表符）折叠成一个分隔；
 *   `/` 之后的前导空白被忽略，因此 `/ help` 等同 `/help`。
 * - 参数原样保留（含中文），不做引号/转义解析：一次输入只对应一条命令。
 * - 空命令 `/`、未知命令都返回 `kind: "unknown"`，由执行层给出提示。
 */
export function parseSlash(input: string): SlashCommand | undefined {
  if (!input.startsWith("/")) {
    return undefined;
  }

  const tokens = input
    .slice(1)
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);

  const first = tokens[0];
  const name = (first ?? "").toLowerCase();
  const args = tokens.slice(1);

  if (!isKnownCommand(name)) {
    return { kind: "unknown", raw: input, name, args };
  }

  switch (name) {
    case "help":
      return { kind: "help", args };
    case "clear":
      return { kind: "clear", args };
    case "model":
      return { kind: "model", args };
  }
}
