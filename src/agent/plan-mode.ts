import type { ToolRegistry } from "../tools/registry.js";
import type { Gate } from "../types.js";
import { isToolCurrent } from "../safety/execution.js";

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

export const PLAN_MODE_DENY_SUFFIX =
  "下一步：先输出分步计划；确认后输入 /plan off 退出计划模式，再执行写操作。";

export function createPlanModeGate(
  base: Gate,
  tools: ToolRegistry,
  isPlanMode: () => boolean,
  denySuffix = PLAN_MODE_DENY_SUFFIX,
): Gate {
  return async (call, control) => {
    const tool = tools.get(call.name);
    // 未知工具交给原闸门，保留"未知工具 + 可用工具列表"的提示。
    if (tool === undefined || tool.readOnly) return base(call, control);
    if (!isPlanMode()) {
      // 进入审批后或执行前 Hook 返回时，当前指令可能已经限制为只读。
      return base(call, control && {
        signal: control.signal,
        isCurrent: () => !isPlanMode() && isToolCurrent(control),
      });
    }
    return {
      allow: false,
      reason: `计划模式：${call.name} 会修改文件或执行命令，已拒绝。${denySuffix}`,
    };
  };
}
