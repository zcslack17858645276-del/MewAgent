import type { HookNotice } from "../tools/hooked-registry.js";

/**
 * Hook 提示桥（V4-3-2）。
 *
 * 与 `skill-status.ts` 同一套路：index.ts 持有控制器、执行器把结果推到这里，
 * App 订阅后写进历史区。控制器不认识 Ink，也不保存状态——每条提示都该被看到，
 * 而不是只保留"最近一条"。
 */
export interface HookStatusController {
  report(notice: HookNotice): void;
  subscribe(listener: (notice: HookNotice) => void): () => void;
}

export const createHookStatusController = (): HookStatusController => {
  const listeners = new Set<(notice: HookNotice) => void>();
  return {
    report: (notice) => {
      for (const listener of listeners) {
        listener(notice);
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};
