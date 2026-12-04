# Changelog

本项目从 0.2.0 起按 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 记录；版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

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
