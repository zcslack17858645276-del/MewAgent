import type {
  ApprovalChoice,
  ApprovalPrompt,
  ApprovalRequest,
} from "../safety/permissions.js";

export interface ApprovalController {
  /** 传给 `createPermissionGate({ ask })` 的审批函数。 */
  readonly ask: ApprovalPrompt;
  /** 订阅 pending 变化；返回取消订阅函数。 */
  subscribe(listener: () => void): () => void;
  /** 当前等待中的审批；没有等待时为 null。 */
  current(): ApprovalRequest | null;
  /** UI 按键后调用：解决当前等待。没有等待时返回 false（按键被忽略）。 */
  respond(choice: ApprovalChoice): boolean;
}

interface PendingApproval {
  readonly request: ApprovalRequest;
  readonly resolve: (choice: ApprovalChoice) => void;
}

export function createApprovalController(): ApprovalController {
  const listeners = new Set<() => void>();
  let pending: PendingApproval | null = null;

  const notify = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };

  const ask: ApprovalPrompt = (request, signal) =>
    new Promise<ApprovalChoice>((resolve) => {
      if (signal?.aborted) return resolve("n");
      // Agent Loop 串行执行工具，正常不会重叠；真重叠说明有 bug，显式报错比
      // 静默覆盖前一个审批更安全（gate 会把它当作审批失败按拒绝处理）。
      if (pending !== null) {
        throw new Error("已有审批在进行中，不能重复请求。");
      }

      const finish = (choice: ApprovalChoice) => {
        signal?.removeEventListener("abort", cancel);
        resolve(choice);
      };
      const cancel = () => {
        if (pending?.resolve !== finish) return;
        pending = null;
        finish("n");
        notify();
      };
      pending = { request, resolve: finish };
      signal?.addEventListener("abort", cancel, { once: true });
      notify();
    });

  return {
    ask,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    current: () => pending?.request ?? null,
    respond(choice) {
      if (pending === null) {
        return false;
      }

      const { resolve } = pending;
      pending = null;
      // 先通知 UI 收起审批、再解决 Promise：避免 gate 继续执行后产生的
      // tool_end 事件与审批弹窗同帧，界面出现一闪而过的残留。
      notify();
      resolve(choice);
      return true;
    },
  };
}

import type { ApprovalHandler, ApprovalResponder, BoundApprovalRequest } from "../types.js";

/** Ink 只转交屏幕上那一项的答复。挂起、撤销和授权均由权限闸处理。 */
export function terminalApprovals() {
  let pending: { request: BoundApprovalRequest; answer: ApprovalResponder } | undefined;
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };
  const receive: ApprovalHandler = (request, answer) => {
    pending = { request, answer };
    notify();
  };
  return {
    receive,
    current: () => pending?.request ?? null,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    resolved(id: string) {
      if (pending?.request.requestId !== id) return;
      pending = undefined;
      notify();
    },
    respond(choice: ApprovalChoice, shown: BoundApprovalRequest) {
      if (!pending || shown !== pending.request) return false;
      return pending.answer(shown, choice === "y" ? "once" : choice === "a" ? "session" : "deny") === "accepted";
    },
  };
}
