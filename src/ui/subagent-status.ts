/**
 * 子代理状态桥：工具内部只回调 start/end，App 订阅后渲染状态行。
 *
 * 为什么单独一个文件：工具层不能 import Ink（AGENTS.md §3），
 * 状态行又要跟压缩/重试一样"只在真的跑的时候出现"，所以用控制器把两者隔开。
 */

export const SUBAGENT_STATUS_TEXT = "子代理运行中…";

/** 子代理状态控制器：纯逻辑，可在 node:test 里直接驱动。 */
export interface SubagentStatusController {
  /** 子代理开始；重复调用只有第一次通知。 */
  start(): void;
  /** 子代理结束（成功/失败/取消）；未开始时调用无副作用。 */
  end(): void;
  /** 清空状态（新会话/退出时用），不等待进行中的任务。 */
  clear(): void;
  subscribe(listener: () => void): () => void;
  /** 当前是否运行中；App 首次渲染时读一次初始值。 */
  current(): boolean;
}

export function createSubagentStatusController(): SubagentStatusController {
  const listeners = new Set<() => void>();
  let running = false;

  const notify = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    start(): void {
      if (running) {
        return;
      }
      running = true;
      notify();
    },
    end(): void {
      if (!running) {
        return;
      }
      running = false;
      notify();
    },
    clear(): void {
      if (!running) {
        return;
      }
      running = false;
      notify();
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    current(): boolean {
      return running;
    },
  };
}
