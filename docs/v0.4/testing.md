# MewAgent v0.4 测试与验收

> 配套 [`tasks.md`](./tasks.md) 使用。本文只写 v0.4 新增/变化的验收；v0.1–v0.3 的验收步骤继续有效（[`../testing.md`](../testing.md)、[`../v0.2/testing.md`](../v0.2/testing.md)、[`../v0.3/testing.md`](../v0.3/testing.md)）。
> **AI 自测只覆盖代码层**（单测、typecheck、build、可自动化的 CLI 冒烟）；真实 API、真实脚本行为观感、TUI 交互这类必须由用户执行的，标 `B` 且不标通过。

## 0. 分级与判定

| 级别 | 谁跑 | 含义 | 证据形式 |
|---|---|---|---|
| A | AI 自动化 | 单测 / `node --test` / `typecheck` / `build` / 可脚本化的 CLI 冒烟 | 命令 + 退出码 + 关键输出行 |
| B | 用户手工 | 真实使用观感、真实 Hook 脚本、TUI 状态行、npm 账号操作 | 截图/录屏 + 用户确认（"通过/不通过 + 一句说明"） |
| C | 回归 | 每次改动都可能踩到的历史能力 | 全量 `npm test` + 阶段回归表（§4） |

优先级：`P0` 不通过不能打 tag/发版；`P1` 发布前尽量修；`P2` 记录不阻塞。

判定原则：

1. 没有命令与输出，不得写"通过"。
2. A 级用例必须至少包含一个失败路径（坏配置、超时、越界、递归、被拦），只测成功路径视为未覆盖。
3. B 级未执行时写"⏳ 待用户"，不要写"预期可过"。
4. 涉及文件系统的用例一律使用临时目录（`mkdtemp`）+ `MEWCODE_HOME` 指向临时目录，禁止读写真实 `~/.mewcode`。

## 1. 用户 5 分钟起步

```powershell
git pull
node -v            # ≥ 22
npm install
npm run typecheck  # 0 错误
npm test           # 全绿，总数 ≥ 665（v0.4 完成后应更高）
npm run build
npm run dev -- --mock --print "你好"                 # 离线冒烟
npm run dev -- --mock --print "读一下 README 第一段"  # 工具链路冒烟
```

扩展点手动冒烟（临时目录，不污染真实配置）：

```powershell
$tmp = Join-Path $env:TEMP ("mew4-" + [guid]::NewGuid()); New-Item -ItemType Directory $tmp | Out-Null
# 1) 自定义命令
New-Item -ItemType Directory (Join-Path $tmp "commands") | Out-Null
Set-Content -Path (Join-Path $tmp "commands\review.md") -Encoding UTF8 -Value "---`ndescription: 代码审查`n---`n请审查以下改动并给出问题列表：`n`$ARGUMENTS"
$env:MEWCODE_HOME = $tmp
npm run dev -- --mock        # 输入 /review README 看是否展开成消息
```

## 2. 环境与数据

### 2.1 基线

| 项 | 值 |
|---|---|
| 基线 tag | `v0.3.0`（annotated tag → `4d9e344`）；远端已推；npm 上 latest 仍 `0.2.0` |
| 规划起点 | `main` = `4d9e344`（v0.3.0 发布候选） |
| 本机 Node / npm | v26.7.0 / 12.0.2；CI 固定 Node 22 |
| 基线测试数 | 665（664 pass + 1 skip：POSIX 0600 用例，Windows 预期跳过） |
| 契约基线 | `src/types.ts` 126 行、8 类型、`AgentEvent` 四类；`SESSION_VERSION = 3` |
| 运行依赖 | 4 个（MCP SDK / ink / ink-text-input / react），v0.4 不允许变化 |

### 2.2 v0.4 新增环境变量

| 变量 | 默认 | 作用 | 非法值行为 |
|---|---|---|---|
| `MEWCODE_COMMANDS` | 开 | `0/false/off/no` 关闭全部自定义命令 | 其它值按开处理 |
| `MEWCODE_PROJECT_COMMANDS` | **关** | `1/true/on/yes` 才加载 `<workspace>/.mewcode/commands` | 其它值按关处理 |
| `MEWCODE_SKILLS` | 开 | `0/false/off/no` 关闭全部 Skill | 同上 |
| `MEWCODE_PROJECT_SKILLS` | **关** | `1/true/on/yes` 才加载 `<workspace>/.mewcode/skills` | 同上 |
| `MEWCODE_HOOKS` | 开 | `0/false/off/no` 关闭全部 Hook | 同上 |
| `MEWCODE_PROJECT_HOOKS` | **关** | `1/true/on/yes` 才加载 `<workspace>/.mewcode/hooks.json`，并打启动警告 | 同上 |

> 开关解析统一放在各自模块（`isCommandsEnabled`/`isSkillsEnabled`/`isHooksEnabled`），风格对齐 `src/context/memory.ts` 的 `isMemoryEnabled`。

### 2.3 测试夹具约定

- 命令/Skill：临时目录 + `MEWCODE_HOME`；文件用 `writeFileSync(..., "utf8")`，断言前先 `readFileSync` 确认编码。
- Hook：脚本用 `node -e "..."` 或临时 `.mjs`，跨平台；断言退出码语义，不断言 shell 类型。
- 子代理：假 `LlmClient` 用队列脚本（第 1 轮返回 tool_call、第 2 轮返回文本），不碰网络。
- 计划模式：构造 `ToolRegistry`（read_file 只读 + write_file/bash 非只读）后直接测包装 gate。

## 3. 各 task 测试步骤

### V4-0-1 文档与 ADR

| 级别 | 步骤 | 通过标准 |
|---|---|---|
| A | `Test-Path docs/v0.4/{README,plan,tasks,testing,playbook,checklist}.md` 与两份 ADR | 8 个文件都存在 |
| A | 检查六件套之间的相对链接（`Select-String -Pattern '\]\(\./'` 逐条 Test-Path） | 无死链 |
| A | `(Get-Content STATUS.md).Count` | ≤100 行 |
| B | 用户通读 plan §1/§3 与两份 ADR | 认可范围与信任模型 |

### V4-1-1 命令加载器

| 级别 | 步骤 | 通过标准 |
|---|---|---|
| A | `node --import tsx --test tests/custom-commands.test.ts` | 全绿；覆盖：正常加载、名字非法、超 8KB、坏 frontmatter、读失败、`MEWCODE_COMMANDS=0`、项目级默认关/开关打开、同名去重 |
| A | 断言加载结果按名字排序且 `description` 缺省为空串 | 顺序稳定，`/help` 输出可复现 |
| B | 真实 `~/.mewcode/commands/` 放一个文件，`/help` 可见 | 用户确认 |

### V4-1-2 模板展开与 slash 集成

| 级别 | 步骤 | 通过标准 |
|---|---|---|
| A | `node --import tsx --test tests/custom-commands.test.ts tests/ui-commands.test.ts` | 展开：`$ARGUMENTS` 原样、`$1..$9` 按空白、无占位符追加、中文/引号/空参数；只展开一次（结果里再出现 `/xxx` 不解析） |
| A | `executeSlash({kind:"unknown", name:"review"})`（已接线） | 返回 `kind:"prompt"`，`text` 为展开结果 |
| A | 未接线时 | 返回 `kind:"message"` 且提示检查目录/开关 |
| A | 内置与自定义同名 | 走内置，启动 notice 有"已忽略同名自定义命令" |
| B | TUI 输入 `/review README` | 历史区出现展开消息，模型收到的是展开文本 |
| B | 大历史下执行 `/compact`，在"正在执行命令…"期间快速再输入一条消息并回车、再敲 `/compact`、再敲 `/clear` | 三条都被挡住（消息进入排队、slash 提示忙碌）；压缩结束后历史为压缩结果 + 排队消息，没有丢消息、没有跨会话写入、没有并发覆盖 |
| B | `/compact` 等待期间按 `Esc` / `Ctrl+C` | 状态行回到就绪、历史逐字节不变、提示「已取消；历史未改变。」 |

### V4-2-1 Skill 加载器

| 级别 | 步骤 | 通过标准 |
|---|---|---|
| A | `node --import tsx --test tests/skills.test.ts` | 扫描/缺省名/description/8KB 截断 + 一次提示/`MEWCODE_SKILLS=0`/项目级开关/坏 frontmatter 跳过 |
| A | 5000 字符正文 | 注入正文 ≤8192 且带截断标记 |

### V4-2-2 `/skill` 与会话级注入

| 级别 | 步骤 | 通过标准 |
|---|---|---|
| A | `node --import tsx --test tests/commands-skill.test.ts tests/prompt.test.ts` | `/skill` 列表、激活、`off`、未知技能错误；prompt 顺序：规则 → 记忆 → 技能 → 计划模式；无技能时与 v0.3 逐字节一致 |
| A | `/clear` 后 | 激活状态清空，prompt 不再含技能段 |
| A | 状态桥（`tests/commands-skill.test.ts`） | set/clear 通知、同名不重复通知、`formatSkillStatus(null)` 为空串 |
| B | 激活一个真实技能后问一个相关问题 | 回答体现技能里的约定 |
| B | 激活后看状态行；窄终端（<60 列）再看一次 | 空闲行显示「技能: <name>」，窄终端不换行顶乱布局；`/clear` 后后缀消失 |

### V4-3-1 配置与执行器

| 级别 | 步骤 | 通过标准 |
|---|---|---|
| A | `node --import tsx --test tests/hooks.test.ts` | 坏 JSON/未知 event/缺 command/timeoutMs 非法 → 可读错误；事件匹配正则；stdout/stderr 截 2KB；超时 kill；退出码 2 拦截原因 ≤500 字；退出码 1 只告警 |
| A | 关掉 `MEWCODE_HOOKS=0` | 不 spawn（用计数器断言） |

### V4-3-2 工具钩子接线

| 级别 | 步骤 | 通过标准 |
|---|---|---|
| A | `node --import tsx --test tests/hooks-registry.test.ts` | before→run→after 顺序；before 退出码 2 时 `run` 不执行；无配置时 `run` 与普通 registry 等价 |
| A | 项目级 hooks 默认不加载 | 无 `MEWCODE_PROJECT_HOOKS` 时不 spawn |
| A | 子代理内部工具 | 不触发钩子（计数为 0） |
| B | 真实脚本在写文件前打印一行 | TUI 可见/headless stderr 可见 |

### V4-4-1 子代理工具

| 级别 | 步骤 | 通过标准 |
|---|---|---|
| A | `node --import tsx --test tests/subagent.test.ts` | 两轮虚构 LLM；嵌套 registry 无 `subagent`；maxSteps 夹取 1–15；abort；结果 30KB 截断；`readOnly: true`；`max_steps` 结果 `ok:true` |
| A | 子代理内写文件（gate 拒绝） | 结果里体现拒绝，不崩 |

### V4-4-2 接线、进度与成本

| 级别 | 步骤 | 通过标准 |
|---|---|---|
| A | `node --import tsx --test tests/subagent-status.test.ts` | start/end 事件；状态行文案；>40k token 提示 |
| A | 假 LLM 计 usage 后 | `/cost` 快照包含子代理用量 |
| B | 真实 TUI 跑一次子代理任务 | 主历史区不出现子代理流式文本；状态行短暂出现 |

### V4-5-1 控制器、prompt 与命令

| 级别 | 步骤 | 通过标准 |
|---|---|---|
| A | `node --import tsx --test tests/plan-mode.test.ts` | `/plan` 切换、`on|off`、非法参数提示；prompt 含「## 计划模式」；无计划模式时逐字节等于 v0.3 |
| A | 生成中执行 `/plan` | 返回 `BUSY_SLASH_MESSAGE` |

### V4-5-2 权限闸包装

| 级别 | 步骤 | 通过标准 |
|---|---|---|
| A | `node --import tsx --test tests/plan-mode-gate.test.ts` | write/edit/bash 拒绝原因含"计划模式"与"下一步"；read/glob/grep/subagent 放行；未知工具仍提示未知；退出后恢复 |
| A | 计划模式下走审批的次数 | 0（只读直接放行，写类直接拒绝） |
| B | 计划模式让模型改文件 | 模型收到拒绝原因并改为输出计划 |

### V4-6-1 v0.4.0 发布

| 级别 | 步骤 | 通过标准 |
|---|---|---|
| A | `npm run typecheck && npm test && npm run build` | 0 错 / 全绿 / 0 |
| A | `npm pack --dry-run` | 文件清单含新模块，tarball 体积合理 |
| A | `git diff v0.3.0 -- src/types.ts` | 空 |
| A | `git diff v0.3.0 -- package.json` 只看 version/deps | 依赖数量不变 |
| B | 推 tag 后 `npm view mewagent version` | `0.4.0`（需 Trusted Publisher 已配置） |
| B | 干净目录 `npx mewagent@0.4.0 --mock --print "你好"` | 正常输出 |

## 4. 阶段回归表

| 阶段 | 必跑 | 额外要求 |
|---|---|---|
| `v0.4-s1` | `npm run typecheck`；`npm test`；`tests/custom-commands.test.ts`、`tests/skills.test.ts`、`tests/commands-skill.test.ts`、`tests/ui-commands.test.ts`、`tests/prompt.test.ts` | `/help`、补全、状态行手工通过；`src/types.ts` 未动 |
| `v0.4-s2` | 同上 + `tests/hooks.test.ts`、`tests/hooks-registry.test.ts` | 无配置零开销（普通 TUI 一轮对话行为不变）；真实脚本 B 级 |
| `v0.4-s3` | 同上 + `tests/subagent.test.ts`、`tests/subagent-status.test.ts` | `/cost` 增量可解释；子代理不污染主 UI |
| `v0.4-s4` | 同上 + `tests/plan-mode.test.ts`、`tests/plan-mode-gate.test.ts` | B 级"让模型改文件被拒" |
| `v0.4.0` | 全量 + `npm pack --dry-run` + checklist 44 项 | `git diff v0.3.0 -- src/types.ts` 为空；B 级 ⏳ 项单列 |

> A 级失败即阻塞 tag；B 级"⏳ 待用户"不阻塞开发，但阻塞 `v0.4.0` 的 npm 发布。

## 5. 手工测试清单（B 级汇总）

> **唯一权威清单在 [`acceptance/B-items.md`](acceptance/B-items.md)**（B01–B21，含前置夹具、操作步骤、通过标准、状态与建议顺序）。本节只保留 6 条速览，逐项状态以 B-items 为准。

1. 自定义命令：真实目录放 2 个命令，`/help`、补全、带参数执行各一次。
2. Skill：激活/关闭/`/clear` 后清空；回答体现技能约定。
3. Hook：成功脚本、退出码 2 拦截、超时三态各一次；项目级默认不加载（放文件但不开开关）。
4. SubAgent：真实一次"读模块给结论"任务；观察状态行、`/cost` 增量、主历史不混入子代理文本。
5. Plan 模式：`/plan` 后让模型改文件被拒；`/plan off` 后同一请求走审批。
6. 回归：无任何扩展配置时，v0.3 的日常用法（对话/工具/`/cost`/`/mcp`/会话恢复）行为不变。

## 附录 A：命令速查

```powershell
npx tsc -p tsconfig.json --noEmit          # 避免 npm run typecheck 的 stderr 噪声
node --import tsx --test tests/<file>.test.ts
npm test
npm run build
git diff v0.3.0 -- src/types.ts
npm pack --dry-run
gh run list --limit 3                      # GH_TOKEN 由 git credential 提供
```

## 附录 B：临时目录夹具

```typescript
const home = mkdtempSync(join(tmpdir(), "mew4-"));
// 用户级命令：home/commands/review.md
// 用户级技能：home/skills/deploy/SKILL.md
// 用户级 hooks：home/hooks.json
const env = { ...process.env, MEWCODE_HOME: home } as NodeJS.ProcessEnv;
```

## 附录 C：task → 测试文件矩阵

| task | 测试文件 |
|---|---|
| V4-1-1 / V4-1-2 | `tests/custom-commands.test.ts`、`tests/ui-commands.test.ts` |
| V4-2-1 / V4-2-2 | `tests/skills.test.ts`、`tests/commands-skill.test.ts`、`tests/prompt.test.ts` |
| V4-3-1 / V4-3-2 | `tests/hooks.test.ts`、`tests/hooks-registry.test.ts` |
| V4-4-1 / V4-4-2 | `tests/subagent.test.ts`、`tests/subagent-status.test.ts` |
| V4-5-1 / V4-5-2 | `tests/plan-mode.test.ts`、`tests/plan-mode-gate.test.ts` |
| V4-6-1 | 全量 + `tests/packaging.test.ts`（体积/清单断言） |
