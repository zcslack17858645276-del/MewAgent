// 终端只订阅会话并呈现进度。真实历史、队列和保存均属于 Runtime。
import { stripVTControlCharacters } from "node:util";
import {
  Box,
  Static,
  Text,
  measureElement,
  useCursor,
  useInput,
} from "ink";
import type { CursorPosition, DOMElement } from "ink";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type { Session, Message, BoundApprovalRequest, SessionSnapshot } from "../types.js";
import type { terminalApprovals } from "./approval.js";
import type { ApprovalChoice } from "../safety/permissions.js";
import { ApprovalPrompt } from "./ApprovalPrompt.js";
import { COMPRESS_STATUS_TEXT } from "./compress-status.js";
import type { RetryStatusController } from "./retry-status.js";
import { formatRetryStatus } from "./retry-status.js";
import { formatSkillStatus } from "./skill-status.js";
import type { SkillStatusController } from "./skill-status.js";
import { SUBAGENT_STATUS_TEXT } from "./subagent-status.js";
import type { PlanModeController } from "../agent/plan-mode.js";
import { PLAN_MODE_STATUS_SUFFIX } from "../agent/plan-mode.js";
import type { RetryAttemptInfo } from "../llm/retry.js";
import { routeSubmit } from "./commands.js";
import type { CustomCommandInfo, SlashOutcome } from "./commands.js";
import { formatDiffCounts, parseEditDiffOutput, type ParsedDiff } from "./diff-view.js";
import { HistoryItem, createDiffEntry, createHistoryEntry, createStreamEntry, createToolEntry } from "./HistoryItem.js";
import type { HistoryEntry, HistoryEntryKind, StreamFence } from "./HistoryItem.js";
import { useSaveExit, type ExitControl } from "./save-exit.js";
import { InputBox } from "./InputBox.js";
import {
  CONTINUATION_WIDTH,
  PROMPT_WIDTH,
  lineAndColumn,
  splitLines,
} from "./input-text.js";
import { describeToolFailure } from "../errors.js";
import { clampDynamicTail, splitCompletedLines } from "./stream-lines.js";
import {
  formatToolCall,
  formatToolEnd,
} from "./tool-display.js";
import { displayWidth } from "./width.js";
import { DEFAULT_THEME, type Theme } from "./theme.js";

export interface SessionHeaderInfo {
  readonly id: string;
  readonly title: string;
}

export interface AppProps {
  readonly version: string;
  readonly model: string;
  readonly workspace: string;
  readonly mock: boolean;
  readonly session: Session;
  readonly currentSession: () => Session;
  readonly exitControl: ExitControl;
  readonly submitInput?: (text: string, onScope: (label: string) => void) => ReturnType<Session["submit"]>;
  readonly toolNames: readonly string[];
  readonly approvals: ReturnType<typeof terminalApprovals>;
  readonly initialMessages?: SessionSnapshot["messages"];
  readonly restoredMessageCount?: number | undefined;
  readonly sessionNotice?: string | undefined;
  readonly sessionInfo?: SessionHeaderInfo | undefined;
  readonly slash?:
    | ((
        line: string,
        messages: readonly Message[],
        signal?: AbortSignal,
      ) => SlashOutcome | Promise<SlashOutcome> | undefined)
    | undefined;
  readonly mcpNotice?: string | undefined;
  readonly retryStatus?: RetryStatusController | undefined;
  readonly compressNotice?: string | undefined;
  readonly memoryNotice?: string | undefined;
  readonly commandsNotice?: string | undefined;
  readonly skillsNotice?: string | undefined;
  readonly skillStatus?: SkillStatusController | undefined;
  readonly planMode?: PlanModeController | undefined;
  readonly hooksNotice?: string | undefined;
  readonly customCommands?: readonly CustomCommandInfo[] | undefined;
  readonly theme?: Theme | undefined;
  readonly streamThrottleMs?: number;
}

export function App({
  version,
  model,
  workspace,
  mock,
  toolNames,
  session: initialSession,
  currentSession,
  exitControl,
  submitInput,
  approvals,
  restoredMessageCount = 0,
  sessionNotice,
  sessionInfo,
  slash,
  mcpNotice,
  retryStatus,
  compressNotice,
  memoryNotice,
  commandsNotice,
  skillsNotice,
  skillStatus,
  hooksNotice,
  customCommands,
  theme = DEFAULT_THEME,
  streamThrottleMs = 50,
}: AppProps): ReactElement {
  const { setCursorPosition } = useCursor();

  // Ink 的 <Static items> 要求可变数组，所以这里不用 readonly。
  const [entries, setEntries] = useState<HistoryEntry[]>(() => {
    const base: HistoryEntry[] = [];
    const pushInfo = (text: string): void => {
      base.push(createHistoryEntry(base.length, "info", text));
    };
    pushInfo(`MewAgent ${version}${mock ? "（mock 离线模式）" : ""} · 模型 ${model}`);
    pushInfo(`工作区 ${workspace}`);
    pushInfo(
      sessionInfo !== undefined
        ? `会话 ${sessionInfo.id} · ${sessionInfo.title}`
        : "新会话（发送第一条消息后自动保存）",
    );
    if (workspace === "default") pushInfo('使用 /attach "完整路径" 指定只读资料，或直接输入完整文件路径。');
    pushInfo(`工具：${toolNames.length > 0 ? toolNames.join("、") : "（无）"}`);
    if (mcpNotice !== undefined) {
      pushInfo(mcpNotice);
    }
    if (compressNotice !== undefined) {
      pushInfo(compressNotice);
    }
    if (memoryNotice !== undefined) {
      pushInfo(memoryNotice);
    }
    if (commandsNotice !== undefined) {
      pushInfo(commandsNotice);
    }
    if (skillsNotice !== undefined) {
      pushInfo(skillsNotice);
    }
    if (hooksNotice !== undefined) {
      pushInfo(hooksNotice);
    }
    if (sessionInfo) pushInfo("上次保存的模型：" + (initialSession.snapshot().storedModel ?? "未知"));
    pushInfo(
      "输入问题后回车发送；工具调用会显示在历史区（✅/❌ + 耗时）。生成中 Esc 中断，空闲 Ctrl+C 退出，Ctrl+D 停止并退出。",
    );

    if (restoredMessageCount > 0) {
      base.push(
        createHistoryEntry(
          base.length,
          "info",
          `已恢复 ${restoredMessageCount} 条消息（上次会话继续；--new 可开新会话）。`,
        ),
      );
    }
    if (restoredMessageCount) {
      const history = initialSession.snapshot();
      const endings = new Map(history.displayTurns.map(turn => [turn.end, turn]));
      const supplements = new Set(history.displayTurns.flatMap(turn => turn.supplements));
      history.messages.forEach((message, index) => {
        const text = stripVTControlCharacters(message.content);
        if (message.role === "user") {
          base.push(createHistoryEntry(base.length, "user", (supplements.has(index) ? "补充 · " : "") + text));
        } else if (message.role === "assistant") {
          if (text) base.push(createHistoryEntry(base.length, "assistant", text));
          for (const call of message.toolCalls) pushInfo("工具请求 · " + stripVTControlCharacters(formatToolCall(call)));
        } else if (message.role === "tool") {
          pushInfo("工具结果 · " + stripVTControlCharacters(message.toolCallId) + "\n" + text);
        }
        const turn = endings.get(index + 1);
        if (turn && turn.status !== "completed") {
          const state = turn.status === "cancelled" ? "已停止" : turn.status === "limit" ? "已到步数上限" : "失败";
          pushInfo(state + " · 未完成" + (turn.fragment ? "\n" + stripVTControlCharacters(turn.fragment) : ""));
        }
      });
    }
    if (sessionNotice !== undefined) {
      base.push(createHistoryEntry(base.length, "error", sessionNotice));
    }
    return base;
  });
  const nextIdRef = useRef(entries.length);
  const savedSessionIdRef = useRef(sessionInfo?.id);
  const [session, setSession] = useState(initialSession);
  const [view, setView] = useState<SessionSnapshot>();
  const [input, setInput] = useState("");
  const [cursorOffset, setCursorOffset] = useState(0);
  const [streaming, setStreaming] = useState("");
  const [toolStatus, setToolStatus] = useState<string | null>(null);
  const [pendingApproval, setPendingApproval] = useState<BoundApprovalRequest | null>(null);
  const [retryNotice, setRetryNotice] = useState<RetryAttemptInfo | null>(
    () => retryStatus?.current() ?? null,
  );
  const [errorText, setErrorText] = useState<string | null>(null);
  const [cursorPosition, setCursorState] = useState<CursorPosition | undefined>(undefined);
  const recovery = useSaveExit(session, view, exitControl);
  const queue = view?.pending ?? [];
  const [editing, setEditing] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const approvalFocus = !recovery.active && pendingApproval !== null && !editing && !queueOpen;
  const inputFocus = !recovery.active && !approvalFocus && !queueOpen;
  const [selected, select] = useState(0);
  const index = Math.min(selected, Math.max(0, queue.length - 1));
  const compressVisible = view?.compressing;
  const subagentRunning = view?.subagentRunning;
  const planActive = view?.planMode;
  const phase = compressVisible ? "compacting" : toolStatus ? "tool_running" : view?.activeTurnId ? "streaming" : "idle";
  const [skillName, setSkillName] = useState<string | null>(() => skillStatus?.current() ?? null);
  const [expandedToolId, setExpandedToolId] = useState<number | null>(null);
  const [columns, setColumns] = useState<number>(() => process.stdout.columns ?? 80);
  const fenceOpenRef = useRef(false);

  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputBoxRef = useRef<DOMElement | null>(null);

  const appendEntry = useCallback((kind: Exclude<HistoryEntryKind, "diff" | "tool">, text: string) => {
    const id = nextIdRef.current;
    nextIdRef.current += 1;
    setEntries((previous) => [...previous, createHistoryEntry(id, kind, text)]);
  }, []);

  const appendDiffEntry = useCallback((text: string, diff: ParsedDiff) => {
    const id = nextIdRef.current;
    nextIdRef.current += 1;
    setEntries((previous) => [...previous, createDiffEntry(id, text, diff)]);
  }, []);

  const appendToolEntry = useCallback((text: string, output: string) => {
    const id = nextIdRef.current;
    nextIdRef.current += 1;
    setEntries((previous) => [...previous, createToolEntry(id, text, output)]);
  }, []);

  const appendStreamLines = useCallback((lines: readonly string[]) => {
    if (lines.length === 0) {
      return;
    }

    const firstId = nextIdRef.current;
    nextIdRef.current += lines.length;
    const appended = lines.map((text, index) => {
      const fence = nextStreamFence(fenceOpenRef, text);
      return createStreamEntry(firstId + index, text, fence);
    });
    setEntries((previous) => [...previous, ...appended]);
  }, []);

  useEffect(() => {
    let buffer = "";
    const clearTimer = () => {
      if (flushTimerRef.current !== null) clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    };
    const flush = (final: boolean) => {
      clearTimer();
      const { lines, tail } = splitCompletedLines(buffer);
      appendStreamLines(lines);
      buffer = tail;
      if (final) {
        if (buffer) appendStreamLines([buffer]);
        buffer = "";
        setStreaming("");
      } else {
        const part = clampDynamicTail(buffer.replace(/\r$/, ""));
        setStreaming((part.hiddenChars ? "…" : "") + part.text);
      }
    };
    const unsubscribe = session.subscribe(note => {
      if (note.kind === "loop") {
        const event = note.event;
        switch (event.type) {
          case "assistant_text":
            buffer += event.delta;
            if (buffer.includes("\n")) flush(false);
            else flushTimerRef.current ??= setTimeout(() => flush(false), streamThrottleMs);
            break;
          case "tool_start":
            flush(true);
            setToolStatus(formatToolCall(event.call));
            break;
          case "tool_end": {
            const summary = formatToolEnd(event.call, event.result, event.durationMs);
            const diff = event.result.ok && event.call.name === "edit_file" ? parseEditDiffOutput(event.result.output) : null;
            if (diff) appendDiffEntry(summary + " " + formatDiffCounts(diff.addedCount, diff.removedCount), diff);
            else if (event.result.ok) appendToolEntry(summary, event.result.output);
            else {
              const { next } = describeToolFailure(event.result.output);
              appendEntry("error", [summary, event.result.output, next].filter(Boolean).join("\n"));
            }
            setToolStatus(null);
            break;
          }
        }
        return;
      }
      if (note.kind === "conclusion") {
        flush(true);
        setToolStatus(null);
        if (note.status === "cancelled" || note.status === "failed")
          appendEntry("info", note.status === "cancelled" ? "已中断，片段未完成" : "本轮未完成");
      }
      if (note.kind === "hook") appendEntry(note.level === "info" ? "info" : "error", note.text);
      if (note.kind === "save") {
        if (note.status === "saved" && savedSessionIdRef.current !== note.sessionId) {
          appendEntry("info", "会话已保存 " + note.sessionId);
          savedSessionIdRef.current = note.sessionId;
        }
        if (note.status === "index_pending") appendEntry("error", "正文已存，索引待修。" + note.reason);
        if (note.status === "failed" || note.status === "conflict") appendEntry("error", "这轮对话尚未保存。" + note.reason);
      }
      if (note.kind === "queue") {
        if (note.phase === "started") fenceOpenRef.current = false;
        if (note.phase === "missed") appendEntry("info", "本轮未接收补充，消息留在原位。请撤回或恢复队列。");
        if (note.phase === "accepted") appendEntry("info", "当前轮已接收补充。");
      }
      setView(session.snapshot());
    });
    setView(session.snapshot());
    return () => { clearTimer(); unsubscribe(); };
  }, [session, appendEntry, appendStreamLines, appendDiffEntry, appendToolEntry, streamThrottleMs]);

  const stop = useCallback(() => {
    const turn = session.snapshot().activeTurnId;
    if (turn) session.cancel(turn);
  }, [session]);
  useEffect(() => () => {
    // 卸载时只停止当前工作，外层作用域负责等待保存和清理。
    if (currentSession() === session) stop();
  }, [currentSession, session, stop]);
  const send = (text: string, raw = false) => {
    const ticket = raw && submitInput
      ? submitInput(text, label => appendEntry("info", "已识别文件，本会话只读资料：" + label))
      : session.submit(text);
    appendEntry("user", ticket.state === "queued" ? "待发 · " + text : text);
    void ticket.done.catch((error: Error) => {
      if (error.name !== "AbortError") appendEntry("error", error.message);
    });
  };
  const handleSubmit = (value: string) => {
    const route = workspace === "default" && /^\/[^/\s]+\//.test(value.trim())
      ? { kind: "run" as const, prompt: value.trim() } : routeSubmit(value, { busy: !!session.snapshot().activeTurnId });
    if (route.kind === "ignore") return;
    setInput("");
    setCursorOffset(0);
    if (route.kind === "reject") return appendEntry("error", route.message);
    const run = async () => {
      if (route.kind !== "slash") return send(route.prompt, true);
      const outcome = await slash?.(route.line, []);
      if (!outcome) return;
      if (outcome.kind === "prompt") return send(outcome.text);
      if (outcome.kind === "clear") {
        setSession(currentSession());
        setQueueOpen(false);
        setErrorText(null);
      }
      appendEntry("info", outcome.text);
      setView(currentSession().snapshot());
    };
    void run().catch((error: Error) => setErrorText(error.message));
  };

  // 审批桥 → React 状态：gate 调 ask 时出现弹窗，respond 后收起。
  useEffect(() => {
    if (approvals === undefined) {
      return;
    }

    const syncPending = (): void => {
      setEditing(false);
      setPendingApproval(approvals.current());
    };
    syncPending();
    return approvals.subscribe(syncPending);
  }, [approvals]);

  useEffect(() => {
    if (retryStatus === undefined) {
      return;
    }

    const syncRetry = (): void => {
      setRetryNotice(retryStatus.current());
    };
    syncRetry();
    return retryStatus.subscribe(syncRetry);
  }, [retryStatus]);

  useEffect(() => {
    if (skillStatus === undefined) {
      return;
    }

    const syncSkill = (): void => {
      setSkillName(skillStatus.current());
    };
    syncSkill();
    return skillStatus.subscribe(syncSkill);
  }, [skillStatus]);

  const decideApproval = useCallback(
    (choice: ApprovalChoice) => {
      if (pendingApproval) approvals.respond(choice, pendingApproval);
    },
    [approvals, pendingApproval],
  );

  const busy = phase !== "idle";

  useInput((typed, key) => {
    if (recovery.handle(typed, key)) return;
    if (key.ctrl && typed === "g") {
      setQueueOpen(open => !open);
      select(0);
      return;
    }
    if (queueOpen && !(key.ctrl && typed === "c")) {
      const item = queue[index];
      if (key.escape) setQueueOpen(false);
      if (key.upArrow || key.downArrow) select(Math.max(0, index + (key.upArrow ? -1 : 1)));
      if (key.delete && item && !session.withdraw(item.messageId)) setErrorText("已提交补充或队列已变动，不能撤回。");
      if (key.return && item && view?.activeTurnId && !view.stopping && !view.conclusion) {
        if (session.steer(item.messageId, view.activeTurnId) === "expired") setErrorText("轮次已变动，请重新选择。");
      }
      if (typed === "r" && view?.queuePaused && !view.activeTurnId) {
        try { session.resumeQueue(); } catch (e) { setErrorText(String(e)); }
      }
      return;
    }
    if (pendingApproval && key.tab) {
      setEditing(value => !value);
      return;
    }
    if (approvalFocus && !(key.ctrl && typed === "c")) return;
    if (key.ctrl && typed === "c") {
      stop();
      return;
    }

    if (key.ctrl && typed === "o") {
      const lastToolId = lastToolEntryId(entries);
      if (lastToolId !== null) {
        setExpandedToolId((previous) => (previous === lastToolId ? null : lastToolId));
      }

      return;
    }

    if (key.escape) {
      if (busy) {
        stop();
        return;
      }

      setInput("");
      setCursorOffset(0);
      setErrorText(null);
    }
  });

  useEffect(() => {
    const stdout = process.stdout;
    if (typeof stdout.on !== "function" || typeof stdout.off !== "function") {
      return undefined;
    }

    const handleResize = (): void => {
      setColumns(stdout.columns ?? 80);
    };
    stdout.on("resize", handleResize);
    return () => {
      stdout.off("resize", handleResize);
    };
  }, []);

  // 布局完成后测量输入框位置，把终端光标放到 caret（IME 候选框跟随）。
  // 多行时 y 需要加上 caret 所在行号，x 需要加上该行的前缀宽度（首行提示符/续行缩进）。
  useEffect(() => {
    const node = inputBoxRef.current;
    if (node === null || !inputFocus) {
      setCursorState(undefined);
      return;
    }

    const metrics = measureElement(node);
    if (metrics.width === 0) {
      setCursorState(undefined);
      return;
    }

    const { lineIndex, columnIndex } = lineAndColumn(input, cursorOffset);
    const lines = splitLines(input);
    const line = lines[lineIndex] ?? "";
    const prefixWidth = lineIndex === 0 ? PROMPT_WIDTH : CONTINUATION_WIDTH;
    setCursorState({
      x: metrics.x + prefixWidth + displayWidth(line.slice(0, columnIndex)),
      y: metrics.y + lineIndex,
    });
  }, [input, cursorOffset, inputFocus, streaming, toolStatus, errorText, entries.length, phase]);

  setCursorPosition(cursorPosition);

  const statusLine = useMemo(() => {
    if (pendingApproval !== null) {
      return approvalFocus ? "等待审批：y 允许 · a 本会话总是允许 · n/Esc 拒绝 · Tab 输入 · Ctrl+G 队列"
        : "审批暂停 · Tab 返回审批 · Ctrl+C 停止整轮";
    }

    if (compressVisible) {
      return COMPRESS_STATUS_TEXT;
    }

    if (subagentRunning) {
      return SUBAGENT_STATUS_TEXT;
    }

    if (phase === "compacting") {
      return "正在执行命令… Esc 取消";
    }

    if (phase === "tool_running") {
      return toolStatus !== null
        ? `工具运行中：${toolStatus}（Esc 中断）`
        : "工具运行中…（Esc 中断）";
    }

    if (phase === "streaming") {
      const queued = queue.length > 0 ? ` · 已有 ${queue.length} 条排队` : "";
      const retrying = retryNotice === null ? "" : ` · ${formatRetryStatus(retryNotice)}`;
      return `生成中… Esc 中断${queued}${retrying}`;
    }

    if (queue.length > 0) {
      if (view?.queuePaused) return "队列已暂停 · Ctrl+G 后按 r 恢复";
      return `准备发送排队消息（${queue.length} 条）…`;
    }

    const narrow = columns < 60;
    const skillSuffix = skillName === null ? "" : narrow ? ` · 技能:${skillName}` : ` · ${formatSkillStatus(skillName)}`;
    if (mock) {
      return narrow
        ? `就绪（mock）· Enter 发送 · /help${skillSuffix}`
        : `就绪（mock 离线）· Enter 发送 · Shift+Enter 换行 · Esc 清空 · /help 命令 · Ctrl+C 退出${skillSuffix}`;
    }

    return narrow
      ? `就绪 · Enter 发送 · /help${skillSuffix}`
      : `就绪 · Enter 发送 · Shift+Enter 换行 · Esc 清空 · /help 命令 · Ctrl+C 退出${skillSuffix}`;
  }, [
    columns,
    approvalFocus,
    view?.queuePaused,
    compressVisible,
    mock,
    pendingApproval,
    phase,
    queue.length,
    retryNotice,
    skillName,
    subagentRunning,
    toolStatus,
  ]);

  const lastToolIndex = lastToolEntryIndex(entries);
  const staticEntries = lastToolIndex === -1 ? entries : entries.slice(0, lastToolIndex);
  const dynamicEntries = lastToolIndex === -1 ? [] : entries.slice(lastToolIndex);

  return (
    <Box flexDirection="column">
      <Static items={staticEntries}>
        {(entry) => <HistoryItem key={entry.id} entry={entry} theme={theme} />}
      </Static>

      {dynamicEntries.length > 0 ? (
        <Box flexDirection="column">
          {dynamicEntries.map((entry) => (
            <HistoryItem
              key={entry.id}
              entry={entry}
              expanded={entry.id === expandedToolId}
              theme={theme}
            />
          ))}
        </Box>
      ) : null}

      {streaming !== "" ? (
        <Box marginTop={1}>
          <Text>
            {streaming}
            <Text color={theme.quote} dimColor={theme.dim}>▍</Text>
          </Text>
        </Box>
      ) : null}

      {phase === "tool_running" && toolStatus !== null && pendingApproval === null ? (
        <Box marginTop={1}>
          <Text color={theme.warning}>⚙ {toolStatus}…</Text>
        </Box>
      ) : null}

      {pendingApproval && approvalFocus ? (
        <ApprovalPrompt request={pendingApproval} onDecision={decideApproval} theme={theme} />
      ) : null}

      {errorText !== null ? (
        <Box marginTop={1}>
          <Text color={theme.error}>{errorText}</Text>
        </Box>
      ) : null}

      {recovery.panel}
      {!recovery.active && queueOpen && <Box flexDirection="column">
        <Text>待发队列 · ↑↓ 选择 · {view?.activeTurnId && !view.stopping && !view.conclusion ? "Enter 现在发送" : "当前无法补充"} · Delete 撤回 · r 恢复 · Ctrl+G 返回</Text>
        {queue.map((item, i) => <Text key={item.messageId}>{index === i ? "› " : "  "}{item.text}</Text>)}
      </Box>}
      {queue.length > 0 && <Text>Ctrl+G 管理队列 · {view?.queuePaused ? "已暂停" : "待发"} {queue.length}</Text>}
      <Box marginTop={1} ref={inputBoxRef}>
        <InputBox
          value={input}
          cursorOffset={cursorOffset}
          onChange={(value, offset) => {
            setInput(value);
            setCursorOffset(offset);
          }}
          onSubmit={handleSubmit}
          active={inputFocus}
          reserveTab={pendingApproval !== null}
          placeholder={
            approvalFocus
              ? "审批中：按键交给上方提示（y/a/n/Esc）"
              : phase === "compacting"
                ? "正在执行 /compact…（Esc 取消；新消息会排队）"
                : busy
                  ? "生成中，可先输入下一条（Enter 排队，Shift+Enter 换行）"
                  : "输入问题（Enter 发送，Shift+Enter 换行；/help 查看命令）"
          }
          promptColor={busy || pendingApproval !== null ? theme.quote : theme.accent}
          plain={theme.mode === "plain"}
          customCommands={customCommands}
        />
      </Box>

      {!recovery.active && <Text dimColor={theme.dim}>{statusLine}{planActive ? ` ${PLAN_MODE_STATUS_SUFFIX}` : ""}</Text>}
    </Box>
  );
}

function nextStreamFence(ref: { current: boolean }, text: string): StreamFence | undefined {
  if (/^\s*```\s*\S*\s*$/.test(text)) {
    const fence: StreamFence = ref.current ? "close" : "open";
    ref.current = !ref.current;
    return fence;
  }

  return ref.current ? "inside" : undefined;
}

function lastToolEntryIndex(entries: readonly HistoryEntry[]): number {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    if (entries[index]?.kind === "tool") {
      return index;
    }
  }

  return -1;
}

function lastToolEntryId(entries: readonly HistoryEntry[]): number | null {
  const index = lastToolEntryIndex(entries);
  return index === -1 ? null : (entries[index]?.id ?? null);
}
