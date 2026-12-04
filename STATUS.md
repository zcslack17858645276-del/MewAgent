# STATUS：MewAgent 当前状态

> 单一状态入口（2026-12-04 起）。`HANDOFF.md` §1 保留历史决策与 hotfix 记录，日常只需看本文件。
> 最后更新：2026-12-04 · 会话 87（V3-4-3 发布候选）

## 版本与阶段

| 项目 | 状态 |
|---|---|
| 已发布 | `mewagent@0.2.0`（npm latest，MIT） |
| 进行中 | v0.3 发布候选（范围 9 项、18 个 task 全部完成） |
| 已完成阶段 | V3-0 基线、V3-1 重试、V3-2 用量/压缩/记忆/命令/TUI、V3-3 MCP 远程、V3-4-1 遗留收口、V3-4-2 发布自动化、V3-4-3 最终验收 |
| 未完成 | 0.3.0 发布动作（push / npm publish / GitHub Release，需用户执行） |
| 测试基线 | `npm test` → 665（664 pass + 1 skip + 0 fail），26 suites |
| 类型/构建 | `tsc --noEmit` 0 错；`npm run build` 0 |

## tag

| tag | 状态 |
|---|---|
| `v0.3-s1` | 已推送 |
| `v0.3-s2` | 本地（待 push） |
| `v0.3-s3` | 本地（待 push） |
| `v0.3.0` | 本地 annotated（指向发布候选提交，待 push） |

## 下一步

1. **用户完成发布**：`git push origin main --tags`（13 个提交 + `v0.3-s2`/`v0.3-s3`/`v0.3.0`）→ `release.yml` 自动 `npm publish` + GitHub Release。
2. **发布前一次性配置**：npmjs.com → mewagent → Settings → Trusted Publisher（repo `zcslack17858645276-del/MewAgent`、workflow `release.yml`、environment 留空），步骤见 README「维护者发布」。
3. **B 级验收回填**：`docs/v0.3/checklist.md` 的 6 项 ⚠️ + 4 项 ⏳（真实 `/cost` 对照、价格配置、旧会话打开、长会话压缩、memory 注入、三种宽度、发布后 `npm view`），完成后在 `acceptance/v0.3.0-release.md` 签字。
4. 发布后：24h 真实使用复核（`checklist.md` §7），收集 v0.3 复盘素材。

## 待用户（阻塞或需你操作）

| # | 事项 | 卡点 |
|---|---|---|
| 1 | `gh auth login -h github.com` | token 401，导致全部 push/PR/tag 推送/Release 暂停（本地已积累 13 个提交 + 3 个 tag） |
| 2 | npm 处置 `mewagent@0.0.0-stage` | 72h unpublish 窗口到 **2026-12-07 09:24**（本地时间），需 OTP：`npm unpublish mewagent@0.0.0-stage`；过期改为 `npm deprecate mewagent@0.0.0-stage "占位包，请用 0.3.0+"` |
| 3 | HF-2/HF-3 共 8 条 B 级复核 | 需另一台干净机器（含 macOS/Linux 或无全局写权限的账户），见 `docs/testing.md` HF-2/HF-3 小节 |
| 4 | 真实远端 MCP server 的 B 级 | 需你提供可访问的 MCP 地址与 token，见 `docs/v0.3/acceptance/v0.3-s3.md` §2 |
| 5 | 旧分支清理 | `git push --delete` 与 `git branch -D` 被本机策略层拦截；清单与命令见 [`docs/v0.3/branch-cleanup.md`](docs/v0.3/branch-cleanup.md) |
| 6 | 3 分钟 demo 的交互部分 | 离线 headless 部分已跑（`demo/log-2026-12-04.txt`）；TUI 交互（审批、diff、`/mcp`）需你在终端里走一遍 |
| 7 | npm Trusted Publisher 一次性配置 | npmjs.com → mewagent → Settings → Trusted Publisher：repo `zcslack17858645276-del/MewAgent`、workflow `release.yml`、environment 留空；不配则 tag 发布的 `npm publish` 会失败（见 README「维护者发布」） |
| 8 | 0.3.0 发布复核 | `git push origin main --tags` 后看 `release.yml` 结果、`npm view mewagent version` = 0.3.0、`npx mewagent@0.3.0 --mock --print "你好"` |

## 文档入口

| 文件 | 用途 |
|---|---|
| [`HANDOFF.md`](HANDOFF.md) | 已定决策（§4）、Git 流程（§5）、红线、历史会话记录（§7） |
| [`docs/v0.3/README.md`](docs/v0.3/README.md) | v0.3 文档地图与阅读顺序 |
| [`docs/v0.3/plan.md`](docs/v0.3/plan.md) | v0.3 规划（范围、架构、测试、风险） |
| [`docs/v0.3/tasks.md`](docs/v0.3/tasks.md) | 唯一任务看板（18 项全部 done） |
| [`docs/v0.3/testing.md`](docs/v0.3/testing.md) | 每 task 的 A/B 级测试步骤 |
| [`docs/v0.3/checklist.md`](docs/v0.3/checklist.md) | 发布前 44 项清单 |
| [`docs/v0.3/acceptance/`](docs/v0.3/acceptance) | 阶段验收记录（s1/s2/s3/v0.3.0） |
| [`AGENTS.md`](AGENTS.md) | 所有 AI 代理的规则与红线 |
| [`docs/demo.md`](docs/demo.md) | 3 分钟演示脚本 |

## 更新约定

- 版本/阶段/下一步/阻塞只改本文件；**不要**再往 `HANDOFF.md` §1 追加状态行。
- 每个 task 完成后：`docs/v0.3/tasks.md` 改状态 + 证据块；本文件的「测试基线」「下一步」同步；重大决策才写 `HANDOFF.md` §4/§7。
- 本文件目标 ≤100 行，超过就压缩或移入 `HANDOFF.md` §7。
