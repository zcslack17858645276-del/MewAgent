// Slash 命令解析与帮助文本（纯函数，不依赖 Ink / React）。
//
// 规划见 docs/v0.2/plan.md §3.3 与 D6：TUI 在提交前调用 parseSlash；
// 命中则本地执行、不进入 runTurn；生成中由 App 层直接拒绝。
// 本模块不做执行、不读配置，保证可单测、可被将来 Web/GUI 复用。

import type { LlmClient } from "../types.js";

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

/** V2-3-3：生成中执行 slash 的统一拒绝文案（App 在提交前拦截）。 */
export const BUSY_SLASH_MESSAGE =
  "生成中不能执行命令：请先按 Esc 中断当前回答，再输入 /help、/clear 或 /model。";

/** V2-3-3：App 提交前的路由结果（纯函数，便于单测；不依赖 Ink）。 */
export type SubmitRoute =
  | { readonly kind: "ignore" }
  | { readonly kind: "run"; readonly prompt: string }
  | { readonly kind: "slash"; readonly line: string }
  | { readonly kind: "reject"; readonly message: string };

/**
 * 提交前路由：空输入忽略；slash 命令走执行器（生成中一律拒绝并说明）；
 * 其余文本按普通消息进入 runTurn。
 */
export function routeSubmit(input: string, options: { readonly busy: boolean }): SubmitRoute {
  const line = input.trim();
  if (line === "") {
    return { kind: "ignore" };
  }
  if (parseSlash(line) === undefined) {
    return { kind: "run", prompt: line };
  }
  if (options.busy) {
    return { kind: "reject", message: BUSY_SLASH_MESSAGE };
  }
  return { kind: "slash", line };
}

/** 会话摘要信息：避免 commands.ts 依赖 UI 组件类型（App/start-tui）。 */
export interface SlashSessionSummary {
  readonly id: string;
  readonly title: string;
}

/** 模型切换结果：成功返回实际生效的模型名，失败返回可读原因（不抛错）。 */
export type SlashSwitchModelResult =
  | { readonly ok: true; readonly model: string }
  | { readonly ok: false; readonly reason: string };

/**
 * 执行层上下文：全部由 index.ts 注入。
 * commands.ts 只调这些函数，不碰 IO / 配置 / Ink，因此可被单测与将来 Web/GUI 复用。
 */
export interface SlashContext {
  /** 当前生效的模型名（切换成功后应立即变化）。 */
  readonly currentModel: string;
  /** 重建 LlmClient 并更新当前会话的 model；失败返回原因。 */
  readonly switchModel: (model: string) => SlashSwitchModelResult;
  /** 清空当前上下文并开启新会话，返回新会话信息。 */
  readonly clearSession: () => SlashSessionSummary;
}

/**
 * 执行结果：由 App 决定怎么消费。
 * - `message`：直接写进历史区（help / 当前模型 / 切换结果 / 用法提示 / 未知命令）。
 * - `clear`：清空上下文并把 header 切到新会话（session 用于更新 header 与提示）。
 */
export type SlashOutcome =
  | { readonly kind: "message"; readonly text: string }
  | { readonly kind: "clear"; readonly text: string; readonly session: SlashSessionSummary };

const MESSAGE = (text: string): SlashOutcome => ({ kind: "message", text });

/** 执行一条已解析的 slash 命令；不会产生任何 LLM 调用。 */
export function executeSlash(command: SlashCommand, context: SlashContext): SlashOutcome {
  switch (command.kind) {
    case "help":
      return MESSAGE(`${SLASH_HELP_TEXT}\n\n当前模型：${context.currentModel}`);

    case "clear": {
      const session = context.clearSession();
      return {
        kind: "clear",
        text: `已清空上下文并开启新会话 ${session.id}（${session.title}）；旧会话文件保留。`,
        session,
      };
    }

    case "model": {
      const usage = "用法：/model [name]（一次只能指定一个模型名），例如 /model deepseek-chat";
      if (command.args.length === 0) {
        return MESSAGE(`当前模型：${context.currentModel}\n${usage}`);
      }
      if (command.args.length > 1) {
        return MESSAGE(`${usage}\n当前模型：${context.currentModel}`);
      }

      const target = command.args[0] ?? "";
      if (target === "") {
        return MESSAGE(`当前模型：${context.currentModel}\n${usage}`);
      }
      if (target === context.currentModel) {
        return MESSAGE(`当前已在使用模型：${target}`);
      }

      const before = context.currentModel;
      const result = context.switchModel(target);
      if (!result.ok) {
        return MESSAGE(
          `模型切换失败：${result.reason}\n下一步：检查模型名（如 deepseek-chat）是否正确，或用 /model 查看当前模型。`,
        );
      }
      return MESSAGE(
        `已切换模型：${before} → ${result.model}\n（只影响本次运行，未修改配置文件；下一次请求生效。）`,
      );
    }

    case "unknown": {
      const label = command.name === "" ? "未输入命令名" : `未知命令：/${command.name}`;
      return MESSAGE(`${label}。\n输入 /help 查看可用命令（/help /clear /model）。`);
    }
  }
}

/** 模型控制器依赖：创建客户端由调用方注入（index.ts 区分 mock/真实）。 */
export interface CreateSlashModelControllerOptions {
  /** 初始模型名（启动时来自配置；恢复会话时可由调用方传入会话 model）。 */
  readonly initialModel: string;
  /** 用指定模型名创建 LlmClient；抛错表示该模型不可用。 */
  readonly createClient: (model: string) => LlmClient;
  /** 切换成功后回调：index.ts 用它更新 runTurn 闭包与压缩器。 */
  readonly onModelChanged?: ((model: string, client: LlmClient) => void) | undefined;
  /** 模型名长度上限，默认 100。 */
  readonly maxModelNameLength?: number | undefined;
}

/** 模型控制器：/model 切换时重建 LlmClient，并保证 currentModel 立即生效。 */
export interface SlashModelController {
  readonly currentModel: string;
  readonly client: LlmClient;
  readonly switchModel: (model: string) => SlashSwitchModelResult;
}

const DEFAULT_MAX_MODEL_NAME_LENGTH = 100;

export function createSlashModelController(
  options: CreateSlashModelControllerOptions,
): SlashModelController {
  const maxLength = options.maxModelNameLength ?? DEFAULT_MAX_MODEL_NAME_LENGTH;
  let currentModel = options.initialModel;
  let client = options.createClient(currentModel);

  const switchModel = (model: string): SlashSwitchModelResult => {
    const next = model.trim();
    if (next === "") {
      return { ok: false, reason: "模型名不能为空。" };
    }
    if (next.length > maxLength) {
      return { ok: false, reason: `模型名过长（最多 ${maxLength} 个字符）。` };
    }

    let nextClient: LlmClient;
    try {
      nextClient = options.createClient(next);
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof Error ? error.message : String(error),
      };
    }

    client = nextClient;
    currentModel = next;
    options.onModelChanged?.(next, nextClient);
    return { ok: true, model: next };
  };

  return {
    get currentModel() {
      return currentModel;
    },
    get client() {
      return client;
    },
    switchModel,
  };
}

/** 把模型控制器与 /clear 回调组装成执行层上下文（纯数据 + 函数，不碰 IO）。 */
export function createSlashContext(
  controller: SlashModelController,
  clearSession: () => SlashSessionSummary,
): SlashContext {
  return {
    get currentModel() {
      return controller.currentModel;
    },
    switchModel: (model: string) => controller.switchModel(model),
    clearSession,
  };
}

// ---------------------------------------------------------------------------
// 计划外任务 V2-3-3b：输入框 slash 候选补全（纯逻辑，不依赖 Ink / React）。
// 交互（↑↓ 选择、Tab/Enter 补全、Esc 关闭）在 InputBox.tsx；
// 这里只放"输入 -> 候选列表"和"补全后文本"的确定性规则，便于单测。
// ---------------------------------------------------------------------------

/** 输入框候选的一条命令：name 用于匹配，usage/description 用于展示。 */
export interface SlashSuggestion {
  readonly name: SlashCommandName;
  readonly usage: string;
  readonly description: string;
}

/** 候选列表（顺序与 /help 一致）。 */
export const SLASH_SUGGESTIONS: readonly SlashSuggestion[] = [
  { name: "help", usage: "/help", description: "显示帮助与快捷键" },
  { name: "clear", usage: "/clear", description: "清空上下文并开启新会话（旧会话文件保留）" },
  { name: "model", usage: "/model [name]", description: "查看当前模型；带名称则切换" },
];

/**
 * 根据当前输入给出候选。
 *
 * 规则：
 * - 只认行首第一个字符为 ASCII `/` 的输入（与 parseSlash 一致，前导空白不算）；
 * - 命令名部分出现空白后不再给候选（说明用户已开始输参数，如 `/model deepseek`）；
 * - 多行输入（粘贴）不给候选，避免把正文里的 `/` 当成命令；
 * - 前缀大小写不敏感；已经输全命令名时仍返回该项（Enter 直接执行，Tab 可补全）。
 */
export function getSlashSuggestions(input: string): readonly SlashSuggestion[] {
  if (!input.startsWith("/") || input.includes("\n")) {
    return [];
  }

  const token = input.slice(1);
  if (/\s/.test(token)) {
    return [];
  }

  const prefix = token.toLowerCase();
  return SLASH_SUGGESTIONS.filter((suggestion) => suggestion.name.startsWith(prefix));
}

/**
 * 把候选补全为输入文本：help/clear 补成 `/name`；model 补成 `/model `（留一个空格方便继续输模型名）。
 */
export function applySlashSuggestion(suggestion: SlashSuggestion): {
  readonly value: string;
  readonly cursorOffset: number;
} {
  const value = `/${suggestion.name}${suggestion.name === "model" ? " " : ""}`;
  return { value, cursorOffset: value.length };
}

/**
 * 当前输入是否已把该命令名完整输入（用于决定 Enter 是"执行"还是"补全"）。
 * 大小写不敏感；`/model` 与 `/model ` 都算完整（参数部分为空白时）。
 */
export function isExactSlashSuggestion(input: string, suggestion: SlashSuggestion): boolean {
  if (!input.startsWith("/") || input.includes("\n")) {
    return false;
  }
  return input.slice(1).trim().toLowerCase() === suggestion.name;
}
