import React, { useState } from "react";
import { Box, Text, useApp, useInput } from "ink";

import type { SessionIndexEntry } from "../session/store.js";
import { formatPickerTime, moveCursor, selectVisibleSessions } from "./session-picker-state.js";

export interface SessionPickerProps {
  readonly version: string;
  readonly workspace: string;
  /** `listSessions` 的结果，已按 updatedAt 倒序。 */
  readonly sessions: readonly SessionIndexEntry[];
  /** Enter 确认后回调（随后组件自行退出）。 */
  readonly onSelect: (id: string) => void;
  /** Esc / Ctrl+C 取消后回调（随后组件自行退出）。 */
  readonly onCancel: () => void;
}

/** 会话选择器：最近 10 条，↑↓ 移动，Enter 进入，Esc 取消并新建。 */
export function SessionPicker(props: SessionPickerProps): React.ReactElement {
  const { version, workspace, sessions, onSelect, onCancel } = props;
  const { exit } = useApp();
  const visible = selectVisibleSessions(sessions);
  const [cursor, setCursor] = useState(0);

  useInput((input, key) => {
    if (key.upArrow) {
      setCursor((current) => moveCursor(current, -1, visible.length));
      return;
    }
    if (key.downArrow) {
      setCursor((current) => moveCursor(current, 1, visible.length));
      return;
    }
    if (key.return) {
      const chosen = visible[cursor];
      if (chosen !== undefined && chosen.corrupt === undefined) {
        onSelect(chosen.id);
        exit();
      }
      return;
    }
    if (key.escape || (key.ctrl && input === "c")) {
      onCancel();
      exit();
    }
  });

  return (
    <Box flexDirection="column">
      <Text color="cyan">
        mewagent {version} · 选择要恢复的会话
      </Text>
      <Text color="gray">
        工作区：{workspace} · ↑↓ 移动 · Enter 进入 · Esc 取消并新建 · 损坏条目不可进入
      </Text>
      <Text> </Text>
      {visible.map((entry, index) => {
        const selected = index === cursor;
        const corrupt = entry.corrupt !== undefined;
        return (
          <Text key={entry.id} color={corrupt ? "red" : selected ? "green" : undefined}>
            {selected ? "› " : "  "}
            {entry.title}
            <Text color="gray">
              {"  "}
              {entry.id} · {formatPickerTime(entry.updatedAt)} · {entry.messageCount} 条
              {corrupt ? " · ⚠ 损坏" : ""}
            </Text>
          </Text>
        );
      })}
      <Text color="gray">
        {sessions.length > visible.length
          ? `共 ${sessions.length} 个会话，显示最近 ${visible.length} 个`
          : `共 ${sessions.length} 个会话`}
      </Text>
    </Box>
  );
}
