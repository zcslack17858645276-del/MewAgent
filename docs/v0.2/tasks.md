# MewAgent v0.2 任务看板

> 唯一任务状态来源。状态只允许：`todo` / `doing` / `blocked` / `done`。
> 规则：一次只把一个 task 置 `doing`；完成必须同时满足 [playbook.md](./playbook.md) 的 DoD 与 [testing.md](./testing.md) 对应章节；阶段结束打 tag 并回填 HANDOFF §7。
> 估时按"业余每天 2–3 小时"；冲刺模式约减半。依赖列写 task id；`—` 表示无。

## V2-0 · 准备（0.5–1 天）

| ID | 任务 | 产物 | 验收要点 | 估时 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| V2-0-1 | 基线核对与开工准备 | HANDOFF §7 基线记录；`git status` 干净 | `v0.1.0-final` 存在且指向 `8bd74fb`；`npm test` 330（329+1skip）；记录 Node/npm 版本；确认从 `main` 开分支 | 0.5 天 | — | done |
| V2-0-2 | ADR-0001 依赖策略 | `docs/adr/0001-dependency-policy.md` | 写清 MCP SDK 版本/许可/体积/可移除性；口径"核心自研、周边用库"；不引入 LangChain | 0.5 天 | — | done |
| V2-0-3 | 压缩验收剧本 | `tests/fixtures/long-conversation.md`；关键事实清单 | 60 轮剧本含：目标、否决方案、权限顺序、文件名、待办；清单 8–10 条可人工核对；不依赖真实 API | 0.5 天 | — | done |

> **V2-0-1 证据（会话 40，2026-11-26）**：`v0.1.0-final` → `8bd74fb`；HEAD = origin/main = `6241382`；Node `v26.7.0` / npm `12.0.2`；`npm run typecheck` 0 错；`npm test` 330（329 pass + 1 skip + 0 fail）；分支 `v2/V2-0-1-baseline`；详见 HANDOFF §7 会话 40。
> **V2-0-2 证据（会话 41，2026-11-30）**：新增 `docs/adr/0001-dependency-policy.md`；MCP SDK `@modelcontextprotocol/sdk@1.32.2` = MIT / engines>=18 / unpacked 4.28 MB / 701 files / tarball≈616 KB / 17 个直接依赖（近似传递 86 包 ≈12.3 MB）；现存依赖 3 个运行时 + 4 个开发（仅 `typescript` Apache-2.0，开发期）；A 级：文件五要素齐全、文档内链接 0 死链、`typecheck`/`test`/`build` 全绿。详见 HANDOFF §7 会话 41。
> **V2-0-3 证据（会话 42，2026-11-30）**：新增 `tests/fixtures/long-conversation.md`（60 轮 + 10 条关键事实清单，含目标/否决方案/权限顺序/文件名/待办，★ 必问 5 条）；结构校验 15 项断言全过（轮次 60 连续、每轮 1 用户 + 1 助手、事实 10 条、关键事实只在前 10 轮出现、不依赖真实 API）；`typecheck` / `test` / `build` 全绿。详见 HANDOFF §7 会话 42。

## V2-1 · LLM 摘要压缩（3–4 天）

| ID | 任务 | 产物 | 验收要点 | 估时 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| V2-1-1 | 摘要器 `summarize.ts` | `src/context/summarize.ts` + 单测 | 输入旧轮 + 上一版摘要 → 结构化摘要（目标/约束/决策/文件/待办）；`SUMMARY_MAX_CHARS=2000`；超时/错误分类；mock LLM 单测 | 1 天 | V2-0-3 | done |
| V2-1-2 | 摘要压缩策略 | `compress.ts` 扩展 + 单测 | 保留最近 2 轮；预算 70%；旧轮走摘要；摘要失败回退 v0.1 丢弃；`strategy`/`summarizedTurns` 统计正确 | 1 天 | V2-1-1 | done |
| V2-1-3 | Loop 注入异步压缩 | `agent/loop.ts` 扩展 + 单测 | `AgentLoopOptions.compress` 可注入；await 期间 abort 生效；失败不中断整轮；`onCompress` 统计含摘要信息 | 0.5–1 天 | V2-1-2 | done |
| V2-1-4 | 摘要落盘与重启复用 | `session/store.ts` v1→v2 迁移 + 单测 | `SessionFile.summary` 保存/读取；重启后不重复摘要同一批旧轮；旧文件迁移不丢消息 | 0.5–1 天 | V2-1-3 | done |
| V2-1-5 | 阶段验收 + tag | 验收记录；tag `v0.2-s1` | 60 轮 B 级剧本能答关键事实；记录摘要调用次数/耗时；HANDOFF §7 回填 | 0.5 天 | V2-1-4 | done |

> **V2-1-1 证据（会话 43，2026-11-30）**：新增 `src/context/summarize.ts` + `tests/context-summarize.test.ts`（15 例：正常/空摘要/超长截断/抛错/超时/外部中断/无旧轮/别名归一）；五小节自动补齐（目标/约束/决策/文件/待办）；失败分类 `timeout|error|empty`；A 级 `typecheck` / `npm test` 345（344 pass + 1 skip） / `build` 全绿。详见 HANDOFF §7 会话 43。
> **V2-1-2 证据（会话 44，2026-11-30）**：`src/context/compress.ts` 新增 `createCompressor`/`CompressFn`，`CompressResult` 增 `strategy` / `summarizedTurns` / `summary` / `summaryChars`（字段只增不改）；保留最近 2 轮、预算 70%、旧轮滚动摘要、失败/超时/空回退 drop、abort 穿透；新增 `tests/context-compress-summary.test.ts` 11 例；A 级 `typecheck` / `npm test` 356（355 pass + 1 skip） / `build` 全绿。详见 HANDOFF §7 会话 44。
> **V2-1-3 证据（会话 45，2026-11-30）**：`src/agent/loop.ts` 新增 `AgentLoopOptions.compress?: CompressFn`（仅设置 `contextTokens` 时调用；await 期间 abort 透传，中断收敛为 `turn_end("aborted")`，非中断失败回退规则压缩不阻断整轮）；`src/index.ts` 的 headless 与 TUI 各接一个 `createCompressor`（TUI 进程内单例滚动摘要），debug 压缩统计含 strategy / 摘要轮数 / 字符数；新增 `tests/agent-loop-compress.test.ts` 8 例；A 级 `typecheck` / `npm test` 364（363 pass + 1 skip） / `build` 全绿；B 级（用户手工，2026-11-30 通过）：mock 10 轮与真实 API 滚动摘要均出现压缩统计，真实 API 下 `摘要策略` 成功（tokens ≈130k → ≈1.2k，摘要 441→1316 字符）；证据 `spikes/.out/v2-1-3-b-clean.log`、`v2-1-3-b-real.log`。详见 HANDOFF §7 会话 45。
> **V2-1-4 证据（会话 46，2026-11-30）**：`src/session/store.ts` 升 v2，`SessionFile` 增 `summary?` / `summarizedTurns?`（只增不改）；v1 文件读取时先备份 `session.json.bak` 再迁移（消息不丢），损坏文件只备份不覆盖；`createCompressor` 增 `initialCoveredTurns` 与 `onSummaryChange`，TUI 启动恢复摘要状态、每轮保存回写；新增 `tests/session-store-v2.test.ts` 9 例；A 级 `typecheck` / `npm test` 373（372 pass + 1 skip） / `build` 全绿；B 级（用户手工，2026-11-30 通过）：真实对话 10+ 轮退出重启后摘要仍在、未重复调用摘要。详见 HANDOFF §7 会话 46。
> **V2-1-5 证据（会话 47，2026-11-30）**：阶段验收通过——60 轮剧本 P0 关键事实 5/5（修复摘要 prompt 尾部截断前为 3/5）；P1 三时间点单次压缩 4.52s / 11.92s / 14.14s（均 <15s），摘要调用恒为 1 次/次压缩；A 级 `typecheck` 0 / `npm test` 373（372 pass + 1 skip）/ `build` 0；验收记录 `docs/v0.2/acceptance/v0.2-s1.md`；tag `v0.2-s1`。详见 HANDOFF §7 会话 47。

## V2-2 · 多会话管理（3–4 天）

| ID | 任务 | 产物 | 验收要点 | 估时 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| V2-2-1 | 会话存储 v2 | `session/store.ts` + 单测 | `.mewcode/sessions/<id>.json` + `index.json`；原子写；标题取首条 user 消息（≤60 字）；索引损坏可重建；v1 自动迁移并留 `.bak` | 1–1.5 天 | V2-1-4 | done |
| V2-2-2 | CLI 参数与选择逻辑 | `config.ts` / `index.ts` + 单测 | `--resume`（无参进选择器/带 id 直接进）、`--list`（非交互表格）、`--new`；参数冲突有明确报错；usage 更新 | 0.5–1 天 | V2-2-1 | done |
| V2-2-3 | 启动会话选择器 | `src/ui/SessionPicker.tsx` + B 级手测 | 最近 10 条（标题/时间/条数）；↑↓ 选择、Enter 进入、Esc 取消（按新会话启动）；空列表直接新会话 | 0.5–1 天 | V2-2-2 | done |
| V2-2-4 | 会话生命周期贯通 | `/clear` + header 显示 + 保存恢复 | 新会话不覆盖旧文件；header 显示 id/标题；每轮保存到正确文件；损坏会话降级提示 | 1 天 | V2-2-3 | done |
| V2-2-5 | 阶段验收 + tag | 验收记录；tag `v0.2-s2` | 同工作区 3 会话互不覆盖；重启恢复指定会话；迁移演练通过 | 0.5 天 | V2-2-4 | done |

> **V2-2-1 证据（会话 48，2026-11-30）**：`src/session/store.ts` 升级为多会话存储——`.mewcode/sessions/<id>.json` + `sessions/index.json`（会话文件是事实来源，索引缺失/损坏/与目录不一致时扫描重建）；原子写 tmp→rename；标题取首条 user 消息（折叠空白、按码点截断 ≤60 字，缺省「新会话」）；新增 `listSessions` / `loadLatestSession` / `loadSessionById` / `saveSession`；旧单文件 `session.json`（v1/v2）首次启动自动迁移、源文件改名 `.mewcode/session.json.bak`（损坏文件只备份不覆盖、重复启动不重复迁移）；改写 `tests/session.test.ts` 13 例 + `tests/session-store-v2.test.ts` 14 例，`tests/config.test.ts` 会话端到端适配新布局；A 级 `typecheck` 0 / `npm test` 377（376 pass + 1 skip）/ `build` 0。详见 HANDOFF §7 会话 48。
> **V2-2-2 证据（会话 49，2026-11-30）**：`src/config.ts` 新增 `--resume [id]` / `--list` 解析、参数冲突校验与 usage 更新；`src/index.ts` 新增 `--list` 非交互分支（不加载模型、不启动 TUI）与会话表格式化，TUI 按 id 恢复会话、坏 id/坏文件抛可操作错误；新增 `tests/config-resume.test.ts` 9 例（解析/冲突/列表/恢复/无 id 降级/坏 id/坏文件）；A 级 `typecheck` 0 / `npm test` 386（385 pass + 1 skip）/ `build` 0。详见 HANDOFF §7 会话 49。
> **V2-2-3 证据（会话 50，2026-11-30）**：新增 `src/ui/SessionPicker.tsx` 会话选择器（最近 10 条，↑↓/Enter/Esc，Esc 取消按新会话启动；标题·id·时间·条数，超 10 条只显示最近 10 条）+ `src/ui/session-picker-state.ts` 纯逻辑（`SESSION_PICKER_LIMIT` / `selectVisibleSessions` / `moveCursor` / `formatPickerTime`）+ `src/ui/start-session-picker.tsx` 渲染入口；`src/index.ts` 接线 `--resume` 无 id：空工作区直接新会话并提示、非空打开选择器，选中按 id 恢复、损坏会话报可操作错误；新增 `tests/session-picker.test.ts`（纯逻辑 3 例 + 接线 4 例），`tests/config-resume.test.ts` 适配注入选择器；A 级 `typecheck` 0 / `npm test` 393（392 pass + 1 skip）/ `build` 0；B 级 3 条已由用户 2026-11-30 实机通过。详见 HANDOFF §7 会话 50。
> **V2-2-4 证据（会话 51，2026-11-30）**：`src/session/store.ts` 索引条目增运行时 `corrupt` 标记（`markCorruptEntries`/`stripCorruption`，损坏不落盘）+ `saveSession` 返回 `title`；`src/ui/App.tsx` header 显示 `会话 <id> · <title>`、每轮保存后 id 变化提示、`/clear` 清空并开新会话（生成中拒绝）；`src/index.ts` 压缩器可重建 + `startNewSession` + `persistMessages` 返回会话信息 + 选择器加载损坏条目降级 + `--list` 标 `（损坏）`；`src/ui/SessionPicker.tsx` 损坏条目标记且不可进入；新增 `tests/session-lifecycle.test.ts` 5 例、`session-store-v2` +2 例；A 级 `typecheck` 0 / `npm test` 400（399 pass + 1 skip）/ `build` 0；B 级 3 条已由用户 2026-11-30 实机通过。详见 HANDOFF §7 会话 51。
> **V2-2-5 证据（会话 52，2026-11-30）**：v0.2-s2 阶段验收——验收记录 `docs/v0.2/acceptance/v0.2-s2.md`；A 级 `typecheck` 0 / `npm test` 400（399 pass + 1 skip）/ `build` 0；session 相关 5 文件 50 例全过；v1 迁移演练 11/11（备份后迁移、`.bak` 保留、重复启动不重复迁移）；同工作区 3 会话重启恢复演练 18/18（内容不串/标题正确/互不覆盖）；tag `v0.2-s2` 于 PR #13 squash 合并后推送。

## V2-3 · Slash 命令（2–3 天）

| ID | 任务 | 产物 | 验收要点 | 估时 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| V2-3-1 | 解析器与帮助文本 | `src/ui/commands.ts` + 单测 | `parseSlash` 纯函数；`/`、未知命令、多余空格、多参数、中文输入都有确定结果；帮助文本含快捷键 | 0.5 天 | V2-2-4 | done |
| V2-3-2 | 执行器与模型控制器 | `commands.ts` + `index.ts` + 单测 | `/help` 列表；`/clear` 清空并开新会话；`/model` 查看/切换；切换后重建 LlmClient、会话 model 更新 | 1 天 | V2-3-1 | done |
| V2-3-3 | App 接线与忙碌保护 | `ui/App.tsx` + B 级手测 | slash 不发给模型；提示进历史区；生成中拒绝并说明；中文 IME 下输入 `/` 正常 | 0.5–1 天 | V2-3-2 | done |
| V2-3-4 | 阶段验收 + tag | 验收记录；tag `v0.2-s3` | 三条命令全可用；未知命令不产生请求；HANDOFF §7 回填 | 0.5 天 | V2-3-3 | done |
> **V2-3-1 证据（会话 54，2026-11-30）**：新增 `src/ui/commands.ts`——`parseSlash` 纯函数（仅行首 ASCII `/` 视为命令；名称大小写不敏感；连续空白折叠；`/`、未知命令、多参数、中文参数均返回确定结构）+ `SLASH_COMMAND_NAMES` 与 `SLASH_HELP_TEXT`（三条命令 + Esc/Ctrl+C/Shift+Enter）；新增 `tests/ui-commands.test.ts` 21 例；A 级 `typecheck` / `npm test` 421（420 pass + 1 skip）/ `build` 全绿；未接 App（接线归 V2-3-3）。详见 HANDOFF §7 会话 54。

> **V2-3-2 证据（会话 55，2026-11-30）**：新增 `executeSlash`（help/clear/model/unknown 四类结果，全部纯文本、不产生 LLM 调用）、`createSlashModelController`（`/model` 切换时用 `createClient` 重建 `LlmClient`、更新 `currentModel`、回调 `onModelChanged`；空名/超长/工厂抛错均返回可读失败且状态不变）与 `createSlashContext`；`index.ts` 接入模型控制器（`persistMessages` 用 `modelController.currentModel` 落盘会话 model；`launchTui` 注入 `slash` 执行器，App 消费归 V2-3-3）；`tests/ui-commands.test.ts` 21→35 例（执行器 8 / 控制器 5 / main 集成 1）；A 级 `typecheck` 0 / `npm test` 435（434 pass + 1 skip）/ `build` 0；B 级 1 条已由用户 2026-11-30 真实 API 通过（`/model` 切换后对话正常；见 `docs/v0.2/acceptance/v0.2-s3.md` §2.1）。详见 HANDOFF §7 会话 55。

> **V2-3-3 证据（会话 56，2026-11-30）**：`src/ui/App.tsx` 接入 slash 执行器——`handleSubmit` 先用 `routeSubmit` 路由（空输入忽略；slash 命中执行器、只写历史区不进 `runTurn`；生成中一律拒绝并提示 Esc 中断；普通文本照旧排队）；`applySlashOutcome` 处理 message/clear（clear 清空消息、排队与错误态）；`src/ui/start-tui.tsx` 透传 `slash`；`src/ui/commands.ts` 新增纯函数 `routeSubmit` 与 `BUSY_SLASH_MESSAGE`；`tests/ui-commands.test.ts` 35→40 例（路由/忙碌拒绝/生成中文本放行）；A 级 `typecheck` 0 / `npm test` 440（439 pass + 1 skip）/ `build` 0；B 级 4 条已由用户 2026-11-30 实机通过（`/help` `/clear` `/model` 本地生效不发给模型、生成中拒绝、中文 IME 输入 `/` 正常、未知命令提示）；slash 候选补全见计划外 V2-3-3b。详见 HANDOFF §7 会话 56。

> **V2-3-4 证据（会话 58，2026-11-30）**：阶段验收通过（S3 Slash 命令，tag `v0.2-s3`）——三条命令 `/help` `/clear` `/model` 本地执行不发给模型、未知命令不产生请求、生成中拒绝并提示 Esc、中文 IME 正常、slash 候选补全（计划外 V2-3-3b）；A 级 `typecheck` 0 / `npm test` 443（442 pass + 1 skip）/ `build` 0 / `tests/ui-commands.test.ts` 43 例全过；B 级由用户 2026-11-30 实机/真实 API 通过（见 `docs/v0.2/acceptance/v0.2-s3.md` §2.1）；tag `v0.2-s3` 于合并后推送。详见 HANDOFF §7 会话 58。

## V2-4 · MCP 工具接入（4–5 天）

| ID | 任务 | 产物 | 验收要点 | 估时 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| V2-4-1 | 依赖与配置 | `package.json`、`src/mcp/config.ts`、示例配置 + 单测 | `@modelcontextprotocol/sdk@1.32.2`；`.mewcode/mcp.json` 校验（command/args/env）；`MEWCODE_MCP=0` 关闭；记录 `npm ls` 与打包体积 | 0.5–1 天 | V2-3-4 | done |
| V2-4-2 | 客户端管理 | `src/mcp/client.ts` + fixture 集成测试 | 连接（5s 超时）、`tools/list`、`callTool`（60s 超时）、`close`、单 server 失败隔离、状态上报 | 1–1.5 天 | V2-4-1 | done |
| V2-4-3 | 工具适配器 | `src/mcp/adapter.ts` + 单测 | `mcp__<server>__<tool>` 命名/冲突处理；inputSchema 映射；`readOnlyHint`；结果 30KB 截断；错误映射为 `ok:false` | 1 天 | V2-4-2 | done |
| V2-4-4 | 权限与 UI 集成 | gate/App/headless + 集成测试 | MCP 工具默认 ask；`trustReadOnly` 默认 false；headless 默认拒绝；header 显示 server 状态；工具名可读 | 1 天 | V2-4-3 | done |
| V2-4-5 | 阶段验收 + tag | 验收记录；tag `v0.2-s4` | 真实 filesystem server 可列/可调；server 崩溃不拖垮本地工具；退出无孤儿进程 | 0.5–1 天 | V2-4-4 | done |

> **V2-4-1 证据（会话 59，2026-11-30）**：`package.json` 精确新增 `@modelcontextprotocol/sdk@1.32.2`（lock 同步）；新增 `src/mcp/config.ts`（`loadMcpConfig`/`parseMcpConfigFile`/`isMcpDisabled`/`resolveMcpConfigPath`，校验 `.mewcode/mcp.json` 的 servers/command/args/env/trustReadOnly，`MEWCODE_MCP=0|false|off|no` 直接 disabled）+ 根目录 `mcp.example.json` 示例；`tests/mcp-config.test.ts` 18 例；A 级 `typecheck` 0 / `npm test` 461（460 pass + 1 skip）/ `build` 0；P1 A 体积实测：新增 95 个包 / 16.66 MiB unpacked（SDK 本体 4.28 MiB，直接依赖 17，最大单包 `zod@4.6.7` 6.15 MiB），`npm pack --dry-run` = 109 files / tarball 336,991 B / unpacked 1,004,029 B；证据 `spikes/.out/v2-4-1-deps.json`；数据已回填 ADR-0001 §D-2/§5/§6。详见 HANDOFF §7 会话 59。

> **V2-4-2 证据（会话 60，2026-11-30）**：新增 `src/mcp/client.ts`——`connectMcpServers(config, options)` 并发连接各 server（默认连接 5s、调用 60s 超时），连接成功列出 `tools/list`（归一化 name/description/inputSchema/readOnlyHint），`callTool(server, tool, args)` 返回归一化 content 块与 `isError`，`close()` 关闭全部子进程；单 server 启动崩溃/无响应只标记 `failed` 且不影响其它 server。新增 `tests/fixtures/mcp-echo-server.mjs`（echo/fail/slow/big + `MCP_FIXTURE_MODE=crash|hang`，逐行 JSON-RPC，`process.execPath` 启动、不联网）与 `tests/mcp-client.test.ts` 12 例；A 级 `typecheck` 0 / `npm test` 473（472 pass + 1 skip）/ `build` 0。未改 `src/types.ts`，未接工具表/UI（V2-4-3/4）。详见 HANDOFF §7 会话 60。

> **V2-4-3 证据（会话 61，2026-11-30）**：新增 `src/mcp/adapter.ts`——`adaptMcpTools(source, options)` 把已连接 server 的工具映射为 `ToolDefinition`：命名 `mcp__<server>__<tool>`（非法字符转 `_`、超 64 字符截断 + 4 位哈希、规范化重名哈希消歧）、inputSchema 直通、description 标注来源 server 与只读提示；`readOnlyHint` 默认不绕过 Gate（`readOnly: false`），仅 `trustReadOnly(serverName) === true` 时标记只读；结果渲染 text 拼接 / image 与其它块占位 / `isError` → `ok:false`、失败带「下一步」，单次输出 30KB 截断并加标记；失败 server 不注册工具。新增 `tests/mcp-adapter.test.ts` 14 例（含真实 fixture 集成）。A 级 `typecheck` 0 / `npm test` 487（486 pass + 1 skip）/ `build` 0；未改 `src/types.ts`，尚未接 ToolRegistry/gate/UI（V2-4-4）。详见 HANDOFF §7 会话 61。

> **V2-4-4 证据（会话 62，2026-11-30）**：新增 `src/mcp/runtime.ts`——`loadMcpRuntime({ workspace, env })` 读取 `.mewcode/mcp.json` → `connectMcpServers`（连接 5s / 调用 60s）→ `adaptMcpTools`（`trustReadOnly` 只对显式配置 `trustReadOnly: true` 的 server 生效），返回 `{ kind, notice, tools, servers, close }`；坏配置/连接失败/工具注册失败只生成一行降级 notice + `tools: []`，不抛错（D9 失败隔离）。`src/tools/index.ts` 的 `createDefaultRegistry(extraTools)` 支持追加 MCP 工具；`src/index.ts` 的 TUI 与 headless 均加载注册 MCP 工具（headless 仍由 Gate 默认拒绝非只读），并在退出 `finally` 关闭子进程；`src/ui/App.tsx`/`start-tui.tsx` 新增 `mcpNotice` header 状态行（未配置/已关闭不显示）。新增 `tests/mcp-permissions.test.ts` 10 例（默认 ask、headless 拒绝、`trustReadOnly` 默认关、坏配置降级、单 server 失败隔离、`MEWCODE_MCP=0`、header 状态、`close` 幂等）。A 级 `typecheck` 0 / `npm test` 497（496 pass + 1 skip）/ `build` 0；未改 `src/types.ts`。B 级：真实 filesystem server 手测已由用户 2026-12-01 实机通过（见 HANDOFF §7 会话 62/63）。详见 HANDOFF §7 会话 62。

> **V2-4-5 证据（会话 63，2026-12-01）**：新增 `docs/v0.2/acceptance/v0.2-s4.md`（A 级 typecheck 0 / `npm test` 497（496 pass + 1 skip）/ build 0 / MCP 四套件 54/54；B 级 3 条真实 filesystem server 由用户 2026-12-01 实测通过）；真实 server 预验证脚本 `spikes/.out/mcp-b-probe.mts`（connected / 16 工具 / `read_file` 成功 / 无孤儿进程）；真实 server 配置用 `cmd /c npx -y @modelcontextprotocol/server-filesystem <workspace>`（`mcp.example.json` 已随 `8fbb3e1` 修正）；tag `v0.2-s4` 于合并 `f3c6e86` 后推送。详见 HANDOFF §7 会话 63。

## V2-5 · npm 发布与收尾（2–3 天）

| ID | 任务 | 产物 | 验收要点 | 估时 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| V2-5-1 | 发布配置 | `package.json` + `npm pack --dry-run` 记录 | `private:false`；license 已确认；`files` 收敛；`prepublishOnly` 跑 typecheck+test+build；版本 0.2.0；包体积有记录 | 0.5–1 天 | V2-4-5 | done |
| V2-5-2 | 文档更新 | README / CHANGELOG / docs 索引 / HANDOFF | README 含新功能、`npx` 安装、MCP 配置与安全警告；CHANGELOG 记录 0.2.0；索引无死链 | 1 天 | V2-5-1 | done |
| V2-5-3 | 安装验证 | 临时目录安装记录 | `npm i <tarball>` 后 `npx mewagent --mock --print` 成功；`npm link` 全局命令正常；Windows + Node 22 至少一例 | 0.5–1 天 | V2-5-2 | done |
| V2-5-4 | 发布执行 | npm 包 + GitHub Release + tag `v0.2.0` | `npm view mewagent version`=0.2.0；`npx mewagent@0.2.0 --mock --print` 成功；Release notes 与 tag 对应 | 0.5 天 | V2-5-3 | done |
| V2-5-5 | 最终验收与收尾 | checklist 全勾；HANDOFF 更新 | 12 条成功标准逐条有证据；v0.1 330 回归 + 新增全绿（≥420）；知识交接完成 | 0.5–1 天 | V2-5-4 | done |

> **V2-5-4 证据（会话 67，2026-12-04）**：npm 发布 `mewagent@0.2.0` 完成——`npm view mewagent version`=0.2.0、`dist-tags.latest`=0.2.0、`dist.shasum`=`3c7cae966772829d9df0d480dfeb114078d9f744`（与本地 `npm publish --dry-run` 一致）；干净目录 `npx mewagent@0.2.0 --mock --print "你好"` exit 0；annotated tag `v0.2.0` 打在 `e54801e` 并推送，GitHub Release 已创建（`https://github.com/zcslack17858645276-del/MewAgent/releases/tag/v0.2.0`）；发布记录 `docs/v0.2/acceptance/v0.2.0-release.md`；A 级 `typecheck` 0 / `npm test` 499（498 pass + 1 skip）/ `build` 0。详见 HANDOFF §7 会话 67。

> **V2-5-5 证据（会话 68，2026-12-04）**：v0.2 最终验收通过——12 条成功标准逐条证据（`docs/v0.2/acceptance/v0.2.0-final.md` §2）、checklist 37 项全勾（`docs/v0.2/checklist.md`）、3 分钟演示自动化等价 + 手跑脚本（`docs/demo.md` §5）、回滚预案（plan §10 + GitHub Release「回滚」小节）；A 级 `typecheck` 0 / `npm test` 499（498 pass + 1 skip）/ `build` 0；v0.1 330 例回归全绿；`src/` 无 `any` 逃逸；npm `mewagent@0.2.0`（latest，MIT）与 GitHub Release 已发布。详见 HANDOFF §7 会话 68。

> **V2-5-1 证据（会话 64，2026-12-01）**：新增 `LICENSE`（MIT，`Copyright (c) 2026 zcslack17858645276-del`）；`package.json` → version `0.2.0`、`private:false`、`license:"MIT"`、`files` 收敛为 `["dist","README.md","mcp.example.json",".env.example"]`（`LICENSE` 由 npm 自动包含，`docs/`、`AGENTS.md` 不进包）、新增 `prepublishOnly`（typecheck+test+build）；`package-lock.json` 根版本同步 `0.2.0`；`tests/core.test.ts` 更新版本断言并新增发布配置 / LICENSE 断言。`npm pack --dry-run`：**99 files / tarball 168,205 B / unpacked 641,732 B**，不含 `.env`/`node_modules`/`tests`/`docs`/`spikes`；`dist/index.js` shebang 存在。A 级 `typecheck` 0 / `npm test` **499（498 pass + 1 skip + 0 fail）** / `build` 0 / `npm run prepublishOnly` 0。未改契约 `src/types.ts`。详见 HANDOFF §7 会话 64。

> **V2-5-2 证据（会话 65，2026-12-01）**：根 `README.md` 升级到 v0.2.0 口径（npm 安装、新功能速览、Slash 命令、MCP 工具与安全警告、环境变量、多会话/恢复、文档索引与 MIT License；仓库内相对链接改为 GitHub 绝对链接以适配 npm 页面）；新增 `CHANGELOG.md`（0.2.0 Added/Changed/Fixed/Known limitations + 0.1.0，Keep a Changelog 格式）；同步 `docs/v0.2/README.md` 状态与文档地图（28 个 task）、HANDOFF §1/§7/§8、tasks/checklist #19–#21。A 级 `typecheck` 0 / `npm test` 499（498 pass + 1 skip + 0 fail）/ `build` 0；文档链接检查 0 死链（`spikes/.out/v2-5-2-links.txt`）；`npm pack`（99 files / 170.6 kB / 649.7 kB）后临时目录 `npm install <tarball>`（139 包）并运行 `mewagent.cmd --version`（0.2.0）与 `--mock --print`（0 退出）通过（真实 `npx mewagent` 待 V2-5-4）。详见 HANDOFF §7 会话 65。

> **V2-5-3 证据（会话 66，2026-12-01）**：安装验证通过——`npm pack` 产出 `mewagent-0.2.0.tgz`（170,557 B）；空目录 `npm install <tarball>` 后 `npx mewagent --mock --print "你好"` exit 0（headless mock 两轮；安装包仅 `dist`/`README.md`/`LICENSE`/`mcp.example.json`/`.env.example`/`package.json`）；隔离 `npm_config_prefix` 下 `npm link` 后任意目录 `mewagent --version`=0.2.0 且 `--mock --print` exit 0；Windows + 官方 Node v22.23.5 下 `dist/index.js` 与 `npx mewagent` 均 exit 0、中文无乱码。记录见 `docs/v0.2/acceptance/v2-5-3-install-verify.md`；A 级 `typecheck` 0 / `npm test` 499（498 pass + 1 skip）/ `build` 0。详见 HANDOFF §7 会话 66。

---

## 计划外任务

| ID | 任务 | 说明 |
|---|---|---|
| HF-* | 热修 | 只对已发布/已合并内容做最小修复；必须补测试并在 HANDOFF §7 记录；不夹带新功能 |
| V2-3-3b | slash 候选补全（计划外，用户要求） | 输入 `/` 或命令前缀时在输入框上方列出候选；↑↓ 选择、Tab/Enter 补全、已输全命令名时 Enter 直接执行、Esc 关闭；纯逻辑 `getSlashSuggestions`/`applySlashSuggestion`/`isExactSlashSuggestion` 在 `src/ui/commands.ts`，交互在 `src/ui/InputBox.tsx`；2026-11-30 实现并合并；B 级 4 条已由用户 2026-11-30 实机通过（输入 `/` 出现候选、前缀过滤、↑↓/Tab/Enter 补全与执行、Esc 关闭），详见 HANDOFF §7 会话 57 |

## 更新规则

1. 开工：把 task 置 `doing`，在 HANDOFF §7 写"会话 N 开工 V2-x-y"。
2. 完成：贴证据（测试命令/输出摘要/B 级记录），置 `done`；同时更新对应测试章节（若验收步骤变了）。
3. 阻塞：置 `blocked` 并写清"卡在哪、需要谁/什么"；不要静默跳过。
4. 阶段结束：跑 [testing.md](./testing.md) §4 回归，打 tag，回填 HANDOFF §7 与 §1。
5. 发现新需求：先记到 [plan.md](./plan.md) §4 非目标或本文件"计划外任务"候选，不直接开工。
