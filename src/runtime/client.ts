import { LlmHttpError } from "../llm/openai.js";
import { validFinish } from "../llm/response.js";
import { isRetryableError, withRetry } from "../llm/retry.js";
import type { RetryAttemptInfo } from "../llm/retry.js";
import type { LlmClient } from "../types.js";
import type { Credentials } from "./credentials.js";

export class InvalidResponse extends Error {}

export function requestError(error: unknown): Error {
  const status = error instanceof LlmHttpError ? error.status : undefined;
  if (status === 401 || status === 403) {
    return new Error(`模型服务认证或授权失败（HTTP ${status}）。请检查凭据和访问权限。`);
  }
  // 只识别服务明确给出的模型错误。地址错误也可能返回 404，不能据此更换模型。
  const unavailable = /model[_ -]not[_ -]found|unknown model|model.*(?:not exist|not available|unsupported)|模型.*(?:不存在|不可用)/i;
  if (error instanceof Error && unavailable.test(error.message)) {
    return new Error("所选模型不可用。请重新选择可用模型后再继续。");
  }
  if (status !== undefined) {
    return new Error(`模型服务请求失败（HTTP ${status}）。请核对服务地址、模型和请求配置。`);
  }
  return new Error("模型请求失败。请检查网络连接、模型和服务状态。");
}

// 注入的客户端只收到请求副本。即使它改写数组，也不能污染待提交的历史。
export function checkedClient(
  client: LlmClient, assertCurrent: () => void, unavailable: string, credentials: Credentials,
  retryCustom?: (info: RetryAttemptInfo) => void,
): LlmClient {
  return {
    async chat(messages, tools, options) {
      assertCurrent();
      const stream = credentials.stream(options?.onText);
      let response;
      try {
        // 内置请求在协议层控制重试。自定义客户端每次尝试都只拿到独立副本。
        let started = false;
        const attempt = async () => {
          let active = true;
          const request = { ...options };
          if (options?.stream === false) delete request.onText;
          else request.onText = delta => {
            if (!active || options?.signal?.aborted || !delta) return;
            started = true;
            stream.write(delta);
          };
          try {
            return await client.chat(structuredClone(messages), structuredClone(tools), request);
          } finally {
            active = false;
          }
        };
        response = retryCustom ? await withRetry(attempt, {
          signal: options?.signal, onRetry: retryCustom, isRetryable: error => !started && isRetryableError(error),
        }) : await attempt();
        stream.end();
      } catch (error) {
        if (options?.signal?.aborted) throw new DOMException("会话关闭，模型请求已中断。", "AbortError");
        if (error instanceof Error && error.name === "LlmInvalidResponse") {
          throw new InvalidResponse("模型响应格式无效。请检查兼容服务的协议。");
        }
        throw requestError(error);
      }
      const { content, finishReason, usage, toolCalls: calls } = response ?? {};
      if (typeof content !== "string" || !Array.isArray(calls) || typeof finishReason !== "string"
          || (options?.stream !== undefined && !validFinish(finishReason, calls.length > 0))) {
        throw new InvalidResponse("模型响应格式无效。请检查客户端是否按对话协议返回文本。");
      }
      if (!tools.length && (calls.length || finishReason === "tool_calls")) {
        throw new InvalidResponse(unavailable);
      }
      if (finishReason === "error" || finishReason === "aborted"
          || (finishReason === "tool_calls" && !calls.length)) {
        throw new InvalidResponse("模型响应未完成。请检查服务状态后再试。");
      }
      const ids = new Set<string>();
      const toolCalls = !tools.length ? [] : Array.from(calls, call => {
        const { id, name, arguments: raw } = call ?? {};
        if (typeof id !== "string" || !id.trim() || ids.has(id)
            || typeof name !== "string" || !name.trim() || typeof raw !== "string") {
          throw new InvalidResponse("模型工具请求格式无效。请检查调用标识、名称和参数。");
        }
        ids.add(id);
        // 不让已知凭据进入审批、脚本或历史，也不能把改写过的命令拿去执行。
        if (credentials.containsSensitiveJson(raw)
            || [id, name].some(s => s !== credentials.redact(s))) {
          throw new InvalidResponse("模型工具请求包含敏感配置，已拒绝。请移除凭据后重试。");
        }
        return { id, name, arguments: raw };
      });
      // 外部客户端可能附带额外字段，快照和存档只接收协议中的用量数字。
      let totals;
      if (usage) {
        const { promptTokens, completionTokens, totalTokens, estimated } = usage;
        if ([promptTokens, completionTokens, totalTokens].every(n => Number.isSafeInteger(n) && n >= 0)) {
          totals = { promptTokens, completionTokens, totalTokens, ...(estimated === true && { estimated: true }) };
        }
      }
      return { content: credentials.redact(content), finishReason: credentials.redact(finishReason), usage: totals, toolCalls };
    },
  };
}
