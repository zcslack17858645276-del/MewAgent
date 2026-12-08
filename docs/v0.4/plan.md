# MewAgent v0.4 计划

> 状态：规划完成（2026-12-05），待开工。
> 上游依据：`MewCode-个人版实施计划.md` §4.1 的 P2 五项；v0.3 plan §4/§4.1 的「何时考虑」。
> 文档定位：v0.4 只写新增/变化；v0.1–v0.3 的 plan 与 testing 保持原样，继续作为回归依据。

---

## 1. 一页结论

| 项 | 内容 |
|---|---|
| 版本定位 | 把"个人版计划里刻意留到以后"的五项 P2 扩展点补齐：自定义命令、Skill、Hook、SubAgent、Plan 模式 |
| 起点 | `v0.3.0`（`4d9e344`）；`npm test` 665（664 pass + 1 skip）；运行依赖 4 个 |
| 交付 | 5 个扩展点 + 2 份 ADR + 六件套文档 + checklist 44 项 + tag `v0.4-s1`~`s4` + `v0.4.0` |
| 规模 | 16 个 task / 约 12–15 个会话 / 预计 +2,500–3,500 行（含测试） |
| 硬约束 | 不改 `src/types.ts`、不新增依赖、项目级扩展默认关闭、不破坏 v0.3 会话与 MCP 行为 |
| 最大风险 | SubAgent 的成本与递归失控；Hook 执行任意命令的安全性；Plan 模式被绕过 |
| 发布门 | typecheck 0 + 全量测试绿 + A 级证据 + checklist；npm 发布依赖用户配 Trusted Publisher |

---

## 2. 起点、目标与成功标准

### 2.1 起点（v0.3.0 实际状态）

- `main` = `4d9e344`（已推 origin），tag `v0.3.0` 已推远端；npm 上 latest 仍是 `0.2.0`（v0.3.0 发布因 Trusted Publisher 未配置失败在 `ENEEDAUTH`，待用户配置后重跑）。
- 运行依赖 4 个：`@modelcontextprotocol/sdk@1.32.2`、`ink@8.0.0`、`ink-text-input@6.0.0`、`react@19.3.1`。
- 命令层 8 条：`/help` `/clear` `/model` `/cost` `/compact` `/init` `/memory` `/mcp`。
- `src/types.ts` 126 行，8 个核心类型；`AgentEvent` 四类；`SESSION_VERSION = 3`。
- 工具 6 个（+ MCP 动态工具）；权限闸 = 路径边界 → readOnly → 危险命令 → headless → 白名单 → 审批。
- 测试 55 个文件 / 665 例；`npm test` ≈ 4s。

### 2.2 目标

1. **可扩展**：用户能用自己的 Markdown 写命令与技能，不用改代码、不用发版。
2. **可自动化**：Hook 让用户把"每次写文件前跑 lint"这类动作挂到工具事件上。
3. **可拆分**：SubAgent 让主对话把"读一遍这个模块"交给独立上下文，主上下文不被细节污染。
4. **可规划**：Plan 模式先只读分析、产出计划，再让用户批准执行，降低"一上来就改坏"的概率。

### 2.3 成功标准（v0.4.0 发布门）

- A 级：`npm run typecheck` 0 错误；`npm test` 全绿且总数 ≥ v0.3 的 665；`npm run build` 0。
- 五个扩展点各自的验收在 testing §3 有命令与输出证据；B 级手工项在 acceptance 里记录（未执行标 ⏳）。
- `src/types.ts` 与 v0.3.0 逐字节一致；`package.json` 依赖数量不变。
- 项目级扩展在默认配置下**不加载**，有单测证明；`MEWCODE_*` 开关全部有失败路径测试。
- checklist 44 项全勾（B 级 ⏳ 项单独列出，不阻塞 tag 但阻塞 npm 发布）。
- 回滚锚点 `v0.3.0` 不动；tag `v0.4.0` 指向验收提交。

---

## 3. 范围与验收

### 3.1 自定义命令加载（V4-1）

**问题**：现在想加一条 `/review` 只能改 `src/ui/commands.ts` 再发版；用户的重复提示词无处安放。

**做法**：
- 新增 `src/commands/custom.ts`：扫描 `~/.mewcode/commands/*.md`（用户级，默认启用）与 `<workspace>/.mewcode/commands/*.md`（项目级，需 `MEWCODE_PROJECT_COMMANDS=1`）；总开关 `MEWCODE_COMMANDS=0`。
- 文件名即命令名：`^[a-z][a-z0-9_-]{0,31}$`；非法名、超过 8KB、读失败、坏 frontmatter 一律跳过并汇总一行 notice。
- frontmatter 只认 `description`（给 `/help` 用），正文是模板；参数展开 `$ARGUMENTS`（整行原样）与 `$1..$9`（按空白切分），模板无占位符时参数以空行追加。
- 执行：`handleSlash` 先走内置 `parseSlash`；未知命令再查自定义表，命中则返回 `{kind:"prompt"}`，App 把展开后的文本按普通消息入队（**只展开一次，不再当命令解析**）。
- 冲突：内置优先；同名自定义跳过并提示；项目级覆盖用户级并在启动 notice 说明。

**验收**：testing V4-1；`tests/custom-commands.test.ts` 覆盖加载/展开/信任开关/非法输入/冲突；`/help` 与补全能看到自定义命令。

### 3.2 Skill（V4-2）

**问题**：`memory.md` 是"长期项目约定"，但"这次任务专用的一套做法"（例如写发布说明的步骤）没有地方放，也不能按需开关。

**做法**：
- 新增 `src/context/skills.ts`：`~/.mewcode/skills/<name>/SKILL.md`（用户级）+ `.mewcode/skills/`（项目级，需 `MEWCODE_PROJECT_SKILLS=1`）；frontmatter `name`/`description`；正文 ≤8KB，超限截断并提示一次；总开关 `MEWCODE_SKILLS=0`。
- 会话级激活：index 持有 `activeSkill`；`/skill` 列出、`/skill <name>` 激活、`/skill off` 关闭、`/clear` 一并清空。
- 注入：`SystemPromptOptions.skill`，在记忆段之后追加「## 当前技能：<name>」+ 正文；`SYSTEM_PROMPT_VERSION` +1。
- 状态行：空闲时后缀 `技能: <name>`（控制器 `src/ui/skill-status.ts`，仿 `retry-status`）。

**验收**：testing V4-2；`tests/skills.test.ts` + `tests/commands-skill.test.ts`；无技能时 prompt 与 v0.3 逐字节一致。

### 3.3 Hook（V4-3）

**问题**：想做"写文件前跑 lint / 每轮结束发通知"只能改代码。

**做法**：
- 配置 `~/.mewcode/hooks.json`（默认）；项目级 `.mewcode/hooks.json` 仅 `MEWCODE_PROJECT_HOOKS=1`，且启动打一行警告；`MEWCODE_HOOKS=0` 全关。
- 事件：`session_start` / `before_tool` / `after_tool` / `session_end`；可选 `match` 正则匹配工具名。
- 执行：`spawn(command, {shell:true, env})`，stdin 写 JSON（`{event, tool:{name,arguments}, result?}`），stdout/stderr 各截 2KB，默认超时 5s，超时 kill 并告警。
- 语义：`before_tool` 退出码 2 → 拒绝该工具，stderr（≤500 字）作为原因回填模型；其它非零/超时只告警不阻断；`after_tool` 失败只告警。
- 接线：`src/tools/hooked-registry.ts` 的 `HookedToolRegistry extends ToolRegistry`，覆写 `run()`；session 事件在 index 的启动/`finally` 里调。子代理内部工具不套钩子（避免重复触发）。

**验收**：testing V4-3；`tests/hooks.test.ts` 覆盖配置校验/拦截/告警/超时/开关/项目级默认不加载。

### 3.4 SubAgent（V4-4）

**问题**：读一个模块要翻 20 个文件，主上下文被工具输出吃满；想把"只返回结论"的子任务隔离出去。

**做法**：
- 新工具 `subagent`（`readOnly: true`），参数 `{task, maxSteps?}`（1–15，默认 10）。
- `src/tools/subagent.ts` 的工厂闭包持有 `llm/workspace/gate/baseTools/systemPromptBase/onUsage/onProgress/signal`；`run` 内调 `runAgent`：
  - `messages = [{role:"user", content: task}]`，system prompt = 基础 prompt + 「## 子代理」段；
  - 嵌套 registry 用 `baseTools`（**不含 subagent 本身** → 深度固定 1）；
  - 透传 `gate`/`signal`/`contextTokens`，不传 `compress`（子代理只做规则压缩，不做二次摘要调用）；
  - `emit` 丢弃，进度只走 `onProgress("start"|"end")`。
- 回填：`ok:true`，`子代理完成（N 步，≈M token）：<最终文本 30KB 截断>`；`max_steps`/`aborted` 也返回 `ok:true` 但带原因。
- 成本：`result.usage` 经 `onUsage` 累加进 `costTotals`（`/cost` 可见）；单次 >40k token 加一行提示。
- 状态行：`src/ui/subagent-status.ts` 控制器，显示「子代理运行中…」。

**验收**：testing V4-4；`tests/subagent.test.ts` 覆盖两轮虚构 LLM、递归防护、maxSteps、abort、usage、截断；`tests/subagent-status.test.ts`。

### 3.5 Plan 模式（V4-5）

**问题**：让模型"先看再改"目前只能靠提示词，模型仍可能直接调写工具。

**做法**：
- `src/agent/plan-mode.ts`：控制器（`current/toggle/subscribe`，纯逻辑）+ `createPlanModeGate(base, tools, isPlanMode)` 权限闸包装（纯函数、可单测，拦截发生在 `ask` 之前）。
- `/plan`（切换）、`/plan on|off`；生成中由既有 `BUSY_SLASH_MESSAGE` 拦截。
- prompt：`SystemPromptOptions.planMode` → 追加「## 计划模式」段（只读、禁止写文件/执行命令、输出分步计划、等用户退出后再实现）。
- 权限闸包装（index）：计划模式开启时，只读工具与 `subagent` 放行（仍做路径边界检查），其余工具拒绝并给「先给出计划，用户 /plan 退出后再执行」的原因；未知工具交给原 gate。
- 状态行：`[计划模式]` 后缀；不持久化到会话文件。

**验收**：testing V4-5；`tests/plan-mode.test.ts` 断言 prompt 段与开关命令、`tests/plan-mode-gate.test.ts` 断言写类工具被拒、只读放行、未知工具回退、审批次数 0；B 级手工跑一次"让模型改文件被拒"。

---

## 4. 非目标（v0.4 不做，理由与再评估时机）

| 不做 | 原因 | 何时考虑 |
|---|---|---|
| Agent Teams / 多 Agent 并行 | 依赖 SubAgent 的真实使用数据；并发会同时冲击权限、成本与 UI | SubAgent 上线 1–2 个月后 |
| Git Worktree 隔离 | 个人单机场景 ROI 低 | 出现并行改同一仓库需求时 |
| MCP server 形态（本机供他人接入） | 用户明确不发布；涉及鉴权/网络暴露 | 不排期 |
| 桌面 GUI / OpenTUI 迁移 | 与 CLI 定位冲突、回归面积大 | 另立项目 |
| 图片 / 多模态 | 需改协议层与渲染 | 有明确使用场景时 |
| 跨机会话同步 / 索引分页 | 单机单人足够 | 会话数 >200 或多设备 |
| Skill/Hook 市场、安装器、远程拉取 | 供应链风险；信任模型还没经过实战 | 本地用法稳定后 |
| 自定义命令内的命令调用 / 递归 | 展开只做一次，避免不可控的循环与成本 | 有真实编排需求时 |
| 把 Skill 暴露成模型工具 | 会与 memory/工具选择冲突，先保持"用户显式激活" | 需要模型自选技能时 |
| 多模型路由 / 供应商 fallback | 用户明确暂不做；改行为需要新验收基线 | v0.5 以后，先 spike |

### 4.1 与 `MewCode-个人版实施计划.md` §4.1 的 P2 对照

| # | 个人版计划项 | v0.4 处置 | 说明 |
|---|---|---|---|
| 14 | 自定义命令加载 | ✅ 本期 V4-1 | 本地 Markdown + 参数占位符；项目级默认关闭 |
| 15 | Skill（可复用指令包） | ✅ 本期 V4-2 | 会话级激活 + prompt 注入；与 memory 分层 |
| 16 | Hook（事件钩子） | ✅ 本期 V4-3 | 工具/会话事件；退出码 2 可拦截 |
| 17 | SubAgent | ✅ 本期 V4-4（先 ADR-0002） | 子 loop + 独立上下文 + 成本回传；深度 1 |
| 18 | Plan 模式 | ✅ 本期 V4-5 | 只读 gate + prompt 段 + `/plan` |

> 口径说明：v0.3 plan §4 曾把 SubAgent/Skill/Hook 的"何时考虑"写成 v0.4；本表以 v0.4 实际排期为准。v0.3 文档不改。

---

## 5. 架构影响

### 5.1 分层与数据流

```
用户输入 ──► ui/App ──► agent/loop ──► llm/retry ──► llm/openai
                │            │
                │            ├── tools/registry（本地 6 工具）
                │            │        └── tools/hooked-registry（before/after hook）
                │            │                └── tools/subagent ──► 嵌套 runAgent（独立上下文，depth=1）
                │            ├── context/compress / summarize
                │            ├── context/memory ──► agent/prompt（「项目约定」）
                │            ├── context/skills ──► agent/prompt（「当前技能」，会话级激活）
                │            └── agent/plan-mode ──► gate 包装（计划模式只读）
                └── ui/commands（内置 8 条）
                        └── commands/custom（用户命令，展开成 prompt）
```

八条关键数据流（新增两条）：

1. **命令**：`parseSlash` 未命中 → `commands/custom` 查表 → `SlashOutcome{kind:"prompt"}` → App 入队 → `runTurn`（不再二次解析）。
2. **技能**：启动/每轮前按 `activeSkill` 读 `SKILL.md` → `buildSystemPrompt({skill})`（顺序：规则 → 记忆 → 技能 → 计划模式）。
3. **Hook**：`HookedToolRegistry.run` → `before_tool`（退出码 2 → 拒绝）→ `super.run` → `after_tool`；session 事件由 index 触发。
4. **子代理**：主 loop 调 `subagent` 工具 → 嵌套 `runAgent`（独立 messages、受限 registry、同 gate/signal）→ 结果文本回填 + `onUsage` 累计 + `onProgress` 状态行。
5. **计划模式**：`/plan` → 控制器翻转 → 每轮 `buildSystemPrompt({planMode})` + gate 包装拒绝写类工具 → 状态行后缀。
6. （沿用 v0.3）对话流、压缩流、成本流、远程 MCP 流、记忆流、渲染流不变。

### 5.2 契约变更

| 契约 | v0.3 | v0.4 | 兼容性 |
|---|---|---|---|
| `src/types.ts`（`Message`/`ToolCall`/`ToolResult`/`ToolDefinition`/`ToolSpec`/`LlmClient`/`Gate`/`AgentEvent`） | — | **零改动** | 子代理进度走控制器、成本走 `onUsage` 回调、Hook 走子类，均不扩事件 |
| `SlashOutcome`（`ui/commands.ts` 内部类型） | `message`/`clear`/`compact` | **+ `prompt`** | 仅 App 与测试使用；旧分支不受影响 |
| `SlashContext` | 8 个可选扩展位 | **+ `commands`/`skills`/`skill`/`plan`** | 全部可选；未接线时命令给提示 |
| `SystemPromptOptions` | `workspace`/`toolNames`/`memory` | **+ `skill?`/`planMode?`** | 可选；缺省输出与 v0.3 逐字节一致 |
| `McpServerConfig` / `SessionFile` | v3 | **不变** | 扩展点状态不落会话文件 |
| `HookedToolRegistry` | — | **新增（继承 `ToolRegistry`）** | 未启用 Hook 时等同原 registry |

### 5.3 新增 / 改动模块

| 模块 | 类型 | 职责 | 估行数 |
|---|---|---|---|
| `src/commands/custom.ts` | 新增 | 加载/校验/解析 frontmatter/模板展开 | ~230 |
| `src/context/skills.ts` | 新增 | 扫描/解析/截断/快照 | ~200 |
| `src/hooks/config.ts` | 新增 | 读取与校验 `hooks.json` | ~160 |
| `src/hooks/runner.ts` | 新增 | spawn、超时、输出截断、退出码语义 | ~180 |
| `src/tools/hooked-registry.ts` | 新增 | 工具前后钩子 | ~90 |
| `src/tools/subagent.ts` | 新增 | 子 loop 工具工厂 | ~220 |
| `src/agent/plan-mode.ts` | 新增 | 计划模式控制器 + gate 包装 | ~140 |
| `src/ui/skill-status.ts` / `src/ui/subagent-status.ts` | 新增 | 状态桥（纯逻辑） | 各 ~50 |
| `src/ui/commands.ts` | 改动 | 新命令、`prompt` 结果、help/候选 | +150 |
| `src/agent/prompt.ts` | 改动 | 技能段、计划模式段 | +40 |
| `src/ui/App.tsx` | 改动 | prompt 路由、4 个新 prop、状态行后缀 | +90 |
| `src/ui/start-tui.tsx` / `src/index.ts` | 改动 | 接线 | +120 |
| `src/config.ts` | 改动 | `--help` 新增环境变量说明 | +15 |

### 5.4 兼容与迁移

- 无配置文件时所有扩展点零开销，行为与 v0.3 一致（单测保证 prompt/命令表逐字节不变）。
- 会话文件 schema 不变（v3）；恢复旧会话不受影响。
- 命令表新增 `/skill` `/plan` 两条内置命令——v0.3 的 `/help` 断言需同步更新（已知改动，不是破坏）。
- 项目级扩展在默认配置下不加载：老仓库里即使有 `.mewcode/commands` 也不会被执行。

---

## 6. 关键设计决策

### D1 扩展点一律"用户级默认开、项目级默认关"

理由：命令/Skill 的正文会被当成 prompt、Hook 会执行任意命令；仓库内容来自不可信来源。默认关 + 显式开关，比"默认开 + 文档提醒"更安全。项目级开启时启动打一行警告。

### D2 扩展不改进程契约：控制器 / 回调 / 子类

`AgentEvent` 保持四类。子代理进度用 `onProgress`、成本用 `onUsage`、Hook 用 `HookedToolRegistry` 覆写 `run()`。这与 v0.3 的 `onRetry`/`onCompressPhase` 一脉相承；ADR-0002 记录"为什么与本计划 §4 的预判不同"。

### D3 命令展开只做一次，模板语法最小化

只支持 `$ARGUMENTS` 与 `$1..$9`，不做条件/循环/嵌套；展开结果直接进 `runTurn`，不进入 `parseSlash`。避免不可控的递归与注入面。

### D4 Skill 是会话级状态，不是文件自动注入

`memory.md` 是"永远注入"的约定；Skill 是"这次任务才用"的做法，必须用户显式 `/skill <name>` 激活，`/clear` 时清空。避免每轮 prompt 被无关技能撑大。

### D5 Hook 用退出码语义，失败只降级

`before_tool` 退出码 2 = 明确拒绝（stderr 回填模型）；其它非零、超时、spawn 失败都只告警。理由：用户脚本的 bug 不应让整个会话不可用。

### D6 SubAgent 深度固定 1、工具本身只读、成本必须回传

嵌套 registry 不含 `subagent`，结构上防递归；`readOnly: true` 让"派生子代理"不需要额外审批，但子代理内部的每个写操作仍逐次过父级 gate；`usage` 通过回调计入 `/cost`，超过 40k token 在结果里提示。

### D7 Plan 模式在 gate 层强制，而不是只靠提示词

提示词只降低概率，gate 才是保证。计划模式拒绝所有非只读工具（含 `bash`），保留只读工具与 `subagent`（研究用途）。`/plan` 显式切换，不绑 `Shift+Tab`（与输入框 Tab 补全/终端转义冲突）。

### D8 不新增依赖、不引模板引擎

命令展开、frontmatter 解析（只认 `description`）、Hook 执行（`node:child_process`）、子代理（复用 `runAgent`）全部用现有能力。若实现期发现必须新增，先写 ADR 并等用户批准。

### D9 子代理不套 Hook

`HookedToolRegistry` 只包主 registry；子代理用 `baseTools` 直接构造普通 `ToolRegistry`。理由：避免一次工具调用触发两次钩子，也避免子代理内部行为对用户脚本不可见地放大。

### D10 发版沿用 v0.3 的 `release.yml` 与 Trusted Publisher

`v0.4.0` 的 tag 推送即触发 `release.yml`；前提是用户在 npmjs.com 配好 Trusted Publisher（v0.3.0 已卡在这里）。本版本不新增发布通道。

---

## 7. 阶段与排期

| 阶段 | 内容 | task | 估时 | tag |
|---|---|---|---|---|
| V4-0 | 文档、ADR、信任边界 | 1 | 1–1.5 天 | — |
| V4-1 | 自定义命令加载 | 3 | 1.5–2 天 | `v0.4-s1` |
| V4-2 | Skill | 2 | 1–1.5 天 | （并入 s1 验收） |
| V4-3 | Hook | 3 | 2 天 | `v0.4-s2` |
| V4-4 | SubAgent | 3 | 2.5–3 天 | `v0.4-s3` |
| V4-5 | Plan 模式 | 3 | 1.5–2 天 | `v0.4-s4` |
| V4-6 | 验收与发布 | 1 | 1.5–2 天 | `v0.4.0` |

> 排期理由：先 prompt 层（命令、Skill）风险最低；Hook 触达执行层；SubAgent 最重；Plan 模式最后做，因为它要包装 gate，放在前面会干扰其他功能的权限测试。
> 每个 s 阶段结束跑全量测试 + checklist 相关项 + 本地 annotated tag。

---

## 8. 依赖、成本与体积

- **依赖**：0 新增。预计 `package.json` 与 `package-lock.json` 不变（V4-6 验证）。
- **体积**：新增源码约 1,100 行、测试约 900 行；tarball 预计 +15–25KB（v0.3 为 216.8KB / 111 files）。
- **运行成本**：SubAgent 只在模型主动调用时产生额外调用，受 `maxSteps`（≤15）约束；Hook 由用户脚本决定，不产生模型调用；命令/Skill 不产生额外调用。
- **上下文成本**：Skill 正文 ≤8KB、命令 ≤8KB、计划模式段固定约 200 字；均不写进会话历史。

---

## 9. 风险与缓解

| 风险 | 概率/影响 | 缓解 | 触发信号 |
|---|---|---|---|
| Hook 执行恶意/错误命令 | 中/高 | 默认只读用户级；项目级需显式开关 + 警告；超时 5s；失败只告警 | 出现"启动变慢/卡住/弹窗" |
| SubAgent 成本失控 | 中/高 | maxSteps 默认 10、上限 15；40k token 提示；`/cost` 可见；深度 1 | 单次任务费用明显高于主线 |
| 子代理递归/死循环 | 低/高 | 嵌套 registry 不含 subagent；abort 透传；maxSteps | 出现"子代理又开子代理"日志 |
| Plan 模式被绕过 | 低/高 | gate 层强制拒绝非只读；B 级手工验证"让模型改文件被拒" | 计划模式下出现写文件事件 |
| 自定义命令与内置冲突 | 中/低 | 内置优先 + 启动 notice + `/help` 分组 | 用户反馈命令行为不对 |
| prompt 膨胀影响质量 | 中/中 | 各处 8KB 上限 + 截断提示 + `MEWCODE_*` 可关 | 上下文占用显著上升 |
| 项目级扩展误加载 | 低/高 | 默认关闭 + 单测断言"无开关不加载" | 打开陌生仓库就触发命令/Hook |
| v0.3.0 发布仍阻塞 | 确定/中 | 与 v0.4 开发解耦；发布前提醒用户配 Trusted Publisher | `npm view mewagent version` 仍 0.2.0 |

---

## 10. 发布与回滚

- 版本：`0.3.0 → 0.4.0`（minor）；`package.json` + `package-lock.json` 同步。
- tag：`v0.4-s1`（命令+技能）、`v0.4-s2`（Hook）、`v0.4-s3`（SubAgent）、`v0.4-s4`（Plan 模式）、`v0.4.0`。
- 发布：推 `v0.4.0` tag → `release.yml`（guard → typecheck/test/build/pack → `npm publish --provenance` → `gh release create`）。
- 应急手工发布：见 v0.3 playbook §8；需要用户 OTP 或已配好 Trusted Publisher。
- 回滚：`git reset --hard v0.3.0`；npm 72h 内 unpublish，超时 deprecate + 0.4.1；扩展点全部可用 `MEWCODE_*` 关闭，回滚不需要迁移数据（会话 schema 未变）。

---

## 11. 验收清单摘要（详见 checklist.md）

1. 五个扩展点的 A 级用例与 B 级手工项。
2. typecheck / test / build / pack 四道门。
3. `src/types.ts` 与 v0.3.0 一致、依赖数量不变。
4. 默认配置下项目级扩展不加载；所有开关有失败路径测试。
5. 文档索引（STATUS / README / AGENTS / HANDOFF）指向 v0.4。
6. tag 指向验收提交，`v0.3.0` 不动。

---

## 12. 变更记录

| 日期 | 变更 | 依据 |
|---|---|---|
| 2026-12-05 | 初版：五项 P2 扩展点、16 task、D1–D10 | 用户「做 P2 的内容」；`MewCode-个人版实施计划.md` §4.1；v0.3 plan §4/§4.1 |
