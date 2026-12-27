# Changelog

本项目从 0.2.0 起按 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 记录；版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Fixed

v0.4.1 稳定性修复，详见[候选验收记录](docs/v0.4.1/acceptance/candidate.md)。

- `/clear` 后主代理和子代理重新申请写入权限。Windows 上按实际目录联接目标检查工作区边界。
- `/compact` 保留原始会话，模型请求按已摘要轮次去重。续答失败时保存已经完成的工具调用、结果和用量，恢复时不重放操作。
- 跨行替换保留文件的换行风格，修正 CRLF 删除残留和预览偏差。
- 流内错误、异常断流会提示未完成，已有输出时不重试。支持没有末尾换行的 `[DONE]`。
- 子代理跟随当前模型。用量统计覆盖自动摘要、手动摘要和子代理，恢复会话后继续累计。
- 分段读取按未读行列续读。读取结果和子代理输出按 UTF-8 字节限制在 30 KiB 内，包含标题和提示。
- MCP 按游标加载全部工具并保留跨页校验。单个服务分页异常时，其他服务仍可用。
- 项目环境文件优先于用户环境文件，空配置回落到下一层。
- `--list` 只读查询会话，正常加载时仍可迁移旧格式。
- 发布工作流拒绝同时诊断和发布。只有正式版本标签才比较包版本，阶段标签只执行校验。

## [0.4.0] - 2026-12-08

主题：**P2 扩展点**——按仓库定制 MewAgent：自定义命令、Skill、Hook、SubAgent、Plan 模式。
`src/types.ts` 未改动，零新依赖；项目级扩展能力默认关闭，需要显式开关。

### Added

- **自定义命令**（V4-1，`src/commands/custom.ts`）：`~/.mewcode/commands/*.md`（用户级）与 `<workspace>/.mewcode/commands/`（项目级，需 `MEWCODE_PROJECT_COMMANDS=1`）注册为 Slash 命令；frontmatter 只认 `description`；正文支持 `$ARGUMENTS` / `$1..$9`，无占位符时追加参数；展开一次、不递归；内置命令同名优先；`MEWCODE_COMMANDS=0` 全关。
- **Skill**（V4-2，`src/context/skills.ts`）：技能目录 `<name>/SKILL.md`，`/skill` 列表、`/skill <name>` 激活、`/skill off` 退出；激活后每轮 system prompt 追加「## 当前技能：<name>」与正文；正文 >8KB 截断并提示一次；`MEWCODE_SKILLS=0` 全关，项目级需 `MEWCODE_PROJECT_SKILLS=1`。
- **Hook**（V4-3，`src/hooks/`）：`~/.mewcode/hooks.json`（项目级需 `MEWCODE_PROJECT_HOOKS=1`）；事件 `session_start` / `before_tool` / `after_tool` / `session_end`；`before_tool` 退出码 2 拦截并把 stderr 原因回填模型，其余非零/超时只告警；`match` 按工具名过滤；stdin 传 JSON（不含密钥），stdout/stderr 各截断 2KB；单次默认 5s 超时；`MEWCODE_HOOKS=0` 全关。
- **SubAgent**（V4-4，`src/tools/subagent.ts`）：第 7 个工具，把只读调查派给子循环并把报告回填主对话；结构防递归（子代理看不到 `subagent`）；`maxSteps` 默认 10、夹取 1–30（`MEWCODE_SUBAGENT_MAX_STEPS`）；进度与用量回传（`/cost` 增加「其中子代理」明细）；结果 30KB 截断；>40k token 提示缩小范围；不压缩上下文（ADR-0002）。
- **Plan 模式**（V4-5，`src/agent/plan-mode.ts`）：`/plan` 切换、`/plan on|off`；prompt 追加「## 计划模式」（只读调查、先给分步计划）；权限闸包装在计划模式下拒绝 `write_file` / `edit_file` / `bash` 且不弹审批，只读工具与 `subagent` 放行；状态行后缀 ` [计划模式]`；不持久化。
- **状态行后缀**：技能（`技能: <name>`）、子代理（`子代理运行中：…`）、计划模式三个后缀与重试/压缩提示按优先级共存。

### Fixed

- 配置读取容忍 UTF-8 BOM（`config.json` / `hooks.json` / `mcp.json`）：PowerShell 5.1 `Set-Content -Encoding UTF8` 写出的文件不再整份失效（`src/config.ts` 的 `stripBom`）。
- `/compact` 异步竞态：压缩期间新消息 / `/clear` / 重复 `/compact` 不再被旧结果整体覆盖；压缩中 Esc 可取消且历史不变。
- `/cost` 增加子代理用量明细，标题改为「本会话累计」。

### Changed

- 内置 Slash 命令从 8 条增至 10 条（新增 `/skill`、`/plan`），help、补全与未知命令提示同步。
- 头部版本 0.4.0；无破坏性变更（`src/types.ts` 与 v0.3.0 逐字节一致，依赖数量不变）。

## [0.3.0] - 2026-12-04

主题：**稳定性 + 可观测性 + MCP 远程**——让日常使用更抗抖动、成本可见、能连远端 MCP。

### Added

- **网络错误重试与断流恢复**（V3-1-1，`src/llm/retry.ts`）：5xx / 429 / ECONNRESET 等可重试错误自动退避重试（指数退避 + jitter，429 遵循 `Retry-After`，默认最多 3 次）；**只在收到首个 delta 前重试**，已输出文本不重复；abort 立即退出；`MEWCODE_RETRY_MAX` / `MEWCODE_RETRY_BASE_MS` 可调；状态行显示「第 N 次重试（X 秒后）」。
- **真实 token 用量与成本统计**（V3-2-1 ~ V3-2-3）：请求带 `stream_options.include_usage`，解析末块 `usage`；供应商不返回或中断时按字符估算并标注 `≈`；`/cost` 显示本会话输入/输出/累计 token、估算轮次与金额（配置 `MEWCODE_PRICE_INPUT` / `MEWCODE_PRICE_OUTPUT` 后）。
- **会话 v3**：会话文件持久化 `usage` 汇总，`--resume` 后 `/cost` 接着累计；v1/v2 自动迁移并保留 `.bak`。
- **压缩可见与超时配置**（V3-2-4）：压缩时状态行「正在压缩上下文（Esc 取消）」，结束追加「已压缩 N 轮（≈X token 已释放）」；`MEWCODE_SUMMARY_TIMEOUT_MS` 可调（夹取 500–120000ms，非法值回落默认并提示一次）。
- **跨会话记忆 `memory.md`**（V3-2-5）：项目级 `<workspace>/.mewcode/memory.md` 与用户级 `~/.mewcode/memory.md` 按序注入 system prompt 的「## 项目约定」；单文件 4096 字符上限，超限截断并提示一次；`MEWCODE_MEMORY=0` 完全关闭。
- **新 Slash 命令**（V3-2-6）：`/compact`（立即压缩并显示保留轮次）、`/init`（生成四节 `memory.md` 模板 + 3–5 条建议，不覆盖已有文件）、`/memory`（来源、字符数、截断、开关）。
- **TUI 打磨**（V3-2-7）：行级 Markdown 渲染（标题/列表/引用/代码块/行内 code/粗高亮）、工具输出 >8 行折叠且 `Ctrl+O` 展开最近一条、`MEWCODE_THEME=plain` 与 `NO_COLOR` 去色、终端 resize 自适应。
- **MCP 远程传输**（V3-3-1 ~ V3-3-3）：server 支持 `url` / `headers` / `timeoutMs`，按 `/sse` 后缀或 `"type":"sse"` 选 SSE、其余走 Streamable HTTP（均用官方 SDK，未加依赖）；连接超时默认 8s、失败重试 1 次、单 server 失败不影响其它 server；`headers` 与 `url` 支持 `${ENV}` 展开（`$$` 转义），缺失变量整份配置报 invalid 且错误不含明文；`/mcp` 列出各 server 的 transport、工具数、失败原因与脱敏后的凭据名。
- **发布自动化**（V3-4-2）：`.github/workflows/release.yml` 走 npm Trusted Publishing + provenance，`guard` 任务确保只有 `vX.Y.Z` 发布 tag 才发版；README 新增维护者发布说明。
- **状态入口与清理**（V3-4-1）：新增 `STATUS.md`（当前状态单一入口）、`docs/v0.3/branch-cleanup.md`（待删分支清单）、`demo/log-2026-12-04.txt`。

### Changed

- 会话格式 v2 → v3（增加 `usage` 汇总）；打开旧会话时自动升级并复制 `.bak`，0.2.0 读 v3 会报「不支持的会话版本：3（期望 2）」。
- `/cost` 口径从「本次运行」改为「本会话」（含恢复前历史）。
- MCP 配置解析结果内部改为判别联合（多一个 `kind` 字段），**`mcp.json` 的 JSON 形状不变**；远程 server 新增可选 `type` / `timeoutMs`。
- 测试从 499 例增至 **665 例（664 pass + 1 skip，55 个文件）**。

### Fixed

- 5xx / 429 / 连接重置不再直接终止本轮对话（可重试错误自动重试；不可重试错误仍立即报错并给下一步）。
- 长会话首次压缩可能 10s+ 且无任何反馈——现在有状态行且可 Esc 取消。
- 长工具输出挤压屏幕——默认折叠，按需展开。

### Upgrade notes

- 0.2.0 → 0.3.0 无需手工迁移：旧会话首次打开自动升级（留 `.bak`），`.env` 与用户配置兼容。
- 重试**默认开启**；如需旧行为可设 `MEWCODE_RETRY_MAX=0`。
- 发布改为 Trusted Publishing：仓库不需要 `NPM_TOKEN`，但需在 npmjs.com 为 `mewagent` 配置 Trusted Publisher（见 README「维护者发布」）。

### Known limitations

- 重试只覆盖「首个 delta 之前」；已经输出部分文本后断流，需要用户重新发送。
- 供应商不返回 `usage` 或响应中断时，`/cost` 的数字是估算值（带 `≈`）。
- 远程 MCP 暂不支持 OAuth / 企业代理认证；凭据请用 `${ENV}` 引用，避免写进配置文件。
- 仍以 Windows + Windows Terminal 为主要验收环境；macOS/Linux 主要保证 CI 单测。

## [0.2.0] - 2026-12-04

首个 npm 发布版本。主题：**精简版 + MCP**（不做多模型协同）。

### Added

- **LLM 滚动摘要压缩**（`src/context/summarize.ts`）：上下文超预算时把旧轮合并为结构化摘要（目标 / 约束 / 决策 / 文件 / 待办），保留最近 2 轮原文，摘要上限 2000 字符；摘要失败、空摘要或超时（15s）自动回退整轮丢弃，不中断本轮。
- **摘要落盘与重启复用**（`src/session/store.ts` 会话 v2）：持久化 `summary` / `summarizedTurns`，重启后不重复摘要同一批旧轮。
- **多会话管理**：会话文件改为 `.mewcode/sessions/<id>.json`，配套可重建的 `index.json`（缺失 / 损坏 / 目录不一致时扫描重建）；新增 `--list`、`--resume [id]`、`--new`；`--resume` 无 id 进入启动会话选择器（最近 10 条，↑↓ / Enter / Esc）；v0.1 单文件会话自动迁移并保留 `session.json.bak`。
- **Slash 命令**（V2-3）：`/help`、`/clear`、`/model [name]`；输入 `/` 弹出候选，↑↓ 选择、Tab/Enter 补全、Esc 关闭；命令只写历史区、不发给模型；生成中拒绝执行并提示先按 Esc。
- **MCP 工具接入**（stdio，V2-4）：读取 `.mewcode/mcp.json` 连接 MCP server；工具命名 `mcp__<server>__<tool>`；输入 schema 映射、30KB 输出截断、错误映射为 `ok:false`；默认走权限审批、headless 默认拒绝、`trustReadOnly` 默认关闭；单 server 失败不影响本地工具，TUI header / headless 输出显示 server 与工具数。
- **npm 发布配置**（V2-5-1）：`package.json` version `0.2.0`、`private:false`、`license:"MIT"`、`files` 收敛、`prepublishOnly` 门禁（typecheck + test + build）；新增 `LICENSE`（MIT）。
- **文档**：v0.2 五件套（plan / tasks / testing / playbook / checklist）、阶段验收记录 `docs/v0.2/acceptance/v0.2-s1…s4`、ADR-0001 依赖策略、本 CHANGELOG。

### Changed

- 会话文件从 `.mewcode/session.json`（单会话）升级为 `.mewcode/sessions/<id>.json`（v2，含 `id` / `title` / `summary`），旧文件自动迁移。
- 上下文压缩从「整轮丢弃」升级为「摘要优先、丢弃回退」；`AgentLoopOptions` 新增可选 `compress` 注入。
- 契约只增不改：`CompressResult` 新增 `summary` / `strategy` / `summarizedTurns` / `summaryChars`；`SessionLoadResult` 新增 `id` / `title` / `summary` / `summarizedTurns`；`SessionSaveResult` 新增 `title`。
- CLI 新增 `--resume` / `--list`，参数冲突给出明确报错与「下一步」。
- 测试从 330 例增至 499 例（498 pass + 1 skip，42 个文件），覆盖摘要 / 多会话 / Slash / MCP。

### Fixed

- 收紧摘要 prompt（全文 ≤1800 字符、五节不可省略），修复长摘要被尾部截断导致「文件」「待办」事实丢失的问题（V2-1-5 验收发现）。
- Windows 上 MCP 子进程无法直接 `spawn("npx")`（无 shell），示例配置改为 `cmd /c npx`；`mcp.example.json` 同步。
- `/clear` 等 slash 命令曾被当作普通消息发给模型，现已由 App 在提交前拦截（V2-3-3）。

### Known limitations

- MCP 仅支持 stdio transport；Windows 需 `cmd /c` 启动 server；连接超时 5s，首次 `npx` 下载慢时可能失败。
- 摘要压缩需要额外一次 LLM 调用，首次可能 10s+（`SUMMARY_TIMEOUT_MS=15s`，超时回退丢弃）。
- TUI 为纯文本渲染，无 Markdown 语法高亮；工具单次输出上限 30KB。
- 主要在 Windows 上开发与验收，macOS/Linux 仅保证 CI 单测通过。

## [0.1.0] - 2026-11-24

首个可用版本：流式对话（手写 SSE）、6 个内置工具、权限审批与危险命令拦截、红绿 diff 展示、单会话恢复、按轮丢弃式上下文压缩、`--print` headless、首启配置向导、用户级 `.env`、一键安装脚本，并通过 10 条成功标准验收（330 例测试）。详见 [`docs/spec.md`](docs/spec.md) 与仓库根目录的 [`MewAgent-v0.1.0-开发复盘.md`](MewAgent-v0.1.0-开发复盘.md)。
