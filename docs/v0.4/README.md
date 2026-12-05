# MewAgent v0.4 文档

> v0.4 目标：把 `MewCode-个人版实施计划.md` §4.1 里刻意留到以后的**五项 P2 扩展点**补齐——**自定义命令、Skill、Hook、SubAgent、Plan 模式**。
> 当前状态：**规划完成，尚未开工**（2026-12-05 定稿；范围由用户「做 P2 的内容」拍板）。基线 `v0.3.0`（`4d9e344`），全量 `npm test` 665（664 pass + 1 skip）。下一阶段：按 [tasks.md](./tasks.md) 的 V4-0-1 开工。

## 一句话范围

五件事：**自定义 slash 命令**（`~/.mewcode/commands/*.md`）、**Skill**（会话级技能包）、**Hook**（工具/会话事件钩子）、**SubAgent**（子 loop + 独立上下文）、**Plan 模式**（只读规划模式）。
不做：Agent Teams、Git Worktree 隔离、MCP server 形态、桌面 GUI / OpenTUI、图片多模态、跨机会话同步、Skill/Hook 市场与安装器、子命令递归调用、给模型暴露 skill 工具、多模型路由。

（详见 [plan.md](./plan.md) §3–§4；契约零变更的理由见 `types.ts` 边界与 ADR-0002/0003。）

## 文档地图

| 文件 | 用途 | 什么时候读 |
|---|---|---|
| [../../STATUS.md](../../STATUS.md) | **当前状态单一入口**（版本/阶段/下一步/阻塞，≤100 行） | 每次开工第一眼、会话交接 |
| [plan.md](./plan.md) | 为什么做、做什么、架构影响、D1–D10 决策、风险、成功标准 | 开工前、需要决策时 |
| [tasks.md](./tasks.md) | 16 个 task 的唯一状态看板（含估时/依赖/验收） | 每次开工、每天收尾 |
| [testing.md](./testing.md) | 每个 task 的 A/B 级测试步骤 + 阶段回归 + 手工清单 | 写完代码、验收、打 tag 前 |
| [playbook.md](./playbook.md) | 单模型单人的执行规则：开工/分支/提交/DoD/提示词/停止条件/回滚 | 每个新会话开始 |
| [checklist.md](./checklist.md) | v0.4.0 发布前 44 项验收门 | 阶段收尾、发布前 |
| `acceptance/` | 阶段验收记录（`v0.4-s1.md` … `v0.4-s4.md`、`v0.4.0-release.md`、`v0.4.0-final.md`），开工后随阶段创建 | 阶段收尾、发布前核对 |
| [../adr/0002-subagent-contract.md](../adr/0002-subagent-contract.md) | SubAgent 的契约/成本/权限/深度边界（实现前必须存在） | V4-4 开工前 |
| [../adr/0003-extension-trust.md](../adr/0003-extension-trust.md) | 命令 / Skill / Hook 的信任模型与目录约定 | V4-1 开工前 |
| [../../CHANGELOG.md](../../CHANGELOG.md) | 版本变更记录（0.1.0 / 0.2.0 / 0.3.0 / 0.4.0） | 查版本变化、发版前 |

## 建议阅读顺序

1. **第一次接触**：本文件 → plan §1 一页结论 → plan §3 范围 → tasks 的 V4-0 一节。
2. **准备开工**：playbook §2–§4 → testing §1–§2 → 对应 task 的 testing 章节；V4-4/V4-1 前先读对应 ADR。
3. **阶段收尾**：testing §4 → tasks 状态 → checklist 对应条目 → STATUS.md / HANDOFF §7 回填。

## 阶段与 tag

| 阶段 | 内容 | task 数 | 估时（业余） | tag |
|---|---|---|---|---|
| V4-0 | 文档、ADR、信任边界 | 1 | 1–1.5 天 | — |
| V4-1 | 自定义命令加载 | 3 | 1.5–2 天 | `v0.4-s1` |
| V4-2 | Skill（会话级技能包） | 2 | 1.5–2 天 | （并入 s1 或独立） |
| V4-3 | Hook（事件钩子） | 3 | 2 天 | `v0.4-s2` |
| V4-4 | SubAgent | 3 | 2.5–3 天 | `v0.4-s3` |
| V4-5 | Plan 模式 | 3 | 1.5–2 天 | `v0.4-s4` |
| V4-6 | 验收与发布 | 1 | 1.5–2 天 | `v0.4.0` |

> 合计 16 个 task、约 12–15 个会话。V4-1 与 V4-2 同属 prompt 层，允许在 s1 一起验收。
> 历史 tag（`v0.1.0-final`、`v0.2.0`、`v0.3-s1`~`v0.3-s3`、`v0.3.0`）一律不动；`v0.3.0` 是回滚锚点。

## 与 v0.3 文档的关系

- v0.3 的 [../v0.3/plan.md](../v0.3/plan.md)、[../v0.3/tasks.md](../v0.3/tasks.md)、[../v0.3/testing.md](../v0.3/testing.md)、[../v0.3/checklist.md](../v0.3/checklist.md) **不修改**，作为历史与回归依据；v0.4 只写"新增/变化"。
- 回归时 v0.1 330 + v0.2 499 + v0.3 665 的用例必须继续全绿（v0.3 的 665 已包含前两版）。
- 工程红线、Git 工作流、`.env` 配置沿用 [../../HANDOFF.md](../../HANDOFF.md) 与 [../../AGENTS.md](../../AGENTS.md)。

## 关键前提（开工前确认）

- Node ≥ 22；本机 Node 26 可开发，CI 固定 22。
- **不新增运行时/开发依赖**：命令模板、Skill、Hook（`node:child_process`）、SubAgent（复用 `runAgent`）全部用 Node 内置能力；若实现期发现必须新增依赖，先写 ADR 并等用户批准。
- **`src/types.ts` 零改动**：扩展点走注入回调 / 控制器 / 子类（先例：`onRetry`、`onCompressPhase`、`retryStatus`）。改契约必须先改方案 §3.3 + `docs/spec.md` 并在 HANDOFF §7 说明。
- **项目级扩展默认关闭**：`.mewcode/commands`、`.mewcode/skills`、`.mewcode/hooks.json` 需要显式开关（`MEWCODE_PROJECT_COMMANDS` / `MEWCODE_PROJECT_SKILLS` / `MEWCODE_PROJECT_HOOKS`），因为仓库内容不可信。
- v0.3.0 的 npm 发布仍卡在 **Trusted Publisher 未配置**（tag 已推、Release run 失败在 `ENEEDAUTH`）；v0.4 开发不受影响，但发布 `v0.4.0` 前必须先在 npmjs.com 配置好。
- 本机 shell `NO_COLOR=1` 时 TUI 走 plain 主题；手工目测 ANSI 类验收前先确认环境变量。

## 更新约定

- 范围/决策变化 → 改 plan.md，并在 §12 变更记录加一行；不要只改 tasks。
- task 状态变化 → 只改 tasks.md（状态 + 证据），不要另起看板。
- 验收步骤变化 → 同步改 testing.md；否则下次验收会按旧步骤跑。
- 发布门槛变化 → 同步改 checklist.md。
- 新增"计划外任务" → 记在 tasks.md 末尾，不直接开工。
