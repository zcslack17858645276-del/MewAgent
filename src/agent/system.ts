import type { Message } from "../types.js";

export function withSystemPrompt(messages: readonly Message[], prompt: string): Message[] {
  const rest = messages.filter((message) => message.role !== "system");
  return [{ role: "system", content: prompt }, ...rest];
}
