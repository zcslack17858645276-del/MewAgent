# MewAgent v0.4.0 开发复盘

> 从 v0.3.0（665 个测试、8 条内置命令、npm 停在 0.2.0）到 v0.4.0（797 个测试、P2 五项扩展点、npm 0.4.0 + provenance + GitHub Release）的完整记录。
> 写作时间：2026-12-15 ｜ 对应提交：`main@42db387`（tag `v0.4.0` = `acb3693`，其后 6 个提交是文档/CI 收尾，不计入 v0.4.0 本身）｜ 对应版本：`mewagent@0.4.0`（npm 已发布）

---

## 0. 阅读指南

### 0.1 这份文档是什么
这是 v0.4 阶段的"项目复盘"，不是 API 文档，也不是教程。它回答四个问题：

1. **结果**：v0.4 做成了什么，和 v0.3 比多了什么。
2. **过程**：这 3 个活跃日、17 个会话、16 个任务是怎么排、怎么做的。
3. **理由**：几个关键设计（尤其是信任模型与 SubAgent 契约）为什么这样选，踩过哪些坑。
4. **复现**：如果重来一次，按什么顺序能再做出来。

配套文档：

| 想了解 | 看哪里 |
|---|---|
| 当前状态、下一步、待用户项 | `STATUS.md` |
| v0.4 方案、边界、D1–D10、排期 | `docs/v0.4/plan.md` |
| 任务与验收证据 | `docs/v0.4/tasks.md`、`docs/v0.4/acceptance/` |
| 每个 task 怎么测 | `docs/v0.4/testing.md` |
| 执行规范 / 发布清单 | `docs/v0.4/playbook.md`、`docs/v0.4/checklist.md` |
| B 级手工项与操作剧本 | `docs/v0.4/acceptance/B-items.md`、`B-items-manual.md` |
| 两份 ADR（子代理契约、扩展信任） | `docs/adr/0002-subagent-contract.md`、`docs/adr/0003-extension-trust.md` |
| 历史会话交接 | `HANDOFF.md` §7 会话 89–105 |

### 0.2 三种读法
- **30 分钟版**：§1（结果）、§4.2（测试曲线）、§5.7（发布排障）、§9.7（材料矛盾）。
- **2 小时版**：§1–§9 顺序读，跳过附录。
- **准备复现**：先读 §3（怎么规划）、§5（每阶段做了什么）、§10（复现路线），再按 §10 的命令动手。

### 0.3 口径说明
- **会话编号**沿用 `HANDOFF.md` §7 的 89–105，共 17 个；**task 编号**为 V4-x-y；**阶段 tag** 为 `v0.4-s1`…`v0.4-s4` 与 `v0.4.0`。
- 数据截至 2026-12-15，来源为本地 `git`、`npm test`、`npm pack`、npm registry 与仓库内验收文档；"约"表示取整或估算。
- `v0.4.0` tag 指向发布提交 `acb3693`（12-08 14:09）；`main@42db387` 比它多 6 个提交，全部是发布后的文档/CI 收尾。**本文的"v0.4.0 提交数 23"是 `git rev-list --count v0.3.0..v0.4.0`，不含这 6 个。**
- `v0.4-s1`–`s4` 在 12-05/12-06 只打在本地，12-08 由用户连同 `main`、`v0.4.0` 一起推送；除非特别说明，文中不区分本地/远端 tag。
- 文档之间数字或说法不一致时，以 `git`、测试、代码与最终发布记录为准，集中列在 §9.7；**"记录中未见"表示材料里没有可核对的信息，不做推测**。费用只记录能确认的部分：A 级本地自动化 **$0**；B 级真实 API 由用户执行，材料中未见金额。发布状态以 2026-12-15 为准：0.4.0 已发布、0.3.0 未发布，之后的变化记录中未见。

---

## 1. 结果速览

### 1.1 一句话
v0.4 把 MewAgent 从"能日常用的个人 Agent"推进到"**能按自己的习惯扩展**"：在不改 `src/types.ts`、不加一个依赖、项目级扩展默认关闭的前提下，交付了自定义命令、Skill、Hook、SubAgent、Plan 模式五个扩展点，并把发布链路升级为 npm Trusted Publishing（OIDC + provenance）自动发布。

### 1.2 关键数字

| 指标 | v0.3.0（起点） | v0.4.0（终点） | 变化 |
|---|---:|---:|---:|
| 版本 / 发布 | 0.3.0，未发 npm（Trusted Publisher 未配置） | **0.4.0，已发 npm + provenance + GitHub Release** | — |
| 测试数 | 665（664 pass + 1 skip，26 suites） | **797（796 pass + 1 skip，35 suites）** | +132 |
| 测试文件 | 55 个 `*.test.ts` | 64 个（`tests/` 共 68 个文件） | +9 |
| `src/` 规模 | 53 文件 / 12,441 行 | **63 文件 / 14,602 行** | +10 / +2,161 |
| `tests/` 规模 | 55 文件 / 11,996 行 | **64 文件 / 13,864 行** | +9 / +1,868 |
| 运行依赖 / 开发依赖 | 4 / 4 | 4 / 4（**0 新依赖**） | 0 |
| `src/types.ts` | 126 行 | 126 行（`git diff` 0 行） | 0 |
| 内置命令 / 工具 | 8 条 / 6 个 | 10 条 / 7 个（新增 `subagent`） | +2 / +1 |
| 任务数 | — | **16**（V4-0-1 … V4-6-1） | — |
| 会话数 | — | **17**（第 89–105 个） | — |
| 提交数 | — | **23**（`v0.3.0..v0.4.0`）+ 6 个 tag 后收尾 | — |
| PR 数 | 28（v0.2） | **0**（`gh` 401，本地 squash） | — |
| npm 包体积 | 111 files / 210.9 kB | **131 files / 251.6 kB** | +20 / +40.7 kB |
| 开发跨度 | — | **3 个活跃日**（12-05、12-06、12-08） | — |

### 1.3 五个交付 + 一条发布链路

| # | 交付 | 最小可用定义 | 入口 / 开关 |
|---|---|---|---|
| 1 | 自定义命令 | 把常用 prompt 存成 `~/.mewcode/commands/<name>.md`，输入 `/<name> ...` 展开**一次**发给模型 | 用户级默认启用；项目级需 `MEWCODE_PROJECT_COMMANDS=1`；`MEWCODE_COMMANDS=0` 全关 |
| 2 | Skill | 激活 `SKILL.md` 后把正文作为"当前技能"注入系统提示 | `/skill`、`/skill <name>`、`/skill off`；项目级需 `MEWCODE_PROJECT_SKILLS=1`；`MEWCODE_SKILLS=0` |
| 3 | Hook | 在会话/工具前后跑用户命令；`before_tool` 退出码 2 可拦截工具 | `~/.mewcode/hooks.json`；项目级需 `MEWCODE_PROJECT_HOOKS=1`；`MEWCODE_HOOKS=0` |
| 4 | SubAgent | 只读子代理在隔离上下文里研究并把结论带回，用量计入 `/cost` | 新工具 `subagent`；`readOnly`；`maxSteps` 1–15（默认 10） |
| 5 | Plan 模式 | `/plan` 后只读调查，写操作被闸门**直接拒绝**（不弹审批），退出后恢复 | `/plan`、`/plan on`、`/plan off`；状态行 `[计划模式]` |
| + | 发布链路 | 推 `vX.Y.Z` tag 自动 typecheck/test/build/pack → npm publish（provenance）→ GitHub Release | `release.yml`；手动 `publish=true` / `diagnose=true` |

### 1.4 五条结论
1. **高风险功能先写 ADR，实现期几乎零返工**：ADR-0002（子代理契约）与 ADR-0003（扩展信任模型）在实现期一次都没被推翻；"先定失败语义、再写代码"在 v0.4 再次成立。
2. **"零契约改动"可以被工程化保证**：冻结 `src/types.ts`，用回调（`onProgress`/`onUsage`）、工具子类（`HookedToolRegistry`）、纯函数包装（`createPlanModeGate`）把五个功能接进去；代价是子代理看不到中间过程、Plan 不能持久化——边界提前写清，后面就不纠结。
3. **拖时间的不是功能代码，是验收与发布**：`/compact` 竞态、PowerShell BOM、B 级手工项口径、Trusted Publishing 三次排障、发布后回填，占了 12-08 的大半。
4. **计划与实际的差距在"会话数"与"文档对账"**：16 个 task 零增减、3 个活跃日与计划一致，但实际 17 个会话（计划 12–15）、源码 +2,161 行（计划约 +1,100），并有 4 项计划外修复；文档里的 tag 表、提交数、`maxSteps` 上限、checklist 计数出现 5 处以上漂移，说明"文档多"之后必须配一次收尾对账。
5. **发布链路本身就是作品**：从 v0.2 的"用户手动 `npm publish` + 2FA"升级到 OIDC + provenance + GitHub Release；第一次真跑踩了 2 个平台配置坑，最后留下 `diagnose=true` 诊断开关与"维护者发布"文档，排障可复现。

---

## 2. 起点与目标

### 2.1 v0.3.0 交出来的东西
v0.3 完成时（tag `v0.3.0` = `4d9e344`，2026-12-04 22:39）：

- **665 个测试**（664 pass + 1 skip，26 suites）；`src/` 53 文件 / 12,441 行；`tests/` 55 文件 / 11,996 行；tarball 111 files / 210.9 kB。
- 8 条内置命令（`/help`、`/clear`、`/model`、`/cost`、`/compact`、`/init`、`/memory`、`/mcp`）；6 个内置工具 + MCP 工具；4 个运行依赖；`src/types.ts` 126 行、8 个核心类型。
- v0.3 新增：压缩状态与 `/compact`、会话记忆 `/memory`、远程 MCP、工具输出脱敏/安全回归、`release.yml`、CHANGELOG。
- 遗留：**v0.3.0 没发上 npm**——Release run `47481788516` 卡在 Trusted Publisher 未配置（`ENEEDAUTH`），npm `latest` 仍是 0.2.0；阶段 tag 已推。`STATUS.md` 里还有 v0.3 的真实远端 MCP、HF-2/HF-3 等 B 级项待用户。

### 2.2 用户为什么在 v0.4 选 P2 五项扩展点
2026-12-05，用户在 v0.3 收尾后给出方向：**"v0.3 开发内容已完成，接下来做 P2 的内容"**（`HANDOFF.md` 会话 89）。"P2"指 `MewCode-TS实施方案.md` §4 的个人版增强项 #14–#18：自定义命令、Skill、Hook、SubAgent、Plan 模式。为什么是这五项（材料逻辑 + 复盘归纳）：

- v0.2、v0.3 把底座补齐了：LLM 压缩、多会话、Slash、MCP、记忆、安全回归、发布流水线；下一步不是再加"大功能"，而是让用户能**用自己的方式使用和约束 Agent**——这就是"扩展点"。
- 五项各自独立、可分阶段验收，且都能在"不改契约、不加依赖、默认关闭"的约束下落地；Agent Teams、Git Worktree、GUI、多模态、技能/钩子市场都不在这一版（§3.1 不做清单）。
- 顺序按风险与依赖排：命令、Skill 在 prompt 层（风险最低）→ Hook 触达执行层 → SubAgent 涉及隔离与成本 → Plan 模式最后做，因为它要包住工具执行入口。

### 2.3 约束条件
- **契约冻结**：`src/types.ts` 零改动；不新增 `AgentEvent`、不改 `LlmClient`/`Gate`；改契约必须先改方案、`docs/spec.md` 并在 `HANDOFF.md` 说明。
- **零新依赖**：不引模板引擎、YAML 库、校验库；frontmatter 用最小正则解析，Hook 用 `child_process.spawn`。
- **扩展信任模型**：用户级扩展默认可用；项目级 `.mewcode/` 默认不读，必须显式开 `MEWCODE_PROJECT_*` 且启动时警告。
- **成本与权限边界**：子代理成本可见、可控；Plan 模式不靠提示词而是闸门；Hook 失败只降级、不阻断；`bash` 在计划模式下全禁。
- **不破坏 v0.3**：v0.1 330 + v0.2 499 + v0.3 665 的用例继续全绿；旧会话、旧配置、旧命令语义不变；`src/types.ts` 与 v0.3.0 逐字节一致。
- **Windows 本机**：PowerShell 5.1、Windows Terminal、`gh` 401、代理 7890；发布 workflow 跑 Ubuntu + Node 22。
- **发布必须真实验证 / 流程**：不只是 `npm pack` 能过，而是 npm registry 上能 `npx mewagent@0.4.0` 跑起来、provenance 可查、GitHub Release 存在；一次只做一个 task，`v4/<task-id>-<slug>` 分支，A 级全绿 + 阶段验收才打 tag，证据进 `spikes/.out/v4-*` 与验收/任务文档。

### 2.4 六条成功标准（动手前写进 plan §2.3）
1. `npm run typecheck` 0 错误；`npm test` 全绿且 ≥ v0.3 的 665；`npm run build` 0 错误。
2. 五个扩展点都有 A 级验收证据（自动化），B 级手工项有记录；未执行的标 `⏳`，不假称完成。
3. `src/types.ts` 与 v0.3.0 逐字节一致；运行依赖与开发依赖数量不变。
4. 项目级扩展默认不加载有单测证明；三个 `MEWCODE_PROJECT_*` 开关各有"不开/开"的行为与失败路径。
5. 发布前 `checklist.md` 44 项逐项核对（B 级 `⏳` 单列，不阻塞阶段 tag；发布前要求收口）。
6. 回滚锚点 v0.3.0 不动；tag `v0.4.0` 指向验收提交；`release.yml` 对阶段 tag 不误发。

---

## 3. 规划

### 3.1 先定边界：做什么、不做什么
**做（五项扩展点）**：

| 能力 | 最小可用定义 | 主要落点 |
|---|---|---|
| 自定义命令 | Markdown + 最小 frontmatter；`$ARGUMENTS`/`$1`–`$9`/无占位符追加；只展开一次 | `src/commands/custom.ts` |
| Skill | `SKILL.md`；会话级激活；注入系统提示；每轮重读；8KB 截断 | `src/context/skills.ts` |
| Hook | 四类事件；`before_tool` 退出码 2 拦截；其它失败降级；无配置零开销 | `src/hooks/config.ts`、`runner.ts`、`src/tools/hooked-registry.ts` |
| SubAgent | 只读工具；深度 1；1–15 步；结论 + 成本回传；不压缩 | `src/tools/subagent.ts` |
| Plan 模式 | gate 层拦截写操作；不弹审批直接拒绝；会话级开关；状态行提示 | `src/agent/plan-mode.ts`、`src/agent/prompt.ts` |

**不做（10 项，写进 plan §4）**：Agent Teams、Git Worktree、把 MewAgent 当 MCP server、桌面 GUI / OpenTUI、多模态、跨机同步、技能/钩子市场与安装器、命令递归/嵌套、给模型暴露"加载技能"工具、多模型路由。"不做清单"的作用和 v0.2 一样：防止执行到一半被新想法带偏。v0.4 执行中确实没有新增范围；唯一超出"五件事"的是发布排障与 B 级文档，属于收尾而非功能。

### 3.2 文档先行：六件套 + 两份 ADR + 一个入口
规划先于代码：12-05 13:21 一次性提交 `eb17066`，内容只有文档和任务板，没有功能代码。

| 文档 | 回答的问题 | 体量 |
|---|---|---|
| `docs/v0.4/README.md` + `plan.md` | 入口（范围、文档地图、阶段与 tag）；为什么做、做到什么程度、D1–D10、架构、风险、排期 | 70 + 328 行 |
| `docs/v0.4/tasks.md` | 16 个 task、依赖、验收要点；完成后回填证据 | 规划时 59 行 → 完成时 190 行 |
| `docs/v0.4/testing.md` | 每个 task 的 A/B/C 测试步骤、环境变量、回归表 | 233 行 |
| `docs/v0.4/playbook.md` | 单人 + 单模型怎么开会话、提交、停止、回滚 | 97 行 |
| `docs/v0.4/checklist.md` | 发布前 44 项逐条勾 | 102 行 |
| `docs/adr/0002-subagent-contract.md` + `0003-extension-trust.md` | 子代理的进度/成本/递归/权限；三类扩展的信任模型、开关、语法、上限、退出码 | 78 + 85 行 |

这套文档的价值不在"好看"，而在于**每个会话开场不用重新想"我是谁、该做什么、做到什么算完"**：读 HANDOFF 上次交接 + 当前 task + testing 小节，就能开工。

### 3.3 任务拆解：7 个阶段、16 个任务、5 个 tag

| 阶段 | 任务 | 产物 | 里程碑 |
|---|---|---|---|
| V4-0 规划与 ADR | V4-0-1 边界/任务板/两份 ADR | `docs/v0.4/`、`docs/adr/0002`、`0003` | 提交 `eb17066` |
| V4-1 自定义命令 | V4-1-1 加载与展开、V4-1-2 接线与验收（+ 计划外 `/compact` 竞态修复） | `src/commands/custom.ts`、App 接线 | 并入 s1 |
| V4-2 Skill | V4-2-1 加载与 prompt、V4-2-2 `/skill` 与状态行、V4-2-3 阶段验收 | `src/context/skills.ts`、`src/ui/skill-status.ts` | tag `v0.4-s1` |
| V4-3 Hook | V4-3-1 配置与执行器、V4-3-2 注册表包装与接线、V4-3-3 阶段验收 | `src/hooks/*`、`src/tools/hooked-registry.ts`、`src/ui/hook-status.ts` | tag `v0.4-s2` |
| V4-4 SubAgent | V4-4-1 工具、V4-4-2 接线/进度/成本 + `/cost` 明细、V4-4-3 阶段验收 | `src/tools/subagent.ts`、`src/ui/subagent-status.ts` | tag `v0.4-s3` |
| V4-5 Plan 模式 | V4-5-1 控制器/prompt/命令 + BOM、V4-5-2 闸门包装、V4-5-3 阶段验收 | `src/agent/plan-mode.ts`、`src/agent/prompt.ts` | tag `v0.4-s4` |
| V4-6 验收与发布 | V4-6-1 release candidate + 发布 | 版本 0.4.0、CHANGELOG、验收记录、release | tag `v0.4.0` |

计划外工作（不新增 task，挂进现有任务）：`/compact` 竞态修复（会话 91，挂 V4-1-2）、BOM 兼容（会话 101，挂 V4-5-1）、B 级总表/操作剧本（会话 101 前后）、发布诊断开关与临时诊断 workflow（会话 105）。任务粒度原则沿用 v0.2：单个 task 改 1–3 个文件、一个会话能收口、有独立验收点。

### 3.4 十条关键决策（D1–D10，白话版）

| 编号 | 决策 | 理由 |
|---|---|---|
| D1 | 用户级命令/Skill/Hook 默认启用；项目级默认关闭，只有 `MEWCODE_PROJECT_*` 开时才读，并在启动时提示 | 用户目录是"我写的"，仓库可能是 clone 来的；信任边界要 Default Deny |
| D2 | 不新增 `AgentEvent`、不改 `LlmClient`/`Gate`；子代理用回调 + 工具子类，Plan 用 gate 纯函数包装 | 契约冻结比"表达力"重要，零改动可验证、可回滚 |
| D3 | 命令只展开一次、语法最小（`$ARGUMENTS`、`$1`–`$9`、无占位符追加）；内置命令优先；同名跳过并提示；项目级覆盖用户级并提示 | 防二次解析/注入；不引模板引擎 |
| D4 | Skill 会话级显式激活、每轮重读、注入系统提示；正文 ≤8KB（按字符），超限截断并提示一次；不持久化 | 不让 prompt 悄悄膨胀；用户改文件下一轮即生效 |
| D5 | Hook 退出码 2 = 拦截 `before_tool`；其它非零/超时只告警；`after_tool` 失败不阻断；子代理内部工具不套 Hook | Hook 是增强不是关键路径，失败要降级；同一次调用不拦两次 |
| D6 | SubAgent 深度 1、只读、不压缩、步数 1–15（默认 10）、成本经 `onUsage` 回传、单次 >40k token 提示、结果 30KB 截断 | 防递归、控成本、主上下文不被污染 |
| D7 | Plan 模式在 gate 层强制、不靠提示词；不绑 Shift+Tab；不持久化；`bash` 整体拒绝 | 安全边界要可验收；提示词只负责"告知" |
| D8 | 0 新依赖；frontmatter 最小正则解析；不引 YAML/模板/校验库 | 体积、供应链与可审计性 |
| D9 | 子代理内部工具不套 Hook | 避免同一调用被拦两次与递归；代价是子代理绕过 Hook，写进 ADR 与验收记录 |
| D10 | 发布沿用 `release.yml` + npm Trusted Publishing（OIDC + provenance），不放 `NPM_TOKEN` | v0.3 已铺好流水线；零长期密钥 |

这十条在实现前写死，执行中只在确有需要时补 ADR，不临时改方向；实际执行中 D1–D10 全部保留，没有推翻。

### 3.5 两份 ADR 的作用
- **ADR-0002（子代理契约）**把四个会在实现时打架的问题提前定了：① 进度/用量怎么给 UI（`onProgress`/`onUsage` 回调，不新增事件，子代理内部 emit 全部丢弃）；② 如何防递归（构造期从 `baseTools` 裁掉 `subagent`，深度 1，不靠 prompt）；③ 给什么权限（工具 `readOnly: true`，但内部每次调用都过父级 gate，写操作仍需审批/拒绝）；④ 结果与成本怎么回（`ok: true` + 结束原因 + 30KB 截断 + 超 40k token 提示，用量累加到 `/cost`）。它还写明了被否决的替代方案与负面后果——**"主历史看不到子代理中间步骤""没有并发上限"是事先接受的代价，不是后来发现的缺陷**。
- **ADR-0003（扩展信任模型）**把"谁有权扩展 Agent"定死：用户级默认开、项目级默认关 + 显式开关 + 启动警告；扩展内容语法与上限（命令 8KB/字节、技能 8KB/字符、Hook 输出 2KB、超时默认 5s/上限 120s、Hook 配置 64 条/64KB、名称 `^[a-z][a-z0-9_-]{0,31}$`）；Hook 只通过 stdin 收 `{event, tool:{name,arguments}, result?}`，不传 API key；退出码语义（2 拦截、其它降级）。
- 两份 ADR 的共同点：**先写"失败/被滥用时会发生什么"，再写正常路径**。这让验收文档里的失败路径不是临时凑的，而是从 ADR 里逐条落下来的。

### 3.6 计划 vs 实际

| 维度 | 计划 | 实际 | 差异原因 |
|---|---|---|---|
| 任务数 | 16 | 16（零增减） | 计划外修复挂进现有 task，不新增任务 |
| 会话数 | 12–15 | **17**（12-05 6 个、12-06 6 个、12-08 5 个） | 排障、B 级文档、验收写作用了额外会话 |
| 工期 | 12-05 规划、12-06 开发、12-08 发布 | 3 个活跃日一致，但 12-05 一天做完了 V4-0–V4-2（含 s1） | 任务粒度小 + 流程成熟 |
| 源码 / 测试行数 | 约 +1,100 / +900（plan §7） | **+2,161 / +1,868** | 失败路径、验收脚本、BOM 与成本明细把量推高 |
| tarball | +15–25 kB | 111 files/210.9 kB → 131 files/251.6 kB（**+40.7 kB**） | 10 个新模块 + sourcemap；发布候选未把体积列为阻塞 |
| 发布 | 沿用 Trusted Publishing，推 tag 自动发 | **3 次 run、2 次 npm 配置修正**才成功 | 见 §5.7 |
| PR / 合并 | 按 v0.2 惯例建 PR | **0 PR**，本地 squash | `gh` 401；用户手动推送 |
| 计划外 | — | 4 项：`/compact` 竞态、BOM、B-items 文档、发布诊断 | 都不新增 task |

---

## 4. 执行全景

### 4.1 时间线

| 时间 | 发生了什么 | 会话 |
|---|---|---|
| 12-05 13:21 | 规划文档入库（V4-0-1，`eb17066`）：`docs/v0.4/` 六件套 + ADR-0002/0003 | 89 |
| 12-05 13:28–17:00 | V4-1 自定义命令（`067240b`）＋项目级目录提示修复（`377ba11`） | 90 |
| 12-05 17:08 | `/compact` 竞态修复（`43fe8c0`）；测试 685 → 687 | 91 |
| 12-05 17:12–17:45 | V4-2 Skill 加载（`e95ee1f`）、`/skill` 与状态行（`d76fba7`）、s1 验收（`a3514a8`，tag `v0.4-s1`）、手工剧本（`ef1cc2e`） | 92–94 |
| 12-06 19:15–19:44 | V4-3 Hook 配置/执行器（`1836dab`）、注册表包装（`e834156`）、s2 验收（`c1d02a4`，tag `v0.4-s2`） | 95–97 |
| 12-06 19:49–20:10 | V4-4 subagent 工具（`82a1978`）、接线/进度/成本（`585857b`）、`/cost` 子代理明细（`2995510`）、s3 验收（`18cc54e`，tag `v0.4-s3`） | 98–100 |
| 12-08 12:57–13:58 | B 级总表（`24821c7`）、操作剧本（`075a46b`）、BOM 修复（`181fde6`）；V4-5 Plan 控制器/prompt/命令（`cd923d8`）、闸门包装（`727d17a`）、s4 验收（`4e479c4`，tag `v0.4-s4`） | 101–103 |
| 12-08 14:03–19:32 | B18/B19 记录（`d26ec32`）、发布提交与 tag `v0.4.0`（`acb3693`）、`8af0aa2`；用户推送 main + 5 个 tag；三次排障（`0628f3d`、`7851a7c`、`e3a101a`）；发布回填（`8be5bc9`）；删临时 workflow（`42db387`） | 104–105 |

### 4.2 测试增长曲线

| 节点 | 测试数 | suites | 增量 / 说明 |
|---|---:|---:|---|
| v0.3.0 基线 | 665 | 26 | 664 pass + 1 skip |
| V4-1-2 自定义命令 | 685 | — | +20；V4-1-1 即到此数 |
| `/compact` 竞态修复（计划外） | 687 | — | +2 并发用例 |
| V4-2-1 Skill 加载 / prompt | 703 | — | +16 |
| V4-2-2 `/skill` 与状态行 | 717 | 27 | +14；s1 验收 |
| V4-3-1 Hook 配置 / 执行器 | 737 | — | +20 |
| V4-3-2 HookedToolRegistry | 747 | 31 | +10；s2 验收 |
| V4-4-1 subagent 工具 | 763 | 31 | +16 |
| V4-4-2 接线/进度/成本 + `/cost` 明细 | 771 → 774 | 31 | +11（+8、+3）；s3 验收 |
| V4-5-1 Plan 控制器 / prompt / 命令 + BOM | 789 | 34 | +15（含 BOM 3 例） |
| V4-5-2 Plan 闸门包装 | 797 | 35 | +8；s4 验收 |
| V4-5-3 / V4-6-1 | 797 | 35 | 验收与发布不改代码；最终 796 pass + 1 skip |

曲线形状与 v0.2 一样重要：**每个 task 都让测试数增长**，没有"只写代码不写测试"的任务；每个 task 至少一个失败路径。12-05 一天 +52（665→717），12-06 一天 +57（717→774），12-08 +23（774→797）。

### 4.3 一个标准会话怎么走

```
1. 读 HANDOFF §7 上次交接 + STATUS + docs/v0.4/tasks.md 当前 task + testing.md 对应小节
2. 开工核对：git status / 当前分支 / 基线 npm test（应为 665+ 全绿）
3. 建分支 v4/<task-id>-<slug>（纯文档小改可直接在 main）
4. 实现 → typecheck → 定向测试 → 全量 npm test → 手工 A/B 验收 → 写证据到 spikes/.out/v4-*/
5. 本地 squash 进 main（v0.4 期间 gh 401，没有 PR；正常应走 PR + CI）
6. 回填 tasks.md 证据块 + HANDOFF §7 + STATUS；阶段验收通过后打本地 tag
7. 发布日：用户推送 main + 5 个 tag → release.yml → 失败先 diagnose → 回填发布记录/checklist/B-items
```

会话结束前必须回填三样：**提交哈希、测试数、遗留问题**；发布相关会话再加一样：**哪些是用户动作、哪些还要回填**。

### 4.4 提交与 PR 节奏
- `v0.3.0..v0.4.0` 共 **23 个提交**，阶段分布：V4-0 1 个、V4-1 3 个、V4-2 4 个、V4-3 3 个、V4-4 4 个、V4-5 7 个、V4-6 1 个；tag 后收尾 6 个（`8af0aa2`、`0628f3d`、`7851a7c`、`e3a101a`、`8be5bc9`、`42db387`）。
- **0 个 PR**。v0.2 时期 `gh` 可写、每个 task 一个 PR；v0.4 期间 `gh` token 过期（`gh auth status` 401），`STATUS.md` 记录"当前用 Git Credential Manager 的 token 代替"，但 `gh` 本身不可用，于是回到"本地 squash 进 main + 阶段 tag 只在本地 + 发布日用户批量推送"的模式。风险是"合并无人复核"；缓解是 AI 自查、用户 review 与发布日 release run 的 CI。
- 分支仍按 playbook 命名：14 个 `v4/*` 分支（含 `v4/fix-compact-race`、`v4/fix-config-bom` 两个修复分支），squash 后保留；加上 11 个 v3 旧分支，本地共 25 个分支待用户清理（`git push --delete` / `git branch -D` 被策略层拦截）。
- 阶段 tag 的时间差：`v0.4-s1`（12-05 17:28）、`v0.4-s2`（12-06 19:44）、`v0.4-s3`（12-06 20:10）、`v0.4-s4`（12-08 13:58）、`v0.4.0`（12-08 14:09）全部在 12-08 才推到远端。好处是"没有 PR 也能按阶段回滚"；代价是发布失败只能靠本地自查兜底。

### 4.5 五个转折点
1. **`/compact` 异步竞态（会话 91，计划外）**：用户 review 的 `/review` 输出把"压缩进行中提交普通消息"判为"必须修"。修复把"入口按阶段分流 + `historyVersionRef` 版本比对 + `commandAbortRef` 中止信号"补上，并加 2 个并发用例（685→687）。教训：**并发状态要由"阶段 + 版本 + 中止信号"三件套守卫**，一个布尔量不够。
2. **会话 100 的"假验收"**：自检发现脚本虽然打印了"完成"，但 `v0.4-s3.md` 没写进仓库、tag 已经打了；重做 tag 到 `18cc54e`。教训：**退出码 0 不等于交付物存在**，验收提交前要检查 `git show --stat` 是否包含 acceptance 文档与回填。
3. **PowerShell BOM（会话 101）**：`Set-Content -Encoding UTF8` 写出 UTF-8 with BOM，`JSON.parse` 读取 `hooks.json`/`mcp.json` 失败；`181fde6` 在 `config.ts` 统一 `stripBom`，并加 3 个测试。教训：**Windows 下"写配置文件"也是被测路径**。
4. **Trusted Publishing 三次排障（会话 105）**：`ENEEDAUTH` → 诊断拿到 404（TP 的 owner 填了邮箱）→ 403（只勾了 stage publish）→ 第 3 次成功。留下 `diagnose=true` 诊断开关、README"维护者发布"表与排障表。教训：**外部平台配置错误不要猜，做最小诊断探针**。
5. **B 级真实 API 验收与 mock 的边界（12-08）**：mock 是固定两轮脚本（读 README + 总结），不发写调用，因此"模型能否读懂拒绝理由"只能真实 API 验证；用户完成 B18/B19 并回填。教训：**mock 能验接线，验不了模型行为；B 级项要写清"为什么 mock 不够"**。

### 4.6 协作模式
- **用户**是产品负责人 + 最终验收人 + 发布执行人：拍板"做 P2"、review `/compact` 竞态、在真实 API 下跑 B 级、修复 npm Trusted Publisher 配置、推送 main + tag、手动发 v0.3.0（待办）。
- **AI** 是规划者 + 实现者 + 验收记录者 + 排障者：写六件套/ADR、实现 10 个新模块、补测试、写验收与 B-items 总表、用 `gh run view` 只读排查发布；发布期间不碰 npm 配置（用户操作），只改工作流与文档。
- 决策在文档里：用户的一句话（"做 P2 的内容"）被翻译成 16 个 task、44 项 checklist、6 条成功标准与两份 ADR；执行期没有出现"方向性返工"。

---

## 5. 逐阶段复盘

### 5.1 V4-0 规划与 ADR（1 个 task）
**做了什么**：12-05 13:21 提交 `eb17066`，只有文档与任务板：`docs/v0.4/` 六件套、`docs/adr/0002-subagent-contract.md`、`docs/adr/0003-extension-trust.md`、16 个 task、5 个阶段 tag 计划。规划把"做 P2 的内容"翻译成 7 个阶段、16 个 task、44 项 checklist、6 条成功标准。
**为什么**：五项扩展里，Hook 能执行任意命令、SubAgent 会花钱、Plan 要拦写操作——三个都碰安全/成本边界；先把"失败时怎么办"写进 ADR，再写代码。约束中最硬的三条：`src/types.ts` 零改动、0 新依赖、项目级默认关闭。
**验收与问题**：`npm run typecheck` 0 错；`npm test` 基线 665 全绿；文档相对链接检查；用户确认范围；V4-0-1 的证据就是 665 基线 + 文档入库。问题：计划估 12–15 会话，实际 17；plan §7 把 V4-1/V4-2 的任务数写成 3/2（实际 2/3）；v0.3 tarball 在 plan 里写 216.8KB、在 `v0.3.0-final.md` 里是 210.9 kB。都不影响执行，但提醒"文档也会抄错"，需要收尾对账。
**经验**：**规划阶段的产出不是"计划"，而是"约束 + 验收口径 + 失败语义"**。v0.4 的两份 ADR 在实现期一次都没被推翻，省掉了"做到一半改契约/改信任模型"的大返工。

### 5.2 V4-1 自定义命令（2 个 task + 1 个计划外修复；665 → 685 → 687）
**做了什么**：`src/commands/custom.ts`（加载/解析/展开/notice）；用户级 `~/.mewcode/commands/*.md` 默认启用，项目级 `.mewcode/commands/*.md` 需 `MEWCODE_PROJECT_COMMANDS=1`，`MEWCODE_COMMANDS=0` 全关；文件名 `^[a-z][a-z0-9_-]{0,31}$`；≤8KB（字节）；frontmatter 只认 `description`；`$ARGUMENTS`、`$1`–`$9`、无占位符追加；**只展开一次**；内置命令优先、同名跳过并提示；项目级覆盖用户级并给 notice；App 中展开后的文本直接入队 `runTurn`，不再走 slash 解析。提交 `067240b`、`377ba11`、`43fe8c0`。
**为什么**：命令的本质是"存起来的 prompt"，展开一次就交给模型；如果展开结果再被当作 slash 解析，`$ARGUMENTS` 里带 `/` 的内容就可能被二次解释成命令。内置优先是为了不让自定义命令悄悄改掉 `/help`、`/clear` 的语义。
**验收与问题**：V4-1-1/V4-1-2 定向 + 全量 685（684 pass + 1 skip）；`/help` 显示自定义命令分组；失败路径（名称非法、超 8KB、项目级未开、同名冲突）；s1 验收的 10 项 A 级（含 717 全量）覆盖最终形态。**`/compact` 异步竞态**（会话 91，计划外）：压缩进行中界面处于"正在执行命令"；此时提交普通消息若直接入队，压缩结束后的历史版本会对不上；把 slash 当普通消息又会绕过"正在执行命令"的拦截。修复：`routeSubmit` 按阶段分流（压缩中 slash 拒绝、普通消息排队），用 `historyVersionRef` 比对压缩是否改过历史，`commandAbortRef` 管 Esc/Ctrl+C 取消，`SlashContext.compact` 暴露中止信号；补 2 个并发用例（687）；B03/B04 留作真机手工验证。另一个小坑：项目级目录不存在时仍提示"需要开关"，`377ba11` 改成只在目录存在时提示。
**经验**：**"命令只展开一次"要和"入口只解析一次"一起设计**；并发状态不能只看一个布尔量；用户 review 能补上自动化测试没覆盖的竞态视角（这条修复是"用户 review → 新增用例"的典型闭环）。

### 5.3 V4-2 Skill（3 个 task，tag `v0.4-s1`；685/687 → 703 → 717）
**做了什么**：`src/context/skills.ts` + `src/ui/skill-status.ts`；`~/.mewcode/skills/<name>/SKILL.md` 默认启用，项目级 `.mewcode/skills/` 需 `MEWCODE_PROJECT_SKILLS=1`，`MEWCODE_SKILLS=0` 全关；frontmatter `name`/`description`（`description` 缺省取首行）；正文上限 8,192 **字符**，超限截断并加提示，激活时提示一次；`/skill` 列、`/skill <name>` 激活、`/skill off` 取消；`/clear` 清空；每轮重读（文件改了下一轮生效）；激活后系统提示在记忆段之后追加 `## 当前技能：<name>` + 正文；`SYSTEM_PROMPT_VERSION` 递增（当前为 4）；状态行空闲后缀 `技能: <name>`；技能不持久化、未激活不注入。提交 `e95ee1f`、`d76fba7`、`a3514a8`（tag `v0.4-s1`）；手工剧本 `ef1cc2e`。
**为什么**：Skill 是"按需切换的工作手册"，显式激活 + 每轮重读，既不会把全部技能塞进 prompt，也能在用户改文件后立刻生效；注入位置放记忆之后，是让模型先看到长期事实/记忆，再看到当前任务手册（测试里断言了顺序）。
**验收与问题**：V4-2-2 全量 717（27 suites）；s1 10 项 A 级全绿（typecheck、定向 5 文件 99/99、717、build、types 0、依赖 4/4、pack 117 files/232.5 kB、smoke、`/skill` smoke、失败路径）；B 级 5 项 ⏳；手工剧本 `v0.4-s1-manual.md` 85 行（`reply-mark` 技能、`args-probe` 命令、窄终端状态行、安全步骤）。8KB 按**字符**算而不是字节，中文技能实际字节可能超 8KB，文档风险里注明口径；项目级未开时"发现但不加载"要给出可读提示；`/skill` 与 `/clear`、`/compact` 的交互要定清（`/clear` 清空激活，`/compact` 不动技能）。
**经验**：prompt 层功能风险低、适合先做；但"注入顺序""截断口径""激活生命周期"必须写成断言，否则后面改 prompt 很容易悄悄破坏。

### 5.4 V4-3 Hook（3 个 task，tag `v0.4-s2`；717 → 737 → 747）
**做了什么**：`src/hooks/config.ts`、`src/hooks/runner.ts`、`src/tools/hooked-registry.ts`、`src/ui/hook-status.ts`；`~/.mewcode/hooks.json` 默认启用，项目级 `.mewcode/hooks.json` 需 `MEWCODE_PROJECT_HOOKS=1` 且启动时给警告，`MEWCODE_HOOKS=0` 全关且不读文件；事件 `session_start` / `before_tool` / `after_tool` / `session_end`；`match` 用正则匹配**真实工具名**（如 `write_file`，不是展示名）；`spawn`（shell）执行，stdin 传 JSON `{event, tool:{name,arguments}, result?}`，不传环境密钥；stdout/stderr 各截 2KB；默认超时 5s（`timeoutMs` 1–120000）；`before_tool` 退出码 2 = 拒绝，把 stderr（≤500 字）作为原因回填模型，工具不执行；其它非零/超时只告警；`after_tool` 失败只告警；`HookedToolRegistry extends ToolRegistry` 覆写 `run()`；无 Hook 配置时用 `withoutHooks()` 直接返回原注册表；子代理内部工具不套 Hook。提交 `1836dab`、`e834156`、`c1d02a4`（tag `v0.4-s2`）。
**为什么**：Hook 让用户把"自己的规则"插进执行链；退出码 2 是唯一能"阻止即将发生的调用"的位置，所以只给 `before_tool`；其它失败一律降级，因为 Hook 是增强、不是关键路径。`before_tool` 的拒绝理由必须回填给模型，否则模型会反复重试同一次调用。
**验收与问题**：V4-3-2 全量 747（31 suites）；定向 hooks 20/20 + registry 10/10；s2 12 项 A 级，含"零开销"验证（无配置 / 空配置 / `MEWCODE_HOOKS=0` 三种情况均 0 次 spawn，`zero_hook_no_spawn=true`）；smoke 观察到 `session_start → before_tool → after_tool → session_end` 顺序，以及"`Hook 阻止了工具 write：路径受保护`、文件未创建"；B07 ✅（真 TUI，12-06），B08–B12 等 ⏳。`match` 容易按事件名/显示名写，自查后统一为真实工具名（会话 97）；`session_*` 没有 TUI 通道，输出只进日志/stderr；模型与用户是两条反馈通道（模型看 stderr，用户看 notice/历史行），文案要一致；Windows 上超时只能 kill shell 本身，孙进程可能残留（风险已记录）；用户级默认启用是"信任用户自己"，项目级默认关是"不信任仓库"。
**经验**：**把"失败"定义成"降级"而不是"阻断"，Hook 才敢默认开着**；"零开销"不能靠推理，要用 spawn 计数断言；退出码语义要在 ADR 里写死，避免每个事件各解释一套。

### 5.5 V4-4 SubAgent（3 个 task，tag `v0.4-s3`；747 → 763 → 771 → 774）
**做了什么**：`src/tools/subagent.ts`、`src/ui/subagent-status.ts`；工具 `subagent`（`readOnly: true`），参数 `{task, maxSteps?}`（1–15，默认 10，越界夹取）；每次调用起一个嵌套 Agent Loop：`messages=[{role:"user",content:task}]`、system = 主 prompt + `## 子代理`、工具集 = `baseTools` 去掉 `subagent`（构造期裁掉，结构上到不了深度 2）、emit 全部丢弃、不传 `compress`、gate 用父级 `planAwareGate`、透传 signal 与 contextTokens；进度 start/end → 状态行"子代理运行中…"；用量 → `onUsage` 累加进 `/cost`（V4-4-2 补"其中子代理：输入 X / 输出 Y"，`/cost` 标题改"本会话累计"）；结果 `子代理完成（N 步，≈M token）：<文本>`，30KB 截断；步数用尽/中止也返回 `ok: true` 并带原因；单次 >40k token 追加提示。提交 `82a1978`、`585857b`、`2995510`、`18cc54e`（tag `v0.4-s3`）。
**为什么**：主代理做研究时最怕"读了一堆文件把上下文占满"；子代理把它隔离出去，只把结论带回来。零契约改动是硬约束：UI 只看到外层一次工具调用，子代理过程不进主历史。防递归靠结构（从 `baseTools` 裁掉 `subagent`）而不是 prompt；不传 `compress` 是为了避免一次子任务再触发一次摘要 LLM 调用。
**验收与问题**：V4-4-1 763、V4-4-2 771、`/cost` 补丁 774（31 suites）；s3 8 项 A 级全过（定向 195/195、774、types 0、pack 129 files/248.0 kB）；ADR-0002 的四个问题逐条有测试；B 级 B13–B17 ⏳（真实 API 调用、成本对账、审批来源、Esc、九条命令）。**会话 100 的"假验收"**——脚本跑完但验收文档没写进仓库，tag 却已打；自查后重做 `v0.4-s3` 到 `18cc54e`（教训：验收文档要进 `git show --stat` 检查）。**文档漂移**：s3 验收与 CHANGELOG 写 `maxSteps` 1–30、状态行"子代理运行中：<描述>"，代码/ADR/测试是 1–15 与"子代理运行中…"——以代码为准，收尾时列入待修。子代理不套 Hook（D9）是已知限制；子代理看不到中间过程、无并发上限是 ADR 里写明的代价。
**经验**：**"不改契约"能靠组合现有扩展点做到（回调 + 子类 + 闭包），但代价要提前写进 ADR**；防递归要用结构而不是提示词；文档里的常量最好由测试或单一常量源兜底，否则 1–15 会写成 1–30。

### 5.6 V4-5 Plan 模式（3 个 task，tag `v0.4-s4`；774 → 789 → 797；含 BOM 修复）
**做了什么**：`src/agent/plan-mode.ts`（控制器 + 纯函数 `createPlanModeGate`）、prompt 增加 `## 计划模式`、`/plan` / `/plan on` / `/plan off`、状态行 `[计划模式]`；`SYSTEM_PROMPT_VERSION` 到 4；`src/config.ts` 与 `src/mcp/config.ts` 加 BOM 兼容（读 `config.json`/`hooks.json`/`mcp.json` 前剥 BOM）。闸门逻辑：只读工具与 `subagent` 走原 gate（仍受路径边界/审批）；其它工具在 `ask` 之前直接拒绝，理由为"计划模式：`<tool>` 会修改文件或执行命令，已拒绝。下一步：先输出分步计划；确认后输入 /plan off 退出计划模式，再执行写操作。"；未知工具交原 gate；`bash` 在计划模式下整体拒绝；不持久化；headless 无 `/plan`（写操作本来就拒）。提交 `181fde6`（BOM）、`cd923d8`、`727d17a`、`4e479c4`（tag `v0.4-s4`）。
**为什么**：计划模式的目标是"先看、先想、别动手"。提示词只能降低模型动手的概率，硬保证必须放在工具执行入口；放在 `ask` 之前，是为了"不弹审批、直接拒绝"，否则用户每点一次拒绝等于自己当闸门。`subagent` 放行是因为它是研究工具，且内部写操作受同一 `planAwareGate` 约束，不会成为绕过通道。
**验收与问题**：V4-5-2 全量 797（35 suites）；s4 9 项 A 级全过（定向 111/111、typecheck、797、build、pack 131 files/251.6 kB、types 0、冒烟 `planPrompt=true` / `toggled=[true,false]` / `writeDenied=true` / `readAllowed=true` / `asks=0`）；10 项能力 + 4 条失败路径；B18/B19 由用户 12-08 真实 API 复验 ✅（计划模式拒写、`/plan off` 恢复、只读任务不弹审批）。**BOM**——PowerShell `Set-Content -Encoding UTF8` 会把配置文件写成 UTF-8 with BOM，`JSON.parse` 直接失败；`181fde6` 在 `config.ts` 统一剥 BOM，覆盖 3 个 JSON 配置并加 3 个测试。**mock 验不了拦截**：mock 是固定两轮脚本（`read_file README.md` + 总结文本），不会发起写调用，所以"模型是否读懂拒绝理由"只能真实 API 验证（B18/B19）；真实 API 费用材料中未见金额（A 级 $0）。`bash` 全禁（连 `git status` 也不行）是有意的保守取舍；不持久化意味着重启/`/clear` 后回普通模式。
**经验**：安全边界要做成"可单测的纯函数"（`createPlanModeGate` 可注入假 registry 直接驱动）；"不弹审批"本身是验收点（`asks=0`）；真实模型的行为验证不能拿 mock 代替，B 级项要明确"为什么 mock 不够"。

### 5.7 V4-6 验收与发布（1 个 task + 计划外发布排障；12-08 14:09–19:32）
**做了什么**：版本 `0.3.0 → 0.4.0`（`package.json` + `package-lock.json` + `tests/core.test.ts` 断言）；CHANGELOG 新增 `[0.4.0]`；`v0.4.0-release.md`、`v0.4.0-final.md`；checklist 44 项回填；`--help` 首行去掉过期"（v0.1）"；tag `v0.4.0` 指向 `acb3693`。用户推送 `main`（`8af0aa2`）与 `v0.4-s1`…`v0.4.0`。`release.yml`：guard（只有 `vX.Y.Z` 才发，阶段 tag 跳过）→ 版本与 tag 一致性 → typecheck → test → build → pack 校验（必需 4 文件、禁 `src/`/`tests/`）→ `npm publish --provenance --access public` → `gh release create`。
**排障过程（三次失败、两次配置修正，均由用户操作 npmjs.com）**：① 第 1 次 `npm publish` 报 `ENEEDAUTH`（npm 默认只打印这一句）→ 用临时 OIDC 诊断拿到注册表真实原因 `404 OIDC token exchange error - package not found`：TP 的 `Organization or user` 填成了邮箱 `zc_slack_17858645276@outlook.com`，改为 GitHub 账号 `zcslack17858645276-del`；② 第 2 次 `403 OIDC permission denied for this action`：TP 只勾了 `npm stage publish`（2026-09-03 后新建连接默认仅 stage），补勾直接 `npm publish`；③ 第 3 次成功：run `48000725185` attempt 3；provenance 签名并上 sigstore（SLSA v1、`logIndex=4298349295`）；GitHub Release `v0.4.0` 创建。过程中顺手修了 `release.yml` 两个问题：`workflow_dispatch` 传 `publish=false` 时在 tag ref 上仍会真的发布；新增 `-f diagnose=true` 诊断输入（打印 OIDC claims 与换票状态，不发布），临时诊断 workflow 用后删除（`42db387`）。
**验收与遗留**：A 级 41 项全绿；B 级 #24（五个扩展真实 API 已用）✅；`npm view mewagent version` = 0.4.0、`latest` = 0.4.0、attestations 可查、GitHub Release 可见；干净目录 `npx --yes mewagent@0.4.0 --mock --print "你好"` exit 0；release run 成功（guard → typecheck → test 797 → build → pack 校验 → publish → release）；`types.ts` diff 0；依赖 4/4；`docs/v0.4/` 相对链接 `bad_links=0`（27 份文档）。遗留：v0.3.0 仍未发（`gh run rerun 47481788516 --failed` 即可，TP 已可用；截至 12-15 记录中未见重跑结果）；`mewagent@0.0.0-stage` 待 deprecate（需 OTP）；checklist #44、§7 五项、B-items 12 ⏳ 等；本地 25 个 v3/v4 分支待用户删；`gh` token 仍 401；`README.md` 文档索引仍写 v0.4"规划完成"（未随发布更新）。
**经验**：**发布是一套需要"可预演、可诊断"的系统**，不只是 `npm publish`；平台配置错误不要猜，做最小诊断探针；发布后的回填与清理同样算交付物。

---

## 6. 机制与设计理由（如果不这样做会怎样）

### 6.1 自定义命令：只展开一次、内置优先
如果展开后的文本再被 slash 解析，`/args-probe /help` 之类的内容就会被当成命令执行，命令变成"提权"通道；如果不内置优先，用户级同名命令可能改掉 `/clear` 的行为，排障时无法解释。所以：命令展开后直接入队 `runTurn`，App 只解析一次；内置命令永远赢，同名自定义命令跳过并提示；语法只有 `$ARGUMENTS`/`$1`–`$9`/追加，不做命令调命令。代价是不能写"命令调命令"的递归，但可预测。

### 6.2 Skill：会话级显式激活 + 每轮重读 + 8KB 截断
如果自动加载所有 `SKILL.md`，prompt 会随技能数量膨胀，每次对话都带一堆无关手册；如果缓存不重读，用户改完技能要重启才生效；如果不截断，一篇长文档能把上下文吃光。所以：`/skill <name>` 显式激活、每轮重读、注在记忆段之后、8KB 截断并提示一次、不持久化。代价是用户得记得激活，且重启/`/clear` 后要重新 `/skill`。

### 6.3 Hook：退出码 2 才拦截，其余失败降级；不进子代理
如果任意 Hook 失败都阻断工具，一个写错的脚本会让整个 Agent 不可用；如果 `after_tool` 也能否决，工具已经执行完了，否决没有意义、只会让模型困惑；如果子代理内部再套 Hook，同一次写会被拦两次，并可能递归触发 Hook 自身。所以：退出码 2 只在 `before_tool` 表示"阻止即将发生的调用"，拒绝理由回填模型；其它情况只告警；子代理内部工具不套 Hook（D9，写进 ADR 与验收记录）。代价是子代理绕过 Hook，但子代理本身只读，影响可控。

### 6.4 SubAgent：零契约改动 + 结构防递归 + 成本回传
如果为子代理新增 `AgentEvent` 或改 `LlmClient`，`src/types.ts` 的冻结就被打破，UI、测试、v0.3 兼容都要跟着审；如果只靠 prompt 说"不要派发子代理"，模型仍可能递归调用；如果不把子代理用量计入 `/cost`，成本会"消失"；如果给子代理传 `compress`，一次子任务会再触发一次摘要 LLM 调用。所以：回调 + 子类 + 闭包组合；构造期裁掉 `subagent`；`onUsage` 累加；不传 `compress`；`ok: true` 带结束原因。代价是主历史看不到子代理中间步骤（只有外层工具调用与结论），也没有并发上限——这两条写进了 ADR-0002 的负面后果。

### 6.5 Plan 模式：在 gate 层强制、不弹审批直接拒绝
如果只写 prompt，模型仍可能尝试写文件；如果把拒绝交给审批，用户每点一次"拒绝"才拦一次，安全边界变成人工操作；如果让子代理走原 gate，子代理就能绕过计划模式。所以：`createPlanModeGate` 包住 `Gate`，非只读工具在 `ask` 之前直接拒绝，理由带"下一步"；`subagent` 放行但内部用同一个 `planAwareGate`；`bash` 整体拒绝（无法可靠判断任意 shell 是否只读）。代价：计划模式下连 `git status` 都不能跑；不持久化；headless 没有 `/plan`。

### 6.6 扩展信任模型：用户级默认开、项目级默认关、内容有上限、不传密钥
如果项目级 `.mewcode/` 默认生效，clone 一个陌生仓库就可能让它的 Hook 在你机器上执行命令、让它的命令/技能改写模型行为——这是供应链攻击面；如果用户级也默认关，扩展点等于"默认不可用"。所以：用户目录（"我写的"）默认开；项目目录（"仓库带的"）默认关 + `MEWCODE_PROJECT_*` 显式开关 + 启动警告；Hook 输入只传事件/工具名/参数/结果，不带 API key；命令 8KB、技能 8KB、Hook 输出 2KB、默认 5s 超时、64 条/64KB 上限。代价：项目级扩展要用户手动开，启动时多一条警告。

### 6.7 零新依赖 + 冻结 `types.ts` + 状态行优先级
如果加一个 YAML/模板/校验库，就多一条供应链与升级负担（v0.2 为 MCP 才破例加过一个 SDK）；如果改 `types.ts`，v0.3 的 UI/测试/会话兼容都要重新审。v0.4 的 frontmatter 用最小正则解析，Hook 用 `child_process.spawn`，Plan 用纯函数包 gate——0 新依赖、0 契约改动在发布验收里都是"可验证数字"（`types-diff` 0 行、依赖 4/4）。状态行如果不定义优先级，`[计划模式]`、`技能: X`、`子代理运行中…`、审批、压缩会互相覆盖；v0.4 定了"审批 > 压缩 > 子代理 > 异步命令 > 工具运行 > 生成中 > 排队 > 就绪"，`[计划模式]`/`技能:` 作为空闲后缀，不抢主状态（s4 逐项核过）。

---

## 7. 工程方法复盘

### 7.1 什么方法起了作用

| 方法 | 具体做法 | 证据 | 可复用性 |
|---|---|---|---|
| 文档先行（六件套 + 2 ADR） | 规划日先写六件套 + 两份 ADR，再写代码 | 12-05 13:21 一次性入库 `eb17066`；执行期未改方向 | 高：每次会话开场只需读 4 份 |
| ADR 先定"失败语义" | 子代理 4 问、扩展信任模型各一份，含被否决的替代方案 | ADR-0002/0003 实现期零推翻 | 高：涉及安全/成本/契约的功能 |
| 每阶段 tag + 阶段验收 | s1–s4 + v0.4.0；tag 前跑阶段验收并留证据 | 5 个 tag 对应 5 次验收；回滚锚点清晰 | 高 |
| A/B 级分层 + B-items 总表 | A 级全自动、失败阻塞 tag；B 级手工、集中到 21 项总表 + 操作剧本 | B-items.md + B-items-manual.md；s4 的 mock 局限被明确写出 | 中：本次表与发布门槛没对齐（§9.7） |
| 失败路径测试 | 每个 task 至少一个失败路径；测试 +132 | 665→797，每个 task 都涨 | 高 |
| "零开销/零改动"用测试证明 | 无 Hook 时 0 次 spawn；`types.ts` diff 0；依赖 4/4 | `zero_hook_no_spawn=true`；release 证据 `types-diff`、`deps` | 高 |
| 真实环境/真实 API 验证 | PowerShell BOM、真 TUI、真实 API 的 B18/B19、干净目录 `npx` | `181fde6`；B18/B19 ✅；clean npx exit 0 | 高：mock 有边界 |
| 发布可诊断 + 用户 review | `diagnose=true` 只换票不发布；用户看 `/review` 指出 `/compact` 竞态 | release run attempt 3；404/403 定位；会话 91 修复 | 高 |

### 7.2 代价
- **文档量大**：plan 328 行、tasks 190 行、checklist 102 行、B-items 两件套；写与回填都花时间，且出现多处口径漂移（§9.7）。
- **无 PR**：`gh` 401 期间本地 squash，合并前没有 CI 复核；风险由"AI 自查 + 用户 review + 发布日 CI"兜底，但最终仍靠 release run 才第一次跑完整流水线。
- **3 个活跃日是"高强度连续会话"**：12-05、12-06 各 6 个会话，12-08 5 个会话；不是均匀轻松的三天。
- **B 级欠账**：真实 API / 真 TUI 的 B 项依赖用户，到发布日仍有 12 项 ⏳、2 项 ⚠️；发布门槛实际按 checklist #24 执行，没有按 B-items 全表收口。

### 7.3 如果重来会改什么
1. **发布前做一次"数字对账"**：tag→commit、提交数、`maxSteps`、状态文案、checklist 计数、tarball 基线全部用脚本或单一来源核对；本次 final 的 tag 表、22 vs 23、checklist 42/2 都是对账缺失。
2. **B 级分档**：把 B-items 拆成"发布前必须 ✅ / 发布后 24h / 后续版本"三档，checklist #24 与 B-items 门槛用同一句话，避免"两个都叫发布门槛"。
3. **常量单一来源**：文档里的 1–15/1–30、状态行文案直接引用常量名或由测试断言生成，不手抄。
4. **验收文档入库作为 tag 前置**：tag 前检查 `git show --stat` 是否含 acceptance 文档（会话 100 的坑）。
5. **无 PR 也要跑"发布等价检查"**：tag 前在本地跑 `typecheck + test + build + pack --dry-run`，别等 release run 才发现。
6. **先诊断后发布**：首次发布先跑 `diagnose=true`，再跑 `publish=true`；减少失败 run。
7. **把 v0.3.0 发布与 v0.4 解耦**：12-05 前先把 v0.3.0 补发（TP 配好后 rerun），避免"0.4.0 已发、0.3.0 还欠着"；发布回填步骤同时包含 B-items 表与 STATUS 计数（B20/B21 已事实满足但表里仍"未到阶段"）。

### 7.4 可复用的个人开发 SOP

```
规划日：读基线 → 写 README/plan/tasks/testing/playbook/checklist → 高风险写 ADR → 用户确认范围
执行日（每 task）：读 HANDOFF/STATUS/task/testing → 分支 → 实现 → typecheck → 定向+全量测试
                  → A/B 验收留证据 → 本地 squash → 回填 tasks/HANDOFF
阶段末：阶段验收（A 级全绿）→ 本地 tag → 记录 B 级到总表
发布日：对账（版本/数字/文档）→ 用户推送 main+tags → release run → 失败先 diagnose
        → 回填发布记录/checklist/B-items/STATUS → 清理临时文件
```

四条原则：① 一次一个 task；② 先写失败路径测试；③ 安全边界不靠提示词；④ 退出码 0 不等于交付物存在。

### 7.5 和 v0.2 比，方法变了什么

| 维度 | v0.2 | v0.4 | 变化原因 |
|---|---|---|---|
| PR / 合并 | 28 个 PR，squash 合并，CI 把关 | 0 个 PR，本地 squash | `gh` 401；用户手动 push |
| 文档 | 五件套 | 六件套 + 2 ADR + B-items 两件套 | 风险与手工验收更多 |
| 发布 | 用户手动 `npm publish` + 2FA | OIDC Trusted Publishing + provenance + GitHub Release | v0.3 铺好流水线，v0.4 真跑通 |
| 真实 API 验收 | 阶段内做 | 汇总为 B-items 总表，部分留到发布后 | 手工项多、需真实 key |
| 规模 | 27+1 task / 29 会话 / 65 提交 | 16 task / 17 会话 / 23 提交 | 单 task 更大、更少 PR |

---

## 8. 踩坑清单（现象 → 原因 → 处理）

### 8.1 设计 / 契约

| 现象 | 原因 | 处理 |
|---|---|---|
| 要给子代理加 UI 进度，但 `types.ts` 冻结 | 新增 `AgentEvent` 会牵动 UI、测试与 v0.3 兼容 | 用 `onProgress`/`onUsage` 回调 + 结果回填 + `subagent` 外层事件（ADR-0002）；代价是看不到中间步骤 |
| 计划模式只写 prompt 拦不住写操作 | 模型可以无视提示词 | `createPlanModeGate` 在 gate 层强制拒绝，且发生在 `ask` 之前（`asks=0`） |
| 子代理内部工具绕过 Hook | D9：避免同一次调用被拦两次/递归 | 写进 ADR 与已知风险；子代理只读设计降低影响 |
| 计划模式下 `bash` 连 `git status` 也拒 | 无法可靠判断任意 shell 是否只读 | 有意的保守取舍，`/plan off` 临时退出；s4 风险写明 |

### 8.2 Windows / 编码

| 现象 | 原因 | 处理 |
|---|---|---|
| 读取 `config.json`/`hooks.json`/`mcp.json` 时 `JSON.parse` 失败 | PowerShell `Set-Content -Encoding UTF8` 写入 BOM；`JSON.parse` 不剥 BOM | `src/config.ts` 统一 `stripBom`（`181fde6`），3 个配置 3 个用例；操作剧本提示 `Save-Utf8NoBom` |
| 8KB 上限"字节 vs 字符"不一致 | 命令按字节（`Buffer.byteLength`），技能按字符（`SKILL_MAX_CHARS=8192`） | 文档风险注明口径；中文字符串实际字节可能超 8KB |
| 脚本/配置文本带 BOM | 历史习惯与 PowerShell 默认 | 文档与脚本统一无 BOM；验收加 BOM 用例 |

### 8.3 并发

| 现象 | 原因 | 处理 |
|---|---|---|
| `/compact` 期间提交普通消息/再敲 slash，历史可能错位或消息丢失 | 压缩是异步的，界面"正在执行命令"与历史写入不在同一个版本上 | 会话 91：按阶段分流 + `historyVersionRef` 比较 + `commandAbortRef` 取消信号；补 2 个并发测试；B03/B04 待真机 |
| `/compact` 期间 Esc/Ctrl+C 行为不清 | 取消信号没接到压缩/命令 | `SlashContext.compact` 提供 signal；取消后历史不变，提示"已取消；历史未改变。" |
| 子代理运行中主会话提交/Esc、成本/进度回调竞态 | 两套 loop 共用 signal 与队列；回调从嵌套 loop 回到 UI | 子代理透传父 signal；Esc 中止；`onProgress` 只在 start/end 通知、重复调用忽略；`onUsage` 累加；单测覆盖；B16 待真机 |

### 8.4 发布 / CI / npm OIDC

| 现象 | 原因 | 处理 |
|---|---|---|
| 第 1 次 Release run 的 `npm publish` 失败，只看到 `ENEEDAUTH` | TP 未配置好，npm 默认错误不指向根因 | 临时 OIDC 诊断拿到 `404 OIDC token exchange error - package not found`；TP `Organization or user` 填了邮箱，改为 GitHub 账号 `zcslack17858645276-del` |
| 第 2 次 `403 OIDC permission denied for this action` | TP 只勾了 `npm stage publish`（2026-09-03 后新建连接默认仅 stage） | 补勾直接 `npm publish` |
| `workflow_dispatch` 传 `publish=false` 在 tag ref 上仍会发布 | publish 步骤条件没区分"手动干燥"与"tag 推送" | 修 `release.yml`；默认只校验，`publish=true` 才发 |
| 排障要反复改 workflow | 没有现成诊断入口 | 新增 `-f diagnose=true`（只打印 claims/换票状态，不发布）；删除临时 workflow（`42db387`） |
| Node 22 自带 npm 10 不满足 TP 要求 | TP 需要 npm ≥11.5.1 | workflow 里 `npm install -g npm@latest` 再发 |
| v0.3.0 一直没发；`0.0.0-stage` 占位包还在 | TP 在 12-08 才修好；占位包未清理 | 遗留：`gh run rerun 47481788516 --failed`；待 `npm deprecate`（需 OTP）；记录中未见结果 |

### 8.5 验收 / 流程

| 现象 | 原因 | 处理 |
|---|---|---|
| 会话 100 自检发现验收文档没入库、tag 已打 | 脚本输出"完成"但没验 `git show --stat` | 重做 tag 到 `18cc54e`；之后验收前检查文件是否入库 |
| `v0.4.0-final.md` 的 tag 表把 s3 写成 `4e479c4` | 手抄/对账缺失；`4e479c4` 实际是 s4 | 以 `git rev-parse` 为准：s3 = `18cc54e`、s4 = `4e479c4`；§9.7 记录 |
| 提交数写 22、实际 23 | 漏了发布提交/只数了部分 | 以 `git rev-list --count v0.3.0..v0.4.0` 为准 |
| checklist 头部/STATUS 写 42✅/2⏳，表里 #41 已✅、仅 #44 ⏳，签署行 42✅/1⏳ | 发布后回填只改了表与签署行，没统一头部/STATUS | 如实记录；按表应为 43✅/1⏳；§9.3 说明 |
| B-items 要求发布前除 B20/B21 全 ✅，实际发布时 5✅/2⚠️/12⏳ | 实际按 checklist #24 + B18/B19 放行，没有按 B-items 全表验收 | 记为口径不一致；发布后 B20/B21 已事实满足但未回填 |
| `maxSteps` 1–30、状态行"子代理运行中：<描述>" | s3 验收/CHANGELOG 与实现漂移 | 以代码为准（1–15、`子代理运行中…`）；收尾修正 |
| 计划模式 B 级只能在真实 API 验证 | mock 固定两轮，不发写调用 | 明确写"mock 不能验证拦截"；B18/B19 真实 API 由用户完成 |

---

## 9. 数据与证据

### 9.1 六条成功标准逐条对照

| # | 标准 | 证据 | 结论 |
|---|---|---|---|
| 1 | typecheck 0、test 全绿且 ≥665、build 0 | 797/35 suites；build exit 0；release run attempt 3 成功 | ✅ |
| 2 | 五项扩展 A 级证据 + B 级记录 | s1–s4 验收 + B-items 总表 + 操作剧本 | ✅（B 级部分 ⏳，见 §9.3） |
| 3 | `types.ts` 与 v0.3.0 逐字节一致、依赖数不变 | `git diff v0.3.0 -- src/types.ts` 0 行；runtime 4 / dev 4 | ✅ |
| 4 | 项目级默认不加载有单测、开关有失败路径 | 命令/Skill/Hook 单测 + 开关验证；项目级默认关 | ✅ |
| 5 | checklist 44 项全勾（B 级 ⏳ 单列） | 41 项 A 全绿；B 级 #24/#41 ✅、#44 ⏳；§7 五项 ⏳ | ⚠️ 部分（§9.3） |
| 6 | v0.3.0 锚点不动、`v0.4.0` 指向验收提交 | `v0.4.0` = `acb3693`；v0.3.0 = `4d9e344` 未动 | ✅ |

### 9.2 16 个 task 验收对照

| Task | 产物 | 验收时测试 | 结果 |
|---|---|---|---|
| V4-0-1 | 规划六件套 + ADR-0002/0003 + 任务板 | 665（基线） | ✅ `eb17066` |
| V4-1-1 | 命令加载/解析/展开 | 685 | ✅ |
| V4-1-2 | App 接线 + 验收（含 `/compact` 竞态修复） | 685 → 687 | ✅（含计划外修复） |
| V4-2-1 | Skill 加载 + prompt 注入 | 703 | ✅ |
| V4-2-2 | `/skill` + 状态行 | 717（27 suites） | ✅ |
| V4-2-3 | s1 验收 | 717 | ✅ tag `v0.4-s1` |
| V4-3-1 | Hook 配置/执行器 | 737 | ✅ |
| V4-3-2 | HookedToolRegistry + 接线 | 747（31 suites） | ✅ |
| V4-3-3 | s2 验收 | 747 | ✅ tag `v0.4-s2` |
| V4-4-1 | `subagent` 工具 | 763 | ✅ |
| V4-4-2 | 接线/进度/成本 + `/cost` 明细 | 771 → 774（31 suites） | ✅ |
| V4-4-3 | s3 验收 | 774 | ✅ tag `v0.4-s3` |
| V4-5-1 | Plan 控制器/prompt/命令 + BOM | 789（34 suites） | ✅ |
| V4-5-2 | Plan 闸门包装 | 797（35 suites） | ✅ |
| V4-5-3 | s4 验收 | 797 | ✅ tag `v0.4-s4` |
| V4-6-1 | release candidate + 发布 | 797 | ✅ tag `v0.4.0` |

### 9.3 44 项 checklist 与 B 级欠账（诚实版）
- **checklist**：44 项 = A 级 41 + B 级 3（#24、#41、#44）。发布前（会话 104）：**42 ✅ / 2 ⏳ / 0 ❌**（A 级 41 项全绿；⏳ 为 #41 发布、#44 成本对账）。发布后（会话 105）：#41 在表内回填 ✅，只剩 #44 ⏳；B 级 #24 已由用户真实 API 确认 ✅。
- **口径不一致**：清单头部第 5 行与 `STATUS.md` 仍写"42 ✅ / 2 ⏳"（发布前口径），签署行写"42 ✅ / 1 ⏳"，`STATUS.md` 下一步还写"#41 已可回填"；按表逐项数应为 **43 ✅ / 1 ⏳**。§7"发布后 24h 五项"另计、仍未勾。**对外引用时建议写"发布前 42 ✅ / 2 ⏳；发布后按表 43 ✅ / 1 ⏳，另有 §7 五项待 24h 回填"，不要照抄单一数字。**
- **B-items（21 项）**：5 ✅（B01、B02、B07、B18、B19）／2 ⚠️（B05、B06）／12 ⏳（B03、B04、B08–B17）／2 未到阶段（B20、B21）。B-items 的规则是"B 级未完成不阻塞本地 tag，但阻塞 `v0.4.0` 的 npm 发布；发布前要求除 B20/B21 外全部 ✅"。**实际发布时并未达到该条件**（12 ⏳ + 2 ⚠️），发布依据是 checklist #24（五个扩展真实 API 已用）与 B18/B19 真实复验；B20/B21 在发布后已事实满足（0.4.0 上 npm、干净 `npx` 成功），但 B-items 仍标"未到阶段"、未回填。B01/B02/B05/B06 是 s1 手工项，在 checklist 里并未单列；#24 是总项，B13–B17（SubAgent 真实 API）仍 ⏳ 却被 #24 覆盖放行——这是"总项放行 vs 分项收口"的口径差，需要在 v0.5 收尾时统一。
- **费用与未闭环**：真实 API 费用材料中未见金额；A 级验收均 $0；B18/B19 由用户 12-08 执行。截至 2026-12-15 记录未闭环：v0.3.0 未发 npm；checklist #44、§7 五项；B-items 12 ⏳ / 2 ⚠️；`0.0.0-stage` 待 deprecate；本地 25 个分支待删；`gh` 401；v0.3 遗留的 HF-2/HF-3 共 8 条 B 级复核、真实远端 MCP B 级；README 文档索引仍写 v0.4"规划完成"。

### 9.4 发布 A 级 12 项门禁逐条对照

| # | 检查 | 结果 |
|---|---|---|
| 1 | `npm run typecheck` | exit 0，0 错 |
| 2 | `npm test` | 797（796 pass + 1 skip + 0 fail），35 suites |
| 3 | `npm run build` | exit 0 |
| 4 | 版本 | `package.json` = 0.4.0；`node dist/index.js --version` → 0.4.0 |
| 5 | `--help` 首行 | `mewagent 0.4.0 — 终端里的 AI 编程助手`（顺带清掉过期的"v0.1"） |
| 6 | `npm pack --dry-run` | 131 files / 251.6 kB；含必需 4 文件；无 `src/`、`tests/` |
| 7 | `src/types.ts` | `git diff v0.3.0 -- src/types.ts` 0 行 |
| 8 | 依赖 | runtime 4 / dev 4，与 v0.3 一致 |
| 9 | 版本一致性 | `package.json`、`package-lock.json`、`tests/core.test.ts` 断言一致 |
| 10 | 文档链接 | `docs/v0.4/` 相对链接 `bad_links=0`（27 份文档） |
| 11 | 文档索引 | STATUS/README/AGENTS/HANDOFF 均指向 v0.4（4/4） |
| 12 | BOM 兼容 | `config.json`/`hooks.json`/`mcp.json` 3 个用例通过 |

发布后追加验证：release run `48000725185` attempt 3 成功；provenance（SLSA v1 / sigstore `logIndex=4298349295`）可查；GitHub Release `v0.4.0` 已建；干净目录 `npx --yes mewagent@0.4.0 --mock --print "你好"` exit 0。

### 9.5 代码规模（v0.4.0 实测）
`src/` 63 文件 / 14,602 行：`agent/` 4 文件 645 行、`commands/` 1/284、`context/` 5/1,504、`hooks/` 2/356、`llm/` 4/826、`mcp/` 4/1,070、`safety/` 2/515、`session/` 1/956、`setup/` 1/103、`tools/` 9/2,062、`ui/` 26/4,324。`tests/` 64 个 `*.test.ts` / 13,864 行（`tests/` 目录共 68 个文件）。
新增 10 个源文件：`commands/custom.ts`、`context/skills.ts`、`hooks/config.ts`、`hooks/runner.ts`、`tools/hooked-registry.ts`、`tools/subagent.ts`、`agent/plan-mode.ts`、`ui/hook-status.ts`、`ui/skill-status.ts`、`ui/subagent-status.ts`；改动 9 个源文件：`agent/loop.ts`、`agent/prompt.ts`、`config.ts`、`index.ts`、`mcp/config.ts`、`ui/App.tsx`、`ui/InputBox.tsx`、`ui/commands.ts`、`ui/start-tui.tsx`。测试新增 9 个文件、改 8 个文件（见附录 B）。

### 9.6 发布记录与遗留（截至 2026-12-15 记录）
- **v0.4.0 已发布**：npm `mewagent@0.4.0`（`latest`，MIT，含 provenance）；`versions` 含 `0.0.0-stage`、`0.2.0`、`0.4.0`；GitHub Release `v0.4.0`（2026-12-08）；CI release run `48000725185` attempt 3 成功。
- **v0.3.0 仍未发布**：remote tag 在、Release run `47481788516` 待用户 `gh run rerun 47481788516 --failed`；TP 现已可用；记录中未见重跑结果。
- **收尾清单**：`0.0.0-stage` 待 `npm deprecate`（需 OTP）；本地 25 个 v3/v4 分支待用户删（`git push --delete` / `git branch -D` 被策略层拦截）；`gh` 仍 401；HF-2/HF-3 共 8 条 B 级复核、真实远端 MCP B 级（v0.3 遗留）；v0.4 B-items 12 ⏳ / 2 ⚠️；checklist #44 与 §7 五项；README 文档索引过期。

### 9.7 材料矛盾与不确定点（核对清单）

| # | 材料说法 | 实际 / 核对结果 | 处理 |
|---|---|---|---|
| 1 | `v0.4.0-final.md` 阶段 tag 表：s3 = `4e479c4`、s4 = `4e479c4` | `git rev-parse`：s3 = `18cc54e`，s4 = `4e479c4` | 以 git 为准；final 表手抄错误 |
| 2 | final 写 v0.4 期间"提交 22" | `git rev-list --count v0.3.0..v0.4.0` = **23**（含发布提交 `acb3693`） | 以 23 为准 |
| 3 | checklist 头与 STATUS 写 42 ✅ / 2 ⏳；表内 #41 ✅、仅 #44 ⏳；签署行 42 ✅ / 1 ⏳；STATUS 还写"#41 已可回填" | 按表应为 43 ✅ / 1 ⏳；发布前口径为 42 ✅ / 2 ⏳ | 两套口径都注明；§9.3 |
| 4 | B-items 规则"发布前除 B20/B21 外全 ✅" | 发布时 5 ✅ / 2 ⚠️ / 12 ⏳；B20/B21 发布后已满足但未回填 | 记为口径不一致 |
| 5 | `v0.4-s3.md`、CHANGELOG 写 `maxSteps` 1–30、状态行"子代理运行中：<描述>" | 代码/ADR/测试：1–15、`子代理运行中…` | 以代码为准；列为待修 |
| 6 | `v0.4.0-release.md` 环境"Windows 10 x64" | s1/s2 验收写"Windows 11" | 以发布记录为准，标注不一致 |
| 7 | plan §7 任务数 V4-1/V4-2 = 3/2 | 实际 V4-1 2 个、V4-2 3 个 | 以 tasks.md 为准 |
| 8 | plan 写 v0.3 tarball 216.8KB / 111 files | `v0.3.0-final.md`：111 files / 210.9 kB | 以 210.9 kB 为准 |
| 9 | B-items "S4 阶段……尚未开发，先留位" | B18/B19 已 ✅（12-08 真实 API） | 标题过时，状态为准 |
| 10 | 会话 101 写 BOM 修复分支提交 `3cd5ed2` | squash 后 `181fde6` | 以 main 历史为准 |
| 11 | `v0.4.0-final.md` 的 v0.3.0 打包基线写 117 files / 232.5 kB | 117/232.5 是 `v0.4-s1` 的测量值；v0.3.0 是 111 files / 210.9 kB | 以 v0.3.0-final 为准 |
| 12 | B18/B19 费用、v0.3.0 重跑结果、用户是否已清理分支/0.0.0-stage、README 是否更新 | **记录中未见** | 不推测；写"记录中未见" |

---

## 10. 复现指南

### 10.1 路线 A：直接体验（10 分钟）
```powershell
# 1) 离线冒烟（无需 API key；mock 只适合验证 CLI/命令/帮助，不适合验证工具与 Plan 拦截）
npx --yes mewagent@0.4.0 --mock --print "你好"
npx --yes mewagent@0.4.0 --help

# 2) 真实体验（需要 API key，参考 README 的 .env 配置）：npx --yes mewagent@0.4.0

# 3) 自定义命令：建 ~/.mewcode/commands/args-probe.md，正文写 "请复述参数：$ARGUMENTS"；TUI 输入 /args-probe alpha beta
# 4) Skill：建 ~/.mewcode/skills/reply-mark/SKILL.md；/skill reply-mark 后提问，状态行出现 "技能: reply-mark"
# 5) Hook：建 ~/.mewcode/hooks.json，before_tool（match: "^write_file$"）脚本 exit 2 → 历史区 "Hook 阻止了工具调用 write_file：<原因>"，文件不创建
# 6) Plan：/plan 后让模型改 README 第一行 → 收到"计划模式…已拒绝"并改为输出计划；/plan off 后恢复审批/执行
# 7) 子代理：真实 API 下说"用 subagent 看 src/context 的结构并给一句话结论"；再用 /cost 看"其中子代理：输入 X / 输出 Y"
```
提示：Windows 下用编辑器保存 JSON 为 **UTF-8 无 BOM**（或 `Save-Utf8NoBom`），否则会触发 BOM 问题；`--mock` 的固定两轮是"读 README + 总结"，不会发起写调用，因此 Plan 拦截必须用真实 API 或单测验证。

### 10.2 路线 B：按版本增量复现（1–2 天）
```powershell
git fetch --tags
git switch --detach v0.4-s1   # 717 例，27 suites；命令 + Skill；读 v0.4-s1.md / v0.4-s1-manual.md
git switch --detach v0.4-s2   # 747 例，31 suites；Hook
git switch --detach v0.4-s3   # 774 例，31 suites；SubAgent
git switch --detach v0.4-s4   # 797 例，35 suites；Plan 模式
git switch --detach v0.4.0    # 797 例；发布提交（版本 0.4.0、CHANGELOG、验收记录）
```
顺序建议照 v0.4 的时间线：V4-0 文档 → V4-1 命令（含 `/compact` 修复）→ V4-2 Skill（s1）→ V4-3 Hook（s2）→ V4-4 SubAgent（s3）→ V4-5 Plan（s4）→ V4-6 发布。每个 tag 上先读 `tasks.md` 与对应 acceptance，再跑 `npm test` 对照测试数；阶段验收 A 级步骤在 `v0.4-sX.md`，B 级在 `B-items.md` / `B-items-manual.md`。

### 10.3 路线 C：只读学习（3–4 小时）
1. `HANDOFF.md` §7 会话 89–105（先看每个会话的"做了什么 / 验证 / 遗留 / 下次第一步"）。
2. `docs/adr/0002-subagent-contract.md`、`docs/adr/0003-extension-trust.md`（两份 ADR 是 v0.4 的设计骨架）。
3. `docs/v0.4/plan.md` §5（架构数据流）、§9（D1–D10）、§12（风险与回滚）；`v0.4.0-final.md` 的数字与"过程修正"。
4. 四份阶段验收 + `B-items.md`：看"标准 → 证据 → 结论"怎么对应，尤其 s4 的"mock 不能验证拦截"。
5. 代码：`src/tools/subagent.ts`、`src/agent/plan-mode.ts`、`src/hooks/runner.ts`、`src/tools/hooked-registry.ts`、`src/commands/custom.ts`、`src/context/skills.ts`，再看 `src/agent/prompt.ts` 的注入顺序。
6. `docs/v0.4/checklist.md` 与 §9.7 的"材料矛盾"对照，体会"文档对账"为什么必要。

### 10.4 环境清单

| 项目 | 值 |
|---|---|
| 本机 | Windows 11 + Windows Terminal + PowerShell 5.1（release 记录写 Windows 10 x64，见 §9.7） |
| Node / npm | 本机 Node v26.7.0、npm 11.16.0；CI 固定 Node 22；TP 需要 npm ≥11.5.1（workflow 里升级） |
| 依赖 | 运行 4（`@modelcontextprotocol/sdk`、`ink`、`ink-text-input`、`react`）；开发 4（`@types/node`、`@types/react`、`tsx`、`typescript`）；0 新增 |
| Git / gh | Git + Git Credential Manager；`gh` 2.105.0（v0.4 期间 401，仅用只读命令） |
| 网络 / 凭据 | npm registry、GitHub（Release/CI）；本机外网需代理 `127.0.0.1:7890`（`npmmirror` 可直连）；npm Trusted Publisher：owner `zcslack17858645276-del`、repo `MewAgent`、workflow `release.yml`、environment 空、勾选直接 `npm publish`；无 `NPM_TOKEN` |
| 扩展环境变量 | `MEWCODE_COMMANDS`、`MEWCODE_PROJECT_COMMANDS`、`MEWCODE_SKILLS`、`MEWCODE_PROJECT_SKILLS`、`MEWCODE_HOOKS`、`MEWCODE_PROJECT_HOOKS`（另有既有的 `MEWCODE_HOME`） |
| 测试夹具 | `C:\Users\Administrator\.mewcode`（`commands/`、`skills/reply-mark/`、`hooks.json`、`hooks/before-write.mjs`） |

### 10.5 复现检查点
- [ ] 基线：`v0.3.0` 上 `npm test` = 665（664 pass + 1 skip，26 suites）。
- [ ] `v0.4-s1`：717、27 suites；`/help` 出现自定义命令分组；`/skill` 可激活/关闭；状态行 `技能: …`。
- [ ] `v0.4-s2`：747、31 suites；Hook 四事件顺序正确；无配置 0 次 spawn；`exit 2` 能阻止 `write_file`。
- [ ] `v0.4-s3`：774、31 suites；`subagent` 只读、`/cost` 有子代理明细；`maxSteps` 越界夹到 1–15。
- [ ] `v0.4-s4`：797、35 suites；`/plan` 后写操作被拒且 `asks=0`；`/plan off` 恢复；`bash` 被拒。
- [ ] 发布：`v0.4.0` 上 `version` = 0.4.0；`npm pack --dry-run` = 131 files / 251.6 kB；`types.ts` diff 0；依赖 4/4。
- [ ] 真实环境：`npx --yes mewagent@0.4.0 --mock --print "你好"` exit 0；B18/B19 行为（可用真实 API 复验）。
- [ ] 清理：`git status` 干净；临时 workflow 已删；`v0.4.0` tag 指向 `acb3693`；`v0.4-s3` 指向 `18cc54e`。

---

## 11. 面试 / 分享素材

### 11.1 一句话介绍
"我花 3 个活跃日，用 17 个会话把一个终端 AI 编程助手从 v0.3 推进到 v0.4：在不改核心契约、不加一个依赖、项目级扩展默认关闭的前提下，加了自定义命令、Skill、Hook、SubAgent、Plan 模式五个扩展点，测试从 665 涨到 797，并第一次用 npm OIDC Trusted Publishing 带 provenance 自动发版。"

### 11.2 三个技术亮点
1. **SubAgent 的"零契约改动"设计**：主代理把一个只读子代理当工具调用；子代理有自己的 loop、自己的上下文，但**不新增任何 `AgentEvent`**——进度和成本用回调回传，防递归靠构造期裁掉 `subagent` 工具，结果以 `ok: true` + 结束原因 + 30KB 截断回填。代价（看不到中间步骤、无并发上限）提前写进 ADR-0002。可讲点：**当"契约冻结"是硬约束时，如何用组合而不是扩张来交付功能**。
2. **扩展信任模型**：用户级扩展默认可信、项目级默认不读（`MEWCODE_PROJECT_*` 显式开 + 启动警告）；Hook 用退出码 2 在 `before_tool` 精确拦截、其余失败降级；输入不传密钥、内容有上限（8KB/2KB/5s/64 条）；`match` 匹配真实工具名；子代理不套 Hook 的代价明确写进 ADR。可讲点：**"默认安全"不是一句口号，是一组可测试的默认值、开关与失败语义**。
3. **可诊断的 Trusted Publishing 发布流水线**：`guard` 判定只有 `vX.Y.Z` 才发（阶段 tag 不误发）；OIDC 换票 + `npm publish --provenance` + GitHub Release；失败时 `-f diagnose=true` 打印 claims 与换票状态。第一次真跑踩了 404（TP owner 填成邮箱）与 403（只勾了 stage publish）两个坑，靠诊断探针定位，留下维护者发布文档与排障表。可讲点：**发布不是 `npm publish` 一条命令，而是一套可预演、可诊断、可回填的系统**。（备选第四个亮点：**Plan 模式把安全边界放在 gate 层**——`createPlanModeGate` 在 `ask` 之前直接拒绝写操作，验收断言 `asks=0`，并用"真实 API 才验得了拦截"说明 mock 的边界。）

### 11.3 两个工程方法亮点
- **ADR 先行 + 阶段 tag + 验收回填**：高风险功能先写 ADR（问题 → 决策 → 替代方案 → 负面后果），每阶段以 A 级全绿打 tag，证据写进 tasks/acceptance；实现期没有方向性返工，回滚锚点清晰。
- **"可复现的验收剧本"**：A 级全自动、B 级集中成 21 项总表 + 离线/真实 API 分组剧本；明确写出 mock 验不了什么、哪些必须真机/真实 API；虽然本次发布门槛没收口，但方法本身让"欠了什么"一目了然（§9.3 可逐项数出来）。

### 11.4 可讲数字
- 16 个 task、17 个会话、3 个活跃日、23 个提交、5 个 tag、0 个 PR（`gh` 401）。
- 测试 665 → 797（+132）、35 suites；`src/` 53→63 文件 / 12,441→14,602 行；`tests/` 55→64 文件 / 11,996→13,864 行；**0 新依赖**、`src/types.ts` **0 行改动**、项目级扩展默认关闭。
- 10 个新源文件、9 个改动的源文件；tarball 131 files / 251.6 kB。
- 发布：3 次 run、2 次配置修正、1 个诊断开关；npm 0.4.0 + provenance（SLSA v1、sigstore `logIndex=4298349295`）+ GitHub Release。
- 文档：plan 328 行、tasks 190 行、checklist 44 项、B-items 21 项、2 份 ADR、5 份验收记录。

### 11.5 可能的追问
- **为什么 SubAgent 不新增 AgentEvent？** 契约冻结；UI 只需要外层的工具调用与结果；子代理进度用 `onProgress` 回调、成本用 `onUsage`。代价是看不到中间步骤——写进 ADR-0002 的负面后果，若要做流式展示再走新契约 + ADR。
- **为什么子代理 `readOnly` 还要逐次过 gate？** `readOnly: true` 只表示"派发这个动作本身不写文件"，不代表内部工具安全；内部每次调用都走父级 gate（路径边界、审批、Plan 包装），写操作仍需用户批准或被计划模式拒绝。
- **为什么 `maxSteps` 默认 10、上限 15？** 10 足够一个调研/多步小任务，15 是成本与延迟的可控上限；越界夹取而不是报错；步数用尽返回 `ok: true` + 原因，让主代理知道"没做完"而不是"工具坏了"。（文档里的 1–30 是漂移，以代码 1–15 为准。）
- **为什么项目级默认关、用户级默认开？** 用户目录是自己写的；仓库可能来自别人，`.mewcode/` 里的 Hook 能执行命令、命令/技能能改写模型输入，默认加载等于把供应链风险默认打开。
- **为什么 Hook 退出码 2 只拦 `before_tool`？** 只有"即将发生的调用"值得阻止；`after_tool` 已经执行完，只能告警；`session_*` 只能记录。其它非零/超时降级，避免一个坏脚本让 Agent 不可用。
- **为什么 Plan 模式不弹审批而是直接拒绝？** 审批是让用户决定"要不要执行"，而计划模式的语义是"现在不执行"；如果每次靠用户点拒绝，安全就变成人工操作。所以放在 `ask` 之前，`asks=0` 是验收点。
- **为什么 `bash` 在计划模式下全禁（连 `git status` 都拒）？** 无法可靠判断任意 shell 命令是否只读；宁可保守，需要时 `/plan off` 或把信息写进计划请求。**为什么 Plan 不持久化？** 持久化要改 session schema/契约（或引入新字段），与"types.ts 零改动"冲突；v0.5 候选里已列出"需重评契约"。
- **为什么没有 PR？** `gh` 401；本地 squash + 阶段 tag，发布日用户推送。风险是合并前没有 CI 复核；后续恢复 `gh` 后应回到 PR + CI，或至少本地跑"发布等价检查"。
- **provenance 有什么用？** 证明包来自哪个仓库/工作流/提交（SLSA v1 声明 + sigstore 签名），用户与审计方可以验证"这个 npm 包确实是这条流水线构建的"；npm 上 attestations 可查。
- **0 新依赖怎么做到的？** 命令/Skill 的 frontmatter 用最小正则；Hook 用 `child_process.spawn` + JSON stdin；子代理/计划模式都复用既有 loop/gate；UI 复用 Ink/React。不是"为了 0 而 0"——v0.2 为 MCP 加 SDK 是"确有必要"的先例，v0.4 五项没有到需要新库的程度。
- **如果重做，最想改什么？** 发布前做一次数字对账（tag 表/提交数/上限/checklist 计数）；B 级分三档并与 checklist 统一门槛；验收文档入库作为 tag 前置。

### 11.6 STAR 简版
- **S**：v0.3 已完成但 npm 发布卡住；用户要求做 P2 五项扩展点，目标是"按自己的习惯扩展 Agent"。
- **T**：在不改核心契约、不加依赖、项目级扩展默认关闭的约束下，交付五个扩展点并完成可验证发布。
- **A**：先写六件套 + 两份 ADR 定边界与失败语义；按"命令/Skill → Hook → SubAgent → Plan"分五阶段实现，每阶段 A 级验收 + 本地 tag；期间修复 `/compact` 竞态、BOM、假验收；发布日用 OIDC 诊断定位 TP 的两个配置问题，第 3 次成功。
- **R**：797 测试（+132）、0 新依赖、`types.ts` 0 改动；npm 0.4.0 + provenance + GitHub Release；同时留下 12 ⏳ B 级项与 v0.3.0 未发等明确欠账，并在复盘里如实列出。

---

## 12. 展望

| 优先级 | 候选（来自 `v0.4.0-final.md` 末尾与 STATUS） | 说明 |
|---|---|---|
| 高 | 给用户看的扩展点使用文档与示例 | 现在只有 B-items-manual 与 README 维护者段落；用户级命令/Skill/Hook 的日常用法需要独立文档 |
| 高 | `after_tool` 把 Hook stdout 回填工具结果 | 让 Hook 能"补充信息"而不只是告警；需定截断与注入格式 |
| 中 | 子代理上下文压缩与并发上限 | 目前子代理不压缩、无并发限制；长任务/多子代理会放大成本 |
| 中 | 计划模式持久化 | 需改 session schema/契约，先重评"零契约改动"约束 |
| 收尾 | v0.3.0 补发、B-items 回填、`0.0.0-stage` deprecate、分支清理、`gh` 重登；修正文档漂移（`maxSteps`、状态文案、tag 表、checklist 计数、README 索引） | 不一定要进 v0.5，但应在下一阶段前清掉；可单独一个文档收尾 task |

---

## 附录 A：会话索引（89–105）

> 说明：会话数来自 `HANDOFF.md` §7；"关键产出"取该会话"做了什么/产出"要点；提交为 12-05、12-06、12-08 的本地 squash 结果；tag 为本地 tag（12-08 推送）。B 级验收多由用户另做，不逐条列入。

| 会话 | 日期 | 关联 task | 关键产出 | 提交 / tag | 一句话结果 |
|---|---|---|---|---|---|
| 89 | 12-05 | V4-0-1 | `docs/v0.4/` 六件套 + ADR-0002/0003 + 16 task | `eb17066` | 规划定稿，范围由用户"做 P2"拍板 |
| 90 | 12-05 | V4-1-1 / V4-1-2 | `custom.ts`、App 接线、项目级目录提示修复 | `067240b`、`377ba11` | 自定义命令可用；685 测试 |
| 91 | 12-05 | V4-1-2 补充 | 修复 `/compact` 竞态 + 2 并发用例 | `43fe8c0` | 用户 review 发现的问题闭环；687 |
| 92 | 12-05 | V4-2-1 | `skills.ts`、prompt 注入、`/skill` 前置 | `e95ee1f` | Skill 加载与注入完成；703 |
| 93 | 12-05 | V4-2-2 | `/skill` 命令、状态行后缀 | `d76fba7` | 717（27 suites） |
| 94 | 12-05 | V4-2-3 | s1 验收、手工剧本、`v0.4-s1` | `a3514a8`、`ef1cc2e`；tag `v0.4-s1` | A 级 10 项全绿；B 级 5 项 ⏳ |
| 95 | 12-06 | V4-3-1 | `hooks/config.ts`、`hooks/runner.ts`、单测 | `1836dab` | 737 |
| 96 | 12-06 | V4-3-2 | `hooked-registry.ts`、接线、零开销验证 | `e834156` | 747（31 suites） |
| 97 | 12-06 | V4-3-3 | s2 验收、`match` 用真实工具名 | `c1d02a4`；tag `v0.4-s2` | A 级 12 项全绿；B07 ✅ |
| 98 | 12-06 | V4-4-1 | `subagent.ts`、`subagent-status.ts`、单测 | `82a1978` | 763 |
| 99 | 12-06 | V4-4-2 | App 接线、进度、成本、`/cost` 子代理明细 | `585857b`、`2995510` | 771 → 774 |
| 100 | 12-06 | V4-4-3 | s3 验收；自查发现验收文档未入库后重做 tag | `18cc54e`；tag `v0.4-s3` | 774；踩"假验收"坑 |
| 101 | 12-08 | V4-5-1 | B-items 总表/剧本、BOM 修复、Plan 控制器/prompt/命令 | `24821c7`、`075a46b`、`181fde6`、`cd923d8` | 789（34 suites） |
| 102 | 12-08 | V4-5-2 | `createPlanModeGate` 包装 + 接线 | `727d17a` | 797（35 suites） |
| 103 | 12-08 | V4-5-3 | s4 验收、`v0.4-s4` | `4e479c4`；tag `v0.4-s4` | A 级 9 项全绿（`asks=0`） |
| 104 | 12-08 | V4-6-1 | release candidate、版本 0.4.0、CHANGELOG、验收记录、tag | `acb3693`（`d26ec32`、`8af0aa2`）；tag `v0.4.0` | 本地发布完成，待推送与 TP |
| 105 | 12-08 | 发布排障 | TP 三次排障、`diagnose` 开关、发布回填、清理 | `0628f3d`、`7851a7c`、`e3a101a`、`8be5bc9`、`42db387` | run `48000725185` 成功；npm 0.4.0 + provenance + GitHub Release |

## 附录 B：文件地图（v0.4 新增 / 改动）

```
新增源码（10）
  src/commands/custom.ts          自定义命令：加载、frontmatter、$ARGUMENTS 展开、notice
  src/context/skills.ts           Skill：加载、截断、合并、激活列表
  src/hooks/config.ts             hooks.json 解析/校验/开关/上限
  src/hooks/runner.ts             Hook 执行器：spawn、stdin JSON、超时、输出截断、退出码
  src/tools/hooked-registry.ts    HookedToolRegistry（extends ToolRegistry，覆写 run）
  src/tools/subagent.ts           subagent 工具：嵌套 loop、防递归、成本与结果格式化
  src/agent/plan-mode.ts          Plan 控制器 + createPlanModeGate 纯函数
  src/ui/skill-status.ts / hook-status.ts / subagent-status.ts   状态行后缀 / Hook 提示 / "子代理运行中…"

改动源码（9）
  src/agent/loop.ts  src/agent/prompt.ts  src/config.ts  src/index.ts  src/mcp/config.ts
  src/ui/App.tsx  src/ui/InputBox.tsx  src/ui/commands.ts  src/ui/start-tui.tsx

新增测试（9）
  custom-commands、commands-skill、skills、hooks、hooks-registry、subagent、subagent-status、
  plan-mode、plan-mode-gate（均在 tests/ 下，*.test.ts）

改动测试（8）
  commands-compact、config、core、cost、mcp-config、prompt、ui-commands、user-config
```

文档 / 配置：`docs/v0.4/{README,plan,tasks,testing,playbook,checklist}.md`；`docs/v0.4/acceptance/{v0.4-s1..s4,B-items,B-items-manual,v0.4-s1-manual,v0.4.0-final,v0.4.0-release}.md`；`docs/adr/{0002-subagent-contract,0003-extension-trust}.md`；`package.json` / `package-lock.json`（version 0.4.0）、`CHANGELOG.md`、`README.md`（维护者发布段）、`.github/workflows/release.yml`（publish 条件 + diagnose 输入；v0.3 引入）、`STATUS.md`、`HANDOFF.md`、`docs/v0.4/tasks.md`、`checklist.md`、`acceptance/*`（发布后回填）。

## 附录 C：文档索引

| 文档 | 作用 |
|---|---|
| `MewAgent-v0.4.0-开发复盘.md` | 本文 |
| `MewAgent-v0.2.0-开发复盘.md`、`MewAgent-v0.1.0-开发复盘.md`（及 v0.3 复盘若存在） | 模板与口径来源 / 历史复盘 |
| `STATUS.md` | 当前状态单一入口（版本、下一步、待用户） |
| `HANDOFF.md` | 已定决策、Git 流程、红线、会话 89–105 |
| `docs/v0.4/plan.md` | 规划、D1–D10、架构、风险、发布/回滚 |
| `docs/v0.4/tasks.md` | 16 个 task 状态 + 证据块 + 计划 vs 实际 |
| `docs/v0.4/testing.md` | A/B/C 定义、环境变量、逐 task 测试步骤、回归表、附录 |
| `docs/v0.4/playbook.md` | 执行规范：分支、提交、DoD、自查、停止条件、失败模式 |
| `docs/v0.4/checklist.md` | 44 项发布前清单 + §7 发布后 24h + 签署 |
| `docs/v0.4/acceptance/` | 阶段验收、B 级总表/剧本、发布候选、最终记录 |
| `docs/adr/0002-subagent-contract.md`、`0003-extension-trust.md` | 子代理契约；扩展信任模型 |
| `docs/v0.3/`、`CHANGELOG.md`、`README.md`、`MewCode-TS实施方案.md` | v0.3 历史与基线；0.4.0 段；用户安装/维护者发布；P2 #14–#18 来源 |

## 附录 D：术语表

| 术语 | 一句话解释 |
|---|---|
| 扩展点 | 不改核心代码就能改变 Agent 行为的入口：自定义命令、Skill、Hook、SubAgent、Plan 模式 |
| 自定义命令 | `~/.mewcode/commands/<name>.md`（或项目级）里的 prompt 模板，输入 `/<name>` 展开一次发给模型 |
| Skill | 一份 `SKILL.md` 工作手册；`/skill <name>` 激活后作为"当前技能"注入系统提示，每轮重读 |
| Hook | 在 `session_start`/`before_tool`/`after_tool`/`session_end` 时执行的外部命令；`before_tool` 退出码 2 可拦截 |
| SubAgent（子代理） | 一个只读的嵌套 Agent Loop，把研究/多步任务隔离在独立上下文里，只返回结论与成本 |
| Plan 模式 | `/plan` 打开的只读模式：写操作在 gate 层被直接拒绝（不弹审批），先出计划、`/plan off` 再执行 |
| 信任模型 | 用户目录默认可信；项目 `.mewcode/` 默认不读，需 `MEWCODE_PROJECT_*` 开关 + 启动警告 |
| gate（权限闸） | 工具执行前的统一检查入口：路径边界、只读、危险命令、审批等；Plan 模式在它外面再包一层 |
| `readOnly` | 工具声明"不写文件"；子代理用它表示派发动作本身不写，但内部调用仍逐个过 gate |
| 契约（`src/types.ts`） | 全项目共享的类型定义（`AgentEvent`、`LlmClient`、`Gate` 等）；v0.4 要求零改动 |
| A / B / C 级验收 | A 级自动化（阻塞 tag）；B 级手工（真实 API/真 TUI，不阻塞本地 tag、按规则阻塞发布）；C 级可选/后续 |
| 阶段 tag | `v0.4-s1`…`v0.4-s4`，阶段验收通过后打的本地 tag；发布 tag 是 `v0.4.0` |
| Trusted Publishing / OIDC | npm 的 OIDC 发布方式：GitHub Actions 用短时身份向 npm 证明"我是这个仓库的这个 workflow"，换取发布权限，不需要长期 `NPM_TOKEN` |
| provenance / SLSA / sigstore | npm 包附带的构建来源证明（SLSA v1 声明 + sigstore 签名），可验证包来自哪条流水线/提交；`logIndex=4298349295` 是本次签名日志位置 |
| `diagnose=true` / `guard` | release.yml 的诊断输入（只打印 claims 与换票状态，不发布）/ 判定只有 `vX.Y.Z` 才发布的首个 job |
| BOM | 字节顺序标记；PowerShell `Set-Content -Encoding UTF8` 会加，`JSON.parse` 不认，v0.4 统一剥掉 |
| squash | 把分支上的多个提交压成一个提交合入 main；v0.4 因 `gh` 401 全程在本地做 |
| mock | 离线 LLM 替身：固定两轮（读 README + 总结），用于冒烟；验不了工具行为与 Plan 拦截 |
| `/compact` / 假验收 | 长对话压缩命令（v0.4 修了竞态）/ 脚本打印成功但验收文档没进仓库、tag 已打的情况（会话 100，已重做） |

> 一句话记住：v0.4 的价值不在五个功能本身，而在"**零契约改动 + 默认安全 + 可诊断发布**"这套做事方式——以及一份把欠账和口径矛盾都写清楚的复盘。
