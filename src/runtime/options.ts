import { realpathSync, statSync } from "node:fs";
import { isAbsolute, parse } from "node:path";
import type { AgentOptions, SessionOptions, WorkspaceOptions } from "../types.js";

/** 只复制约定字段，宿主仍可修改原对象。工厂只保留引用，不在初始化时调用。 */
export function copyOptions(options: AgentOptions): AgentOptions {
  const { dataRoot, model, createClient } = options ?? {};
  if (!absoluteDirectory(dataRoot)) {
    throw new TypeError("请用 dataRoot 指定应用自己的数据目录绝对路径。");
  }
  if (createClient !== undefined && typeof createClient !== "function") {
    throw new TypeError("请用 createClient 提供模型客户端工厂。");
  }
  let copy: AgentOptions["model"];
  if (model !== undefined) {
    const { name, baseUrl, apiKey } = model ?? {};
    if (typeof name !== "string" || !name.trim()
        || (baseUrl !== undefined && typeof baseUrl !== "string")
        || (apiKey !== undefined && typeof apiKey !== "string")) {
      throw new TypeError("请检查 model 的模型名称和服务配置。");
    }
    copy = Object.freeze({ name: name.trim(), baseUrl: baseUrl?.trim(), apiKey: apiKey?.trim() });
  }
  return Object.freeze({ dataRoot, model: copy, createClient });
}

// Windows 的单反斜杠路径还依赖宿主当前盘符。
function absoluteDirectory(value: unknown): value is string {
  return typeof value === "string" && !value.includes("\0") && isAbsolute(value)
    && (process.platform !== "win32" || parse(value).root.length > 1);
}

export function copySessionOptions(options?: SessionOptions): SessionOptions {
  if (options === undefined) return {};
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("会话选项应为对象。请用 model 指定模型名称。");
  }
  const { model, onEvent, onApproval, contextTokens } = options;
  if (contextTokens !== undefined && (!Number.isSafeInteger(contextTokens) || contextTokens < 1)) {
    throw new TypeError("请用正整数指定上下文窗口。");
  }
  if (model !== undefined && (typeof model !== "string" || !model.trim() || /[\r\n]/.test(model))) {
    throw new TypeError("请用 model 指定非空的单行模型名称，或省略以自动选择。");
  }
  if ((onEvent !== undefined && typeof onEvent !== "function")
      || (onApproval !== undefined && typeof onApproval !== "function")) {
    throw new TypeError("请为 onEvent 和 onApproval 传入函数，或省略对应选项。");
  }
  return Object.freeze({ model: model?.trim(), onEvent, onApproval, contextTokens });
}

export function validServiceUrl(baseUrl: string): boolean {
  const url = /^https?:\/\//i.test(baseUrl) && URL.parse(baseUrl);
  return !!url && !url.username && !url.password && !url.search && !url.hash;
}

/** 直到调用方请求可写对话，才要求完整的真实服务配置。 */
export function requireConversation(options: AgentOptions):
  | { createClient: NonNullable<AgentOptions["createClient"]>; defaultModel?: string; apiKey?: string }
  | { createClient?: never; defaultModel: string; apiKey: string; baseUrl: string } {
  if (options.createClient) return {
    createClient: options.createClient, defaultModel: options.model?.name, apiKey: options.model?.apiKey,
  };
  const model = options.model;
  if (!model) throw new Error("缺少 model。请提供模型名称、服务地址和密钥，或显式传入 createClient。");
  if (!model.baseUrl || !validServiceUrl(model.baseUrl)) {
    throw new Error("model.baseUrl 缺失或无效。请提供不含凭据、查询或片段的 HTTP(S) 服务地址。");
  }
  if (!model.apiKey || /[\r\n]/.test(model.apiKey)) {
    throw new Error("model.apiKey 缺失或无效。请由接入应用提供有效密钥。");
  }
  return { defaultModel: model.name, baseUrl: model.baseUrl, apiKey: model.apiKey };
}

export function copyWorkspace(options: WorkspaceOptions): WorkspaceOptions {
  const { kind, root, extensions } = options ?? {};
  if (kind === "default") {
    if (extensions !== undefined) throw new TypeError("默认工作区不能启用项目扩展。");
    if (root !== undefined) throw new TypeError("默认工作区不接受项目路径。请移除 root 或改用项目工作区。");
    return Object.freeze({ kind });
  }
  if (kind !== "project" || !absoluteDirectory(root)) {
    throw new TypeError("请指定工作区类型。打开项目请用 root 指定目录绝对路径。");
  }
  let project: WorkspaceOptions["extensions"];
  if (extensions !== undefined) {
    const { commands, skills, hooks, mcp, onNotice } = extensions ?? {};
    if (!extensions || typeof extensions !== "object" || Array.isArray(extensions)
        || !Object.hasOwn(options, "extensions")
        || (["commands", "skills", "hooks", "mcp", "onNotice"] as const)
          .some(key => key in extensions && !Object.hasOwn(extensions, key))
        || typeof onNotice !== "function"
        || [commands, skills, hooks, mcp].some(flag => flag !== undefined && typeof flag !== "boolean")) {
      throw new TypeError("项目扩展须使用布尔开关，并提供 onNotice 函数显示来源和告警。");
    }
    project = Object.freeze({ commands, skills, hooks, mcp, onNotice });
  }
  try {
    const directory = realpathSync.native(root);
    if (statSync(directory).isDirectory()) return Object.freeze({ kind, root: directory, ...(project && { extensions: project }) });
  } catch {
    throw new Error("无法打开项目目录。请检查目录是否存在并可访问。");
  }
  throw new TypeError("项目路径不是目录。请选择有效的目录。");
}
