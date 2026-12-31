import type { DisplayTurn, LlmChatResult, Message } from "../types.js";

/** 线上协议里的 message 形状（只覆盖本项目会发的字段）。 */
export type ApiMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; tool_calls?: ApiToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

/** 线上协议里的 tool_calls 元素；注意 `arguments` 是 JSON 字符串而不是对象。 */
export interface ApiToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

/**
 * 把内部 `Message[]` 转成 OpenAI chat/completions 的线上格式。
 *
 * assistant 的 `toolCalls` 要转成 `tool_calls[{id,type:"function",function:{...}}]`，
 * tool 消息要带 `tool_call_id`；否则供应商会拒绝整个历史（消息配对错误）。
 */
export function toApiMessages(messages: readonly Message[]): ApiMessage[] {
  return messages.map((message) => {
    if (message.role === "assistant") {
      if (message.toolCalls.length === 0) {
        return { role: "assistant", content: message.content };
      }
      return {
        role: "assistant",
        content: message.content,
        tool_calls: message.toolCalls.map((call) => ({
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: call.arguments },
        })),
      };
    }
    if (message.role === "tool") {
      return { role: "tool", tool_call_id: message.toolCallId, content: message.content };
    }
    return { role: message.role, content: message.content };
  });
}

export function toAssistantMessage(result: LlmChatResult): Message {
  return { role: "assistant", content: result.content, toolCalls: result.toolCalls };
}

/** 以完整的工具批次定位展示区间，不复制回答或将界面状态发送给模型。 */
export function displayTurn(
  messages: readonly Message[], start: number, turnId: string, status: DisplayTurn["status"], fragment: string,
): DisplayTurn {
  const supplements: number[] = [];
  const steps: DisplayTurn["steps"][number][] = [];
  let call = -1;
  for (let i = start + 1; i < messages.length; i++) {
    const message = messages[i]!;
    if (message.role === "user") supplements.push(i);
    if (message.role === "assistant") call = i;
    if (message.role === "tool") steps.push({ call, result: i, toolCallId: message.toolCallId });
  }
  return { turnId, start, end: messages.length, supplements, steps, status,
    ...(status !== "completed" && fragment ? { fragment } : {}) };
}
