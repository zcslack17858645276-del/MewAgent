import type { HookNotice } from "../tools/hooked-registry.js";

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
