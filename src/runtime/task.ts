import { randomUUID } from "node:crypto";
import { addAbortListener } from "node:events";
import { enqueue, observe } from "./observer.js";
import { retainTaskPaths } from "./storage.js";
import { copyTools } from "./task-options.js";
import { archiveProtection, openArchive, selectStorage } from "./task-storage.js";
import { CleanupFailure, Scope } from "./scope.js";
import type { TaskCallOutcome, TaskEvent, TaskHandle, TaskMessage, TaskModel, TaskOptions, TaskResult, TaskSave, TaskTransport, TaskUsage, ToolCall } from "../types.js";
import { validServiceUrl } from "./options.js";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}

// 每批助手调用单独配对。只复制协议字段，历史不附带任何可执行能力。
function copyHistory(history: unknown): TaskMessage[] {
  const invalid = () => new TypeError("请提供合法历史，助手的每批工具调用须逐一配对后再继续。");
  if (!Array.isArray(history)) throw invalid();
  const messages: TaskMessage[] = [];
  const pending = new Set<string>();
  for (const item of history as unknown[]) {
    if (!record(item)) throw invalid();
    const { role, content, toolCallId, toolCalls } = item;
    if (typeof content !== "string") throw invalid();
    if (role === "tool") {
      if (!nonempty(toolCallId) || !pending.delete(toolCallId)) throw invalid();
      messages.push({ role, content, toolCallId });
      continue;
    }
    if (pending.size) throw invalid();
    if (role === "user") {
      messages.push({ role, content });
      continue;
    }
    if (role !== "assistant" || !Array.isArray(toolCalls)) throw invalid();
    const calls: ToolCall[] = [];
    for (const call of toolCalls as unknown[]) {
      if (!record(call)) throw invalid();
      const { id, name, arguments: raw } = call;
      if (!nonempty(id) || pending.has(id) || !nonempty(name) || typeof raw !== "string") throw invalid();
      pending.add(id);
      calls.push({ id, name, arguments: raw });
    }
    messages.push({ role, content, toolCalls: calls });
  }
  if (pending.size) throw invalid();
  return messages;
}

function copyTransport(transport: TaskTransport | undefined): TaskTransport | undefined {
  if (transport === undefined) return undefined;
  if (record(transport)) {
    const { kind, fetch } = transport;
    if (typeof fetch === "function") {
      if (kind === "fetch") return { kind, fetch };
      if (kind === "proxy") {
        const { url } = transport;
        const proxy = nonempty(url) && URL.parse(url);
        if (proxy && proxy.hostname && !/[\r\n]/.test(url)) return { kind, url, fetch };
      }
    }
  }
  throw new TypeError("请提供有效传输。代理模式必须同时指定代理地址和适配器。");
}

function copyModel(model: TaskModel): TaskModel {
  if (!record(model)) throw new TypeError("请指定模型配置。");
  const { kind, name } = model;
  if (!nonempty(name) || /[\r\n]/.test(name)) throw new TypeError("请提供单行模型名。");
  if (kind === "custom") {
    const { createClient } = model;
    if (typeof createClient !== "function") throw new TypeError("请提供自定义客户端工厂。");
    return { kind, name: name.trim(), createClient };
  }
  if (kind !== "openai") throw new TypeError("请指定 openai 或 custom 模型。");
  const { baseUrl, apiKey, transport } = model;
  if (!nonempty(baseUrl) || /[?#\r\n]/.test(baseUrl) || !validServiceUrl(baseUrl.trim())) {
    throw new TypeError("请提供不含凭据、查询或片段的 HTTP(S) 模型服务地址。");
  }
  if (!nonempty(apiKey) || /[\r\n]/.test(apiKey)) throw new TypeError("请提供有效的模型密钥。");
  return { kind, name: name.trim(), baseUrl: baseUrl.trim(), apiKey: apiKey.trim(), transport: copyTransport(transport) };
}

function snapshot(options: TaskOptions) {
  if (!record(options)) throw new TypeError("请提供独立任务选项。");
  const { tools, authorize, approve, resultPolicy } = options;
  const selection = copyTools(tools, authorize, approve, resultPolicy);
  const { input, history, systemPrompt, model, signal, onEvent, maxSteps, contextTokens,
    stream = true, compression = "rules" } = options;
  if (!nonempty(input) || (systemPrompt !== undefined && typeof systemPrompt !== "string")) {
    throw new TypeError("请提供非空输入和可选的字符串系统提示。");
  }
  if ([maxSteps, contextTokens].some(n => n !== undefined && (!Number.isSafeInteger(n) || n < 1))) {
    throw new TypeError("请用正安全整数指定步数和上下文窗口。");
  }
  if (typeof stream !== "boolean" || !["rules", "off", "summary"].includes(compression)
      || (signal !== undefined && !(signal instanceof AbortSignal))
      || [onEvent, authorize, approve, resultPolicy === "standard" ? undefined : resultPolicy]
        .some(fn => fn !== undefined && typeof fn !== "function")) {
    throw new TypeError("请检查流式选项、压缩方式、停止信号与回调。");
  }
  const messages = copyHistory(history === undefined ? [] : history);
  messages.push({ role: "user", content: input });
  const selected = copyModel(model);
  const storage = selectStorage(options.storage, history !== undefined);
  return { messages, input, selection, systemPrompt, signal, onEvent, maxSteps, contextTokens, compression, stream,
    model: selected, storage };
}

type Payload<T> = T extends TaskEvent ? Omit<T, "taskId" | "sequence" | "step"> : never;
export type TaskEmit = (payload: Payload<TaskEvent>) => void;
export type TaskSnapshot = ReturnType<typeof snapshot>;
type Archive = Extract<Awaited<ReturnType<typeof openArchive>>, { kind: "acquired" }>;

export function runTask(options: TaskOptions): TaskHandle {
  const task = snapshot(options);
  const release = task.selection.roots.size ? retainTaskPaths() : undefined;
  const calls: TaskCallOutcome[] = [];
  const { onEvent, storage } = task;
  let archive: Archive | undefined;
  let releaseError: CleanupFailure | undefined;
  const taskId = randomUUID();
  const controller = new AbortController();
  const { signal } = controller;
  const warnings: string[] = [];
  const outbox: TaskEvent[] = [];
  let started = false;
  let ended = false;
  let sequence = 0;
  let step = 0;
  let steps = 0;
  let partialText = "";
  let usage: TaskUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedTurns: 0 };

  function emit(payload: Payload<TaskEvent>) {
    if (payload.type === "model.requested" && payload.source === "main") steps++;
    if (payload.type === "model.completed" && payload.source === "main") partialText = "";
    if (payload.type === "text.delta") partialText += payload.delta;
    const event: TaskEvent = Object.freeze({ ...payload, taskId, sequence: ++sequence, step });
    const warn = () => { warnings.push("任务监听器异常。请检查 onEvent 回调。"); };
    if (onEvent) enqueue(outbox, event, item => observe(onEvent, item, warn));
  }

  function cancel(): ReturnType<TaskHandle["cancel"]> {
    if (ended) return "ended";
    if (signal.aborted) return "already_requested";
    controller.abort();
    if (started) emit({ type: "task.cancelling" });
    return "accepted";
  }
  const listener = task.signal && !task.signal.aborted ? addAbortListener(task.signal, cancel) : undefined;
  if (task.signal?.aborted) cancel();

  async function execute(): Promise<TaskResult> {
    emit({ type: "task.started" });
    started = true;
    if (signal.aborted) emit({ type: "task.cancelling" });
    let limitReached = false;
    const protection = storage && archiveProtection(task.model);
    if (protection) task.messages = protection.history(task.messages);
    let result: Pick<TaskResult, "messages" | "content" | "finishReason" | "error"> = {
      messages: task.messages, content: "",
    };
    if (storage && protection && !signal.aborted) {
      try {
        const opened = await openArchive(storage, signal, copyHistory);
        if (opened.kind === "busy") {
          result = { ...result, error: { code: "storage_busy", message: "任务档已被占用。请等待写入者结束或核实残留锁。" } };
        } else {
          archive = opened;
          task.messages = [...protection.history(opened.messages), ...task.messages];
          result = { ...result, messages: task.messages };
        }
      } catch {
        result = { ...result, error: { code: "storage_error", message: "无法打开任务档。请检查所属应用、标识、文件和写入权限。" } };
      }
    }
    try {
      if (!result.error && !signal.aborted) {
        const { runTaskLoop } = await import("./task-run.js");
        result = await runTaskLoop(task, signal, {
          isOwned: archive?.isOwned,
          taskId, calls, emit, limit: () => { limitReached = true; }, step: n => { step = n; }, usage: total => { usage = total; },
          warn: message => warnings.push(message),
        });
      }
    } catch {
      result = { ...result, error: { code: "model_error", message: "模型请求失败。请检查客户端、服务配置和网络连接。" } };
    }
    ended = true;
    const cancelled = signal.aborted;
    const status = cancelled ? "cancelled" : result.error ? "failed" : limitReached ? "max_steps" : "completed";
    let save: TaskSave = { kind: "memory" };
    if (protection) {
      save = { kind: "not_written" };
      result = { ...result, messages: protection.history(result.messages) };
      if (archive) {
        try {
          save = archive.save(protection.modelName, result.messages, usage);
        } finally {
          try {
            archive.release();
          } catch {
            releaseError = new CleanupFailure("任务写锁未能确认释放。请核实原进程及残留锁。");
            warnings.push(releaseError.message);
          }
        }
      }
    }
    release?.();
    listener?.[Symbol.dispose]();
    if (storage) emit({ type: "save", save: Object.freeze(save) });
    if (cancelled) emit({ type: "task.cancelled" });
    else if (result.error) emit({ type: "task.failed", code: result.error.code });
    else if (limitReached) emit({ type: "task.max_steps" });
    else emit({ type: "task.completed" });
    return {
      taskId, status, steps, usage, calls, save, warnings: [...warnings],
      ...(cancelled ? { messages: result.messages, content: "" } : result),
      ...(status !== "completed" && partialText && { partialText }),
    };
  }

  // 同步登记，覆盖拿到句柄即关闭的窗口。父级先停止，再等本次提交及写锁清理。
  const child = storage && new Scope("session", storage.scope, async () => {
    cancel();
    await done;
    if (releaseError) throw releaseError;
  }, () => ended || storage.busy ? undefined : archive?.id ?? storage.sessionId);
  const done = Promise.resolve().then(execute);
  if (child) void done.then(() => child.close());
  return Object.freeze({ taskId, cancel, done });
}
