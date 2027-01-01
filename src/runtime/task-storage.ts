import { SESSION_ID_PATTERN } from "../session/store.js";
import type { Agent, TaskMessage, TaskModel, TaskOptions, TaskSave, TaskUsage } from "../types.js";
import { Credentials } from "./credentials.js";
import type { Scope } from "./scope.js";
import type { reserveDataRoot } from "./storage.js";

type Locate = ReturnType<typeof reserveDataRoot>["locateTasks"];
const owners = new WeakMap<Agent, { scope: Scope; locate: Locate }>();

// 只认同一个入口实际交付的实例。不会把实例模型、工作区或配置带进独立任务。
export function bindTaskOwner(owner: Agent, scope: Scope, locate: Locate) {
  owners.set(owner, { scope, locate });
}

export function selectStorage(storage: TaskOptions["storage"], hasHistory: boolean) {
  if (storage === undefined) return;
  if (!storage || typeof storage !== "object" || Array.isArray(storage)) throw new TypeError("请指定有效的存储选项。");
  const { kind } = storage;
  if (kind === "memory") return;
  if (kind !== "session") throw new TypeError("存储方式须为 memory 或 session。");
  const { sessionId, owner } = storage;
  if (sessionId !== undefined) {
    if (typeof sessionId !== "string" || !SESSION_ID_PATTERN.test(sessionId)) throw new TypeError("任务档 ID 无效。");
    if (hasHistory) throw new TypeError("恢复任务档时请省略 history。");
  }
  const app = owners.get(owner);
  if (!app) throw new TypeError("请使用本应用的 createAgent 实例。");
  try {
    app.scope.assertOpen();
  } catch {
    throw new TypeError("存档所属实例正在关闭或已关闭。请重新创建实例。");
  }
  return { ...app, sessionId, busy: sessionId !== undefined && app.scope.ownsSession(sessionId) };
}

type Storage = NonNullable<ReturnType<typeof selectStorage>>;

// 用户提供的历史也可能含有本次模型密钥。保持调用与结果配对，转义后仍敏感的字段整段隐藏。
export function archiveProtection(model: TaskModel) {
  const credentials = new Credentials(model.kind === "openai" ? model.apiKey : undefined);
  function protect(text: string) {
    const value = credentials.redact(text);
    return credentials.containsSensitiveJson(value) ? "[REDACTED]" : value;
  }
  function history(messages: readonly TaskMessage[]): TaskMessage[] {
    if (model.kind === "custom") return [...messages];
    const ids = new Map<string, string>();
    return messages.map(message => {
      const content = protect(message.content);
      if (message.role === "user") return { role: "user", content };
      if (message.role === "tool") return { role: "tool", content,
        toolCallId: ids.get(message.toolCallId) ?? protect(message.toolCallId) };
      ids.clear();
      const used = new Set(message.toolCalls.map(call => call.id));
      const toolCalls = message.toolCalls.map(call => {
        let id = call.id;
        if (protect(id) !== id) {
          let n = ids.size;
          do { id = "redacted-" + n++; } while (used.has(id));
          used.add(id);
          ids.set(call.id, id);
        }
        return { id, name: protect(call.name), arguments: protect(call.arguments) };
      });
      return { role: "assistant", content, toolCalls };
    });
  }
  return { history, modelName: protect(model.name) };
}

export async function openArchive(
  storage: Storage, signal: AbortSignal, copyHistory: (history: unknown) => TaskMessage[],
) {
  // 动态加载可能跨过原写入者的释放，接收时的竞争不能转成排队执行。
  if (storage.busy) return { kind: "busy" as const };
  const { acquireSessionWriter } = await import("../session/writer.js");
  const { addUsage } = await import("../agent/loop.js");
  const { locate, sessionId } = storage;
  signal.throwIfAborted();
  const writer = acquireSessionWriter(locate(sessionId === undefined),
    sessionId === undefined ? { kind: "new" } : { kind: "resume", id: sessionId });
  if (writer.kind === "busy") return writer;
  try {
    const messages = copyHistory(writer.data?.messages ?? []);
    let lost = false;
    const conflict = { kind: "conflict" as const, sessionId: writer.id,
      reason: "正文或写入权已变化。请保留安全历史并核对原档，勿覆盖或重跑任务。" };
    return {
      kind: writer.kind, id: writer.id, messages, release: writer.release,
      isOwned() {
        if (!lost) {
          try { writer.assertOwned(); } catch { lost = true; }
        }
        return !lost;
      },
      save(model: string, history: readonly TaskMessage[], usage: TaskUsage): TaskSave {
        if (lost) return conflict;
        const previous = writer.data?.usage;
        const result = writer.commit({ model, messages: history, usage: previous ? addUsage(previous, usage) : usage });
        const sessionId = writer.id;
        // 底层错误可能带有绝对路径、文件名或系统信息。只交还固定的处置建议。
        if (result.kind === "conflict") return conflict;
        if (result.kind === "failed") return { kind: "unsaved", sessionId,
          reason: "正文未保存。请取回安全历史并检查空间和写入权限，勿重跑任务。" };
        return { kind: result.kind, sessionId };
      },
    };
  } catch (error) {
    writer.release();
    throw error;
  }
}
