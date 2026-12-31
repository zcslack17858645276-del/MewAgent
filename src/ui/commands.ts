import type { InitMemoryResult, MemorySnapshot } from "../context/memory.js";
import type { SkillCatalog } from "../context/skills.js";
import type { LlmClient, Message, Session } from "../types.js";

/** 内置命令名（顺序即 /help 展示顺序）。 */
export const SLASH_COMMAND_NAMES = [
  "help",
  "clear",
  "model",
  "plan",
  "cost",
  "compact",
  "init",
  "memory",
  "skill",
  "mcp",
] as const;

export type SlashCommandName = (typeof SLASH_COMMAND_NAMES)[number];

/** 解析结果：内置命令 + 未知命令（未知命令同样返回结构化结果，便于提示且不发模型）。 */
export type SlashCommand =
  | { readonly kind: "help"; readonly args: readonly string[] }
  | { readonly kind: "clear"; readonly args: readonly string[] }
  | { readonly kind: "model"; readonly args: readonly string[] }
  | { readonly kind: "plan"; readonly args: readonly string[] }
  | { readonly kind: "cost"; readonly args: readonly string[] }
  | { readonly kind: "compact"; readonly args: readonly string[] }
  | { readonly kind: "init"; readonly args: readonly string[] }
  | { readonly kind: "memory"; readonly args: readonly string[] }
  | { readonly kind: "skill"; readonly args: readonly string[] }
  | { readonly kind: "mcp"; readonly args: readonly string[] }
  | {
      readonly kind: "unknown";
      readonly raw: string;
      readonly name: string;
      readonly args: readonly string[];
    };

/** /help 的完整内容：内置命令 + 常用快捷键（不含 MCP 状态，MCP 接入后再补）。 */
export const SLASH_HELP_TEXT = [
  "可用命令：",
  "  /help            显示本帮助",
  "  /clear           清空当前上下文并开始新会话（旧会话文件保留）",
  "  /model [name]    查看当前模型；带名称则切换（如 /model deepseek-chat）",
  "  /plan [on|off]   切换计划模式：只读调查 + 先给分步计划，不改文件",
  "  /cost            显示本会话累计的 token 用量与估算成本",
  "  /compact         手动压缩早期对话（摘要后保留最近 2 轮原文）",
  "  /init            生成项目级 memory.md 模板（已存在不覆盖）",
  "  /memory          查看 memory.md 的来源、字符数与截断/开关状态",
  "  /skill [name|off] 查看可用技能；带名字则激活（注入 system prompt），off 关闭",
  "  /mcp             查看 MCP server 状态（传输方式、工具、失败原因；headers 只显示变量名）",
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
    case "plan":
      return { kind: "plan", args };
    case "cost":
      return { kind: "cost", args };
    case "compact":
      return { kind: "compact", args };
    case "init":
      return { kind: "init", args };
    case "memory":
      return { kind: "memory", args };
    case "skill":
      return { kind: "skill", args };
    case "mcp":
      return { kind: "mcp", args };
  }
}

export const BUSY_SLASH_MESSAGE =
  "生成中不能执行命令：请先按 Esc 中断当前回答，再输入 /help、/compact、/init 或 /memory 等命令。";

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

export interface SlashContext {
  /** 当前生效的模型名（切换成功后应立即变化）。 */
  readonly currentModel: string;
  /** 重建 LlmClient 并更新当前会话的 model；失败返回原因。 */
  readonly switchModel: (model: string) => SlashSwitchModelResult;
  /** 清空当前上下文并开启新会话，返回新会话信息。 */
  readonly clearSession: () => SlashSessionSummary;
  readonly cost: () => CostSnapshot;
  readonly memory?: (() => MemorySnapshot) | undefined;
  readonly initMemory?: (() => InitMemoryResult) | undefined;
  readonly compact?:
    | ((messages: readonly Message[], signal?: AbortSignal) => Promise<CompactRunResult | undefined>)
    | undefined;
  readonly mcp?: (() => McpSnapshot) | undefined;
  readonly skills?: (() => SkillCatalog) | undefined;
  /** `/skill`：当前激活的技能名；`null` 表示未激活。 */
  readonly activeSkill?: (() => string | null) | undefined;
  /** `/skill <name>` / `/skill off`：校验并切换激活状态（index.ts 负责状态与状态行）。 */
  readonly activateSkill?: ((name: string | null) => SkillActivateResult) | undefined;
  readonly expandCommand?: ((name: string, args: readonly string[]) => string | undefined) | undefined;
  readonly planMode?: (() => boolean) | undefined;
  /** `/plan`：切换计划模式；index.ts 同时负责 prompt 与权限闸。 */
  readonly setPlanMode?: ((enabled: boolean) => void) | undefined;
  readonly customCommands?: readonly CustomCommandInfo[] | undefined;
}

/** 自定义命令的展示信息（commands.ts 不依赖加载器的其余字段）。 */
export interface CustomCommandInfo {
  readonly name: string;
  readonly description: string;
}

/**
 * `/compact` 的结果：App 持久化完整历史与更新后的摘要，其余字段用于展示。
 *
 * 只保留「可展示的数字」与「完整历史」，不把 CompressResult 整体透传，
 * 避免 UI 依赖 context 层的内部字段（将来换压缩策略也不影响这里）。
 */
export interface CompactRunResult {
  readonly droppedTurns: number;
  readonly keptTurns: number;
  readonly summarizedTurns: number;
  readonly beforeTokens: number;
  readonly afterTokens: number;
  readonly messages: readonly Message[];
}

export type SlashOutcome =
  | { readonly kind: "message"; readonly text: string }
  | { readonly kind: "clear"; readonly text: string; readonly session: SlashSessionSummary }
  | { readonly kind: "compact"; readonly text: string; readonly messages: readonly Message[] }
  | { readonly kind: "prompt"; readonly text: string; readonly name: string };

const MESSAGE = (text: string): SlashOutcome => ({ kind: "message", text });

/** `/help` 末尾追加自定义命令清单；没有自定义命令时不追加（保持 v0.3 输出不变）。 */
function formatCustomHelp(commands: readonly CustomCommandInfo[] | undefined): string {
  if (commands === undefined || commands.length === 0) {
    return "";
  }
  const lines = commands.map((command) =>
    command.description === "" ? `  /${command.name}` : `  /${command.name}  ${command.description}`,
  );
  return `\n\n自定义命令（~/.mewcode/commands/）：\n${lines.join("\n")}`;
}

export interface CostSnapshot {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  /** 有多少轮走的是字符估算（>0 时数据行带「≈」）。 */
  readonly estimatedTurns: number;
  /** 美元/百万 token；缺任一即不显示金额（D5：不内置供应商价格）。 */
  readonly priceInputPerMillion?: number | undefined;
  readonly priceOutputPerMillion?: number | undefined;
  readonly subagent?: SubagentCost | undefined;
}

export interface SubagentCost {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  readonly estimatedTurns: number;
}

/** 金额展示：≥0.01 两位小数；小额六位，避免「$0.00」让人误以为免费。 */
function formatUsd(amount: number): string {
  return amount >= 0.01 ? amount.toFixed(2) : amount.toFixed(6);
}

export function formatCostReport(snapshot: CostSnapshot): string {
  const approx = snapshot.estimatedTurns > 0 ? "≈" : "";
  const lines = [
    "成本统计（本会话累计）：",
    `输入 ${approx}${snapshot.promptTokens} / 输出 ${approx}${snapshot.completionTokens} token（含 ${snapshot.estimatedTurns} 轮估算）`,
    `合计 ${approx}${snapshot.totalTokens} token`,
  ];

  const subagent = snapshot.subagent;
  if (subagent !== undefined && subagent.totalTokens > 0) {
    const subApprox = subagent.estimatedTurns > 0 ? "≈" : "";
    lines.push(
      `其中子代理：输入 ${subApprox}${subagent.promptTokens} / 输出 ${subApprox}${subagent.completionTokens} token（合计 ${subApprox}${subagent.totalTokens}）`,
    );
  }

  const priceIn = snapshot.priceInputPerMillion;
  const priceOut = snapshot.priceOutputPerMillion;
  if (priceIn !== undefined && priceOut !== undefined) {
    const amount = (snapshot.promptTokens * priceIn + snapshot.completionTokens * priceOut) / 1_000_000;
    lines.push(
      `金额：约 $${formatUsd(amount)}（按 MEWCODE_PRICE_INPUT=$${priceIn.toFixed(2)}/百万、MEWCODE_PRICE_OUTPUT=$${priceOut.toFixed(2)}/百万 计）`,
    );
  } else if (priceIn !== undefined) {
    lines.push(
      `金额：未显示——缺少 MEWCODE_PRICE_OUTPUT（已设置 MEWCODE_PRICE_INPUT=$${priceIn.toFixed(2)}/百万）；需要两个都配置才计算金额。`,
    );
  } else if (priceOut !== undefined) {
    lines.push(
      `金额：未显示——缺少 MEWCODE_PRICE_INPUT（已设置 MEWCODE_PRICE_OUTPUT=$${priceOut.toFixed(2)}/百万）；需要两个都配置才计算金额。`,
    );
  } else {
    lines.push(
      "金额：未显示——需要同时设置 MEWCODE_PRICE_INPUT 与 MEWCODE_PRICE_OUTPUT（美元/百万 token）；当前只显示 token 数。",
    );
  }

  if (snapshot.estimatedTurns > 0) {
    lines.push("（≈ 为字符估算，非供应商账单；接入真实 usage 后会自动去掉 ≈。）");
  }
  return lines.join("\n");
}

export function formatCompactText(result: CompactRunResult): string {
  const saved = Math.max(0, result.beforeTokens - result.afterTokens);
  return [
    `已手动压缩上下文：新增汇总 ${result.summarizedTurns} 轮（累计覆盖 ${result.droppedTurns} 轮），保留最近 ${result.keptTurns} 轮原文。`,
    `≈${result.beforeTokens} → ≈${result.afterTokens} token（释放 ≈${saved} token）。`,
    "之后每轮都会带上这段摘要；会话文件里仍保留完整历史。",
  ].join("\n");
}

export function formatMemoryReport(snapshot: MemorySnapshot): string {
  if (!snapshot.enabled) {
    return [
      "记忆注入：已关闭（MEWCODE_MEMORY=0）。",
      "已关闭时不会读取 memory.md，也不会注入 system prompt；删除该环境变量即可恢复。",
    ].join("\n");
  }

  const labels = { project: "项目级", user: "用户级" } as const;
  const lines = ["记忆注入：已开启"];
  for (const scope of ["project", "user"] as const) {
    const source = snapshot.sources.find((item) => item.scope === scope);
    const fallbackPath = snapshot.paths?.[scope] ?? `（${labels[scope]} memory.md）`;
    if (source === undefined) {
      lines.push(`${labels[scope]}：${fallbackPath}（未找到）`);
      continue;
    }
    const truncated = source.truncated ? "，已截断" : "";
    lines.push(`${labels[scope]}：${source.path}（${source.chars} 字符${truncated}）`);
  }
  const truncated = snapshot.truncated ? "，已截断" : "";
  lines.push(`合计：${snapshot.chars} 字符${truncated}`);
  if (snapshot.notice !== undefined) {
    lines.push(`提示：${snapshot.notice}`);
  }
  return lines.join("\n");
}

export function formatInitReport(result: InitMemoryResult): string {
  switch (result.kind) {
    case "created":
      return [
        `已生成项目记忆：${result.path}`,
        `其中 ${result.suggestions} 条建议来自项目里已有的 package.json / README，请按实际情况补全。`,
        "之后每轮对话前都会注入；随时编辑该文件即可生效。",
      ].join("\n");
    case "exists":
      return [
        `项目记忆已存在：${result.path}`,
        "未覆盖。直接编辑该文件即可；确实要重新生成，请先删除它再运行 /init。",
      ].join("\n");
    case "error":
      return [
        `生成项目记忆失败（${result.path}）：${result.reason}`,
        "下一步：确认 .mewcode 目录可写，或按上面的路径手动创建 memory.md。",
      ].join("\n");
  }
}

export type SkillActivateResult =
  | { readonly ok: true; readonly name: string | null; readonly description: string }
  | { readonly ok: false; readonly reason: string };

/** 渲染 `/skill` 列表：开关、来源、当前激活与截断状态都要能看出来。 */
export function formatSkillReport(catalog: SkillCatalog, active: string | null): string {
  if (!catalog.enabled) {
    return [
      "技能：已关闭（MEWCODE_SKILLS=0）。",
      "删除 MEWCODE_SKILLS 或设为 1 即可恢复；关闭时不会读取任何 SKILL.md。",
    ].join("\n");
  }

  const head = `技能（${catalog.skills.length} 个，当前：${active ?? "未激活"}）`;
  if (catalog.skills.length === 0) {
    return [
      "技能：未加载到任何技能。",
      "把技能放在 ~/.mewcode/skills/<name>/SKILL.md（用户级默认加载）；",
      "项目级 <workspace>/.mewcode/skills/ 需要 MEWCODE_PROJECT_SKILLS=1 才加载。",
    ].join("\n");
  }

  const lines = [head];
  for (const skill of catalog.skills) {
    const mark = skill.name === active ? "（当前）" : "";
    const source = skill.source === "project" ? "项目级" : "用户级";
    const truncated = skill.truncated ? " [正文已截断]" : "";
    lines.push(`- ${skill.name}（${source}）${mark}${truncated} — ${skill.description}`);
  }
  lines.push("", "/skill <name> 激活并注入 system prompt；/skill off 关闭。");
  return lines.join("\n");
}

export interface McpServerSummary {
  readonly name: string;
  readonly transport: "stdio" | "sse" | "http";
  readonly status: "connected" | "failed";
  readonly toolCount: number;
  readonly toolNames?: readonly string[];
  readonly error?: string;
  readonly headerMasks?: readonly string[];
}

export interface McpSnapshot {
  readonly kind: "disabled" | "missing" | "invalid" | "empty" | "loaded";
  readonly configPath: string;
  readonly notice?: string | undefined;
  readonly servers: readonly McpServerSummary[];
}

const MCP_TRANSPORT_LABELS = { stdio: "stdio", sse: "SSE", http: "HTTP" } as const;

/** 渲染 `/mcp` 文本：五种运行时状态都给出「下一步」，失败原因保持单行。 */
export function formatMcpReport(snapshot: McpSnapshot): string {
  const head = `配置文件：${snapshot.configPath}`;
  switch (snapshot.kind) {
    case "disabled":
      return [
        "MCP：已关闭（MEWCODE_MCP=0）。",
        head,
        "删除 MEWCODE_MCP 或设为 1 即可恢复；关闭时不会读取配置，也不会启动任何子进程。",
      ].join("\n");
    case "missing":
      return [
        "MCP：未配置（没有找到 mcp.json）。",
        head,
        "下一步：复制仓库里的 mcp.example.json 为 .mewcode/mcp.json，再按需启用 stdio（command）或远程（url）。",
      ].join("\n");
    case "invalid":
      return [
        "MCP：配置无效，已跳过 MCP（本地工具不受影响）。",
        head,
        `原因：${snapshot.notice ?? "配置解析失败"}`,
      ].join("\n");
    case "empty":
      return [
        "MCP：已配置但没有 server。",
        head,
        "下一步：在 servers 里至少添加一个 stdio（command）或远程（url）配置。",
      ].join("\n");
    case "loaded": {
      const connected = snapshot.servers.filter((server) => server.status === "connected");
      const toolCount = connected.reduce((total, server) => total + server.toolCount, 0);
      const lines = [
        connected.length === 0
          ? "MCP：没有可用的 server（全部连接失败）；本地工具不受影响。"
          : `MCP：${connected.length} 个 server 已连接 / ${toolCount} 个工具`,
        head,
      ];
      for (const server of snapshot.servers) {
        const label = MCP_TRANSPORT_LABELS[server.transport];
        if (server.status === "failed") {
          const reason = server.error === undefined ? "未知原因" : server.error;
          lines.push(`- ${server.name} [${label}] 失败：${reason}`);
          continue;
        }
        const names = server.toolNames ?? [];
        const detail = names.length === 0 ? "0 个工具" : `${server.toolCount} 个工具：${names.join("、")}`;
        lines.push(`- ${server.name} [${label}] ${detail}`);
      }
      for (const server of snapshot.servers) {
        if (server.headerMasks === undefined || server.headerMasks.length === 0) {
          continue;
        }
        lines.push(`  ${server.name} 凭据：${server.headerMasks.join("、")}（值不显示）`);
      }
      lines.push("提示：远程 server 的 headers 支持 ${VAR} 展开，缺失变量会让配置整体失效并指出变量名。");
      return lines.join("\n");
    }
  }
}

/**
 * 执行一条已解析的 slash 命令；不会产生任何 LLM 调用（`/compact` 只调用压缩器）。
 *
 * 带 `messages` 时 `/compact` 可能返回 Promise（异步压缩）；不带 `messages` 时全部同步返回，
 * 因此保留一个同步重载，避免普通调用方被迫处理 Promise。
 */
export function executeSlash(command: SlashCommand, context: SlashContext): SlashOutcome;
export function executeSlash(
  command: SlashCommand,
  context: SlashContext,
  messages: readonly Message[],
  signal?: AbortSignal,
): SlashOutcome | Promise<SlashOutcome>;
export function executeSlash(
  command: SlashCommand,
  context: SlashContext,
  messages: readonly Message[] = [],
  signal?: AbortSignal,
): SlashOutcome | Promise<SlashOutcome> {
  switch (command.kind) {
    case "help":
      return MESSAGE(`${SLASH_HELP_TEXT}${formatCustomHelp(context.customCommands)}\n\n当前模型：${context.currentModel}`);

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

    case "cost":
      return MESSAGE(formatCostReport(context.cost()));

    case "plan": {
      const usage = "用法：/plan（切换）、/plan on、/plan off。计划模式只读调查并给出分步计划，写文件/执行命令会被拒绝。";
      if (command.args.length > 1) {
        return MESSAGE(usage);
      }
      const planMode = context.planMode;
      const setPlanMode = context.setPlanMode;
      if (planMode === undefined || setPlanMode === undefined) {
        return MESSAGE("当前环境不支持 /plan：未接入计划模式（仅 TUI 会话可用）。");
      }
      const arg = command.args[0]?.toLowerCase();
      if (arg !== undefined && arg !== "on" && arg !== "off") {
        return MESSAGE(usage);
      }
      const enabled = arg === undefined ? !planMode() : arg === "on";
      setPlanMode(enabled);
      return MESSAGE(
        enabled
          ? "已进入计划模式（状态行显示 [计划模式]）：只读调查 + 先给分步计划；写文件/执行命令会被拒绝，/plan off 退出后再动手。"
          : "已退出计划模式：可以正常写文件与执行命令；/plan 可再次进入。",
      );
    }

    case "compact": {
      if (command.args.length > 0) {
        return MESSAGE("用法：/compact（不带参数：手动压缩早期对话，保留最近 2 轮原文）");
      }
      const compact = context.compact;
      if (compact === undefined) {
        return MESSAGE("当前环境不支持 /compact：未接入压缩器（仅 TUI 会话可用）。");
      }
      if (messages.length === 0) {
        return MESSAGE("当前还没有可压缩的对话，先聊几轮再试 /compact。");
      }
      return compact([...messages], signal).then((result): SlashOutcome => {
        if (result === undefined) {
          return MESSAGE(
            "没有可压缩的早期对话，或未能生成有效摘要。历史未改变，请稍后重试 /compact。",
          );
        }
        return { kind: "compact", text: formatCompactText(result), messages: result.messages };
      });
    }

    case "init": {
      const initMemory = context.initMemory;
      if (initMemory === undefined) {
        return MESSAGE("当前环境不支持 /init：未接入 memory 模块。");
      }
      return MESSAGE(formatInitReport(initMemory()));
    }

    case "memory": {
      const memory = context.memory;
      if (memory === undefined) {
        return MESSAGE("当前环境不支持 /memory：未接入 memory 模块。");
      }
      return MESSAGE(formatMemoryReport(memory()));
    }

    case "skill": {
      if (command.args.length > 1) {
        return MESSAGE(
          "用法：/skill（列出可用技能）、/skill <name>（激活）、/skill off（关闭当前技能）",
        );
      }
      const target = command.args[0];
      const skills = context.skills;
      if (skills === undefined) {
        return MESSAGE("当前环境不支持 /skill：未接入技能加载器。");
      }
      if (target === undefined) {
        return MESSAGE(formatSkillReport(skills(), context.activeSkill?.() ?? null));
      }
      const activate = context.activateSkill;
      if (activate === undefined) {
        return MESSAGE("当前环境不支持 /skill：未接入技能加载器。");
      }
      if (target === "off" || target === "none") {
        activate(null);
        return MESSAGE("已关闭当前技能。之后的轮次不再注入技能正文；/skill 查看可用技能。");
      }
      const result = activate(target);
      if (!result.ok) {
        return MESSAGE(`${result.reason}\n下一步：/skill 查看可用技能名。`);
      }
      return MESSAGE(
        `已激活技能：${result.name}（${result.description}）。\n技能正文已注入 system prompt；/skill off 关闭。`,
      );
    }

    case "mcp": {
      if (command.args.length > 0) {
        return MESSAGE("用法：/mcp（不带参数：查看当前 MCP server 状态与失败原因）");
      }
      const mcp = context.mcp;
      if (mcp === undefined) {
        return MESSAGE("当前环境不支持 /mcp：未接入 MCP 运行时（仅 TUI 会话可用）。");
      }
      return MESSAGE(formatMcpReport(mcp()));
    }

    case "unknown": {
      const expand = context.expandCommand;
      if (expand !== undefined && command.name !== "") {
        const text = expand(command.name, command.args);
        if (text !== undefined) {
          return { kind: "prompt", text, name: command.name };
        }
      }
      const label = command.name === "" ? "未输入命令名" : `未知命令：/${command.name}`;
      return MESSAGE(
        `${label}。\n输入 /help 查看可用命令（/help /clear /model /plan /cost /compact /init /memory /skill /mcp）。\n自定义命令：放到 ~/.mewcode/commands/<名字>.md（项目级放 <workspace>/.mewcode/commands/ 并设 MEWCODE_PROJECT_COMMANDS=1）。`,
      );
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

/** 把模型控制器、/clear 回调与用量快照组装成执行层上下文（纯数据 + 函数，不碰 IO）。 */
export function createSlashContext(
  controller: SlashModelController,
  clearSession: () => SlashSessionSummary,
  cost: () => CostSnapshot,
  extras: Pick<
    SlashContext,
    | "memory"
    | "initMemory"
    | "compact"
    | "mcp"
    | "expandCommand"
    | "customCommands"
    | "skills"
    | "activeSkill"
    | "activateSkill"
    | "planMode"
    | "setPlanMode"
  > = {},
): SlashContext {
  return {
    get currentModel() {
      return controller.currentModel;
    },
    switchModel: (model: string) => controller.switchModel(model),
    clearSession,
    cost,
    memory: extras.memory,
    initMemory: extras.initMemory,
    compact: extras.compact,
    mcp: extras.mcp,
    expandCommand: extras.expandCommand,
    customCommands: extras.customCommands,
    skills: extras.skills,
    activeSkill: extras.activeSkill,
    activateSkill: extras.activateSkill,
    planMode: extras.planMode,
    setPlanMode: extras.setPlanMode,
  };
}


/** 输入框候选的一条命令：name 用于匹配，usage/description 用于展示。 */
export interface SlashSuggestion {
  readonly name: string;
  readonly usage: string;
  readonly description: string;
}

/** 候选列表（顺序与 /help 一致）。 */
export const SLASH_SUGGESTIONS: readonly SlashSuggestion[] = [
  { name: "help", usage: "/help", description: "显示帮助与快捷键" },
  { name: "clear", usage: "/clear", description: "清空上下文并开启新会话（旧会话文件保留）" },
  { name: "model", usage: "/model [name]", description: "查看当前模型；带名称则切换" },
  { name: "plan", usage: "/plan [on|off]", description: "切换计划模式：只读调查 + 先给分步计划" },
  { name: "cost", usage: "/cost", description: "显示本会话累计的 token 用量与估算成本" },
  { name: "compact", usage: "/compact", description: "手动压缩早期对话（保留最近 2 轮原文）" },
  { name: "init", usage: "/init", description: "生成项目级 memory.md 模板（已存在不覆盖）" },
  { name: "memory", usage: "/memory", description: "查看 memory.md 的来源、字符数与开关状态" },
  { name: "skill", usage: "/skill [name|off]", description: "查看/激活技能（正文注入 system prompt）" },
  { name: "mcp", usage: "/mcp", description: "查看 MCP server 状态、传输方式与失败原因" },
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
export function getSlashSuggestions(
  input: string,
  customCommands: readonly CustomCommandInfo[] = [],
): readonly SlashSuggestion[] {
  if (!input.startsWith("/") || input.includes("\n")) {
    return [];
  }

  const token = input.slice(1);
  if (/\s/.test(token)) {
    return [];
  }

  const prefix = token.toLowerCase();
  const builtin = SLASH_SUGGESTIONS.filter((suggestion) => suggestion.name.startsWith(prefix));
  // 自定义命令排在内置之后，名字由加载器去重（内置优先），这里只做前缀过滤。
  const custom = customCommands
    .filter((command) => command.name.startsWith(prefix))
    .map((command) => ({
      name: command.name,
      usage: `/${command.name}`,
      description: command.description,
    }));
  return [...builtin, ...custom];
}

/**
 * 把候选补全为输入文本：需要参数的只有 /model（补 `"/model "`，留空格继续输模型名），
 * 其余都补成 `/name`（补完即可 Enter 执行）。
 */
export function applySlashSuggestion(suggestion: SlashSuggestion): {
  readonly value: string;
  readonly cursorOffset: number;
} {
  const needsSpace = suggestion.name === "model";
  const value = `/${suggestion.name}${needsSpace ? " " : ""}`;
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

/** 交互端把操作交给当前会话。旧同步上下文保留给已有命令调用方。 */
export function sessionCommand(command: SlashCommand, session: Session, context: SlashContext,
  afterClear: () => Promise<void>, signal?: AbortSignal): SlashOutcome | Promise<SlashOutcome> {
  const before = session.snapshot();
  if (before.activeTurnId) return MESSAGE(BUSY_SLASH_MESSAGE);
  if (command.kind === "model") {
    if (!command.args.length) {
      return MESSAGE("当前模型：" + before.currentModel + "\n上次保存的模型：" + (before.storedModel ?? "未知") +
        "\n使用 /model <名称> 切换，保存对话时记录新选择。");
    }
    if (command.args.length === 1) {
      const model = command.args[0]!;
      if (model.length > DEFAULT_MAX_MODEL_NAME_LENGTH) return MESSAGE("模型名过长（最多 100 个字符）。");
      return session.setModel(model).then(() => executeSlash(command, context),
        (error: Error) => MESSAGE("模型切换失败：" + error.message));
    }
  }
  if (command.kind === "clear") {
    return session.clear().then(async () => {
      await afterClear();
      return executeSlash(command, context);
    });
  }
  if (command.kind === "compact" && !command.args.length) {
    signal?.throwIfAborted();
    const pending = session.compact();
    const turn = session.snapshot().activeTurnId;
    const stop = () => { if (turn) session.cancel(turn); };
    signal?.addEventListener("abort", stop, {once: true});
    return pending.then((state): SlashOutcome => {
      if (!state) return MESSAGE("没有新增的早期对话可压缩，历史未改变。");
      const messages = before.messages.map((m): Message => m.role === "assistant" ? {...m, toolCalls: [...m.toolCalls]} : m);
      return {kind: "compact", messages, text: "已手动压缩上下文，保留最近两轮和完整原文。" };
    }, (error: Error) => MESSAGE(error.message)).finally(() => signal?.removeEventListener("abort", stop));
  }
  return executeSlash(command, context);
}

/** 只对终端原始输入调用。此处不查文件，先让待发消息保持可撤回。 */
function singlePath(value: string): string | undefined {
  const raw = value.trim();
  const file = /^"([^"\r\n]+)"$/.exec(raw)?.[1] ?? raw;
  if (/["\r\n\0]/.test(file)) return;
  return /^(?:[A-Za-z]:[\\/]|\/(?!\/))/.test(file) ? file : undefined;
}

export function attachmentPath(line: string) {
  return singlePath(line.replace(/^\/attach(?:\s+|$)/i, ""));
}

export function inputFile(text: string) {
  const request = /^(?:请)?(?:帮我)?(?:分析|读取|查看|检查|阅读)\s*"([^"\r\n]+)"(?:\s*(?:里|中)(?:的)?(?:报错|错误|内容|日志))?[。！]?$/.exec(text);
  return singlePath(request?.[1] ?? text);
}
