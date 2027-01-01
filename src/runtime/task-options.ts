import { lstatSync } from "node:fs";
import path from "node:path";
import { isPrivateMaterial } from "./storage.js";
import type { BuiltinTool, TaskOptions, TaskTool } from "../types.js";

const builtins = new Set<BuiltinTool["builtin"]>(["read_file", "write_file", "edit_file", "glob", "grep", "bash"]);
const invalid = () => new TypeError("请使用唯一的工具名、有效的声明和函数，并为内置工具指定绝对目录。");

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// 只冻结本次复制的 JSON，不冻结宿主的声明对象或信号。
export function freezeJson<T>(value: T): T {
  if (typeof value === "number" && !Number.isFinite(value)) throw invalid();
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) freezeJson(item);
    Object.freeze(value);
  }
  return value;
}

function schema(input: unknown) {
  if (!object(input)) throw invalid();
  try {
    const copy: unknown = structuredClone(input);
    const check = (node: unknown) => {
      if (node === null || ["boolean", "string", "number"].includes(typeof node)) return;
      if (Array.isArray(node)) {
        for (const child of node) check(child);
      } else if (object(node) && Object.getPrototypeOf(node) === Object.prototype) {
        for (const child of Object.values(node)) check(child);
      } else throw invalid();
    };
    check(copy);
    if (object(copy)) return freezeJson(copy);
  } catch {
    throw invalid();
  }
  throw invalid();
}

function copyTool(value: BuiltinTool | TaskTool): BuiltinTool | TaskTool {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  if ("builtin" in value) {
    const { builtin } = value;
    if (!builtins.has(builtin) || "name" in value || "execute" in value) throw invalid();
    const root = builtin === "bash" ? value.cwd : value.root;
    if (typeof root !== "string" || !path.isAbsolute(root) || /[\0\r\n]/.test(root)
        || (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(root))) throw invalid();
    return builtin === "bash" ? { builtin, cwd: root } : { builtin, root };
  }
  const { name, description, parameters, validate, execute } = value;
  if (typeof name !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(name)
      || name === "subagent" || name.startsWith("mcp__") || builtins.has(name as BuiltinTool["builtin"])
      || typeof description !== "string" || !description.trim()
      || typeof validate !== "function" || typeof execute !== "function") throw invalid();
  return { name, description, parameters: schema(parameters), validate, execute };
}

export function copyTools(
  source: TaskOptions["tools"] = [], authorize: TaskOptions["authorize"],
  approve: TaskOptions["approve"], resultPolicy: TaskOptions["resultPolicy"],
) {
  if (!Array.isArray(source)) throw invalid();
  const tools = Array.from(source, copyTool);
  const names = new Set(tools.map(tool => "builtin" in tool ? tool.builtin : tool.name));
  if (names.size !== tools.length) throw invalid();
  if (tools.length && (typeof authorize !== "function" ||
      (resultPolicy !== "standard" && typeof resultPolicy !== "function"))) {
    throw new TypeError("启用工具须提供 authorize 和 resultPolicy。");
  }
  // 在首次异步等待之前固定目录身份。实际使用还会逐级核对联接、私有区和身份。
  const roots = new Map<string, ReturnType<typeof identify>>();
  function identify(root: string) {
    try {
      if (isPrivateMaterial(path.resolve(root))) throw invalid();
      const stat = lstatSync(root, { bigint: true });
      if (!stat.isDirectory()) throw invalid();
      const { dev, ino, birthtimeNs } = stat;
      return { dev, ino, birthtimeNs };
    } catch {
      throw invalid();
    }
  }
  for (const tool of tools) {
    if ("builtin" in tool) roots.set(tool.builtin, identify(tool.builtin === "bash" ? tool.cwd : tool.root));
  }
  return { tools, roots, authorize, approve, resultPolicy };
}

export type TaskSelection = ReturnType<typeof copyTools>;
