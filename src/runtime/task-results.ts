import { waitForResponse } from "../llm/abort.js";
import { boundedResult, unknownExecution, wasTruncated } from "../tools/output.js";
import type { TaskCallOutcome, TaskContext, TaskFilter, ToolResult } from "../types.js";
import type { Credentials } from "./credentials.js";

export type Execution = Parameters<TaskFilter>[0];

export function executionResult(value: ToolResult, builtin: boolean): Execution {
  const { ok, output } = value;
  if (typeof ok !== "boolean" || typeof output !== "string") throw new TypeError("无效工具结果。");
  const unknown = builtin && unknownExecution(value);
  const execution = unknown ? "unknown" : ok ? "succeeded" : "failed";
  // 内置文件和进程错误可能包含系统路径及底层异常。只回传可用于修正的安全说明。
  const text = unknown ? "Error: 结果未知，请先核实操作状态。"
    : builtin && !ok ? "Error: 操作未成功，请检查参数、路径或命令状态。" : output;
  return { ok, output: text, execution, truncated: builtin && wasTruncated(value) };
}

export function taskResults(
  policy: TaskFilter | "standard" | undefined, credentials: Credentials, calls: TaskCallOutcome[],
) {
  let failed = false;
  function protect(text: string) {
    const redacted = credentials.redact(text);
    return credentials.containsSensitiveJson(redacted) ? "[REDACTED]" : redacted;
  }
  const filter = async (ctx: TaskContext, value: Execution) => {
    const { step, callId, toolName, signal } = ctx;
    const { execution, ok } = value;
    const reason = execution === "not_started" ? signal.aborted ? "cancelled" : failed ? "result_filter_failed" : "not_allowed"
      : execution === "unknown" ? "unknown" : !ok ? "tool_failed" : undefined;
    const outcome = Object.freeze({ step, callId, toolName, execution, ...(reason && { reason }) });
    calls.push(outcome);
    let text: string | null = null;
    if (!failed && !signal.aborted) {
      try {
        const output = protect(value.output);
        if (!policy) throw new TypeError("缺少工具结果策略。");
        text = policy === "standard" ? output : await waitForResponse(
          Promise.resolve(policy(Object.freeze({ ...value, output }), ctx)), signal);
        if (text !== null && typeof text !== "string") throw new TypeError("无效的过滤结果。");
      } catch {
        if (!signal.aborted) failed = true;
      }
    }
    const halt = failed || signal.aborted;
    const safe = halt || text === null ? "工具结果已隐藏。" : protect(text);
    return { result: boundedResult({ ok, output: safe }), halt, outcome };
  };
  return { filter, filterFailed: () => failed };
}
