import type { ToolResult } from "../types.js";

export const MAX_TOOL_OUTPUT_BYTES = 30 * 1024;
const cut = "\n…（输出已截断：单次最多 30720 字节）";

/** 保留原 bash 工具的调用约定。Buffer.write 不会写入半个 UTF-8 字符。 */
export function truncateUtf8(text: string, maxBytes: number): { readonly text: string; readonly truncated: boolean } {
  if (Buffer.byteLength(text) <= maxBytes) return { text, truncated: false };
  const bytes = Buffer.alloc(Math.max(0, maxBytes));
  const length = bytes.write(text);
  return { text: bytes.toString("utf8", 0, length), truncated: true };
}

/** 提示也是最终输出的一部分。命令等工具可为错误后的下一步单独留位。 */
export function boundedOutput(body: string, suffix = "", marker = cut): string {
  const room = MAX_TOOL_OUTPUT_BYTES - Buffer.byteLength(suffix);
  if (Buffer.byteLength(body) <= room) return body + suffix;
  return truncateUtf8(body, room - Buffer.byteLength(marker)).text + marker + suffix;
}

/** 统一处理执行异常、权限拒绝和不规范的工具返回，事件和历史使用同一结果。 */
export function boundedResult({ ok, output }: ToolResult): ToolResult {
  if (!ok && !output.startsWith("Error:")) output = "Error: " + output.replace(/^\s*error:\s*/i, "");
  return { ok, output: boundedOutput(output) };
}
