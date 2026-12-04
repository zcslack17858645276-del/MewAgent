// V3-1-1：重试状态桥（`llm/retry` 的 onRetry 回调 → TUI 状态行）。
//
// 与审批桥同样是"控制器 + 订阅"模式：index.ts 创建并接线，App 订阅后渲染；
// 这里不 import Ink，纯逻辑可单测（tests/retry-status.test.ts）。

import type { RetryAttemptInfo } from "../llm/retry.js";

export interface RetryStatusController {
  /** 收到"即将重试"的事件；同一轮内多次重试以最后一次为准。 */
  report(info: RetryAttemptInfo): void;
  /** 一轮结束（成功/失败/中断）后清空，避免旧提示挂到下一轮。 */
  clear(): void;
  subscribe(listener: () => void): () => void;
  current(): RetryAttemptInfo | null;
}

export function createRetryStatusController(): RetryStatusController {
  const listeners = new Set<() => void>();
  let current: RetryAttemptInfo | null = null;

  const notify = (): void => {
    for (const listener of listeners) listener();
  };

  return {
    report: (info) => {
      current = info;
      notify();
    },
    clear: () => {
      if (current === null) return;
      current = null;
      notify();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    current: () => current,
  };
}

/** 等待时长的口语化写法：少于 1 秒用毫秒，否则用秒（最多一位小数）。 */
export function formatRetryDelay(delayMs: number): string {
  if (!Number.isFinite(delayMs)) {
    return "0 毫秒";
  }

  if (delayMs < 1_000) {
    return `${Math.max(0, Math.round(delayMs))} 毫秒`;
  }

  const seconds = delayMs / 1_000;
  return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)} 秒`;
}

/** 状态行文案，例如「第 1 次重试（0.5 秒后）：HTTP 500」。 */
export function formatRetryStatus(info: RetryAttemptInfo): string {
  return `第 ${info.attempt} 次重试（${formatRetryDelay(info.delayMs)}后）：${info.reason}`;
}
