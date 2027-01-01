/** 兼容服务可自定义结束原因，但不能把异常、截断工具批次或缺失调用当作完成。 */
export function validFinish(reason: string | null, hasCalls: boolean): boolean {
  if (!reason || reason.trim() !== reason
      || /^(?:aborted|cancelled|canceled|error|failed|incomplete|function_call)$/i.test(reason)) return false;
  return hasCalls ? reason === "stop" || reason === "tool_calls" : reason !== "tool_calls";
}
