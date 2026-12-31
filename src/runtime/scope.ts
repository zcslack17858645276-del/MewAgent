import { randomUUID } from "node:crypto";
import { createSessionId } from "../session/store.js";
import type { CloseResult } from "../types.js";

type Failure = CloseResult["failures"][number];

/** 只传入由运行时产生且脱敏的清理提示，不展示底层异常。 */
export class CleanupFailure extends Error {}

/** 仅由运行时持有。父级等待所有子项释放后再清理自己的资源。 */
export class Scope {
  readonly id: string;
  readonly #children = new Map<string, Scope>();
  #closing?: Promise<CloseResult>;

  constructor(
    private readonly kind: Failure["scope"],
    private readonly parent?: Scope,
    private readonly release?: () => void | Promise<void>,
    // 父作用域用本地 ID 跟踪子项，清理失败则报告实际持有的存档 ID。
    private readonly resourceId?: () => string | undefined,
    private readonly recover?: () => NonNullable<CloseResult["unsaved"]>[number] | undefined,
  ) {
    parent?.assertOpen();
    do {
      this.id = kind === "session" ? createSessionId() : randomUUID();
    } while (parent && parent.#children.has(this.id));
    if (parent) parent.#children.set(this.id, this);
  }

  /** 动态导入期间关闭可能完成。按恢复请求到达时实际持有的写权拒绝竞争者。 */
  ownsSession(id: string): boolean {
    return [...this.#children.values()].some(child => child.kind === "session" && child.resourceId?.() === id);
  }

  assertOpen(): void {
    this.parent?.assertOpen();
    if (this.#closing) {
      throw new Error("当前对象正在关闭或已关闭。请从仍可用的上级重新创建。");
    }
  }

  close(): Promise<CloseResult> {
    if (this.#closing) return this.#closing;
    // abort 监听器可能同步重入。先发布同一个 Promise，再立即通知子项。
    let settle!: (result: Promise<CloseResult>) => void;
    this.#closing = new Promise<CloseResult>((resolve) => { settle = resolve; });
    settle(this.dispose());
    return this.#closing;
  }

  private async dispose(): Promise<CloseResult> {
    const children = [...this.#children.values()];
    // 叶子节点不能先 await，否则已经排队的轮次可能在收到取消前继续运行。
    const failures: Failure[] = [];
    const unsaved: NonNullable<CloseResult["unsaved"]>[number][] = [];
    if (children.length) {
      const results = await Promise.all(children.map((child) => child.close()));
      for (const result of results) {
        failures.push(...result.failures);
        if (result.unsaved) unsaved.push(...result.unsaved);
      }
    }
    try {
      await this.release?.();
    } catch (error) {
      failures.push(Object.freeze({
        scope: this.kind,
        id: this.resourceId?.() ?? this.id,
        reason: error instanceof CleanupFailure ? error.message : "未能确认资源已释放。请按标识核对仍在运行的任务和连接。",
      }));
    } finally {
      if (this.parent) this.parent.#children.delete(this.id);
    }
    const item = this.recover?.();
    if (item) unsaved.push(item);
    return Object.freeze({ failures: Object.freeze(failures), ...(unsaved.length && { unsaved: Object.freeze(unsaved) }) });
  }
}
