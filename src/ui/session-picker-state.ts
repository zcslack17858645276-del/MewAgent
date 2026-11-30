// 会话选择器的纯逻辑层：不 import Ink，便于单测（testing.md V2-2-3 约定 `tests/session-picker.test.ts`）。
//
// 设计（plan D4/D5）：`listSessions` 已按 updatedAt 倒序；选择器最多显示最近 10 条，
// ↑↓ 在可见范围内移动（到边界即停，不循环），Enter 进入、Esc 取消（按新会话启动）。

import type { SessionIndexEntry } from "../session/store.js";

/** 选择器最多显示多少条会话（plan：最近 10 条）。 */
export const SESSION_PICKER_LIMIT = 10;

/** 取最近 N 条（输入已按 updatedAt 倒序，最新的在最前）。 */
export function selectVisibleSessions(
  sessions: readonly SessionIndexEntry[],
  limit: number = SESSION_PICKER_LIMIT,
): readonly SessionIndexEntry[] {
  if (limit <= 0) {
    return [];
  }
  return sessions.slice(0, limit);
}

/** 移动光标：到边界即停（与列表条目数无关的越界输入也安全）。 */
export function moveCursor(current: number, delta: number, count: number): number {
  if (count <= 0) {
    return 0;
  }
  const next = current + delta;
  if (next < 0) {
    return 0;
  }
  if (next > count - 1) {
    return count - 1;
  }
  return next;
}

/**
 * 选择器里的更新时间：固定 `YYYY-MM-DD HH:mm`（本地时区），非法串原样返回，
 * 避免一条坏数据打断整个列表渲染。
 */
export function formatPickerTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
