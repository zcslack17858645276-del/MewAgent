# ADR-0002：SubAgent 的契约、成本与权限边界

- **状态**：已接受（Accepted）
- **日期**：2026-12-05
- **决策者**：MewAgent 维护者（拍板「做 P2 的内容」）+ AI 编码代理（起草与实现）
- **关联**：[v0.4 plan §3.4 / D2 / D6](../v0.4/plan.md)；[v0.4 tasks V4-4](../v0.4/tasks.md)；[v0.3 plan §4](../v0.3/plan.md)（原预判"SubAgent 要同时动 AgentEvent/ToolSpec/权限/成本"）

---

## 1. 背景

v0.3 的非目标表把 SubAgent 推迟到 v0.4，并写明"要同时动 `AgentEvent`、`ToolSpec`、权限、成本四处，风险最高，必须先写 ADR"。v0.4 决定实现它，需要回答四个问题：

1. 子代理是否向 UI 暴露自己的事件流？
2. 子代理的能力（工具集）怎么裁剪？
3. 子代理内部的写操作由谁审批？
4. 子代理的 token 怎么计入成本？

同时受两条既有约束：`src/types.ts` 是唯一契约、不得随手改；v0.1 起 loop 不 import Ink、工具只依赖 `ToolRunContext`。

## 2. 决策

### 2.1 不改进程契约：进度用控制器、成本用回调

- 子代理不向 `AgentEvent` 增加任何新事件。嵌套 `runAgent` 的 `emit` 被**丢弃**，主 UI 只能看到外层 `tool_start` / `tool_end`（工具名 `subagent`）。
- 进度通过 `onProgress("start" | "end")` 回调驱动 `subagentStatus` 控制器（同 `retry-status` / `compress-status` 的桥模式），UI 显示「子代理运行中…」。
- 成本通过工具工厂的 `onUsage(usage)` 回调回传给 `index.ts`，累加进 `costTotals`；不把 usage 塞进 `ToolResult` 字符串。

**理由**：v0.3 已经用 `onRetry`/`onCompressPhase` 证明"注入回调"足以覆盖这类横切关注点；扩 `AgentEvent` 会强制所有 UI/测试/将来 GUI 适配，收益不值。

### 2.2 深度固定为 1，结构上防递归

子代理的嵌套 registry 由 `baseTools` 构造（默认 6 个本地工具 + MCP 工具），**不含 `subagent` 自身**。因此子代理无法再派生子代理，不需要运行时深度计数。

### 2.3 工具 `readOnly: true`，内部写操作逐次过父级 gate

- 「派生子代理」本身不写文件，不需要额外审批；否则每次调研都要弹窗。
- 子代理内部每次工具调用使用**同一个 gate 实例**（父级权限闸），写操作照常走路径边界/危险命令/审批/白名单；headless 下写操作仍被拒。
- 计划模式（V4-5）下 gate 被包装为只读：子代理可被派发（研究用途），但其内部写操作会被同一包装拒绝。

### 2.4 工具能力与参数边界

- 参数：`{ "task": string, "maxSteps"?: number }`；`maxSteps` 夹取 1–15，默认 10。
- 子代理 system prompt = 主 system prompt + 「## 子代理」段（说明只返回结论、不要向用户提问）。
- `contextTokens` 透传，但**不传 `compress`**：子代理只做同步规则压缩，不触发第二次摘要 LLM 调用（避免成本翻倍与嵌套超时）。
- 结果：`ok:true`，文本形如 `子代理完成（N 步，≈M token）：<最终回答，30KB 截断>`；`max_steps`/`aborted` 也返回 `ok:true` 但带原因（避免模型误判失败反复重试）。
- 单次 >40k token 在结果末尾追加提示。

## 3. 后果

**正面**：

- `src/types.ts` 保持冻结，工具/UI/测试零契约改动。
- 主上下文不被子任务的工具输出污染；子代理的 token 仍可解释（`/cost` 可对账）。
- 递归与成本都有硬边界（深度 1、步数 ≤15、单次提示）。

**负面**：

- 主 UI 看不到子代理的中间步骤，只能看到开始/结束与最终摘要；排障需要日志（`MEWCODE_DEBUG` 或在结果里打印步数）。
- 子代理不套 Hook（D9），用户脚本对子代理内部行为不可见。
- 不支持并发子代理；多任务需要用户分多次调用。

**不改变**：`ToolDefinition`/`ToolSpec` 形状、gate 语义、会话 schema。

## 4. 备选方案与被否原因

| 方案 | 否决原因 |
|---|---|
| 扩 `AgentEvent` 加 `subagent_event` | 所有 UI/测试被迫适配；与 v0.3 回调先例不一致 |
| 子代理结果里塞 usage 字符串 | 解析脆弱；成本应走结构化回调 |
| 允许嵌套（深度 >1） | 成本与复杂度指数上升，无真实需求 |
| 子代理工具 `readOnly:false` 每次审批 | 调研类任务每次弹窗，体验不可接受 |
| 子代理内重新做摘要压缩 | 额外 LLM 调用与嵌套超时，收益低 |

## 5. 后续

- 如果真实使用出现"需要并行子代理/多任务编排"，另立 ADR 讨论并发、事件与成本上限。
- 如果子代理排障成本过高，再评估"可选把子代理步骤以 info 行写入历史区"（仍不进 `AgentEvent`）。
