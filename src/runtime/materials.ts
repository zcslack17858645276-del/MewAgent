import path from "node:path";
import { readFileTool } from "../tools/fs.js";
import { materialRoot, toPosixPath } from "../tools/paths.js";
import { ToolRegistry } from "../tools/registry.js";
import { globTool, grepTool } from "../tools/search.js";
import type { ToolCall, ToolDefinition, ToolResult, ToolRunContext } from "../types.js";
import { isPrivateMaterial } from "./storage.js";

type Root = ReturnType<typeof materialRoot>;
const unavailable: ToolResult = {
  ok: false, output: "Error: 无法读取该资料。请核对本会话指定的范围、路径和参数，必要时重新指定资料。",
};

/** 在注册表出口统一收敛解析错误与工具错误，避免回显参数片段或系统路径。 */
class MaterialRegistry extends ToolRegistry {
  constructor(private readonly signal: AbortSignal) { super(); }

  override async run(call: ToolCall, ctx: ToolRunContext, grant?: () => boolean): Promise<ToolResult> {
    if (this.signal.aborted) return unavailable;
    const result = await super.run(call, ctx, grant);
    return result.ok ? result : unavailable;
  }
}

/** 每个会话单独持有。只在接入方显式指定时添加，不从历史或模型参数还原。 */
export class Materials {
  readonly #roots = new Map<string, Root>();

  attach(absolutePath: string, fileOnly = false): string {
    const root = materialRoot(absolutePath, isPrivateMaterial);
    if (fileOnly && root.material.directory) throw new Error("这是目录。确认整个目录可读后请用 /attach 指定。");
    const name = root.material.label;
    let label = name;
    let suffix = 1;
    while (this.#roots.has(label) && this.#roots.get(label)?.workspace !== root.workspace) {
      label = `${++suffix}-${name}`;
    }
    this.#roots.set(label, { ...root, material: { ...root.material, label } });
    return label;
  }

  clear(): void {
    this.#roots.clear();
  }

  get sources() {
    return [...this.#roots.values()].map(({ material: { label, directory } }) => ({ label, directory }));
  }

  /** 只匹配明确的根，不枚举候选路径或用公共祖先消解歧义。 */
  private select(input: unknown, search: boolean) {
    if (search && (input === undefined || input === ".")) {
      const dirs = [...this.#roots.values()].filter(ctx => ctx.material.directory);
      return dirs.length === 1 ? { ctx: dirs[0]!, relative: "." } : undefined;
    }
    if (typeof input !== "string" || input.includes("\0")) return;
    const name = toPosixPath(input);
    if (name.split("/").includes("..")) return;
    let ctx: Root | undefined;
    let relative: string;
    if (path.isAbsolute(input)) {
      // 接入方可能在原文中提供完整路径。只匹配已知项，不向模型补全本地路径。
      ctx = [...this.#roots.values()].find(root => {
        const base = toPosixPath(root.workspace);
        return name === base || (root.material.directory && name.startsWith(base + "/"));
      });
      if (!ctx) return;
      relative = name.slice(ctx.workspace.length + 1) || ".";
    } else {
      const [label = "", ...parts] = name.split("/");
      ctx = this.#roots.get(label);
      relative = parts.join("/") || ".";
    }
    if (!ctx || path.isAbsolute(relative) || (process.platform === "win32" && relative.includes(":"))) return;
    if (!ctx.material.directory && (search || relative !== ".")) return;
    return { ctx, relative };
  }

  private bind(tool: ToolDefinition): ToolDefinition {
    const search = tool !== readFileTool;
    const properties = tool.parameters.properties;
    return {
      ...tool,
      description: search ? tool.description : "只读指定的文本文件，带行号。长内容按提示用 offset、column 和 limit 续读。",
      parameters: {
        ...tool.parameters,
        properties: {
          ...(typeof properties === "object" ? properties : {}),
          path: { type: "string", description: "使用提示中指定的资料名，目录内路径写作 资料名/相对路径。" },
        },
      },
      // 注册表已解析参数。此处按调用生成工具上下文，不使用循环占位的 default 标识作文件根。
      run: async (args, ctx) => {
        const match = this.select(args.path, search);
        if (!match) return unavailable;
        return tool.run({ ...args, path: match.relative }, { ...ctx, ...match.ctx });
      },
    };
  }

  registry(signal: AbortSignal): ToolRegistry {
    // 数据根可能在本次授权后登记。先撤下整项，再生成声明和提示。
    for (const [label, ctx] of this.#roots) {
      if (isPrivateMaterial(ctx.workspace)) this.#roots.delete(label);
    }
    const tools = new MaterialRegistry(signal);
    if (this.#roots.size) tools.register(this.bind(readFileTool));
    if (this.sources.some(s => s.directory)) {
      tools.register(this.bind(globTool));
      tools.register(this.bind(grepTool));
    }
    return tools;
  }
}
