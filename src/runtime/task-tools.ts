import { randomUUID } from "node:crypto";
import { taskPermission } from "../safety/permissions.js";
import { isToolCurrent, waitForHostTool } from "../safety/execution.js";
import { materialRoot } from "../tools/paths.js";
import { parseArguments, ToolRegistry } from "../tools/registry.js";
import { Credentials } from "./credentials.js";
import { executionResult, taskResults } from "./task-results.js";
import type { Execution } from "./task-results.js";
import type { Gate, TaskArgs, TaskCallOutcome, TaskContext, TaskTool, ToolCall, ToolDefinition, ToolRunContext } from "../types.js";
import { commandEnvironment } from "./command-environment.js";
import { isPrivateMaterial } from "./storage.js";
import { freezeJson } from "./task-options.js";
import type { TaskEmit } from "./task.js";
import type { TaskSelection } from "./task-options.js";

interface TaskScope {
  taskId: string;
  signal: AbortSignal;
  input: string;
  modelName: string;
  emit?: TaskEmit;
  calls?: TaskCallOutcome[];
  credentials?: Credentials;
  step(): number;
}

interface Entry {
  validate: TaskTool["validate"];
  boundary?: ToolRunContext;
}

export async function taskTools(selection: TaskSelection, scope: TaskScope) {
  const tools = new ToolRegistry();
  const entries = new Map<string, Entry>();
  const { authorize, resultPolicy } = selection;
  const results = taskResults(resultPolicy, scope.credentials ?? new Credentials(), scope.calls ?? []);
  const context = (call: ToolCall) => Object.freeze({ taskId: scope.taskId, step: scope.step(),
    signal: scope.signal, callId: call.id, toolName: call.name });
  let executed: Execution | undefined;
  let refusal: string | undefined;
  // 注册表仅消费当前调用的一张凭证。grant 和 run 在同一同步调用栈内相邻。
  let ready: { ctx: TaskContext; args: TaskArgs } | undefined;
  for (const item of selection.tools) {
    const builtin = "builtin" in item;
    let definition: TaskTool | ToolDefinition;
    let execute: TaskTool["execute"];
    if (builtin) {
      const { taskBuiltin, validBuiltinArgs } = await import("./task-builtins.js");
      const tool = taskBuiltin(item.builtin);
      definition = tool;
      const { workspace, material } = materialRoot(item.builtin === "bash" ? item.cwd : item.root, isPrivateMaterial);
      const root = selection.roots.get(tool.name);
      if (!root || !material.directory || material.dev !== root.dev || material.ino !== root.ino
          || material.birthtimeNs !== root.birthtimeNs) throw new TypeError("工具根已改变。");
      const boundary = { workspace, material: { ...material, label: "" },
        env: item.builtin === "bash" ? commandEnvironment() : undefined };
      entries.set(tool.name, { boundary, validate: args => validBuiltinArgs(item.builtin, args) });
      execute = (args, { signal }) => tool.run(args, { ...boundary, signal });
    } else {
      definition = item;
      entries.set(item.name, { validate: item.validate });
      execute = item.execute;
    }
    const { name, description, parameters } = definition;
    tools.register({ name, description, parameters, readOnly: false, async run() {
      const current = ready;
      ready = undefined;
      if (!current || current.ctx.toolName !== name) throw new Error("本次调用未授权。");
      // 原文仅在本次执行与过滤之间短暂持有，注册表与旧事件不经手未放行的正文。
      const enter = () => {
        try {
          return execute(current.args, current.ctx);
        } finally {
          // 已进入执行器，同步抛错也有一次实际开始。最后的权限检查与调用之间没有观察者。
          scope.emit?.({ type: "tool.started", callId: current.ctx.callId, toolName: name });
        }
      };
      try {
        const pending = Promise.resolve(enter());
        const returned = builtin ? await pending : await waitForHostTool(pending, scope.signal);
        if (returned === undefined && !scope.signal.aborted) throw new TypeError("工具未返回结果。");
        executed = returned === undefined
          ? { ok: false, execution: "unknown", output: "Error: 结果未知，请先核实操作状态。", truncated: false }
          : executionResult(returned, builtin);
      } catch {
        executed = { ok: false, output: "Error: 工具执行异常，请核实实际状态。", truncated: false,
          execution: scope.signal.aborted ? "unknown" : "failed" };
      }
      return { ok: executed.ok, output: "" };
    } });
  }

  const gate: Gate = async (call, control) => {
    const entry = entries.get(call.name);
    const parsed = parseArguments(call.arguments);
    const deny = (reason: string) => {
      refusal = reason;
      return { allow: false, reason } as const;
    };
    if (!entry) return deny("工具未启用，请改用已声明的工具。");
    if (!call.arguments.trim() || !parsed.ok) return deny("参数无效，请提供合法的 JSON 对象。");
    if (!authorize || !isToolCurrent(control)) return deny("请求已失效。");
    const { validate } = entry;
    try {
      const args = freezeJson(parsed.args);
      const valid: unknown = validate(args);
      if (valid !== true) {
        if (valid instanceof Promise) void valid.catch(() => undefined);
        return deny("参数未通过校验，请按声明修正。");
      }
      const ctx = context(call);
      const request = Object.freeze({ ...ctx, args, requestId: randomUUID(), input: scope.input,
        modelName: scope.modelName, phase: "check" as const, approved: false, rawArguments: call.arguments });
      const decision = await taskPermission(request, selection, entry.boundary, () => isToolCurrent(control),
        () => { ready = { args, ctx }; }, decision => {
          const ref = { callId: ctx.callId, toolName: ctx.toolName, requestId: request.requestId };
          scope.emit?.(decision ? { type: "approval.resolved", ...ref, decision } : { type: "approval.pending", ...ref });
        });
      return decision.allow ? decision : deny(decision.reason);
    } catch {
      return deny("参数或授权校验失败，请核实后再试。");
    }
  };
  const filterToolResult = async (call: ToolCall) => {
    const value = executed ?? { ok: false, output: "Error: " + (refusal ?? "本次请求已失效，未执行。"),
      truncated: false, execution: "not_started" };
    executed = undefined;
    refusal = undefined;
    const filtered = await results.filter(context(call), value);
    const { outcome } = filtered;
    const type = { succeeded: "tool.completed", failed: "tool.failed",
      not_started: "tool.skipped", unknown: "tool.unknown" } as const;
    scope.emit?.({ type: type[outcome.execution], callId: call.id, toolName: call.name, outcome });
    return filtered;
  };
  return { tools, gate, filterToolResult, filterFailed: results.filterFailed };
}
