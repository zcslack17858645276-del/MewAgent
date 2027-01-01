import { addUsage, runAgent } from "../agent/loop.js";
import { createCompressor } from "../context/compress.js";
import { DEFAULT_CONTEXT_TOKENS } from "../context/tokens.js";
import { ToolRegistry } from "../tools/registry.js";
import { taskTools } from "./task-tools.js";
import type { TaskCallOutcome, TaskResult, TaskUsage } from "../types.js";
import { Credentials } from "./credentials.js";
import { InvalidResponse } from "./client.js";
import { taskModel } from "./task-model.js";
import type { TaskSnapshot, TaskEmit } from "./task.js";

// 只在任务实际启动时加载循环和协议层，不经过项目或会话初始化。
export async function runTaskLoop(task: TaskSnapshot, signal: AbortSignal, progress: {
  isOwned?: () => boolean;
  taskId: string;
  calls: TaskCallOutcome[];
  emit: TaskEmit;
  limit: () => void;
  step: (n: number) => void;
  usage: (total: TaskUsage) => void;
  warn: (message: string) => void;
}): Promise<Pick<TaskResult, "messages" | "content" | "finishReason" | "error">> {
  const { messages, model, stream, compression, contextTokens, systemPrompt, maxSteps } = task;
  const { emit, isOwned } = progress;
  let history: TaskResult["messages"] = messages;
  const conflict = () => ({ messages: history, content: "", error: {
    code: "storage_conflict", message: "任务档写入权已失效。请核实持有者并保留安全历史。"
  } });
  signal.throwIfAborted();
  let total: TaskUsage | undefined;
  let step = 0;
  const credentials = new Credentials(model.kind === "openai" ? model.apiKey : undefined);
  let suite;
  try {
    if (task.selection.tools.length) suite = await taskTools(task.selection, {
      taskId: progress.taskId, step: () => step, modelName: model.name, signal, input: task.input,
      calls: progress.calls, credentials, emit,
    });
  } catch {
    return { messages, content: "", error: {
      code: "tool_setup_failed", message: "工具初始化失败。请重新核对显式目录和工具配置。"
    } };
  }
  signal.throwIfAborted();
  if (isOwned && !isOwned()) return conflict();
  const client = taskModel(model, credentials, stream, emit, signal, delta => {
    total = total ? addUsage(total, delta) : delta;
    progress.usage(total);
  }, isOwned);
  const compress = compression === "summary" ? createCompressor(client.summary, {
    generalSummary: true,
    debug: () => progress.warn("摘要未完成，已按规则压缩。请检查服务状态和上下文预算。"),
  }) : undefined;
  try {
    const result = await runAgent({
      llm: client.main, signal, messages, systemPrompt, maxSteps,
      isCurrent: isOwned,
      contextTokens: compression === "off" ? undefined : contextTokens ?? DEFAULT_CONTEXT_TOKENS,
      compress,
      onCompressPhase(phase, info) {
        if (phase === "start") return emit({ type: "compression.started" });
        const strategy = !info ? "cancelled" : info.strategy === "summary" ? "summary"
          : info.droppedTurns || info.truncated ? "rules" : "none";
        emit({ type: "compression.ended", strategy, truncated: info?.truncated ?? false });
      },
      workspace: "", tools: suite?.tools ?? new ToolRegistry(),
      gate: suite?.gate ?? (async () => ({ allow: false, reason: "未启用工具。" })),
      filterToolResult: suite?.filterToolResult,
      emit(event) {
        if (event.type === "tool_start") {
          emit({ type: "tool.requested", callId: event.call.id, toolName: event.call.name });
        }
      },
      onFailure: completed => { history = completed.filter(m => m.role !== "system"); },
      onStep(n) { step = n; progress.step(n); }, onUsage: client.reportUsage,
    });
    history = result.messages.filter(m => m.role !== "system");
    if (signal.aborted) return { messages: history, content: "" };
    if (suite?.filterFailed()) return { messages: history, content: "", error: {
      code: "result_filter_failed", message: "工具结果过滤失败。请核对已执行的操作和过滤策略。"
    } };
    if (result.stopReason === "max_steps") {
      progress.limit();
      return { messages: history, content: "", finishReason: result.finishReason };
    }
    const last = result.messages.at(-1);
    if (result.stopReason !== "stop" || last?.role !== "assistant") throw new InvalidResponse();
    return {
      content: last.content, finishReason: result.finishReason,
      messages: history,
    };
  } catch (cause) {
    if (isOwned && !isOwned()) return conflict();
    if (!(cause instanceof InvalidResponse)) return { messages: history, content: "", error: {
      code: "model_error", message: "模型请求失败。请检查客户端、服务配置和网络连接。"
    } };
    return { messages: history, content: "", error: {
      code: "invalid_response", message: "模型响应不符合任务约定。请检查客户端或工具配置。",
    } };
  }
}
