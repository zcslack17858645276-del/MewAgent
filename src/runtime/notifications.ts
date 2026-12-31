import { addUsage } from "../agent/loop.js";
import type { UsageSummary } from "../agent/loop.js";
import type { CompressResult } from "../context/compress.js";
import type { RetryAttemptInfo } from "../llm/retry.js";
import type { AgentEvent, BoundApprovalRequest, Session, SessionNotification, SessionSnapshot } from "../types.js";

type Origin = Pick<SessionNotification, "workspaceId" | "sessionId" | "turnId" | "messageId">;
type Listener = Parameters<Session["subscribe"]>[0];
type Payload<T> = T extends SessionNotification ? Omit<T, keyof Origin | "sequence" | "step" | "toolCallId"> : never;
type Change = Payload<SessionNotification>;
type Decision = Extract<Change, { kind: "approval"; phase: "resolved" }>["decision"];

// 旧 onEvent 仍收到自己的可变副本。已解析的参数可从原文重读，避免深层 JSON 在递归克隆时溢栈。
function readOnlyEvent(event: AgentEvent) {
  if (event.type === "tool_end") {
    return Object.freeze({ ...event, call: Object.freeze({ ...event.call }), result: Object.freeze({ ...event.result }) });
  }
  if (event.type !== "tool_start") return Object.freeze({ ...event });
  const args: Record<string, unknown> | null = event.args === null ? null : JSON.parse(event.call.arguments.trim() || "{}");
  const pending: object[] = args ? [args] : [];
  while (pending.length) {
    const value = pending.pop()!;
    Object.freeze(value);
    for (const item of Object.values(value)) {
      if (item && typeof item === "object") pending.push(item);
    }
  }
  return Object.freeze({ ...event, call: Object.freeze({ ...event.call }), args });
}

/** 只在一个可写句柄内编号。执行方更新状态，观察者只接收不会再改变的数据。 */
export class Notifications {
  readonly #listeners = new Map<number, Listener>();
  readonly #outbox: { item: SessionNotification; listeners: number[] }[] = [];
  #nextId = 0;
  #sequence = 0;
  #progress: SessionNotification[] = [];
  #error?: SessionSnapshot["subscriptionError"];
  #origin?: Origin;
  #step = 0;
  #tool?: string;
  #pending?: string;
  #request?: string;
  #retry?: RetryAttemptInfo;
  #compressing = false;
  #child = false;
  #usage: SessionSnapshot["usage"];
  readonly #counted = new WeakSet<UsageSummary>();
  #conclusion?: SessionSnapshot["conclusion"];
  #save?: SessionSnapshot["saveStatus"];

  constructor(usage: SessionSnapshot["usage"]) {
    const { promptTokens, completionTokens, totalTokens, estimatedTurns } = usage;
    this.#usage = Object.freeze({ promptTokens, completionTokens, totalTokens, estimatedTurns,
      ...(usage.subagent && { subagent: Object.freeze({ ...usage.subagent }) }) });
  }

  subscribe(listener: Listener) {
    if (typeof listener !== "function") throw new TypeError("请提供接收会话通知的函数。");
    const id = ++this.#nextId;
    this.#listeners.set(id, listener);
    return Object.freeze(Object.assign(() => { this.#listeners.delete(id); }, { id }));
  }

  close() {
    this.#listeners.clear();
    this.#progress = [];
  }

  snapshot() {
    return {
      sequence: this.#sequence, progress: Object.freeze([...this.#progress]),
      queue: Object.freeze(this.#pending !== undefined && this.#origin ? [this.#origin.messageId] : []),
      pendingApprovalId: this.#request, retrying: !!this.#retry, compressing: this.#compressing,
      subagentRunning: this.#child, usage: this.#usage, conclusion: this.#conclusion,
      saveStatus: this.#save, subscriptionError: this.#error,
    };
  }

  private failed(id: number, item: SessionNotification) {
    if (!this.#listeners.delete(id)) return;
    const { turnId, sequence, kind } = item;
    this.#error = Object.freeze({ subscriptionId: id, turnId, sequence, kind });
  }

  queue(phase: Extract<Change, { kind: "queue" }>["phase"], messageId: string) {
    this.publish({ kind: "queue", phase }, messageId);
  }

  private publish(change: Change, messageId = this.#origin?.messageId) {
    if (!this.#origin) return;
    const item: SessionNotification = Object.freeze({
      ...this.#origin, messageId: messageId ?? this.#origin.messageId, sequence: ++this.#sequence, step: this.#step,
      ...(this.#tool && { toolCallId: this.#tool }), ...change,
    });
    this.#progress.push(item);
    // 观察者可同步停止、关闭或退订。先完成当前通知，再发送重入期间产生的项。
    this.#outbox.push({ item, listeners: [...this.#listeners.keys()] });
    if (this.#outbox.length > 1) return;
    while (this.#outbox.length) {
      const next = this.#outbox[0]!;
      for (const id of next.listeners) {
        const listener = this.#listeners.get(id);
        if (!listener) continue;
        try {
          const result: unknown = listener(next.item);
          if (result !== undefined) void Promise.resolve(result).catch(() => this.failed(id, next.item));
        } catch {
          this.failed(id, next.item);
        }
      }
      this.#outbox.shift();
    }
  }

  begin(origin: Origin, text?: string) {
    this.#origin = origin;
    this.#progress = [];
    this.#conclusion = this.#save = undefined;
    this.#step = 0;
    this.#pending = text;
    if (text !== undefined) this.publish({ kind: "queue", phase: "pending" });
  }

  dequeue(phase: "started" | "discarded") {
    const text = this.#pending;
    if (text === undefined) return;
    this.#pending = undefined;
    this.publish({ kind: "queue", phase });
    return text;
  }

  step = (step: number) => { this.#step = step; };

  event(event: AgentEvent) {
    if (event.type === "tool_start") this.#tool = event.call.id;
    this.publish({ kind: "loop", event: readOnlyEvent(event) });
    if (event.type === "tool_end") this.#tool = undefined;
  }

  approval = (request: BoundApprovalRequest, decision?: Decision) => {
    if (request.turnId !== this.#origin?.turnId) return;
    const { requestId } = request;
    if (!decision) {
      this.#request = requestId;
      this.publish({ kind: "approval", phase: "requested", requestId });
    } else if (this.#request === requestId) {
      this.resolve(requestId, decision);
    }
  };

  private resolve(requestId: string, decision: Decision) {
    this.#request = undefined;
    this.publish({ kind: "approval", phase: "resolved", requestId, decision });
  }

  retry = (phase: "start" | "end", info: RetryAttemptInfo) => {
    // 等待被取消后旧计时器的 finally 可能晚到，不能清除新请求的状态。
    if (this.#child || (phase === "end" && this.#retry !== info)) return;
    this.#retry = phase === "start" ? info : undefined;
    const { attempt, maxAttempts, delayMs, status } = info;
    this.publish({ kind: "retry", phase, attempt, maxAttempts, delayMs, status });
  };

  compression = (phase: "start" | "end", result?: CompressResult) => {
    this.#compressing = phase === "start";
    this.publish(phase === "start" ? { kind: "compression", phase } : {
      kind: "compression", phase, strategy: result?.strategy,
      keptTurns: result?.keptTurns, truncated: result?.truncated,
    });
  };

  hook = (level: "info" | "warning" | "blocked", text: string) => {
    this.publish({ kind: "hook", level, text });
  };

  child = (phase: "start" | "end") => {
    this.#child = phase === "start";
    this.publish({ kind: "subagent", phase });
  };

  get total() { return this.#usage; }

  usage(source: Extract<Change, { kind: "usage" }>["source"], usage: UsageSummary) {
    // 每次成功请求生成独立增量。重复交还同一增量时，不按数值去重其他请求。
    if (this.#counted.has(usage)) return;
    this.#counted.add(usage);
    const { promptTokens, completionTokens, totalTokens, estimatedTurns } = usage;
    const delta = Object.freeze({ promptTokens, completionTokens, totalTokens, estimatedTurns });
    let subagent = this.#usage.subagent;
    if (source === "subagent") subagent = subagent ? Object.freeze(addUsage(subagent, delta)) : delta;
    this.#usage = Object.freeze({ ...addUsage(this.#usage, delta), ...(subagent && { subagent }) });
    this.publish({ kind: "usage", source, delta });
  }

  expireApproval() {
    if (this.#request) this.resolve(this.#request, "expired");
  }

  stopping() {
    if (this.#request) this.resolve(this.#request, "expired");
    if (this.#retry) this.retry("end", this.#retry);
    this.publish({ kind: "stopping" });
  }

  conclude(status: NonNullable<SessionSnapshot["conclusion"]>) {
    if (this.#conclusion) return;
    this.dequeue("discarded");
    if (this.#request) this.resolve(this.#request, "expired");
    if (this.#retry) this.retry("end", this.#retry);
    if (this.#compressing) this.compression("end");
    this.#tool = undefined;
    this.#conclusion = status;
    this.publish({ kind: "conclusion", status });
  }

  save(status: NonNullable<SessionSnapshot["saveStatus"]>, reason?: string) {
    this.#save = status;
    this.publish({ kind: "save", status, ...(reason && { reason }) });
  }

  finish(aborted: boolean) {
    if (!this.#origin) return;
    if (!this.#conclusion) this.conclude(aborted ? "cancelled" : "failed");
    if (!this.#save) this.save("not_attempted");
  }

  idle() {
    this.publish({ kind: "idle" });
  }
}
