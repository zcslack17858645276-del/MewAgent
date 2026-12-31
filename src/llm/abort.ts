import { addAbortListener } from "node:events";

/** 只解除模型、压缩和其他无工具副作用的等待。已经派发的工具另等实际结果。 */
export async function waitForResponse<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  let stop!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(new DOMException("请求已中断。", "AbortError"));
  });
  const listener = addAbortListener(signal, stop);
  try {
    const result = await Promise.race([pending, aborted]);
    // 请求和取消可在同一轮事件中完成，不能交付已过期的结果。
    if (signal.aborted) throw new DOMException("请求已中断。", "AbortError");
    return result;
  } finally {
    listener[Symbol.dispose]();
  }
}
