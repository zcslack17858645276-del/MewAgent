// S2-7：TUI 消费 AgentEvent（assistant_text / tool_start / tool_end / turn_end）。
//
// 边界（方案 §3.1）：本组件不 import LLM 客户端、不 import Agent Loop、不发 HTTP；
// 真正的"跑一轮"函数由入口注入（`runTurn`），UI 只把事件渲染成历史/状态行。
//
// 关键行为（方案 §6.9）：
// - 已提交的历史用 <Static> 一次性渲染，动态区只重绘流式文本/工具状态/输入框，避免闪屏；
// - 流式文本按「整行」提交进 Static（动态区只留最后一行未写完的尾巴，且尾巴有长度上限）：
//   Ink 只能擦除屏幕内的行，动态区一旦高于终端就会把旧帧留在 scrollback 里，用户滚动时
//   表现为同一段输出反复叠加；按行提交后已提交内容永不重绘，从结构上消除该问题；
// - 未成行的尾巴按 50ms 合并刷新，不是每个 token setState；
// - 工具结束立刻提交为历史项（✅/❌ + 参数摘要 + 耗时），事件顺序即历史顺序；
// - 生成/工具运行中 Esc / Ctrl+C 只 abort；空闲时 Ctrl+C 退出；
// - 生成中仍可输入，回车把消息排队，上一轮结束后自动发送（不丢消息、不串轮）；
// - 终端光标通过 useCursor 放到输入框 caret，改善 Windows Terminal 下中文候选框位置。

import {
  Box,
  Static,
  Text,
  measureElement,
  useApp,
  useCursor,
  useInput,
} from "ink";
import type { CursorPosition, DOMElement } from "ink";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type { AgentLoopResult } from "../agent/loop.js";
import type { ApprovalChoice, ApprovalRequest } from "../safety/permissions.js";
import type { AgentEvent, Message } from "../types.js";
import type { ApprovalController } from "./approval.js";
import { ApprovalPrompt } from "./ApprovalPrompt.js";
import type { CompressState, CompressStatusController } from "./compress-status.js";
import {
  COMPRESS_STATUS_DELAY_MS,
  COMPRESS_STATUS_TEXT,
  formatCompressSummary,
} from "./compress-status.js";
import type { RetryStatusController } from "./retry-status.js";
import { formatRetryStatus } from "./retry-status.js";
import { formatSkillStatus } from "./skill-status.js";
import type { SkillStatusController } from "./skill-status.js";
import type { HookStatusController } from "./hook-status.js";
import { SUBAGENT_STATUS_TEXT } from "./subagent-status.js";
import type { PlanModeController } from "../agent/plan-mode.js";
import { PLAN_MODE_STATUS_SUFFIX } from "../agent/plan-mode.js";
import type { SubagentStatusController } from "./subagent-status.js";
import type { RetryAttemptInfo } from "../llm/retry.js";
import { routeSubmit } from "./commands.js";
import type { CustomCommandInfo, SlashOutcome } from "./commands.js";
import { formatDiffCounts, parseEditDiffOutput, type ParsedDiff } from "./diff-view.js";
import { HistoryItem, createDiffEntry, createHistoryEntry, createStreamEntry, createToolEntry } from "./HistoryItem.js";
import type { HistoryEntry, HistoryEntryKind, StreamFence } from "./HistoryItem.js";
import { InputBox } from "./InputBox.js";
import {
  CONTINUATION_WIDTH,
  PROMPT_WIDTH,
  lineAndColumn,
  splitLines,
} from "./input-text.js";
import { describeFailure, describeToolFailure } from "../errors.js";
import { clampDynamicTail, splitCompletedLines } from "./stream-lines.js";
import {
  formatToolCall,
  formatToolEnd,
  formatTurnEndNote,
} from "./tool-display.js";
import { displayWidth } from "./width.js";
import { DEFAULT_THEME, type Theme } from "./theme.js";

/** 入口注入的一轮执行函数：给完整消息历史 + 事件回调，返回 loop 最终结果。 */
export interface AgentTurnOptions {
  readonly signal: AbortSignal;
  readonly emit: (event: AgentEvent) => void;
  readonly onFailure?: (completed: readonly Message[]) => void;
}

export type RunAgentTurn = (
  messages: readonly Message[],
  options: AgentTurnOptions,
) => Promise<AgentLoopResult>;

/** V2-2-4：当前会话在 UI 上展示的最小信息（id + 标题）。 */
export interface SessionHeaderInfo {
  readonly id: string;
  readonly title: string;
}

export interface AppProps {
  readonly version: string;
  readonly model: string;
  readonly workspace: string;
  readonly mock: boolean;
  /** 已注册的工具名，仅用于启动横幅展示（真正执行在入口注入的 runTurn 里）。 */
  readonly toolNames: readonly string[];
  readonly runTurn: RunAgentTurn;
  /** 审批桥（S3-2）：存在时，权限闸询问会以审批弹窗形式出现在动态区。 */
  readonly approvals?: ApprovalController | undefined;
  /** 会话恢复（S3-3）：上次会话的历史消息（不含 system）。 */
  readonly initialMessages?: readonly Message[] | undefined;
  /** 会话恢复（S3-3）：恢复的消息条数，>0 时在历史区顶部提示。 */
  readonly restoredMessageCount?: number | undefined;
  /** 会话恢复（S3-3）：加载异常（损坏等）时的提示文案。 */
  readonly sessionNotice?: string | undefined;
  /** V2-2-4：当前会话的 id/标题；无会话（新会话）时 undefined。 */
  readonly sessionInfo?: SessionHeaderInfo | undefined;
  /** V2-2-4：/clear 时由入口开启新会话，返回新会话的 header 信息。 */
  readonly onClearSession?: (() => SessionHeaderInfo) | undefined;
  /** 会话保存（S3-3）：每轮结束回调；V2-2-4 起返回实际写入的会话信息。 */
  readonly persistMessages?:
    | ((messages: readonly Message[]) => SessionHeaderInfo | undefined)
    | undefined;
  /**
   * V2-3-3：slash 执行器（返回 undefined 表示不是命令）。
   * 命中时只写历史区，不进入 runTurn、不产生 LLM 调用；生成中由 App 直接拒绝。
   * V3-2-6：第二个参数是当前消息（`/compact` 需要压缩历史），可返回 Promise。
   */
  readonly slash?:
    | ((
        line: string,
        messages: readonly Message[],
        signal?: AbortSignal,
      ) => SlashOutcome | Promise<SlashOutcome> | undefined)
    | undefined;
  /**
   * V2-4-4：MCP 运行时状态（server/工具数或降级原因）。
   * undefined 表示未配置/已关闭，header 不显示该行。
   */
  readonly mcpNotice?: string | undefined;
  /** V3-1：重试状态桥；存在时生成中状态行显示「第 N 次重试」。 */
  readonly retryStatus?: RetryStatusController | undefined;
  /**
   * V3-2-4：压缩状态桥；存在时压缩期间状态行显示「正在压缩上下文（Esc 取消）」，
   * 压缩结束且确实丢了轮次时追加一条系统消息。
   */
  readonly compressStatus?: CompressStatusController | undefined;
  /** V3-2-4：`MEWCODE_SUMMARY_TIMEOUT_MS` 被夹取/非法回落时的一次性提示。 */
  readonly compressNotice?: string | undefined;
  /** V3-2-5：`memory.md` 被截断或读取失败时的一次性提示。 */
  readonly memoryNotice?: string | undefined;
  /** V4-1-1：自定义命令加载摘要（跳过项/项目级未启用等）；undefined 表示无需提示。 */
  readonly commandsNotice?: string | undefined;
  /** V4-2-2：技能加载摘要（项目级未启用/跳过项等）；undefined 表示无需提示。 */
  readonly skillsNotice?: string | undefined;
  /** V4-2-2：技能激活状态桥；存在时空闲状态行显示「技能: <name>」。 */
  readonly skillStatus?: SkillStatusController | undefined;
  /** V4-5-1：计划模式控制器；状态行显示 [计划模式]，切换由 /plan 驱动。 */
  readonly planMode?: PlanModeController | undefined;
  /** V4-3-2：Hook 加载摘要（配置问题/项目级扩展警告）；undefined 表示无需提示。 */
  readonly hooksNotice?: string | undefined;
  /** V4-3-2：Hook 执行提示桥（拦截/告警/脚本输出）。 */
  readonly hookStatus?: HookStatusController | undefined;
  readonly subagentStatus?: SubagentStatusController | undefined;
  /** V4-1-2：自定义命令清单（补全候选与 `/help` 展示）。 */
  readonly customCommands?: readonly CustomCommandInfo[] | undefined;
  /** V3-2-7：主题 token（由入口按 `MEWCODE_THEME` / `NO_COLOR` 解析）；缺省带色。 */
  readonly theme?: Theme | undefined;
  /** 流式刷新间隔，默认 50ms（方案 §6.9）；测试可调小。 */
  readonly streamThrottleMs?: number;
}

type Phase = "idle" | "streaming" | "tool_running" | "compacting";

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" ||
      // Node 的 DOMException 实现（fetch / undici）用 name 区分中止。
      error.message.includes("aborted"))
  );
}

export function App({
  version,
  model,
  workspace,
  mock,
  toolNames,
  runTurn,
  approvals,
  initialMessages,
  restoredMessageCount = 0,
  sessionNotice,
  sessionInfo,
  onClearSession,
  persistMessages,
  slash,
  mcpNotice,
  retryStatus,
  compressStatus,
  compressNotice,
  memoryNotice,
  commandsNotice,
  skillsNotice,
  skillStatus,
  planMode,
  hooksNotice,
  hookStatus,
  subagentStatus,
  customCommands,
  theme = DEFAULT_THEME,
  streamThrottleMs = 50,
}: AppProps): ReactElement {
  const { exit } = useApp();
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
        : "新会话（发送第一条消息后自动保存到 .mewcode/sessions/）",
    );
    pushInfo(`工具：${toolNames.length > 0 ? toolNames.join("、") : "（无）"}`);
    // V2-4-4：MCP 状态行；未配置/已关闭时 mcpNotice 为 undefined，不显示以避免噪音。
    if (mcpNotice !== undefined) {
      pushInfo(mcpNotice);
    }
    // V3-2-4：摘要超时被夹取/非法回落时只提示一次（启动时，避免每轮刷屏）。
    if (compressNotice !== undefined) {
      pushInfo(compressNotice);
    }
    // V3-2-5：memory.md 截断/读失败提示同一原则：启动时一次。
    if (memoryNotice !== undefined) {
      pushInfo(memoryNotice);
    }
    // V4-1-1：自定义命令的加载摘要（跳过项、项目级未启用等）同样只在启动时提示一次。
    if (commandsNotice !== undefined) {
      pushInfo(commandsNotice);
    }
    // V4-2-2：技能加载摘要同样只在启动时提示一次。
    if (skillsNotice !== undefined) {
      pushInfo(skillsNotice);
    }
    if (hooksNotice !== undefined) {
      pushInfo(hooksNotice);
    }    pushInfo(
      "输入问题后回车发送；工具调用会显示在历史区（✅/❌ + 耗时）。生成中 Esc 中断，空闲 Ctrl+C 退出。",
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
    if (sessionNotice !== undefined) {
      base.push(createHistoryEntry(base.length, "error", sessionNotice));
    }
    return base;
  });
  const nextIdRef = useRef(entries.length);
  // V2-2-4：记住 header 对应的会话 id，保存后 id 变化（首次落盘/清空换会话）时提示一次。
  const savedSessionIdRef = useRef<string | undefined>(sessionInfo?.id);
  // S2-7 起消息历史由 Agent Loop 维护（含 tool 消息），UI 只保存 loop 返回的完整历史。
  // S3-3：启动时可用上次会话的消息作为初始历史（loop 会重建 system prompt）。
  const [messages, setMessages] = useState<Message[]>(() => [...(initialMessages ?? [])]);
  const messagesRef = useRef<Message[]>(messages);
  const [input, setInput] = useState("");
  const [cursorOffset, setCursorOffset] = useState(0);
  const [streaming, setStreaming] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [toolStatus, setToolStatus] = useState<string | null>(null);
  // S3-2：等待用户审批的工具调用。非 null 时 ApprovalPrompt 独占按键。
  const [pendingApproval, setPendingApproval] = useState<ApprovalRequest | null>(null);
  // V3-1：重试提示；同一轮只显示最后一次，本轮结束时清空。
  const [retryNotice, setRetryNotice] = useState<RetryAttemptInfo | null>(
    () => retryStatus?.current() ?? null,
  );
  const [queue, setQueue] = useState<readonly string[]>([]);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [cursorPosition, setCursorState] = useState<CursorPosition | undefined>(undefined);
  // V3-2-4：压缩状态行可见性。压缩本身在 runTurn 内，UI 只订阅桥的 start/end。
  const [compressVisible, setCompressVisible] = useState(false);
  // V4-4-2：子代理运行中（状态行用；与压缩同一优先级序列，压缩更高）。
  const [subagentRunning, setSubagentRunning] = useState(false);
  const compressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // V4-2-2：当前激活的技能名；空闲状态行显示「技能: <name>」。
  const [skillName, setSkillName] = useState<string | null>(() => skillStatus?.current() ?? null);
  // V4-5-1：计划模式（状态行后缀）；入口负责 prompt 与权限闸，这里只负责显示。
  const [planActive, setPlanActive] = useState<boolean>(() => planMode?.current() ?? false);
  // V3-2-7：Ctrl+O 展开的最近一条工具输出（null = 全部折叠）。
  const [expandedToolId, setExpandedToolId] = useState<number | null>(null);
  // V3-2-7：终端列数；resize 时更新以触发重渲染（Ink 会重新计算换行）。
  const [columns, setColumns] = useState<number>(() => process.stdout.columns ?? 80);
  // V3-2-7：流式行是否位于代码块内（跨多次 appendStreamLines 保持）。
  const fenceOpenRef = useRef(false);

  const abortRef = useRef<AbortController | null>(null);
  // V4-1-3：异步 slash 命令（/compact）自己的取消句柄；不能复用 abortRef，那一轮可能不存在。
  const commandAbortRef = useRef<AbortController | null>(null);
  // V4-1-3：历史版本号。异步命令返回时若历史已被改动，结果必须丢弃（否则整体覆盖会丢消息）。
  const historyVersionRef = useRef(0);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputBoxRef = useRef<DOMElement | null>(null);

  const appendEntry = useCallback((kind: Exclude<HistoryEntryKind, "diff" | "tool">, text: string) => {
    const id = nextIdRef.current;
    nextIdRef.current += 1;
    setEntries((previous) => [...previous, createHistoryEntry(id, kind, text)]);
  }, []);

  /** S4-1：edit_file 成功后，按红绿 diff 提交历史（标题 + 解析后的行）。 */
  const appendDiffEntry = useCallback((text: string, diff: ParsedDiff) => {
    const id = nextIdRef.current;
    nextIdRef.current += 1;
    setEntries((previous) => [...previous, createDiffEntry(id, text, diff)]);
  }, []);

  /** V3-2-7：工具成功结果（摘要 + 可折叠输出体）。 */
  const appendToolEntry = useCallback((text: string, output: string) => {
    const id = nextIdRef.current;
    nextIdRef.current += 1;
    setEntries((previous) => [...previous, createToolEntry(id, text, output)]);
  }, []);

  // 流式文本按「整行」批量提交进 Static：一次 setState 追加多行，避免逐行 setState。
  // V3-2-7：顺便记录代码围栏状态，渲染时才能给代码行加边框/配色。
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

  const commitMessages = useCallback((next: Message[]) => {
    messagesRef.current = next;
    setMessages(next);
    // 每次覆盖历史都递增版本；异步命令据此判断自己的快照是否已过期。
    historyVersionRef.current += 1;
  }, []);

  /** V2-3-3：执行器返回的结果统一写进历史区；clear 还要清空本地上下文与排队。 */
  const applySlashOutcome = useCallback(
    (outcome: SlashOutcome): void => {
      if (outcome.kind === "clear") {
        commitMessages([]);
        setQueue([]);
        setErrorText(null);
      }
      // 摘要只影响模型请求，会话文件仍保存完整历史。
      if (outcome.kind === "compact") {
        persistMessages?.(messagesRef.current);
      }
      // V4-1-2：自定义命令展开成 prompt 后按普通消息排队；user 条目由 start() 自己写，
      // 这里不能再写一次，否则同一句话会出现两遍。
      if (outcome.kind === "prompt") {
        setQueue((previous) => [...previous, outcome.text]);
        return;
      }
      appendEntry("info", outcome.text);
    },
    [appendEntry, commitMessages, persistMessages],
  );

  /** 发送一轮：事件流 → 历史区；被中断时保留已输出内容与已完成的工具项。 */
  const start = useCallback(
    async (prompt: string): Promise<void> => {
      const nextMessages: Message[] = [...messagesRef.current, { role: "user", content: prompt }];
      commitMessages(nextMessages);
      appendEntry("user", prompt);
      setErrorText(null);
      setStreaming("");
      setToolStatus(null);
      setPhase("streaming");

      const controller = new AbortController();
      abortRef.current = controller;
      // 新的一轮从"不在代码块里"开始（上一轮未闭合的围栏不影响本轮）。
      fenceOpenRef.current = false;

      // 未提交的流式尾巴（最后一个 \n 之后的部分）；已完成的行会立刻交给 Static。
      let buffer = "";
      let hadText = false;

      const clearFlushTimer = (): void => {
        if (flushTimerRef.current !== null) {
          clearTimeout(flushTimerRef.current);
          flushTimerRef.current = null;
        }
      };

      /** 提交完整行；final=true 时把尾巴也作为最后一行提交并清空动态区。 */
      const flushStream = (final: boolean): void => {
        clearFlushTimer();
        const { lines, tail } = splitCompletedLines(buffer);
        buffer = tail;
        appendStreamLines(lines);

        if (final) {
          if (buffer !== "") {
            appendStreamLines([buffer]);
            buffer = "";
          }
          setStreaming("");
          return;
        }

        // 尾巴末尾若是还没等到 \n 的 \r（CRLF 被拆开），显示时先剥掉，避免光标跑回行首。
        const displayBuffer = buffer.endsWith("\r") ? buffer.slice(0, -1) : buffer;
        const clamped = clampDynamicTail(displayBuffer);
        setStreaming(clamped.hiddenChars > 0 ? `…${clamped.text}` : clamped.text);
      };

      const scheduleFlush = (): void => {
        if (flushTimerRef.current !== null) {
          return;
        }

        flushTimerRef.current = setTimeout(() => {
          flushTimerRef.current = null;
          flushStream(false);
        }, streamThrottleMs);
      };

      try {
        const result = await runTurn(nextMessages, {
          signal: controller.signal,
          onFailure: (completed) => {
            commitMessages(completed.filter((message) => message.role !== "system"));
          },
          emit: (event) => {
            switch (event.type) {
              case "assistant_text": {
                buffer += event.delta;
                hadText = true;
                if (buffer.includes("\n")) {
                  // 有完整行就立即提交：动态区只留尾巴，长输出不会把动态区撑出屏幕。
                  flushStream(false);
                } else {
                  scheduleFlush();
                }
                break;
              }
              case "tool_start": {
                flushStream(true);
                setToolStatus(formatToolCall(event.call));
                setPhase("tool_running");
                break;
              }
              case "tool_end": {
                const summary = formatToolEnd(event.call, event.result, event.durationMs);
                if (event.result.ok) {
                  // S4-1：edit_file 的 diff 单独渲染（带行号、红绿）；其它成功结果仍是一行摘要。
                  const diff =
                    event.call.name === "edit_file" ? parseEditDiffOutput(event.result.output) : null;
                  if (diff !== null) {
                    const counts = formatDiffCounts(diff.addedCount, diff.removedCount);
                    appendDiffEntry(counts === "" ? summary : `${summary} ${counts}`, diff);
                  } else {
                    // V3-2-7：成功结果带上输出体，>8 行时折叠（Ctrl+O 展开）。
                    appendToolEntry(summary, event.result.output);
                  }
                } else {
                  // S4-1：工具失败在历史区多给一行"下一步"，而不是只留一句错误。
                  const failure = describeToolFailure(event.result.output);
                  appendEntry(
                    "error",
                    failure.next === null ? summary : `${summary}\n下一步：${failure.next}`,
                  );
                }
                setToolStatus(null);
                setPhase("streaming");
                break;
              }
              case "turn_end": {
                break;
              }
            }
          },
        });
        flushStream(true);
        commitMessages(result.messages.filter((message) => message.role !== "system"));

        const note = formatTurnEndNote(result.stopReason);
        if (note !== null) {
          appendEntry("info", note);
        }
      } catch (error) {
        clearFlushTimer();
        flushStream(true);
        if (isAbortError(error)) {
          if (hadText) {
            appendEntry("info", "（已中断）");
          } else {
            appendEntry("info", "（生成已中断，没有输出）");
          }
        } else {
          // S4-1：统一走 errors.ts —— 每种失败都带"发生了什么 + 下一步"。
          const failure = describeFailure(error);
          appendEntry("error", `${failure.what}\n下一步：${failure.next}`);
          setErrorText(`${failure.what}\n下一步：${failure.next}\n（按 Esc 清空本行提示）`);
        }
      } finally {
        clearFlushTimer();
        abortRef.current = null;
        setStreaming("");
        setToolStatus(null);
        setPhase("idle");
        // V3-1：重试提示只属于本轮，成功/失败/中断都收回。
        retryStatus?.clear();
        // V3-2-4：压缩提示同理；异常路径若没收到 end 事件，这里兜底清空。
        compressStatus?.clear();
        setCompressVisible(false);
        // S3-3：每轮结束落盘（含被中断的轮次）；保存失败由入口打警告，不阻塞 UI。
        const savedSession = persistMessages?.(messagesRef.current);
        if (savedSession !== undefined && savedSession.id !== savedSessionIdRef.current) {
          savedSessionIdRef.current = savedSession.id;
          appendEntry("info", `会话已保存：${savedSession.id} · ${savedSession.title}`);
        }
      }
    },
    [appendDiffEntry, appendEntry, appendStreamLines, commitMessages, persistMessages, retryStatus, runTurn, streamThrottleMs],
  );

  // 队列驱动：空闲且有排队消息时自动发送下一条。
  useEffect(() => {
    if (phase !== "idle" || queue.length === 0) {
      return;
    }

    const nextPrompt = queue[0];
    if (nextPrompt === undefined) {
      return;
    }

    setQueue(queue.slice(1));
    void start(nextPrompt);
  }, [phase, queue, start]);

  const handleSubmit = useCallback(
    (value: string) => {
      setInput("");
      setCursorOffset(0);
      const route = routeSubmit(value, { busy: phase !== "idle" });
      if (route.kind === "ignore") {
        return; // 空输入不请求、不报错
      }
      if (route.kind === "reject") {
        appendEntry("error", route.message);
        return;
      }
      if (route.kind === "slash") {
        // V3-2-6：/compact 需要压缩历史，结果可能是 Promise；其余命令同步返回。
        // V4-1-3：异步命令执行期间进入 compacting 相，拦住新的提交（slash 会被 routeSubmit 拒绝，
        // 普通消息进入排队），并记录历史版本，返回时再核对一次，避免覆盖期间产生的新历史。
        const versionAtStart = historyVersionRef.current;
        const controller = new AbortController();
        const outcome = slash?.(route.line, [...messagesRef.current], controller.signal);
        if (outcome !== undefined) {
          if (isPromiseLike(outcome)) {
            commandAbortRef.current = controller;
            setPhase("compacting");
            void outcome
              .then((resolved) => {
                if (commandAbortRef.current !== controller) return;
                if (controller.signal.aborted) {
                  appendEntry("info", "已取消，历史未改变。");
                  return;
                }
                if (historyVersionRef.current !== versionAtStart) {
                  appendEntry(
                    "error",
                    "压缩期间历史已变化，已丢弃本次结果；请重新执行 /compact。",
                  );
                  return;
                }
                applySlashOutcome(resolved);
              })
              .catch((error: unknown) => {
                if (commandAbortRef.current !== controller) return;
                if (controller.signal.aborted) {
                  appendEntry("info", "已取消，历史未改变。");
                  return;
                }
                appendEntry(
                  "error",
                  `命令执行失败：${error instanceof Error ? error.message : String(error)}`,
                );
              })
              .finally(() => {
                if (commandAbortRef.current !== controller) return;
                commandAbortRef.current = null;
                setPhase("idle");
              });
            return;
          }
          applySlashOutcome(outcome);
          return;
        }

        // 兼容：未注入执行器时，/clear 仍走 V2-2-4 的入口逻辑。
        if (route.line === "/clear") {
          const header = onClearSession?.();
          commitMessages([]);
          setQueue([]);
          setErrorText(null);
          appendEntry(
            "info",
            header !== undefined
              ? `已清空上下文并开启新会话 ${header.id}；旧会话文件保留。`
              : "已清空上下文（未接入会话保存，未开启新会话）。",
          );
          return;
        }
        // 其他命令在未接线时按普通消息处理（保持旧行为）。
      }

      const prompt = route.kind === "slash" ? route.line : route.prompt;
      setQueue((previous) => [...previous, prompt]);
    },
    [appendEntry, applySlashOutcome, commitMessages, onClearSession, phase, slash],
  );

  // 审批桥 → React 状态：gate 调 ask 时出现弹窗，respond 后收起。
  useEffect(() => {
    if (approvals === undefined) {
      return;
    }

    const syncPending = (): void => {
      setPendingApproval(approvals.current());
    };
    syncPending();
    return approvals.subscribe(syncPending);
  }, [approvals]);

  // V3-1：重试桥 → 状态行；clear() 也会通知，所以一轮结束提示会自动消失。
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

  // V4-2-2：技能桥 → 空闲状态行后缀；/clear 由 index.ts 清空后这里自动跟着变。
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

  // V4-5-1：计划模式桥 → 状态行后缀；/plan 切换后这里自动重渲染。
  useEffect(() => {
    if (planMode === undefined) {
      return;
    }

    const syncPlan = (): void => {
      setPlanActive(planMode.current());
    };
    syncPlan();
    return planMode.subscribe(syncPlan);
  }, [planMode]);

  // V4-3-2：Hook 提示桥 → 每条提示写成一条历史记录（拦截/告警用错误色，脚本输出用普通信息色）。
  useEffect(() => {
    if (hookStatus === undefined) {
      return;
    }
    return hookStatus.subscribe((notice) => {
      appendEntry(notice.kind === "info" ? "info" : "error", notice.text);
    });
  }, [appendEntry, hookStatus]);

  // V4-4-2：子代理桥 → 状态行「子代理运行中…」；结束（成功/失败/取消）立刻收回。
  useEffect(() => {
    if (subagentStatus === undefined) {
      return;
    }

    const syncSubagent = (): void => {
      setSubagentRunning(subagentStatus.current());
    };
    syncSubagent();
    return subagentStatus.subscribe(syncSubagent);
  }, [subagentStatus]);
  // V3-2-4：压缩桥 → 状态行 + 「已压缩 N 轮」系统消息。
  //
  // 每次请求前都会过一遍压缩器，多数时候是空操作（几十毫秒），所以状态行延迟
  // COMPRESS_STATUS_DELAY_MS 才显示；结束事件即使没有结果也要收回提示。
  useEffect(() => {
    if (compressStatus === undefined) {
      return;
    }

    const clearTimer = (): void => {
      if (compressTimerRef.current !== null) {
        clearTimeout(compressTimerRef.current);
        compressTimerRef.current = null;
      }
    };

    const syncCompress = (): void => {
      const state: CompressState | null = compressStatus.current();
      if (state?.running === true) {
        if (compressTimerRef.current === null) {
          compressTimerRef.current = setTimeout(() => {
            compressTimerRef.current = null;
            setCompressVisible(true);
          }, COMPRESS_STATUS_DELAY_MS);
        }
        return;
      }

      clearTimer();
      setCompressVisible(false);
      const info = state?.running === false ? state.info : undefined;
      if (info === undefined) {
        return;
      }
      const summary = formatCompressSummary(info);
      if (summary !== null) {
        appendEntry("info", summary);
      }
    };

    syncCompress();
    const unsubscribe = compressStatus.subscribe(syncCompress);
    return () => {
      unsubscribe();
      clearTimer();
    };
  }, [appendEntry, compressStatus]);

  const decideApproval = useCallback(
    (choice: ApprovalChoice) => {
      approvals?.respond(choice);
    },
    [approvals],
  );

  const busy = phase !== "idle";

  useInput((typed, key) => {
    // 审批时按键归 ApprovalPrompt（y/a/n/Esc）；这里只保留 Ctrl+C 中断整轮。
    if (pendingApproval !== null) {
      if (key.ctrl && typed === "c") {
        approvals?.respond("n");
        abortRef.current?.abort();
      }

      return;
    }

    if (key.ctrl && typed === "c") {
      if (busy) {
        // V4-1-3：/compact 等待摘要时没有 turn 的 controller，要取消命令自己的句柄。
        commandAbortRef.current?.abort();
        abortRef.current?.abort();
      } else {
        exit();
      }

      return;
    }

    // V3-2-7：Ctrl+O 切换最近一条工具输出的展开/折叠（输入框会忽略 ctrl 组合键）。
    if (key.ctrl && typed === "o") {
      const lastToolId = lastToolEntryId(entries);
      if (lastToolId !== null) {
        setExpandedToolId((previous) => (previous === lastToolId ? null : lastToolId));
      }

      return;
    }

    if (key.escape) {
      if (busy) {
        // V4-1-3：压缩/命令执行中 Esc 取消的是命令，不是（可能不存在的）turn。
        commandAbortRef.current?.abort();
        abortRef.current?.abort();
        return;
      }

      setInput("");
      setCursorOffset(0);
      setErrorText(null);
    }
  });

  // 卸载时清掉定时器与未完成的请求，避免进程挂着不走。
  useEffect(() => {
    return () => {
      if (flushTimerRef.current !== null) {
        clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
      abortRef.current?.abort();
      commandAbortRef.current?.abort();
      commandAbortRef.current = null;
    };
  }, []);

  // V3-2-7：监听终端 resize，更新列数触发重渲染（Ink 按新宽度重新换行，不叠字）。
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
    if (node === null || pendingApproval !== null) {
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
  }, [input, cursorOffset, pendingApproval, streaming, toolStatus, errorText, entries.length, phase]);

  setCursorPosition(cursorPosition);

  const statusLine = useMemo(() => {
    if (pendingApproval !== null) {
      return "等待审批：y 允许 · a 本会话总是允许 · n/Esc 拒绝";
    }

    // V3-2-4：压缩优先于重试/MCP 提示（压缩期间不会重试，但保证一行只显示一件事）。
    if (compressVisible) {
      return COMPRESS_STATUS_TEXT;
    }

    // V4-4-2：子代理在跑时明确告诉用户"这只是工具调用"；它的流式文本不进主历史区。
    if (subagentRunning) {
      return SUBAGENT_STATUS_TEXT;
    }

    // V4-1-3：异步命令（/compact）等待结果期间占住 busy，避免继续提交造成历史覆盖。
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
      return `准备发送排队消息（${queue.length} 条）…`;
    }

    // V3-2-7：窄终端（<60 列）用短提示，避免状态行自己换行把布局顶乱。
    const narrow = columns < 60;
    // V4-2-2：激活技能后空闲状态行带后缀；窄终端更短，避免自我换行。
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

  // V3-2-7：最近一条工具输出放在动态区渲染——<Static> 只打印一次，
  // 展开/折叠必须走可重绘的节点；更新更晚的工具出现后，旧条目自然落回 Static。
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

      {pendingApproval !== null ? (
        <ApprovalPrompt request={pendingApproval} onDecision={decideApproval} theme={theme} />
      ) : null}

      {errorText !== null ? (
        <Box marginTop={1}>
          <Text color={theme.error}>{errorText}</Text>
        </Box>
      ) : null}

      <Box marginTop={1} ref={inputBoxRef}>
        <InputBox
          value={input}
          cursorOffset={cursorOffset}
          onChange={(value, offset) => {
            setInput(value);
            setCursorOffset(offset);
          }}
          onSubmit={handleSubmit}
          active={pendingApproval === null}
          placeholder={
            pendingApproval !== null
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

      <Text dimColor={theme.dim}>{statusLine}{planActive ? ` ${PLAN_MODE_STATUS_SUFFIX}` : ""}</Text>
    </Box>
  );
}

/** `/compact` 的结果可能是 Promise（异步压缩）；用 thenable 判断，避免 instanceof 跨 realm 问题。 */
function isPromiseLike<T>(value: T | Promise<T>): value is Promise<T> {
  return typeof (value as { readonly then?: unknown }).then === "function";
}

/** V3-2-7：判断一行流式文本在代码围栏里的位置（跨调用保持状态）。 */
function nextStreamFence(ref: { current: boolean }, text: string): StreamFence | undefined {
  if (/^\s*```\s*\S*\s*$/.test(text)) {
    const fence: StreamFence = ref.current ? "close" : "open";
    ref.current = !ref.current;
    return fence;
  }

  return ref.current ? "inside" : undefined;
}

/** V3-2-7：最后一条工具条目的下标（-1 = 还没有工具输出）。 */
function lastToolEntryIndex(entries: readonly HistoryEntry[]): number {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    if (entries[index]?.kind === "tool") {
      return index;
    }
  }

  return -1;
}

/** V3-2-7：最后一条工具条目的 id（Ctrl+O 展开的目标）。 */
function lastToolEntryId(entries: readonly HistoryEntry[]): number | null {
  const index = lastToolEntryIndex(entries);
  return index === -1 ? null : (entries[index]?.id ?? null);
}
