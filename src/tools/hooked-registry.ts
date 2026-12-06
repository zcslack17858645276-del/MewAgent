import type { HookDefinition, HookEvent } from "../hooks/config.js";
import { hookFailureWarnings, runHooks } from "../hooks/runner.js";
import type { HookRunResult } from "../hooks/runner.js";
import type { ToolCall, ToolDefinition, ToolResult, ToolRunContext } from "../types.js";
import { ToolRegistry } from "./registry.js";

/**
 * 带 Hook 的工具注册表（V4-3-2）。
 *
 * 边界：
 * - 只在**已注册工具**上前置/后置执行 hook；未知工具、坏 JSON 仍由底层注册表兜底；
 * - `before_tool` 退出码 2 相当于一次"工具级拒绝"：返回 `{ ok:false }`，原因回填给模型；
 * - 其它 hook 失败只产生告警，不影响工具执行；
 * - 子代理必须用 `withoutHooks()` 拿到底层注册表（ADR-0002 §4：子代理内部工具不触发钩子），
 *   这样递归调用不会把用户配置的副作用放大。
 */

/** 提示条目的种类；warning/blocked 会被 UI 当错误色，info 是普通系统消息。 */
export interface HookNotice {
  readonly kind: "info" | "warning" | "blocked";
  readonly text: string;
}

export const HOOK_NOTICE_MAX_CHARS = 200;

/** 写进 hook stdin 的工具输出上限：hook 多数只关心"成功/失败 + 摘要"，没必要传 30KB。 */
export const HOOK_PAYLOAD_OUTPUT_MAX_CHARS = 4_000;

export interface HookedToolRegistryOptions {
  readonly onNotice?: (notice: HookNotice) => void;
  readonly env?: NodeJS.ProcessEnv;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * hook 需要的参数是结构化对象；模型给的 `arguments` 是字符串，能解析成对象就解析，
 * 否则原样传字符串（hook 自己决定怎么处理，执行器不替它猜）。
 */
export const parseHookArguments = (raw: unknown): unknown => {
  if (typeof raw !== "string") {
    return raw;
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isPlainObject(parsed) ? parsed : trimmed;
  } catch {
    return trimmed;
  }
};

const firstLine = (text: string): string => {
  const line = text.trim().split(/\r?\n/u)[0] ?? "";
  return line.length <= HOOK_NOTICE_MAX_CHARS ? line : `${line.slice(0, HOOK_NOTICE_MAX_CHARS)}…`;
};

const limitPayloadOutput = (output: string): string =>
  output.length <= HOOK_PAYLOAD_OUTPUT_MAX_CHARS
    ? output
    : `${output.slice(0, HOOK_PAYLOAD_OUTPUT_MAX_CHARS)}\n…（输出过长，已截断）`;

export class HookedToolRegistry extends ToolRegistry {
  readonly #base: ToolRegistry;
  readonly #hooks: readonly HookDefinition[];
  readonly #onNotice: ((notice: HookNotice) => void) | undefined;
  readonly #env: NodeJS.ProcessEnv | undefined;

  constructor(base: ToolRegistry, hooks: readonly HookDefinition[], options: HookedToolRegistryOptions = {}) {
    super(
      base.names().map((name) => {
        const tool = base.get(name);
        if (tool === undefined) {
          throw new Error(`工具 ${name} 在底层注册表中不存在。`);
        }
        return tool satisfies ToolDefinition;
      }),
    );
    this.#base = base;
    this.#hooks = hooks;
    this.#onNotice = options.onNotice;
    this.#env = options.env;
  }

  /** 子代理入口：拿回不触发钩子的底层注册表。 */
  withoutHooks(): ToolRegistry {
    return this.#base;
  }

  #report(notice: HookNotice): void {
    this.#onNotice?.(notice);
  }

  #options(): { env?: NodeJS.ProcessEnv } {
    return this.#env === undefined ? {} : { env: this.#env };
  }

  async #runEvent(event: HookEvent, tool: { name: string; arguments: unknown }, result?: { ok: boolean; output: string }): Promise<HookRunResult> {
    const outcome = await runHooks(
      this.#hooks,
      { event, tool, ...(result === undefined ? {} : { result }) },
      this.#options(),
    );
    for (const warning of hookFailureWarnings(outcome)) {
      this.#report({ kind: "warning", text: warning });
    }
    return outcome;
  }

  #reportStdout(event: HookEvent, outcomes: readonly { ok: boolean; stdout: string }[]): void {
    for (const outcome of outcomes) {
      const line = firstLine(outcome.stdout);
      if (outcome.ok && line !== "") {
        this.#report({ kind: "info", text: `Hook ${event}：${line}` });
      }
    }
  }

  override async run(call: ToolCall, ctx: ToolRunContext): Promise<ToolResult> {
    const rawName: unknown = call?.name;
    const name = typeof rawName === "string" ? rawName.trim() : "";
    // 未知工具/空名不跑 hook：没有可信的工具名可以 match，交给底层注册表给标准错误。
    if (name === "" || this.get(name) === undefined) {
      return this.#base.run(call, ctx);
    }

    const tool = { name, arguments: parseHookArguments(call.arguments) };
    const before = await this.#runEvent("before_tool", tool);
    if (before.blocked) {
      const reason = before.reason ?? "未给出原因";
      this.#report({ kind: "blocked", text: `Hook 阻止了工具 ${name}：${reason}` });
      return {
        ok: false,
        output:
          `Error: Hook 阻止了工具调用 ${name}：${reason}\n` +
          `下一步：按 hook 的要求调整调用；若认为误拦，修改 hooks.json 后重试。`,
      };
    }
    this.#reportStdout("before_tool", before.outcomes);

    const result = await this.#base.run(call, ctx);

    const after = await this.#runEvent("after_tool", tool, {
      ok: result.ok,
      output: limitPayloadOutput(result.output),
    });
    this.#reportStdout("after_tool", after.outcomes);
    return result;
  }
}
