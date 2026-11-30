// V2-2-3：会话选择器的启动入口。与 `start-setup.tsx` 同思路：
// 把 Ink 渲染细节关在 UI 层，`index.ts` 只依赖注入函数（测试可替换）。

import React from "react";
import { render } from "ink";

import type { SessionIndexEntry } from "../session/store.js";
import { SessionPicker } from "./SessionPicker.js";

/** `index.ts` 传入的选择器参数。 */
export interface StartSessionPickerOptions {
  readonly version: string;
  readonly workspace: string;
  /** 全部会话（已按 updatedAt 倒序）；组件内部只展示最近 10 条。 */
  readonly sessions: readonly SessionIndexEntry[];
}

/** 选择结果：进入选中会话，或取消（按新会话启动）。 */
export type SessionPickResult =
  | { readonly kind: "selected"; readonly id: string }
  | { readonly kind: "cancelled" };

/** 渲染会话选择器并等待退出；不抛异常，取消时返回 cancelled。 */
export async function startSessionPicker(
  options: StartSessionPickerOptions,
): Promise<SessionPickResult> {
  let result: SessionPickResult = { kind: "cancelled" };
  const element = React.createElement(SessionPicker, {
    version: options.version,
    workspace: options.workspace,
    sessions: options.sessions,
    onSelect: (id: string) => {
      result = { kind: "selected", id };
    },
    onCancel: () => {
      result = { kind: "cancelled" };
    },
  });
  const instance = render(element, { exitOnCtrlC: false });
  await instance.waitUntilExit();
  return result;
}
