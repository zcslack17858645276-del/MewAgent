import { addAbortListener } from "node:events";
import type { ToolControl, ToolResult } from "../types.js";

/** 检查回调也可能同步触发停止。无法确认归属时一律不启动新操作。 */
export function isToolCurrent(control?: ToolControl): boolean {
  if (control?.signal?.aborted) return false;
  try {
    if (control?.isCurrent && control.isCurrent() !== true) return false;
    return !control?.signal?.aborted;
  } catch {
    return false;
  }
}

export function notExecuted(control: ToolControl): ToolResult {
  return {
    ok: false,
    output: control.signal?.aborted
      ? "Error: 用户已中断本次执行，工具未执行。已完成的结果仍然有效。"
      : "Error: 本次请求已失效，工具未执行。请按当前指令重新请求。",
  };
}

/** 仅用于不产生工具副作用的审批等待。迟到的拒绝仍由 race 接收，不遗留监听。 */
export async function waitForApproval<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  if (!signal) return pending;
  let cancel!: () => void;
  const stopped = new Promise<undefined>(resolve => { cancel = () => resolve(undefined); });
  const listener = addAbortListener(signal, cancel);
  try {
    return await Promise.race([pending, stopped]);
  } finally {
    listener[Symbol.dispose]();
  }
}

/** 宿主负责收回自己启动的资源。已结算或能同步响应取消的工具优先交还真实结果，
 * 其他调用只解除等待，不能声称撤回成功。迟到的拒绝仍由 race 消费。 */
export async function waitForHostTool(pending: Promise<ToolResult>, signal: AbortSignal): Promise<ToolResult | undefined> {
  let stop!: () => void;
  const unknown = new Promise<undefined>(resolve => { stop = () => queueMicrotask(() => resolve(undefined)); });
  const listener = addAbortListener(signal, stop);
  try {
    return await Promise.race([pending, unknown]);
  } finally {
    listener[Symbol.dispose]();
  }
}
