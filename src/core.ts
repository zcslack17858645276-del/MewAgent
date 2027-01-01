// 明确列出公共能力，运行时新增的内部操作不会自动成为包接口。
export { runTask } from "./runtime/task.js";

export { createAgent } from "./runtime/index.js";
export type {
  Agent, AgentOptions, DisplayTurn, CancelResult, CloseResult, Session, SessionInfo, SessionInspection, SessionSnapshot, Workspace, WorkspaceOptions,
  SessionOptions, SessionNotification, SendResult, SaveState, UnsavedState, Submission,
  LlmClient, LlmChatOptions, LlmChatResult, Message, ToolCall, ToolSpec, Usage,
  Awaitable, BuiltinTool, TaskArgs, TaskCallOutcome, TaskContext, TaskEvent, TaskFilter,
  TaskHandle, TaskMessage, TaskModel, TaskOptions, TaskRequest, TaskResult, TaskSave,
  TaskStatus, TaskTool, TaskTransport, TaskUsage,
} from "./types.js";
