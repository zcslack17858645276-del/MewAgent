import { createPlanModeGate } from "../agent/plan-mode.js";
import type { UsageSummary } from "../agent/loop.js";
import { createPermissionGate } from "../safety/permissions.js";
import { HookedToolRegistry } from "../tools/hooked-registry.js";
import { defaultTools } from "../tools/index.js";
import { ToolRegistry } from "../tools/registry.js";
import { createSubagentTool, SUBAGENT_TOOL_NAME } from "../tools/subagent.js";
import type { ApprovalHandler, LlmClient } from "../types.js";
import type { ProjectExtensions } from "./extensions.js";
import type { Notifications } from "./notifications.js";
import type { Turn } from "./session.js";

/** 一个会话只创建一次。仅保存根身份、会话归属和读取当前状态的函数，不缓存首轮信号。 */
export async function projectTools(
  project: ProjectExtensions, sessionId: string, { workspaceId, currentTurn, signal }: Turn,
  isPlanMode: () => boolean, onRequest: ApprovalHandler | undefined,
  notifications: Notifications,
  child: { llm: LlmClient; systemPrompt: () => string; onUsage: (usage: UsageSummary) => void },
) {
  const { workspace, material, env, credentials } = project;
  const { hooks, external } = await project.tools(signal);
  const base = new ToolRegistry(defaultTools.map(tool => ({
    ...tool,
    run: (args, ctx) => tool.run(args, { ...ctx, material, env }),
  })));
  for (const tool of external) {
    // 服务也可能把认证信息回显在声明中。名称和 schema 不能改写后继续调用。
    const schema = JSON.stringify(tool.parameters);
    if (credentials.redact(tool.name) !== tool.name || credentials.containsSensitiveJson(schema)) {
      project.notice("MCP 工具声明含敏感配置，已跳过。请检查服务返回的名称和参数。");
      continue;
    }
    base.register({ ...tool, description: credentials.redact(tool.description) });
  }
  const permission = createPermissionGate({
    tools: base, workspace, mode: "interactive", projectBoundary: material,
    approval: { workspaceId, sessionId, currentTurn, onRequest, observe: notifications.approval },
  });
  const gate = createPlanModeGate(permission.gate, base, isPlanMode, "请先给出分步计划，等用户关闭计划模式后再申请执行。");
  // 工厂先复制不含自身的工具表。嵌套请求复用父闸门，伪造派发也不能进入注册表。
  base.register(createSubagentTool({
    ...child, onProgress: notifications.child, baseTools: base, redactToolOutput: credentials.redact, finalAnswerOnly: true,
    gate: async (call, control) => call.name === SUBAGENT_TOOL_NAME
      ? { allow: false, reason: "子代理不能再次派发子代理。" }
      : gate(call, control),
  }));
  const tools = hooks.length ? new HookedToolRegistry(base, hooks, {
    cwd: workspace, env, redact: credentials.redact, onNotice(notice) {
      notifications.hook(notice.kind, credentials.redact(notice.text));
      project.notice(notice.text);
    },
  }) : base;
  return { tools, gate, reset: permission.resetSession };
}
