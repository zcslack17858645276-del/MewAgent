// 计划模式（V4-5-1）：只读调查 + 先给计划、等用户确认后再动手。
//
// 这里只放纯状态与订阅，不 import Ink / 不碰 IO：
// - index.ts 创建控制器、把它接到 prompt、权限闸与 `/plan` 命令；
// - App.tsx 订阅后在状态行显示后缀，订阅失败不影响主流程。
// 计划模式按"本次运行"生效，不写入会话文件（重启即关闭），避免跨会话的意外只读。

/** 状态行后缀；窄终端下也够短，不会把状态行顶换行。 */
export const PLAN_MODE_STATUS_SUFFIX = "[计划模式]";

/** system prompt 里的段标题（测试与文档引用同一常量）。 */
export const PLAN_MODE_SECTION_TITLE = "## 计划模式";

/** 计划模式控制器：纯同步状态，多次订阅/退订安全。 */
export interface PlanModeController {
  /** 当前是否处于计划模式。 */
  current(): boolean;
  /** 设为指定状态；值未变化时不通知订阅者。 */
  set(enabled: boolean): void;
  /** 切换并返回新状态（`/plan` 不带参数时用）。 */
  toggle(): boolean;
  /** 订阅状态变化，返回退订函数（可重复调用）。 */
  subscribe(listener: (enabled: boolean) => void): () => void;
}

export function createPlanModeController(initial = false): PlanModeController {
  let enabled = initial;
  const listeners = new Set<(enabled: boolean) => void>();

  const notify = (): void => {
    for (const listener of listeners) {
      listener(enabled);
    }
  };

  return {
    current: () => enabled,
    set: (next) => {
      if (enabled === next) {
        return;
      }
      enabled = next;
      notify();
    },
    toggle: () => {
      enabled = !enabled;
      notify();
      return enabled;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
