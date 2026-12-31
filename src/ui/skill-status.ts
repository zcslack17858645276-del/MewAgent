export interface SkillStatusController {
  /** 激活技能（`null` 表示关闭）；同名重复设置不触发通知。 */
  set(name: string | null): void;
  /** 会话切换（`/clear`）后清空。 */
  clear(): void;
  subscribe(listener: () => void): () => void;
  current(): string | null;
}

export function createSkillStatusController(): SkillStatusController {
  const listeners = new Set<() => void>();
  let current: string | null = null;

  const notify = (): void => {
    for (const listener of listeners) listener();
  };

  return {
    set: (name) => {
      if (current === name) {
        return;
      }
      current = name;
      notify();
    },
    clear: () => {
      if (current === null) {
        return;
      }
      current = null;
      notify();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    current: () => current,
  };
}

/** 状态行后缀，例如「技能: release」；未激活时为空串。 */
export function formatSkillStatus(name: string | null): string {
  return name === null ? "" : `技能: ${name}`;
}
