/** 一次会话中的消息；持久化、发给模型、回填工具结果都用同一份结构。 */
export type Message =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls: ToolCall[] }
  | { role: "tool"; toolCallId: string; content: string };

/** 模型发起的一次工具调用。 */
export interface ToolCall {
  /** 模型给的调用 id；回填 tool 消息时必须原样带回，否则 API 会拒绝。 */
  id: string;
  name: string;
  /** 原始 JSON 字符串（可能是坏 JSON），由 tools/registry 负责解析与校验。 */
  arguments: string;
}

/** 工具执行结果；成功失败都通过 output 回填给模型。 */
export interface ToolResult {
  /** 是否执行成功；失败时 output 以 "Error:" 开头。 */
  ok: boolean;
  /** 回填给模型的文本（已按单次 30KB 上限截断）。 */
  output: string;
}

/** 每轮独立的停止信号。有效性检查还可限定父调用、会话和指令版本。 */
export interface ToolControl {
  /** 指令变更只结束审批等待，不向已开始的工具发送整轮中止。 */
  readonly instructionSignal?: AbortSignal;
  readonly signal?: AbortSignal;
  readonly isCurrent?: () => boolean;
}

/** 旧工具只需工作区。默认区每次仅传一个已匹配的资料根及其只读边界。 */
export interface ToolRunContext extends ToolControl {
  workspace: string;
  /** 独立运行时只传命令需要的环境项，旧 CLI 缺省沿用原环境。 */
  readonly env?: Readonly<Record<string, string>>;
  readonly material?: {
    readonly label: string;
    readonly directory: boolean;
    readonly dev: bigint;
    readonly ino: bigint;
    readonly birthtimeNs: bigint;
    readonly isPrivate: (absolute: string) => boolean;
  };
}

/** 工具定义：模型看 name/description/parameters，运行时执行 run。 */
export interface ToolDefinition {
  name: string;
  /** 模型据此决定什么时候用这个工具。 */
  description: string;
  /** JSON Schema，供模型理解参数。 */
  parameters: Record<string, unknown>;
  /** 只读工具自动放行；写文件 / 执行命令需要过 Gate。 */
  readOnly: boolean;
  run(args: Record<string, unknown>, ctx: ToolRunContext): Promise<ToolResult>;
}

/** 发给模型的工具声明（OpenAI `tools` 格式），由 ToolDefinition 转换而来。 */
export interface ToolSpec {
  type: "function";
  function: {
    name: string;
    description: string;
    /** JSON Schema。 */
    parameters: Record<string, unknown>;
  };
}

/** `LlmClient.chat` 的可选项。 */
export interface LlmChatOptions {
  /** 用于 Esc 中断；实现必须把 signal 透传给 fetch。 */
  signal?: AbortSignal;
  /** 流式文本回调：每收到一段 delta 调一次，UI 负责节流渲染。 */
  onText?: (delta: string) => void;
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** 供应商没给 usage、由客户端按字符数估算时为 true。 */
  estimated?: boolean;
}

/** `LlmClient.chat` 的返回值；tool_calls 已完成增量聚合。 */
export interface LlmChatResult {
  /** 本轮文本（可能为空字符串，例如只返回工具调用）。 */
  content: string;
  /** 完整工具调用列表（arguments 为原始 JSON 字符串）。 */
  toolCalls: ToolCall[];
  /** 供应商返回的 finish_reason，如 "stop" / "tool_calls" / "length"。 */
  finishReason: string;
  usage?: Usage;
}

/** LLM 客户端：只负责协议（OpenAI 兼容 chat/completions），不管工具执行。 */
export interface LlmClient {
  chat(
    messages: Message[],
    tools: ToolSpec[],
    opts?: LlmChatOptions,
  ): Promise<LlmChatResult>;
}

/** 旧 CLI 审批桥所需的展示字段。 */
export interface ApprovalRequest {
  readonly toolName: string;
  readonly readOnly: boolean;
  readonly summary: string;
  readonly reason?: string;
}

/** 每项审批独立编号，不能用模型的调用 ID 或当前界面焦点代替。 */
export interface BoundApprovalRequest extends ApprovalRequest {
  readonly requestId: string;
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly instructionVersion: number;
  readonly toolCallId: string;
}

export type ApprovalDecision = "once" | "session" | "deny";

export type ApprovalResponder = (
  request: BoundApprovalRequest, decision: ApprovalDecision,
) => "accepted" | "mismatch" | "expired" | "invalid";

/** 返回空值只说明交付成功。实际答复可同步或稍后通过本次 respond 送达。 */
export type ApprovalHandler = (
  request: BoundApprovalRequest, respond: ApprovalResponder,
) => void | Promise<void>;

/** 权限闸的结果：allow=false 必须带可读原因，会原样回填给模型。 */
export type GateResult =
  | { allow: false; reason: string }
  | {
      allow: true;
      /** 从审批返回到实际执行之间，原会话、指令和调用仍须有效。 */
      readonly isCurrent?: () => boolean;
      /** 仅新会话授权需要。注册表在派发前同步提交，失败则不执行。 */
      readonly grant?: () => boolean;
    };

export type Gate = (call: ToolCall, control?: ToolControl) => Promise<GateResult>;

export type AgentEvent =
  | { type: "assistant_text"; delta: string }
  /** args 为 null 表示模型给的 arguments JSON 无法解析。 */
  | { type: "tool_start"; call: ToolCall; args: Record<string, unknown> | null }
  | { type: "tool_end"; call: ToolCall; result: ToolResult; durationMs: number }
  | { type: "turn_end"; reason: string };

/** v0.5 运行时由调用方显式配置。空实例不要求模型凭据。 */
export interface AgentOptions {
  readonly dataRoot: string;
  readonly model?: {
    readonly name: string;
    readonly baseUrl?: string;
    readonly apiKey?: string;
  };
  readonly createClient?: (model: string) => LlmClient;
}

export type WorkspaceOptions =
  | { readonly kind: "default"; readonly root?: never; readonly extensions?: never }
  | {
      readonly kind: "project";
      readonly root: string;
      /** 项目信任只在本次打开期间有效。由接入方显示启用来源和告警。 */
      readonly extensions?: {
        readonly commands?: boolean;
        readonly skills?: boolean;
        readonly hooks?: boolean;
        readonly mcp?: boolean;
        readonly onNotice: (text: string) => void;
      };
    };

/** 仅报告未完成清理的归属，不转发可能含凭据的底层异常。 */
export interface CloseResult {
  readonly unsaved?: readonly (UnsavedState & { readonly workspaceId: string; readonly sessionId: string })[];
  readonly failures: readonly {
    readonly scope: "agent" | "workspace" | "session";
    readonly id: string;
    readonly reason: string;
  }[];
}

export interface Agent {
  openWorkspace(options: WorkspaceOptions): Promise<Workspace>;
  close(): Promise<CloseResult>;
}

export interface Workspace {
  readonly id: string;
  readonly kind: WorkspaceOptions["kind"];
  listSessions(): Promise<readonly SessionInfo[]>;
  inspectSession(id: string): Promise<SessionInspection | undefined>;
  newSession(options?: SessionOptions): Promise<Session>;
  resumeSession(id: string, options?: SessionOptions): Promise<Session>;
  close(): Promise<CloseResult>;
}

export interface SessionOptions {
  readonly contextTokens?: number;
  /** 只覆盖本次选择，不改应用的默认服务和凭据。 */
  readonly model?: string;
  /** 仅项目会话按请求审批。未提供处理器时拒绝需要审批的操作。 */
  readonly onApproval?: ApprovalHandler;
  /** 同步观察循环事件。turn_end 不代表正文已保存。 */
  readonly onEvent?: (event: AgentEvent, turn: Pick<BoundApprovalRequest, "workspaceId" | "sessionId" | "turnId">) => void;
}

/** 应用自己的存档元数据。未知模型不能用当前默认模型代填。 */
export interface SessionInfo {
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly messageCount: number;
  readonly storedModel?: string;
  readonly corrupt?: string;
}

type StoredMessage = Readonly<Exclude<Message, { role: "assistant" }>>
  | Readonly<Omit<Extract<Message, { role: "assistant" }>, "toolCalls"> & {
      toolCalls: readonly Readonly<ToolCall>[];
    }>;

/** 只引用去掉 system 后的原消息，左闭右开。中断文本不进入消息。 */
export interface DisplayTurn {
  readonly turnId: string;
  readonly start: number;
  readonly end: number;
  readonly supplements: readonly number[];
  readonly steps: readonly Readonly<{ call: number; result: number; toolCallId: string }>[];
  readonly status: Conclusion;
  readonly fragment?: string;
}

export interface SessionInspection extends SessionInfo {
  readonly displayTurns?: readonly DisplayTurn[];
  readonly messages: readonly StoredMessage[];
}

type ObservedUsage = Readonly<Pick<Usage, "promptTokens" | "completionTokens" | "totalTokens"> & {
  estimatedTurns: number;
}>;
type Conclusion = "completed" | "limit" | "cancelled" | "failed";
type SaveStatus = SaveState["kind"] | "saving" | "not_attempted";
type ObservedEvent<T = AgentEvent> = T extends object ? { readonly [K in keyof T]: ObservedEvent<T[K]> } : T;

/** 一条输入对应一轮。step 从 1 开始，初始化期间为 0。工具 ID 只在本步内有意义。 */
export type SessionNotification = Readonly<{
  workspaceId: string;
  sessionId: string;
  turnId: string;
  messageId: string;
  sequence: number;
  step: number;
  toolCallId?: string;
} & (
  | { kind: "queue"; phase: "pending" | "started" | "discarded" | "queued" | "withdrawn" | "paused" | "resumed" | "registered" | "accepted" | "missed" }
  | { kind: "loop"; event: ObservedEvent }
  | { kind: "approval"; requestId: string; phase: "requested" }
  | { kind: "approval"; requestId: string; phase: "resolved"; decision: ApprovalDecision | "invalid" | "expired" | "failed" }
  | { kind: "retry"; phase: "start" | "end"; attempt: number; maxAttempts: number; delayMs: number; status?: number }
  | { kind: "compression"; phase: "start" }
  | { kind: "compression"; phase: "end"; strategy?: "summary" | "drop"; keptTurns?: number; truncated?: boolean }
  | { kind: "hook"; level: "info" | "warning" | "blocked"; text: string }
  | { kind: "subagent"; phase: "start" | "end" }
  | { kind: "usage"; source: "main" | "subagent" | "manual_summary" | "auto_summary"; delta: ObservedUsage }
  | { kind: "stopping" }
  | { kind: "conclusion"; status: Conclusion }
  | { kind: "save"; status: SaveStatus; reason?: string }
  | { kind: "idle" }
)>;

export interface SessionSnapshot {
  readonly summary?: string;
  readonly summarizedTurns?: number;
  readonly messages: readonly StoredMessage[];
  readonly displayTurns: readonly DisplayTurn[];
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly currentModel: string | undefined;
  readonly storedModel: string | undefined;
  readonly indexWarning: string | undefined;
  readonly activeTurnId: string | undefined;
  /** 已受理停止，仍在等待在途操作的真实结果或必要收尾。 */
  readonly stopping: boolean;
  readonly planMode: boolean;
  /** 句柄内连续编号。progress 只保留当前或最近一轮。 */
  readonly sequence: number;
  readonly progress: readonly SessionNotification[];
  readonly queue: readonly string[];
  readonly pending: readonly Readonly<{ messageId: string; text: string }>[];
  readonly queuePaused: boolean;
  readonly pendingApprovalId?: string;
  readonly retrying: boolean;
  readonly compressing: boolean;
  readonly subagentRunning: boolean;
  readonly usage: ObservedUsage & { readonly subagent?: ObservedUsage };
  readonly conclusion?: Conclusion;
  readonly saveStatus?: SaveStatus;
  readonly subscriptionError?: Readonly<Pick<SessionNotification, "turnId" | "sequence" | "kind"> & {
    subscriptionId: number;
  }>;
}

/** 正文与索引分别判定。未存消息不包含运行时提示或客户端配置。 */
export type SaveState =
  | { readonly kind: "saved" }
  | { readonly kind: "index_pending"; readonly reason: string }
  | UnsavedState;

export interface UnsavedState {
  readonly kind: "failed" | "conflict";
  readonly reason: string;
  readonly unsaved: {
    readonly model: string;
    readonly messages: readonly StoredMessage[];
    readonly displayTurns: readonly DisplayTurn[];
    readonly usage: SessionSnapshot["usage"];
    readonly summary?: string;
    readonly summarizedTurns?: number;
  };
}

export interface SendResult {
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly model: string;
  readonly content: string;
  readonly save: SaveState;
  readonly eventWarning?: string;
}

/** 受理仅表示开始停止本轮。退出及工具实际结果仍由收尾报告。 */
export type CancelResult = "accepted" | "expired" | "ended";

export interface Submission {
  readonly messageId: string;
  readonly state: "started" | "queued";
  readonly done: Promise<SendResult>;
}

export interface Session {
  snapshot(): SessionSnapshot;
  /** 按会话顺序交付之后的通知，返回带订阅编号的退订函数。 */
  subscribe(listener: (notification: SessionNotification) => void): (() => void) & { readonly id: number };
  /** 仅空闲默认会话可指定本地只读资料。返回本会话使用的资料名，关闭即失效。 */
  attach(absolutePath: string): Promise<string>;
  /** 空闲时切换，只对当前会话生效。 */
  setPlanMode(enabled: boolean): Promise<void>;
  setModel(model: string): Promise<void>;
  compact(): Promise<SaveState | undefined>;
  /** 普通消息在会话忙碌时等待，完成结果随实际处理的轮次交付。 */
  submit(text: string): Submission;
  steer(messageId: string, turnId: string): "registered" | "pending" | "expired";
  withdraw(messageId: string): boolean;
  resumeQueue(): void;
  /** 兼容独占发送。已在运行或有待发消息时拒绝。 */
  send(text: string): Promise<SendResult>;
  cancel(turnId: string): CancelResult;
  clear(): Promise<Session>;
  unsaved(): UnsavedState | undefined;
  retrySave(): Promise<SaveState>;
  repairIndex(): Promise<Extract<SaveState, { kind: "saved" | "index_pending" }>>;
  close(): Promise<CloseResult>;
}
