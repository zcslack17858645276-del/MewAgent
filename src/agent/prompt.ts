// S1-3 system prompt（先简版）：S1-5 的 `--print` 与 S2 的 loop 负责把它放在消息首位。
//
// 原则：短、稳定、可预测；不写会随实现细节过期的指令（工具列表由调用方传入）。
// 改了文案就把 SYSTEM_PROMPT_VERSION +1，方便从日志定位行为变化。

import { MEMORY_CONFLICT_NOTE, MEMORY_SECTION_TITLE } from "../context/memory.js";
import type { Message } from "../types.js";
import { PLAN_MODE_SECTION_TITLE } from "./plan-mode.js";

/** system prompt 文案版本号；只用于观测/排查，不参与逻辑。V4-5-1 起支持计划模式段。 */
export const SYSTEM_PROMPT_VERSION = 4;

export interface SystemPromptOptions {
  /** 会话工作区绝对路径；告诉模型文件操作的边界。 */
  workspace: string;
  /** 可用工具名列表；S2 起由 registry 传入，空/缺省表示当前没有工具。 */
  toolNames?: readonly string[];
  /**
   * `memory.md` 拼好的正文（`context/memory.ts` 的 `MemorySnapshot.text`）。
   * 空/缺省时不追加任何段落，保持与 v0.2 完全一致。
   */
  memory?: string;
  /**
   * 当前激活的技能（V4-2-2）：正文来自磁盘上的 `SKILL.md`，每轮由调用方重新读取。
   * 缺省或正文为空时不追加段落（保证无技能时 prompt 与 v0.3 逐字节一致）。
   */
  skill?: { readonly name: string; readonly body: string };
  /**
   * 计划模式（V4-5-1）：只读调查、先给分步计划，等用户 `/plan` 退出后再动手。
   * 缺省/false 时不追加段落（保证关闭计划模式时 prompt 与 v0.3 逐字节一致）。
   */
  planMode?: boolean;
}

/** 计划模式的固定指令：只约束行为，不承诺工具层一定拦住（拦住是权限闸的职责）。 */
const PLAN_MODE_RULES = [
  "当前处于计划模式：只做只读调查（read_file / glob / grep），不写文件、不执行命令、不改代码。",
  "先把方案说清楚：分步计划、每步要改哪些文件、为什么、风险与怎么验证。",
  "写类工具会被拒绝；等用户输入 /plan 退出计划模式后，再按计划实现。",
];

/** 构造 system prompt 文本（纯函数，便于单测与调试时打印）。 */
export function buildSystemPrompt(options: SystemPromptOptions): string {
  const toolNames = options.toolNames ?? [];
  const toolLine =
    toolNames.length > 0
      ? `可用工具：${toolNames.join("、")}。需要读文件或执行命令时再调用工具，不要编造工具结果。`
      : "当前没有可用工具：只回答，不要声称调用了工具。";

  return [
    "你是 MewAgent，一个在终端里工作的 CLI 编程助手。",
    `当前工作区：${options.workspace}`,
    toolLine,
    "规则：",
    "- 使用中文回答，先给结论再给必要细节；代码块标注语言。",
    "- 不确定的事实先查证（读文件、看命令输出），不要编造。",
    "- 不要输出与任务无关的客套话；不要声称做过未做的事。",
    "- 涉及写文件、删除、执行命令时，先说明将要做什么（确认由上层权限闸负责）。",
    ...buildMemorySection(options.memory),
    ...buildSkillSection(options.skill),
    ...buildPlanModeSection(options.planMode),
  ].join("\n");
}

/**
 * 记忆段放在规则之后：先给通用规则，再给项目约定，模型更容易判断后者是补充。
 * 冲突说明必须在正文前，避免把过期约定当成硬约束。
 */
function buildMemorySection(memory: string | undefined): string[] {
  const text = memory?.trim();
  if (text === undefined || text === "") {
    return [];
  }
  return ["", MEMORY_SECTION_TITLE, MEMORY_CONFLICT_NOTE, text];
}

/**
 * 技能段放在记忆段之后：项目约定是长期背景，技能是"这次任务专用的一套做法"，
 * 后出现的更具体，模型更容易把它当成当前任务的执行细则。
 */
function buildSkillSection(skill: SystemPromptOptions["skill"]): string[] {
  const body = skill?.body.trim();
  if (skill === undefined || body === undefined || body === "") {
    return [];
  }
  return ["", `## 当前技能：${skill.name}`, body];
}

/**
 * 计划模式段放在最后：它是"这一次的运行约束"，比项目约定/技能更临时、优先级更高，
 * 模型读完前面的长期背景后，最后看到的是当前最硬的行为限制。
 */
function buildPlanModeSection(planMode: boolean | undefined): string[] {
  if (planMode !== true) {
    return [];
  }
  return ["", PLAN_MODE_SECTION_TITLE, ...PLAN_MODE_RULES];
}

/**
 * 把 system prompt 归一到消息列表首位，并保证只出现一条。
 *
 * 已有 system 消息（例如会话恢复时的旧版本 prompt）会被替换，其余消息顺序不变；
 * 返回新数组，不修改入参。对应 testing.md S1-3 第 3 条「system prompt 在首位且不重复」。
 */
export function withSystemPrompt(messages: readonly Message[], prompt: string): Message[] {
  const rest = messages.filter((message) => message.role !== "system");
  return [{ role: "system", content: prompt }, ...rest];
}
