import { waitForResponse } from "./abort.js";

/** `data:` 字段前缀（SSE 允许冒号后带一个空格，也允许直接跟值）。 */
const DATA_FIELD_PREFIX = "data:";

/** OpenAI 兼容流式的结束标记，不交给调用方做 JSON.parse。 */
const DONE_MARKER = "[DONE]";

export interface ParseSseOptions {
  /** 调用方中断时传入；中断后生成器以 name === "AbortError" 的错误结束。 */
  signal?: AbortSignal;
  onDone?: () => void;
}

function createAbortError(): Error {
  const error = new Error("SSE 解析已被中断。");
  error.name = "AbortError";
  return error;
}

/** 等待下一帧时也能取消。提前返回时和原异步迭代器一样关闭流。 */
async function* chunks(stream: ReadableStream<Uint8Array>, signal?: AbortSignal) {
  const reader = stream.getReader();
  let done = false;
  try {
    while (!done) {
      const part = await waitForResponse(reader.read(), signal);
      if (part.done) done = true;
      else yield part.value;
    }
  } finally {
    try {
      if (!done) await waitForResponse(reader.cancel(), signal);
    } finally {
      reader.releaseLock();
    }
  }
}

export async function* parseSseStream(
  stream: ReadableStream<Uint8Array>,
  options: ParseSseOptions = {},
): AsyncGenerator<string, void, void> {
  const decoder = new TextDecoder("utf-8");
  const { signal } = options;
  let buffer = "";
  let pendingData: string[] = [];
  let isFirstChunk = true;

  const throwIfAborted = (): void => {
    if (signal?.aborted === true) throw createAbortError();
  };

  /** 把已累计的多行 data 合成一条负载；没有 data 时返回 null。 */
  const takePayload = (): string | null => {
    if (pendingData.length === 0) return null;
    const payload = pendingData.join("\n");
    pendingData = [];
    // `data:` 后为空的行不构成有效事件，直接丢掉，避免调用方 JSON.parse("")。
    return payload === "" ? null : payload;
  };

  /** 消费一整行；返回要 yield 的负载、是否遇到 `[DONE]`。 */
  const consumeLine = (rawLine: string): { payload: string | null; done: boolean } => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;

    if (line === "") {
      const payload = takePayload();
      if (payload === null) return { payload: null, done: false };
      if (payload === DONE_MARKER) {
        options.onDone?.();
        return { payload: null, done: true };
      }
      return { payload, done: false };
    }

    if (line.startsWith(":") || !line.startsWith(DATA_FIELD_PREFIX)) {
      return { payload: null, done: false };
    }

    const value = line.slice(DATA_FIELD_PREFIX.length);
    pendingData.push(value.startsWith(" ") ? value.slice(1) : value);
    return { payload: null, done: false };
  };

  for await (const chunk of chunks(stream, signal)) {
    throwIfAborted();

    let text = decoder.decode(chunk, { stream: true });
    if (isFirstChunk) {
      isFirstChunk = false;
      // SSE 规范允许流以 BOM 开头；不剥掉会让第一条 data 字段匹配失败。
      if (text.startsWith("\uFEFF")) text = text.slice(1);
    }
    buffer += text;

    let consumed = 0;
    for (;;) {
      const newlineIndex = buffer.indexOf("\n", consumed);
      if (newlineIndex === -1) break;
      const result = consumeLine(buffer.slice(consumed, newlineIndex));
      consumed = newlineIndex + 1;
      if (result.done) return;
      throwIfAborted();
      if (result.payload !== null) yield result.payload;
    }
    buffer = buffer.slice(consumed);
  }

  throwIfAborted();

  // 流已结束：冲掉 TextDecoder 里可能残留的半个字符。
  buffer += decoder.decode();

  // 尾部可能是一行没有换行符的 data，也可能是本帧还没等到空行；
  // 两者都按“最后一条不丢”处理。
  if (buffer.length > 0) {
    const result = consumeLine(buffer);
    buffer = "";
    if (result.done) return;
    if (result.payload !== null) yield result.payload;
  }

  // EOF 视为隐式空行，复用正常帧的结束标记判断。
  const tail = consumeLine("");
  if (tail.payload !== null) yield tail.payload;
}
