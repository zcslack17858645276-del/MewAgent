import { runAgent } from "../agent/loop.js";
import type { AgentLoopResult, UsageSummary } from "../agent/loop.js";
import type {
  Gate,
  LlmClient,
  Message,
  ToolDefinition,
  ToolResult,
} from "../types.js";
import { ToolRegistry } from "./registry.js";

export const SUBAGENT_TOOL_NAME = "subagent";
/** 子代理默认步数上限；模型可通过 `maxSteps` 调低或调高，但会被夹取到 1–15。 */
export const SUBAGENT_DEFAULT_MAX_STEPS = 10;
export const SUBAGENT_MAX_STEPS_LIMIT = 15;
/** 回填给主代理的结果上限，与工具输出的通用 30KB 约定一致。 */
export const SUBAGENT_RESULT_MAX_BYTES = 30 * 1024;
export const SUBAGENT_USAGE_NOTICE_THRESHOLD = 40_000;

const SUBAGENT_SYSTEM_PROMPT_SECTION = [
  "## 子代理",
  "你是主代理派发的子代理，只负责完成给定任务的调研或执行，然后返回结论。",
  "规则：不要向用户提问；不要派发其他子代理；只返回结论与关键证据（文件:行号），不要复述过程。",
].join("\n");

/** 子代理工具的依赖注入；由入口在启动时/每轮组装。 */
export interface SubagentToolOptions {
  readonly llm: LlmClient;
  /** 子代理可用的工具（不应包含 subagent 自身；即使包含也会被过滤掉）。 */
  readonly baseTools: ToolRegistry;
  /** 主 system prompt（字符串或惰性求值），子代理会在其末尾追加「## 子代理」段。 */
  readonly systemPrompt?: string | (() => string);
  readonly gate?: Gate;
  readonly redactToolOutput?: (output: string) => string;
  /** 共享运行时不把工具前的中间文本作为子任务结论。旧 CLI 保持原展示。 */
  readonly finalAnswerOnly?: boolean;
  /** 上下文预算；透传给嵌套 loop，但不传压缩函数。 */
  readonly contextTokens?: number;
  /** 旧调用未提供父轮信号时，依次回退到 getSignal 和固定 signal。 */
  readonly signal?: AbortSignal;
  readonly getSignal?: () => AbortSignal | undefined;
  /** 子代理结束后的用量回调（入口累加进 `/cost`）。 */
  readonly onUsage?: (usage: UsageSummary) => void;
  /** 开始/结束回调，驱动状态行「子代理运行中…」。 */
  readonly onProgress?: (phase: "start" | "end") => void;
  /** 默认步数，缺省 {@link SUBAGENT_DEFAULT_MAX_STEPS}。 */
  readonly defaultMaxSteps?: number;
}

/** 把子代理包成工具定义；每次调用独立执行一次嵌套 loop。 */
export function createSubagentTool(options: SubagentToolOptions): ToolDefinition {
  // 在构造期就裁掉 subagent 自身：即使调用方把完整 registry 传进来，子代理也没有派发自己的能力。
  const nestedTools = withoutSubagent(options.baseTools);

  return {
    name: SUBAGENT_TOOL_NAME,
    description:
      "派发一个子代理去完成单一任务（调研/多步执行），只返回结论。适合需要大量读文件或多次尝试、但不想污染主上下文的场景。子代理不能派生子代理，内部写操作仍需权限审批。",
    parameters: {
      type: "object",
      properties: {
        task: {
          type: "string",
          description: "交给子代理的单一任务，写清目标、范围与期望输出。",
        },
        maxSteps: {
          type: "number",
          description: `子代理最多执行几步（1–${SUBAGENT_MAX_STEPS_LIMIT}），默认 ${SUBAGENT_DEFAULT_MAX_STEPS}。`,
        },
      },
      required: ["task"],
      additionalProperties: false,
    },
    readOnly: true,
    async run(args, ctx): Promise<ToolResult> {
      const task = typeof args["task"] === "string" ? args["task"].trim() : "";
      if (task === "") {
        return { ok: false, output: "Error: 任务描述 task 不能为空，请写清要子代理做什么。" };
      }

      const maxSteps = resolveMaxSteps(args["maxSteps"], options.defaultMaxSteps);
      const signal = ctx.signal ?? options.getSignal?.() ?? options.signal;
      // 惰性取值：主提示词每轮可能变（memory/skill），只有真正派发时才生成。
      const mainPrompt =
        typeof options.systemPrompt === "function" ? options.systemPrompt() : options.systemPrompt;
      options.onProgress?.("start");
      try {
        const result = await runAgent({
          llm: options.llm,
          onFailure: (_messages, usage) => options.onUsage?.(usage),
          tools: nestedTools,
          redactToolOutput: options.redactToolOutput,
          workspace: ctx.workspace,
          isCurrent: ctx.isCurrent, instructionSignal: ctx.instructionSignal,
          systemPrompt: buildSubagentSystemPrompt(mainPrompt),
          messages: [{ role: "user", content: task }],
          ...(options.gate === undefined ? {} : { gate: options.gate }),
          maxSteps,
          ...(signal === undefined ? {} : { signal }),
          ...(options.contextTokens === undefined ? {} : { contextTokens: options.contextTokens }),
        });
        if (result.usage !== undefined) {
          options.onUsage?.(result.usage);
        }
        if (options.finalAnswerOnly && result.stopReason === "aborted") {
          return { ok: false, output: "Error: 子代理已中止。请核对已执行的操作。" };
        }
        const last = result.messages.at(-1);
        const report = options.finalAnswerOnly
          ? { ...result, messages: result.stopReason === "stop" && last?.role === "assistant" ? [last] : [] }
          : result;
        return { ok: true, output: formatSubagentResult(report, maxSteps) };
      } catch (error) {
        return { ok: false, output: truncateSubagentResult(`Error: 子代理执行失败：${describeError(error)}`) };
      } finally {
        options.onProgress?.("end");
      }
    },
  };
}

/** 解析并夹取 `maxSteps`：非数字走默认，小数向下取整，范围 1–15。 */
export function resolveMaxSteps(
  raw: unknown,
  defaultMaxSteps: number = SUBAGENT_DEFAULT_MAX_STEPS,
): number {
  const fallback = clampStep(defaultMaxSteps);
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return fallback;
  }
  return clampStep(raw);
}

function clampStep(value: number): number {
  const floored = Math.floor(value);
  if (floored < 1) {
    return 1;
  }
  if (floored > SUBAGENT_MAX_STEPS_LIMIT) {
    return SUBAGENT_MAX_STEPS_LIMIT;
  }
  return floored;
}

/** 主 prompt + 子代理段；主 prompt 为空时只给子代理段，保证子代理仍知道自己是谁。 */
export function buildSubagentSystemPrompt(mainPrompt: string | undefined): string {
  const base = mainPrompt?.trim() ?? "";
  if (base === "") {
    return SUBAGENT_SYSTEM_PROMPT_SECTION;
  }
  return `${base}\n\n${SUBAGENT_SYSTEM_PROMPT_SECTION}`;
}

/** 从嵌套 registry 里去掉 `subagent`，返回新的注册表（防止递归派发）。 */
export function withoutSubagent(baseTools: ToolRegistry): ToolRegistry {
  const tools: ToolDefinition[] = [];
  for (const name of baseTools.names()) {
    if (name === SUBAGENT_TOOL_NAME) {
      continue;
    }
    const tool = baseTools.get(name);
    if (tool !== undefined) {
      tools.push(tool);
    }
  }
  return new ToolRegistry(tools);
}

/** 结果文本：结束原因 + 步数/用量 + 最终回答（30KB 截断，超 40k token 追加提示）。 */
export function formatSubagentResult(result: AgentLoopResult, maxSteps: number): string {
  const steps = result.steps;
  const usage = result.usage;
  const header = formatHeader(result, maxSteps);
  const finalText = lastAssistantText(result.messages);
  const usageText = usage === undefined ? "" : `，${formatUsage(usage)}`;
  const body = finalText === "" ? "（子代理没有返回文本）" : finalText;
  const output = `${header}（${steps} 步${usageText}）：\n${body}`;
  const notice = usage !== undefined && usage.totalTokens > SUBAGENT_USAGE_NOTICE_THRESHOLD
    ? `\n\n提示：本次子代理消耗 ${usage.totalTokens} token，已超过单次建议上限；再拆分任务可以避免单步过长。`
    : "";
  return truncateSubagentResult(output, SUBAGENT_RESULT_MAX_BYTES - Buffer.byteLength(notice)) + notice;
}

function formatHeader(result: AgentLoopResult, maxSteps: number): string {
  if (result.stopReason === "max_steps") {
    return `子代理达到步数上限（${maxSteps} 步上限，已停止）`;
  }
  if (result.stopReason === "aborted") {
    return "子代理已中止";
  }
  return "子代理完成";
}

function formatUsage(usage: UsageSummary): string {
  const approx = usage.estimatedTurns > 0 ? "≈" : "";
  return `${approx}${usage.totalTokens} token`;
}

/** 取最后一条有正文的 assistant 消息；工具调用轮通常 content 为空。 */
function lastAssistantText(messages: readonly Message[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message !== undefined && message.role === "assistant") {
      const text = message.content.trim();
      if (text !== "") {
        return text;
      }
    }
  }
  return "";
}

/** Buffer.write 只写入完整的 UTF-8 字符，尾部预留截断提示。 */
export function truncateSubagentResult(output: string, budget = SUBAGENT_RESULT_MAX_BYTES): string {
  if (Buffer.byteLength(output) <= budget) return output;
  const marker = "\n…（子代理结果超过 30KB，已截断）";
  const prefix = Buffer.alloc(budget - Buffer.byteLength(marker));
  const length = prefix.write(output);
  return prefix.toString("utf8", 0, length) + marker;
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    const message = error.message.trim();
    return message === "" ? error.name : message;
  }
  return String(error);
}
