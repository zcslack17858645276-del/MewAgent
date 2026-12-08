// 计划模式（V4-5-1）：只读调查 + 先给计划、等用户确认后再动手。
//
// 这里只放纯状态与订阅，不 import Ink / 不碰 IO：
// - index.ts 创建控制器、把它接到 prompt、权限闸与 `/plan` 命令；
// - App.tsx 订阅后在状态行显示后缀，订阅失败不影响主流程。
// 计划模式按"本次运行"生效，不写入会话文件（重启即关闭），避免跨会话的意外只读。
import type { ToolRegistry } from "../tools/registry.js";
import type { Gate } from "../types.js";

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

/** 计划模式拒绝写操作时的"下一步"提示，必须可操作（V4-5-2 验收）。 */
export const PLAN_MODE_DENY_SUFFIX =
  "下一步：先输出分步计划；确认后输入 /plan off 退出计划模式，再执行写操作。";

/**
 * 权限闸包装（V4-5-2）：计划模式下拦截写类工具，只读工具继续走原闸门。
 *
 * 为什么不让计划模式自己判断参数：路径越界、危险命令、未知工具这些判定已经在
 * `permissionGate` 里；包装层只回答"计划模式允不允许这个工具"，其余原样透传，
 * 避免两套规则漂移。只读工具也必须过原闸门（例如 read_file 的路径边界）。
 *
 * 被拦截时**不调用** `ask`，所以计划模式下不会弹任何审批。
 */
export function createPlanModeGate(
  base: Gate,
  tools: ToolRegistry,
  isPlanMode: () => boolean,
): Gate {
  return async (call) => {
    if (!isPlanMode()) {
      return base(call);
    }
    const tool = tools.get(call.name);
    // 未知工具交给原闸门，保留"未知工具 + 可用工具列表"的提示。
    if (tool === undefined) {
      return base(call);
    }
    if (tool.readOnly) {
      return base(call);
    }
    return {
      allow: false,
      reason: `计划模式：${call.name} 会修改文件或执行命令，已拒绝。${PLAN_MODE_DENY_SUFFIX}`,
    };
  };
}
