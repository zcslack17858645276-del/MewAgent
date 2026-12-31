import { bashTools } from "./bash.js";
import { fsTools } from "./fs.js";
import { ToolRegistry } from "./registry.js";
import { searchTools } from "./search.js";
import type { ToolDefinition } from "../types.js";

/** v0.1 全部 6 个工具（read/write/edit/glob/grep/bash），顺序即注册顺序。 */
export const defaultTools: readonly ToolDefinition[] = [
  ...fsTools,
  ...searchTools,
  ...bashTools,
];

export function createDefaultRegistry(
  extraTools: readonly ToolDefinition[] = [],
): ToolRegistry {
  return new ToolRegistry([...defaultTools, ...extraTools]);
}
