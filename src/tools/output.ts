import type { ToolResult } from "../types.js";

export const MAX_TOOL_OUTPUT_BYTES = 30 * 1024;
const cut = "\n…（输出已截断：单次最多 30720 字节）";

// 裁剪和进程核验是执行事实。按返回对象标记，避免从工具正文或错误文案推断。
const truncatedResults = new WeakSet<ToolResult>();
const uncertainResults = new WeakSet<ToolResult>();

export function markOutput(result: ToolResult, flags: { truncated?: boolean; unknown?: boolean }): ToolResult {
  if (flags.truncated) truncatedResults.add(result);
  if (flags.unknown) uncertainResults.add(result);
  return result;
}

export function wasTruncated(result: ToolResult): boolean {
  return truncatedResults.has(result);
}

export function unknownExecution(result: ToolResult): boolean {
  return uncertainResults.has(result);
}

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
export function boundedResult(result: ToolResult): ToolResult {
  let { ok, output } = result;
  if (!ok && !output.startsWith("Error:")) output = "Error: " + output.replace(/^\s*error:\s*/i, "");
  const bounded = boundedOutput(output);
  return markOutput({ ok, output: bounded }, {
    truncated: bounded !== output || wasTruncated(result),
    unknown: unknownExecution(result),
  });
}
