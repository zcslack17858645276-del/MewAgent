// V3-1-1：重试状态桥的纯逻辑（控制器订阅 + 文案），不依赖 Ink。

import assert from "node:assert/strict";
import { test } from "node:test";

import type { RetryAttemptInfo } from "../src/llm/retry.js";
import {
  createRetryStatusController,
  formatRetryDelay,
  formatRetryStatus,
} from "../src/ui/retry-status.js";

function info(overrides: Partial<RetryAttemptInfo> = {}): RetryAttemptInfo {
  return { attempt: 1, maxAttempts: 3, delayMs: 500, reason: "HTTP 500", ...overrides };
}

test("控制器：report 通知订阅者，current 取最后一次，clear 后归零", () => {
  const controller = createRetryStatusController();
  let notifications = 0;
  const unsubscribe = controller.subscribe(() => {
    notifications += 1;
  });

  assert.equal(controller.current(), null);
  controller.report(info({ attempt: 1 }));
  assert.equal(controller.current()?.attempt, 1);
  assert.equal(notifications, 1);

  controller.report(info({ attempt: 2, delayMs: 1_000 }));
  assert.equal(controller.current()?.attempt, 2);
  assert.equal(notifications, 2);

  controller.clear();
  assert.equal(controller.current(), null);
  assert.equal(notifications, 3);

  // 已经清空后再 clear 不重复通知。
  controller.clear();
  assert.equal(notifications, 3);

  unsubscribe();
  controller.report(info());
  assert.equal(notifications, 3, "退订后不再收到通知");
});

test("formatRetryDelay：毫秒与秒的切换、四舍五入", () => {
  assert.equal(formatRetryDelay(0), "0 毫秒");
  assert.equal(formatRetryDelay(500), "500 毫秒");
  assert.equal(formatRetryDelay(999), "999 毫秒");
  assert.equal(formatRetryDelay(1_000), "1 秒");
  assert.equal(formatRetryDelay(2_000), "2 秒");
  assert.equal(formatRetryDelay(1_500), "1.5 秒");
  assert.equal(formatRetryDelay(Number.NaN), "0 毫秒");
});

test("formatRetryStatus：形如「第 1 次重试（0.5s 后）：HTTP 500」", () => {
  assert.equal(formatRetryStatus(info()), "第 1 次重试（500 毫秒后）：HTTP 500");
  assert.equal(
    formatRetryStatus(info({ attempt: 2, maxAttempts: 3, delayMs: 2_000, reason: "HTTP 429" })),
    "第 2 次重试（2 秒后）：HTTP 429",
  );
  assert.equal(formatRetryStatus(info({ reason: "网络错误" })), "第 1 次重试（500 毫秒后）：网络错误");
});
