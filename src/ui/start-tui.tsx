// 交互 TUI 的启动器：负责调用 ink.render 并等用户退出。
//
// 放在 ui/ 下而不是 index.ts，是为了让 index.ts 保持 .ts（不用 JSX），
// 同时把"Ink 渲染"这个 UI 细节关在 UI 层里。

import { render } from "ink";

import type { AppConfig } from "../config.js";
import { App } from "./App.js";
import type { RunAgentTurn, SessionHeaderInfo } from "./App.js";
import type { ApprovalController } from "./approval.js";
import type { CustomCommandInfo, SlashOutcome } from "./commands.js";
import type { CompressStatusController } from "./compress-status.js";
import type { RetryStatusController } from "./retry-status.js";
import type { SkillStatusController } from "./skill-status.js";
import type { HookStatusController } from "./hook-status.js";
import type { PlanModeController } from "../agent/plan-mode.js";
import type { SubagentStatusController } from "./subagent-status.js";
import type { Theme } from "./theme.js";
import type { Message } from "../types.js";

export interface StartTuiOptions {
  readonly version: string;
  readonly config: AppConfig;
  /** 一轮执行的注入点（S2-7 起接 Agent Loop；测试注入假实现）。 */
  readonly runTurn: RunAgentTurn;
  /** 已注册工具名，仅用于启动横幅。 */
  readonly toolNames: readonly string[];
  /** 审批桥（S3-2）：权限闸需要人工确认时，由 App 渲染审批弹窗。 */
  readonly approvals?: ApprovalController | undefined;
  /** 会话恢复（S3-3）：初始历史消息（不含 system）。 */
  readonly initialMessages?: readonly Message[] | undefined;
  /** 会话恢复（S3-3）：恢复条数（>0 时 UI 顶部提示）。 */
  readonly restoredMessageCount?: number | undefined;
  /** 会话恢复（S3-3）：加载异常提示（损坏等）。 */
  readonly sessionNotice?: string | undefined;
  /** V2-2-4：当前会话的 id/标题；新会话时为 undefined。 */
  readonly sessionInfo?: SessionHeaderInfo | undefined;
  /** V2-2-4：/clear 时开启新会话。 */
  readonly onClearSession?: (() => SessionHeaderInfo) | undefined;
  /** 会话保存（S3-3）：每轮结束回调；V2-2-4 起返回写入的会话信息。 */
  readonly persistMessages?:
    | ((messages: readonly Message[]) => SessionHeaderInfo | undefined)
    | undefined;
  /**
   * V2-3-2：slash 执行器（返回 undefined 表示不是命令）。
   * V2-3-3 起由 App 在提交前调用，命中时只写历史区、不进入 runTurn。
   * V3-2-6：第二个参数是当前消息（`/compact` 需要），可返回 Promise。
   */
  readonly slash?:
    | ((
        line: string,
        messages: readonly Message[],
        signal?: AbortSignal,
      ) => SlashOutcome | Promise<SlashOutcome> | undefined)
    | undefined;
  /** V2-4-4：MCP 运行时状态行（未配置/已关闭时为 undefined）。 */
  readonly mcpNotice?: string | undefined;
  /** V3-1：重试状态桥（生成中显示「第 N 次重试」）。 */
  readonly retryStatus?: RetryStatusController | undefined;
  /** V3-2-4：压缩状态桥（压缩中显示「正在压缩上下文（Esc 取消）」）。 */
  readonly compressStatus?: CompressStatusController | undefined;
  /** V3-2-4：摘要超时配置被夹取/回落时的一次性启动提示。 */
  readonly compressNotice?: string | undefined;
  /** V3-2-5：memory.md 截断/读取失败时的一次性启动提示。 */
  readonly memoryNotice?: string | undefined;
  /** V4-1-1：自定义命令加载摘要（启动时一次性提示）。 */
  readonly commandsNotice?: string | undefined;
  /** V4-2-2：技能加载摘要（启动时一次性提示）。 */
  readonly skillsNotice?: string | undefined;
  /** V4-2-2：技能激活状态桥（空闲状态行显示「技能: <name>」）。 */
  readonly skillStatus?: SkillStatusController | undefined;
  /** V4-5-1：计划模式控制器（状态行后缀）。 */
  readonly planMode?: PlanModeController | undefined;
  /** V4-3-2：Hook 加载摘要与执行提示桥。 */
  readonly hooksNotice?: string | undefined;
  readonly hookStatus?: HookStatusController | undefined;
  readonly subagentStatus?: SubagentStatusController | undefined;
  /** V4-1-2：自定义命令清单（补全与 /help）。 */
  readonly customCommands?: readonly CustomCommandInfo[] | undefined;
  /** V3-2-7：主题 token（入口按 MEWCODE_THEME / NO_COLOR 解析后传入）。 */
  readonly theme?: Theme | undefined;
}

/** 读取 Kitty 键盘协议的开关（`MEWCODE_KITTY_KEYBOARD=0/off` 可关闭）。 */
function readKittyKeyboardMode(): "auto" | "disabled" {
  const raw = process.env["MEWCODE_KITTY_KEYBOARD"];
  if (raw === undefined) {
    return "auto";
  }

  const normalized = raw.trim().toLowerCase();
  if (normalized === "0" || normalized === "off" || normalized === "false") {
    return "disabled";
  }

  return "auto";
}

/** 启动交互式 TUI，直到用户 Ctrl+C（空闲态）或进程被信号终止。 */
export async function startTui(options: StartTuiOptions): Promise<void> {
  const {
    version,
    config,
    runTurn,
    toolNames,
    approvals,
    initialMessages,
    restoredMessageCount,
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
    theme,
  } = options;
  const instance = render(
    <App
      version={version}
      model={config.model}
      workspace={config.workspace}
      mock={config.mock}
      toolNames={toolNames}
      runTurn={runTurn}
      approvals={approvals}
      initialMessages={initialMessages}
      restoredMessageCount={restoredMessageCount}
      sessionNotice={sessionNotice}
      sessionInfo={sessionInfo}
      onClearSession={onClearSession}
      persistMessages={persistMessages}
      slash={slash}
      mcpNotice={mcpNotice}
      retryStatus={retryStatus}
      compressStatus={compressStatus}
      compressNotice={compressNotice}
      memoryNotice={memoryNotice}
      commandsNotice={commandsNotice}
      skillsNotice={skillsNotice}
      skillStatus={skillStatus}
      hooksNotice={hooksNotice}
      hookStatus={hookStatus}
      subagentStatus={subagentStatus}
      planMode={planMode}
      customCommands={customCommands}
      theme={theme}
    />,
    {
      // Ctrl+C 由 App 自己的 useInput 处理（生成中只中断，空闲才退出）。
      exitOnCtrlC: false,
      // 只重绘变化的行，减少流式时的闪烁。
      incrementalRendering: true,
      // 开启 Kitty 键盘协议后终端能区分 Shift+Enter（ESC[13;2u）与 Enter；
      // 不支持该协议的终端会回退到普通按键，Shift+Enter 无效时用 Ctrl+J 换行。
      kittyKeyboard: { mode: readKittyKeyboardMode() },
    },
  );

  await instance.waitUntilExit();
}
