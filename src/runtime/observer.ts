/** 先完成当前通知，重入期间的事件只入队，按原序投递。 */
export function enqueue<T>(queue: T[], item: T, deliver: (current: T) => void) {
  queue.push(item);
  if (queue.length > 1) return;
  while (queue.length) {
    deliver(queue[0]!);
    queue.shift();
  }
}

export function observe<T>(listener: (event: T) => void, event: T, warn: () => void) {
  try {
    const pending: unknown = listener(event);
    if (pending !== undefined) void Promise.resolve(pending).catch(warn);
  } catch {
    warn();
  }
}
