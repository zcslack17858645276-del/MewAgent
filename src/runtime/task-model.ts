import { randomUUID } from "node:crypto";
import { addAbortListener } from "node:events";
import { usageForChat } from "../agent/loop.js";
import { createOpenAiLlmClient } from "../llm/openai.js";
import type { FetchLike } from "../llm/openai.js";
import type { RetryAttemptInfo } from "../llm/retry.js";
import type { LlmClient, TaskModel, TaskTransport, TaskUsage } from "../types.js";
import { checkedClient, InvalidResponse } from "./client.js";
import type { Credentials } from "./credentials.js";
import type { TaskEmit } from "./task.js";

function transportFor(transport?: TaskTransport): FetchLike {
  if (!transport) return globalThis.fetch;
  if (transport.kind === "fetch") return transport.fetch;
  const { fetch, url } = transport;
  return (endpoint, init) => fetch(endpoint, init, url);
}

export function taskModel(
  model: TaskModel, credentials: Credentials, stream: boolean, emit: TaskEmit, taskSignal: AbortSignal, account: (delta: TaskUsage) => void,
  isOwned?: () => boolean,
) {
  const { name } = model;
  const factory = model.kind === "custom" ? model.createClient : undefined;
  const custom = factory?.(name);
  if (factory && typeof custom?.chat !== "function") throw new InvalidResponse("请提供有效的客户端。");
  // 两类客户端的重试在不同层。必须在每次实际调用前复核，覆盖通知重入和重试等待。
  function checkWriter() {
    if (isOwned && !isOwned()) throw new Error("任务档写入权已失效。");
  }
  const transport = model.kind === "openai" ? transportFor(model.transport) : undefined;
  const fetchImpl: FetchLike | undefined = transport && ((url, init) => {
    checkWriter();
    return transport(url, init);
  });
  const adapter: LlmClient | undefined = custom && {
    chat(...args) {
      checkWriter();
      return custom.chat(...args);
    },
  };
  // 主调用由循环计量，摘要不占主调用步数。两者都按请求标识结算一次。
  let finishMain: ((delta: TaskUsage) => void) | undefined;

  const clientFor = (source: "main" | "summary"): LlmClient => ({
    async chat(messages, tools, options) {
      const { signal } = options ?? {};
      const origin = { source, requestId: randomUUID() };
      let active = true;
      let received = false;
      let text = "";
      const complete = (delta: TaskUsage, finishReason: string) => {
        account(delta);
        emit({ type: "usage", ...origin, delta: Object.freeze(delta) });
        emit({ type: "model.completed", ...origin, finishReason });
      };
      const onResponseStarted = () => {
        if (received || !active || signal?.aborted) return;
        received = true;
        emit({ type: "model.response_started", ...origin });
      };
      const onRetry = ({ attempt, delayMs }: RetryAttemptInfo) => {
        if (active && !signal?.aborted) emit({ type: "retry", ...origin, attempt, delayMs });
      };
      const onText = (delta: string) => {
        if (!active || signal?.aborted || !delta) return;
        onResponseStarted();
        if (signal?.aborted) return;
        text += delta;
        if (source === "summary") return;
        options?.onText?.(delta);
        emit({ type: "text.delta", requestId: origin.requestId, source, delta });
      };
      // 摘要专用超时会中止子信号，此时任务本身仍可回退规则压缩。
      const timeout = source === "summary" && signal ? addAbortListener(signal, () => {
        if (!taskSignal.aborted && active) emit({ type: "model.failed", ...origin, code: "summary_timeout" });
      }) : undefined;
      emit({ type: "model.requested", ...origin });
      try {
        signal?.throwIfAborted();
        const raw = model.kind === "openai"
          ? createOpenAiLlmClient({ model: name, apiKey: model.apiKey, baseUrl: model.baseUrl,
            fetchImpl, onRetry, onResponseStarted, strictResponse: true })
          : adapter;
        if (!raw) throw new InvalidResponse("缺少客户端。");
        const client = checkedClient(raw, () => signal?.throwIfAborted(), "此任务未启用工具。", credentials,
          custom ? onRetry : undefined);
        const response = await client.chat(messages, tools, { signal, stream, onText });
        signal?.throwIfAborted();
        onResponseStarted();
        if (!response.content.startsWith(text)) throw new InvalidResponse("模型增量与最终答复不一致。");
        onText(response.content.slice(text.length));
        signal?.throwIfAborted();
        if (source === "summary") complete(usageForChat(messages, response), response.finishReason);
        else finishMain = delta => complete(delta, response.finishReason);
        return response;
      } catch (error) {
        if (signal?.aborted) throw error;
        const code = isOwned && !isOwned() ? "storage_conflict"
          : error instanceof InvalidResponse ? "invalid_response" : "model_error";
        emit({ type: "model.failed", ...origin, code });
        // 客户端的异常（包括响应属性 getter 抛出的 AbortError）不是宿主的停止信号。
        if (error instanceof InvalidResponse) throw error;
        throw new Error("模型请求失败。请检查客户端、服务配置和网络连接。");
      } finally {
        active = false;
        timeout?.[Symbol.dispose]();
      }
    },
  });
  return {
    main: clientFor("main"), summary: clientFor("summary"),
    reportUsage(delta: TaskUsage) {
      finishMain?.(delta);
      finishMain = undefined;
    },
  };
}
