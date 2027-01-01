import { validOperation } from "../safety/permissions.js";
import { bashTool } from "../tools/bash.js";
import { editFileTool, readFileTool, writeFileTool } from "../tools/fs.js";
import { toPosixPath } from "../tools/paths.js";
import { globTool, grepTool } from "../tools/search.js";
import type { BuiltinTool, TaskArgs, ToolDefinition } from "../types.js";

type Name = BuiltinTool["builtin"];
const builtins: Record<Name, ToolDefinition> = {
  read_file: readFileTool, write_file: writeFileTool, edit_file: editFileTool,
  glob: globTool, grep: grepTool, bash: bashTool,
};

export function taskBuiltin(name: Name): ToolDefinition {
  const tool = builtins[name];
  return { ...tool, parameters: { ...structuredClone(tool.parameters), additionalProperties: false } };
}

/** 限定为内置工具的已知字段。路径归属及操作权限由本次调用的闸门另验。 */
export function validBuiltinArgs(name: Name, args: TaskArgs): boolean {
  const { properties, required } = builtins[name].parameters;
  if (!properties || typeof properties !== "object" || !Array.isArray(required)
      || required.some(key => !Object.hasOwn(args, key))
      || Object.keys(args).some(key => !Object.hasOwn(properties, key) || args[key] === undefined)
      || !validOperation(name, args)) return false;

  if (name === "bash") return typeof args.command === "string" && !args.command.includes("\0");
  if ("path" in args && (typeof args.path !== "string" || !args.path.trim() || args.path.includes("\0"))) return false;
  if (name === "read_file") {
    return [args.offset, args.column, args.limit].every(n =>
      n === undefined || (typeof n === "number" && Number.isSafeInteger(n) && n > 0));
  }
  if (name === "glob" || name === "grep") {
    const { pattern } = args;
    if (typeof pattern !== "string" || !pattern.trim()) return false;
    if (name === "glob") return !!toPosixPath(pattern.trim()).replace(/^\.\//, "").replace(/\/+$/, "");
    try {
      new RegExp(pattern);
    } catch {
      return false;
    }
  }
  return true;
}
