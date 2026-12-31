import { randomUUID } from "node:crypto";
import type { CancelResult, SendResult, Submission, Session, SessionNotification, WorkspaceOptions } from "../types.js";
import type { Conversation } from "./conversation.js";
import { Scope } from "./scope.js";

interface Pending {
  readonly material?: {file: string; report(label: string): void};
  readonly exclusive: boolean;
  readonly text: string;
  readonly messageId: string;
  readonly resolve: (value: SendResult) => void;
  readonly reject: (reason: unknown) => void;
}

export interface Turn {
  readonly messageId: string;
  readonly id: string;
  readonly workspace: WorkspaceOptions;
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly signal: AbortSignal;
  readonly takeSupplements: () => { texts: string[]; signal: AbortSignal };
  readonly conclude: () => void;
  readonly currentTurn: () => { turnId: string; instructionVersion: number } | undefined;
}

/** 轮次只能由运行时发起，调用方拿到的句柄不暴露执行回调或取消控制器。 */
export class SessionRuntime {
  readonly handle: Session;
  readonly #scope: Scope;
  #active?: { id: string; controller: AbortController; done: Promise<void>; concluded: boolean };
  #lastTurnId?: string;
  readonly #waiting: Pending[] = [];
  #paused = false;
  #closed = false;
  #exiting = false;
  #retry?: Promise<void>;
  #version = 0;
  #instruction = new AbortController();
  readonly #steering: Pending[] = [];

  constructor(
    private readonly workspace: Scope,
    private readonly selection: WorkspaceOptions,
    private readonly conversation: Conversation,
    reopen?: () => Promise<Session>,
  ) {
    this.#scope = new Scope("session", workspace, async () => {
      this.#closed = true;
      for (const item of this.#waiting.splice(0)) item.reject(new Error("会话关闭，待发消息未发送。"));
      const turn = this.#active;
      if (turn) {
        this.stop(turn.id);
        await turn.done;
      }
      if (this.#retry) await this.#retry;
      try {
        await conversation.release();
      } finally {
        conversation.notifications.close();
      }
    }, () => conversation.id, () => {
      if (!conversation.unsaved) return;
      return Object.freeze({ ...conversation.unsaved, workspaceId: workspace.id, sessionId: conversation.id! });
    });
    this.handle = Object.freeze({
      snapshot: () => {
        this.#scope.assertOpen();
        const view = conversation.notifications.snapshot();
        return Object.freeze({
          workspaceId: workspace.id,
          sessionId: conversation.id ?? this.#scope.id,
          currentModel: conversation.currentModel,
          storedModel: conversation.storedModel,
          indexWarning: conversation.indexWarning,
          activeTurnId: this.#active?.id,
          stopping: this.#active?.controller.signal.aborted ?? false,
          planMode: conversation.plan.current(),
          ...view,
          ...conversation.history(),
          queue: Object.freeze([...view.queue, ...this.#waiting.map(item => item.messageId)]),
          pending: Object.freeze(this.#waiting.map(({ messageId, text }) => Object.freeze({ messageId, text }))),
          queuePaused: this.#paused,
        });
      },
      subscribe: (listener: (notification: SessionNotification) => void) => {
        this.#scope.assertOpen();
        return conversation.notifications.subscribe(listener);
      },
      attach: async (absolutePath: string) => {
        this.assertIdle();
        return conversation.attach(absolutePath);
      },
      setPlanMode: async (enabled: boolean) => {
        this.assertIdle();
        if (typeof enabled !== "boolean") throw new TypeError("请使用布尔值开关计划模式。");
        conversation.plan.set(enabled);
      },
      setModel: async (model: string) => {
        this.assertIdle();
        conversation.setModel(model);
      },
      compact: async () => {
        this.assertIdle();
        if (conversation.unsaved) throw new Error("正文未保存，请先重试保存。");
        if (conversation.storedModel === undefined && !conversation.history().messages.length) return;
        return this.runTurn(turn => conversation.compact(turn));
      },
      submit: (text: string) => this.submit(text),
      send: async (text: string) => {
        this.assertIdle();
        if (conversation.unsaved) throw new Error("正文未保存，请先重试保存。");
        if (this.#waiting.length) throw new Error("已有待发消息。请查看队列后恢复或撤回。");
        return this.submit(text, true).done;
      },
      steer: (messageId: string, turnId: string) => this.steer(messageId, turnId),
      withdraw: (messageId: string) => {
        this.#scope.assertOpen();
        const index = this.#waiting.findIndex(item => item.messageId === messageId);
        if (index < 0 || this.#steering.includes(this.#waiting[index]!)) return false;
        const item = this.#waiting.splice(index, 1)[0]!;
        item.reject(new Error("消息已撤回，未发送。"));
        if (!this.#waiting.length) this.#paused = false;
        conversation.notifications.queue("withdrawn", messageId);
        return true;
      },
      resumeQueue: () => {
        this.assertIdle();
        if (conversation.unsaved) throw new Error("正文未保存，请先重试保存。");
        const first = this.#waiting[0];
        if (!first || !this.#paused) return;
        this.#paused = false;
        conversation.notifications.queue("resumed", first.messageId);
        this.dispatch();
      },
      cancel: (turnId: string) => {
        this.#scope.assertOpen();
        return this.stop(turnId);
      },
      clear: async () => {
        this.assertIdle();
        if (conversation.unsaved) throw new Error("正文未保存，请先重试保存。");
        if (!reopen) throw new Error("请由工作区另开会话。");
        const plan = conversation.plan.current();
        const result = await this.#scope.close();
        if (result.failures.length) throw new Error("关闭旧会话失败，请检查未释放的资源。");
        const next = await reopen();
        await next.setPlanMode(plan);
        return next;
      },
      unsaved: () => {
        this.#scope.assertOpen();
        return conversation.unsaved;
      },
      retrySave: async () => {
        this.assertIdle();
        let finish!: () => void;
        this.#retry = new Promise<void>(resolve => { finish = resolve; });
        try {
          return await conversation.retrySave();
        } finally {
          this.#retry = undefined;
          finish();
          this.dispatch();
        }
      },
      repairIndex: async () => {
        this.assertIdle();
        return conversation.repairIndex();
      },
      close: () => this.#scope.close(),
    });
  }

  // 仅供内部输入适配层。展开结果作为一次普通发送进入同一轮次入口。
  async sendCommand(name: string, args: readonly string[]) {
    this.assertIdle();
    return this.handle.send(this.conversation.expandCommand(name, args));
  }

  setSkill(name: string | null): void {
    this.assertIdle();
    this.conversation.setSkill(name);
  }

  submitFile(text: string, file: string, report: (label: string) => void) {
    return this.submit(text, false, { file, report });
  }

  private submit(text: string, exclusive = false, material?: Pending["material"]): Submission {
    this.#scope.assertOpen();
    if (this.#exiting) throw new Error("正在退出，已停止接收新消息。");
    const input = this.conversation.validateInput(text);
    const messageId = randomUUID();
    const queued = !!this.#active || !!this.#retry || this.#waiting.length > 0;
    const done = new Promise<SendResult>((resolve, reject) => {
      this.#waiting.push({ text: input, messageId, resolve, reject, exclusive, material });
    });
    // 订阅者允许只接收通知，撤回或关闭时仍可从原 Promise 读取具体错误。
    void done.catch(() => undefined);
    if (queued) this.conversation.notifications.queue("queued", messageId);
    else this.dispatch();
    return Object.freeze({ messageId, state: queued ? "queued" : "started", done });
  }

  // 官方交互退出的第一步只阻止派发并等待结算，不关闭作用域或释放写入权。
  async prepareExit() {
    this.#scope.assertOpen();
    this.#exiting = true;
    const active = this.#active;
    if (active) {
      this.stop(active.id);
      await active.done;
    }
    if (this.#retry) await this.#retry;
    const pending = this.conversation.unsaved;
    if (pending) this.#exiting = false;
    return pending;
  }

  private dispatch() {
    if (this.#exiting || this.#closed || this.#active || this.#retry || this.#paused) return;
    const item = this.#waiting.shift();
    if (!item) return;
    const accepted: Pending[] = [];
    void this.runTurn(async turn => {
      const answer = await this.conversation.send(item.text, turn, item.exclusive, item.material);
      return Object.freeze({ workspaceId: turn.workspaceId, turnId: turn.id, ...answer });
    }, item.messageId, accepted).then(
      result => { for (const entry of [item, ...accepted]) entry.resolve(result); },
      error => { for (const entry of [item, ...accepted]) entry.reject(error); },
    );
  }

  private steer(messageId: string, turnId: string): ReturnType<Session["steer"]> {
    this.#scope.assertOpen();
    const active = this.#active;
    const item = this.#waiting.find(entry => entry.messageId === messageId);
    if (!item || (active?.id ?? this.#lastTurnId) !== turnId) return "expired";
    if (this.#steering.includes(item)) return "registered";
    const { notifications } = this.conversation;
    if (!active || active.concluded || active.controller.signal.aborted) {
      this.#paused = true;
      notifications.queue("missed", messageId);
      return "pending";
    }
    this.#steering.push(item);
    this.#version++;
    this.#instruction.abort();
    notifications.expireApproval();
    notifications.queue("registered", messageId);
    return "registered";
  }

  private stop(id: string): CancelResult {
    const turn = this.#active;
    if (!turn) return id && id === this.#lastTurnId ? "ended" : "expired";
    if (id !== turn.id) return "expired";
    if (turn.concluded) return "ended";
    if (turn.controller.signal.aborted) return "expired";
    // abort 在通知监听器前同步置位。重入的审批、取消与派发立即失效。
    turn.controller.abort();
    this.conversation.notifications.stopping();
    return "accepted";
  }

  private assertIdle(): void {
    this.#scope.assertOpen();
    if (this.#exiting) throw new Error("正在退出，无法开始新操作。");
    if (this.#active || this.#retry) throw new Error("当前会话已有运行中的轮次。请等待本轮结束。");
  }

  async runTurn<T>(run: (turn: Turn) => Promise<T>, messageId: string = randomUUID(), accepted: Pending[] = []): Promise<T> {
    this.assertIdle();
    const controller = new AbortController();
    const id = randomUUID();
    // 关闭只等待收尾，轮次的返回值或异常仍交给发起者。
    let finish!: () => void;
    const done = new Promise<void>((resolve) => { finish = resolve; });
    this.#active = { id, controller, done, concluded: false };
    const active = this.#active;
    this.#version = 0;
    this.#instruction = new AbortController();
    let returned = false;
    try {
      const value = await run({
        id, messageId, workspace: this.selection, workspaceId: this.workspace.id,
        sessionId: this.conversation.id ?? this.#scope.id, signal: controller.signal,
        takeSupplements: () => {
          const items = this.#steering.splice(0).filter(item => {
            if (!item.material) return true;
            try {
              item.material.report(this.conversation.attach(item.material.file, true));
              return true;
            } catch (error) {
              this.#waiting.splice(this.#waiting.indexOf(item), 1);
              item.reject(error);
              this.conversation.notifications.queue("withdrawn", item.messageId);
              return false;
            }
          });
          accepted.push(...items);
          for (const item of items) this.#waiting.splice(this.#waiting.indexOf(item), 1);
          if (this.#instruction.signal.aborted) this.#instruction = new AbortController();
          const signal = this.#instruction.signal;
          for (const item of items) {
            this.conversation.notifications.queue("accepted", item.messageId);
          }
          return { texts: items.map(item => item.text), signal };
        },
        conclude: () => { active.concluded = true; },
        currentTurn: () => {
          const turn = this.#active;
          if (!turn || turn.concluded || turn.controller.signal.aborted) return undefined;
          return { turnId: turn.id, instructionVersion: this.#version };
        },
      });
      returned = true;
      return value;
    } finally {
      active.concluded = true;
      this.conversation.notifications.finish(controller.signal.aborted);
      for (const item of this.#steering.splice(0)) {
        this.#paused = true;
        this.conversation.notifications.queue("missed", item.messageId);
      }
      const view = this.conversation.notifications.snapshot();
      const first = this.#waiting[0];
      if (first && (!returned || view.conclusion !== "completed" ||
          (view.saveStatus !== "saved" && view.saveStatus !== "index_pending"))) {
        this.#paused = true;
        this.conversation.notifications.queue("paused", first.messageId);
      }
      this.#lastTurnId = id;
      this.#active = undefined;
      this.conversation.notifications.idle();
      finish();
      this.dispatch();
    }
  }
}
