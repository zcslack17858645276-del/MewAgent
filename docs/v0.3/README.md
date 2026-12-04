# MewAgent v0.3 文档

> v0.3 目标：把 v0.2 的"能日常用、能接外部工具"再推进一层——**不稳的地方补稳、看不见的地方看得见、v0.2 的尾巴扫干净**。
> 当前状态：**规划完成，尚未开工**（2026-12-04 定稿；范围由用户拍板：A + C3 + C6，并按 `MewCode-个人版实施计划.md` §4.1 补入 P1 未完成项）。基线 `v0.2.0`（`e54801e`），起点提交 `c30fb44`，全量 `npm test` 499（498 pass + 1 skip）。下一阶段：按 [tasks.md](./tasks.md) 的 V3-0-1 开工。

## 一句话范围

九件事：**网络错误重试**、**真实 token 计数与成本**、**压缩过程可见**、**MCP 远程传输（仅出站客户端）**、**v0.2 遗留收口**、**发布自动化（trusted publishing）**，以及个人版计划 P1 未完成的三项：**跨会话记忆 `memory.md`**、**`/compact` `/init` `/memory` 命令**、**TUI 打磨（markdown / 折叠 / 主题）**。
不做：多模型路由/fallback、SubAgent、Skill/Hook、Agent Teams、Git Worktree、桌面 GUI、OpenTUI 迁移、图片多模态、流中断续传、自定义命令加载、**把本机当作 MCP server 供他人接入（用户明确不发布此形态）**。
（详见 [plan.md](./plan.md) §3–§4、§4.1 与个人版计划的完整对照；v0.3 仍按单模型单人执行，见 [playbook.md](./playbook.md) §0。）

## 文档地图

| 文件 | 用途 | 什么时候读 |
|---|---|---|
| [../../STATUS.md](../../STATUS.md) | **当前状态单一入口**（版本/阶段/下一步/阻塞，≤100 行） | 每次开工第一眼、会话交接 |
| [plan.md](./plan.md) | 为什么做、做什么、架构影响、D1–D14 决策、风险、成功标准 | 开工前、需要决策时 |
| [tasks.md](./tasks.md) | 18 个 task 的唯一状态看板（含估时/依赖/验收） | 每次开工、每天收尾 |
| [testing.md](./testing.md) | 每个 task 的 A/B 级测试步骤 + 阶段回归 + 人工测试清单 | 写完代码、验收、打 tag 前 |
| [playbook.md](./playbook.md) | 单模型单人的执行规则：开工/分支/提交/DoD/提示词/停止条件/回滚 | 每个新会话开始 |
| [checklist.md](./checklist.md) | v0.3.0 发布前 44 项验收门 | 阶段收尾、发布前 |
| `acceptance/` | 阶段验收记录（`v0.3-s1.md`、`v0.3-s2.md`、`v0.3-s3.md`、`v0.3.0-release.md`、`v0.3.0-final.md`），开工后随阶段创建 | 阶段收尾、发布前核对 |
| [branch-cleanup.md](./branch-cleanup.md) | V3-4-1 产出的旧分支待删清单与命令（需用户手动执行） | 收口阶段、清理远端时 |
| [../../CHANGELOG.md](../../CHANGELOG.md) | 版本变更记录（0.1.0 / 0.2.0 / 0.3.0） | 查版本变化、发版前 |

## 建议阅读顺序

1. **第一次接触**：本文件 → plan §1 一页结论 → plan §3 范围 → tasks 的 V3-0 一节。
2. **准备开工**：playbook §2–§4 → testing §1–§2 → 对应 task 的 testing 章节。
3. **阶段收尾**：testing §4 → tasks 状态 → checklist 对应条目 → HANDOFF §7 回填。

## 阶段与 tag

| 阶段 | 内容 | task 数 | 估时（业余） | tag |
|---|---|---|---|---|
| V3-0 | 基线、契约变更方案、故障与夹具剧本 | 2 | 1–1.5 天 | — |
| V3-1 | 网络错误重试 | 2 | 1.5 天 | `v0.3-s1` |
| V3-2 | token 与成本、压缩可见、记忆与命令、TUI 打磨 | 8 | 5.5–6.5 天 | `v0.3-s2` |
| V3-3 | MCP 远程传输（出站客户端） | 3 | 2.5–3 天 | `v0.3-s3` |
| V3-4 | v0.2 遗留收口、发布自动化、发布 | 3 | 2.5–3 天 | `v0.3.0` |

> 合计 18 个 task、约 15–17 个会话（0.5 天的小 task 允许合并到同一会话，规则见 playbook §11）。
> 已推送的旧 tag 一个都不动；`v0.1.0-final`（`8bd74fb`）与 `v0.2.0`（`e54801e`）是回滚锚点。

## 与 v0.2 文档的关系

- v0.2 的 [../v0.2/plan.md](../v0.2/plan.md)、[../v0.2/tasks.md](../v0.2/tasks.md)、[../v0.2/testing.md](../v0.2/testing.md)、[../v0.2/checklist.md](../v0.2/checklist.md) **不修改**，作为历史与回归依据；v0.3 只写"新增/变化"。
- 回归时 v0.1 的 330 例 + v0.2 的 499 例必须继续全绿（v0.2 的 499 已包含 v0.1 的 330）。
- 工程红线、Git 工作流、`.env` 配置沿用 [../../HANDOFF.md](../../HANDOFF.md) 与 [../../AGENTS.md](../../AGENTS.md)。

## 关键前提（开工前确认）

- Node ≥ 22；本机 Node 26 可开发，CI 固定 22。
- 代理 `http://127.0.0.1:7890` 可用（远程 MCP 真实 server、GitHub Actions 相关查询需要）。
- **不新增运行时依赖**：远程 MCP 用 `@modelcontextprotocol/sdk@1.32.2` 自带的 `SSEClientTransport` / `StreamableHTTPClientTransport`；假 server 夹具用 Node 内置 `node:http`。若实现期发现必须新增依赖，先写 ADR 并等用户批准。
- 契约变更已预批（2026-12-04 用户确认）：`src/types.ts` 的 `LlmChatResult` 增加可选 `usage`；会话 schema `v2 → v3`。两者都要在 plan §5.2 与 HANDOFF §7 留记录。
- 发布自动化需要用户一次性在 npmjs.com 为该包配置 Trusted Publisher（V3-4-2，约 10 分钟）；在此之前手工发布流程保留。
- `mewagent@0.0.0-stage` 占位包仍在 npm 上，**72 小时 unpublish 窗口到 2026-12-07 09:24（本地时间）**；过期只能 deprecate。处置归 V3-4-1，需用户 OTP。

## 更新约定

- 范围/决策变化 → 改 plan.md，并在 §12 变更记录加一行；不要只改 tasks。
- task 状态变化 → 只改 tasks.md（状态 + 证据），不要另起看板。
- 验收步骤变化 → 同步改 testing.md；否则下次验收会按旧步骤跑。
- 发布门槛变化 → 同步改 checklist.md。
- 新增"计划外任务" → 记在 tasks.md 末尾，不直接开工。
