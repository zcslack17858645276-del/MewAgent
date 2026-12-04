// V3-2-4：压缩状态桥（`agent/loop` 的 `onCompressPhase` 回调 → TUI 状态行）。
//
// 与审批桥/重试桥同样用"控制器 + 订阅"模式：index.ts 创建并接线，App 订阅后渲染。
// 这里不 import Ink，纯逻辑可单测（tests/compress-state.test.ts）；状态行文案与
// "压缩结束系统消息"也放在这里，保证测试与 UI 用同一份口径。

import type { CompressResult } from "../context/compress.js";

/** 压缩状态：null 表示空闲；running 表示正在压缩；结束时应带结果（中断路径无结果）。 */
export type CompressState =
  | { readonly running: true }
  | { readonly running: false; readonly info: CompressResult | undefined };

export interface CompressStatusController {
  /** 压缩开始：状态行显示「正在压缩上下文（Esc 取消）」。 */
  start(): void;
  /** 压缩结束：带结果时额外给出一条系统消息；中断时没有结果。 */
  end(info?: CompressResult): void;
  /** 一轮结束兜底清空，避免异常路径把提示挂到下一轮。 */
  clear(): void;
  subscribe(listener: () => void): () => void;
  current(): CompressState | null;
}

export function createCompressStatusController(): CompressStatusController {
  const listeners = new Set<() => void>();
  let current: CompressState | null = null;

  const notify = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };

  const update = (next: CompressState | null): void => {
    current = next;
    notify();
  };

  return {
    start: () => update({ running: true }),
    end: (info) => update({ running: false, info }),
    clear: () => {
      if (current === null) {
        return;
      }
      update(null);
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

/** 压缩进行中的状态行文案。 */
export const COMPRESS_STATUS_TEXT = "正在压缩上下文（Esc 取消）";

/**
 * 状态行的显示延迟（毫秒）。
 *
 * 每次请求前都会调用压缩器；未超预算时几十毫秒就结束，立刻显示状态行会让正常
 * 轮次也闪一下「正在压缩」。等一小会儿再显示，只有真正慢的压缩才会被看到。
 */
export const COMPRESS_STATUS_DELAY_MS = 150;

/**
 * 压缩结束的系统消息。
 *
 * 每次请求前都会走一遍压缩器，未超预算时是空操作——这种情况下返回 null，
 * 避免每轮都往历史区刷一行"已压缩 0 轮"。
 */
export function formatCompressSummary(info: CompressResult): string | null {
  const compressedTurns = info.droppedTurns + info.summarizedTurns;
  const saved = Math.max(0, info.beforeTokens - info.afterTokens);

  if (compressedTurns === 0) {
    if (!info.truncated) {
      return null;
    }
    return `最新一轮超预算，已截断内容（≈${saved} token 已释放）`;
  }

  const details: string[] = [];
  if (info.summarizedTurns > 0) {
    details.push(`摘要 ${info.summarizedTurns} 轮`);
  }
  if (info.droppedTurns > 0) {
    details.push(`丢弃 ${info.droppedTurns} 轮`);
  }
  details.push(`≈${saved} token 已释放`);
  if (info.truncated) {
    details.push("最新轮已截断");
  }
  return `已压缩 ${compressedTurns} 轮（${details.join("，")}；保留最近 ${info.keptTurns} 轮）`;
}
