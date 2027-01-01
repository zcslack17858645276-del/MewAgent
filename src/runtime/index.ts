import type { Agent, AgentOptions, Session, SessionOptions, Workspace, WorkspaceOptions } from "../types.js";
import { inspectApplicationStore } from "../session/store.js";
import { copyOptions, copySessionOptions, copyWorkspace, requireConversation } from "./options.js";
import { Scope } from "./scope.js";
import { SessionRuntime } from "./session.js";
import { reserveDataRoot } from "./storage.js";
import { bindTaskOwner } from "./task-storage.js";
import type { ProjectExtensions } from "./extensions.js";

export type {
  Agent, AgentOptions, CancelResult, CloseResult, Session, SessionInfo, SessionInspection, SessionSnapshot, Workspace, WorkspaceOptions,
  SessionOptions, SessionNotification, SendResult, SaveState,
  LlmClient, LlmChatOptions, LlmChatResult, Message, ToolCall, ToolSpec, Usage,
} from "../types.js";

/** 创建独立实例。配置、工作区与会话均不通过模块全局变量共享。 */
export function createAgent(options: AgentOptions): Agent {
  const config = copyOptions(options);
  const storage = reserveDataRoot(config.dataRoot);
  const agent = new Scope("agent", undefined, storage.release);

  const handle = Object.freeze({
    async openWorkspace(input: WorkspaceOptions): Promise<Workspace> {
      agent.assertOpen();
      const selection = copyWorkspace(input);
      const location = storage.locate(selection);
      let extensions: ProjectExtensions | undefined;
      const workspace = new Scope("workspace", agent, () => extensions?.close());
      const store = inspectApplicationStore(location.sessionsDir, location.owner, location.checkRoot);
      async function openSession(request: { kind: "new" } | { kind: "resume"; id: string }, options?: SessionOptions): Promise<Session> {
        workspace.assertOpen();
        const sessionOptions = copySessionOptions(options);
        const service = requireConversation(config);
        if (request.kind === "resume" && request.id && workspace.ownsSession(request.id)) {
          throw new Error("该会话正在被占用。请先只读查看，或另开会话。");
        }
        // 纯导入和只读操作都不加载执行依赖。等待模块期间父级可能已关闭。
        const { Conversation } = await import("./conversation.js");
        workspace.assertOpen();
        if (request.kind === "new") store.list();
        if (location.projectIdentity && !extensions) {
          const { ProjectExtensions } = await import("./extensions.js");
          workspace.assertOpen();
          extensions ??= new ProjectExtensions(location.owner, location.projectIdentity, selection.extensions, service.apiKey);
        }
        const conversation = new Conversation(service, location, request, sessionOptions, extensions);
        try {
          return new SessionRuntime(workspace, selection, conversation, () =>
            openSession({ kind: "new" }, { ...sessionOptions, model: undefined })).handle;
        } catch (error) {
          await conversation.release();
          throw error;
        }
      }
      return Object.freeze({
        id: workspace.id,
        kind: selection.kind,
        async listSessions() {
          workspace.assertOpen();
          return store.list();
        },
        async inspectSession(id: string) {
          workspace.assertOpen();
          return store.inspect(id);
        },
        newSession: (options?: SessionOptions) => openSession({ kind: "new" }, options),
        resumeSession: (id: string, options?: SessionOptions) => openSession({ kind: "resume", id }, options),
        close: () => workspace.close(),
      });
    },
    close: () => agent.close(),
  });
  bindTaskOwner(handle, agent, storage.locateTasks);
  return handle;
}
