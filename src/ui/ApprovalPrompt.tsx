import { Box, Text, useInput } from "ink";
import type { ReactElement } from "react";

import type { ApprovalChoice, ApprovalRequest } from "../safety/permissions.js";
import { DEFAULT_THEME } from "./theme.js";
import type { Theme } from "./theme.js";

export interface ApprovalPromptProps {
  readonly request: ApprovalRequest;
  readonly onDecision: (choice: ApprovalChoice) => void;
  readonly theme?: Theme | undefined;
}

export function ApprovalPrompt({
  request,
  onDecision,
  theme = DEFAULT_THEME,
}: ApprovalPromptProps): ReactElement {
  useInput((input, key) => {
    if (key.escape) {
      onDecision("n");
      return;
    }

    // 只接受单字符按键；忽略粘贴的多字符与其它组合键。
    if (key.ctrl || key.meta || input.length !== 1) {
      return;
    }

    const normalized = input.toLowerCase();
    if (normalized === "y") {
      onDecision("y");
      return;
    }
    if (normalized === "a") {
      onDecision("a");
      return;
    }
    if (normalized === "n") {
      onDecision("n");
    }
  });

  return (
    <Box flexDirection="column" marginTop={1}>
      <Text color={theme.warning}>
        ⚠ 需要审批：{request.toolName}（{request.readOnly ? "只读" : "写操作"}）
      </Text>
      <Text> {request.summary}</Text>
      {request.reason !== undefined ? (
        <Text color={theme.quote} dimColor={theme.dim}>
          {" "}
          {request.reason}
        </Text>
      ) : null}
      <Text>
        <Text color={theme.success}>y</Text> 允许一次 · <Text color={theme.success}>a</Text>{" "}
        本会话总是允许此工具 · <Text color={theme.error}>n</Text> 拒绝 ·{" "}
        <Text color={theme.error}>Esc</Text> 拒绝
      </Text>
    </Box>
  );
}
