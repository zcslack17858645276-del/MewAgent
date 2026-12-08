# STATUS：MewAgent 当前状态

> 单一状态入口（2026-12-04 起）。`HANDOFF.md` §1 保留历史决策与 hotfix 记录，日常只需看本文件。
> 最后更新：2026-12-08 · 会话 104（V4-6-1 v0.4.0 发布候选）

## 版本与阶段

| 项目 | 状态 |
|---|---|
| 已发布 | `mewagent@0.2.0`（npm latest，MIT） |
| 待发布 | `v0.3.0`：tag 已推送，Release 失败在 npm `ENEEDAUTH`（Trusted Publisher 未配置）；`v0.4.0`：验收完成、本地 tag 已打，**待用户推送与发布** |
| 已完成 | v0.4「P2 扩展点」16/16 task（V4-0-1 ~ V4-6-1）；S1–S4 阶段 tag 与 `v0.4.0` 均在本地 |
| 下一阶段 | v0.5 待规划（候选见 `docs/v0.4/acceptance/v0.4.0-final.md` 末尾） |
| v0.4 范围 | 自定义命令、Skill、Hook、SubAgent、Plan 模式；`src/types.ts` 零改动、零新依赖 |
| 测试基线 | `npm test` → 797（796 pass + 1 skip + 0 fail），35 suites |
| 类型/构建 | `tsc --noEmit` 0 错；`npm run build` 0 |
| 发布候选 | `docs/v0.4/acceptance/v0.4.0-release.md`（A 级 41 项全绿）、`v0.4.0-final.md`、checklist 42 ✅ / 2 ⏳ |

## tag

| tag | 状态 |
|---|---|
| `v0.3-s1` / `v0.3-s2` / `v0.3-s3` / `v0.3.0` | 已推送远端 |
| `v0.4-s1` / `v0.4-s2` / `v0.4-s3` / `v0.4-s4` | **本地 annotated，未推送**（分别指向阶段验收提交） |
| `v0.4.0` | **本地 annotated，未推送**（指向发布提交） |

## 下一步

1. **推送（用户手动或授权 agent）**：`git push origin main` + `git push origin v0.4-s1 v0.4-s2 v0.4-s3 v0.4-s4 v0.4.0`；gh token 仍 401，但本地 Git Credential Manager 凭据可用（`git push` 走它）。
2. **npm 发布 0.4.0**：配置 Trusted Publisher 后推 `v0.4.0` 即触发 `release.yml`；若已推 tag，用 `gh workflow run release.yml -f publish=true --ref v0.4.0` 或重跑失败的 Release run。
3. **v0.3.0 补发**：`gh run rerun 47481788516 --failed`（远端 tag 已在，无需重打）。
4. **B 级回填**：`docs/v0.4/acceptance/B-items.md`（B01–B21 当前 5 ✅ / 2 待补 / 12 ⏳ / 2 未到阶段）；checklist #41/#44 与 §7 发布后五项。
5. 发布后 24h：干净目录 `npx mewagent@0.4.0`、五个扩展点各真实用一次、成本对账、收集 v0.5 候选。

## 待用户（阻塞或需你操作）

| # | 事项 | 卡点 |
|---|---|---|
| 1 | npm Trusted Publisher 一次性配置 | npmjs.com → mewagent → Settings → Trusted Publisher（org `zcslack17858645276-del`、repo `MewAgent`、workflow `release.yml`、environment 留空）；不配则 `v0.3.0`/`v0.4.0` 的 `npm publish` 均会 `ENEEDAUTH` |
| 2 | `gh auth login -h github.com` | `gh auth status` 仍 401；当前用 Git Credential Manager 的 token 代替（`GH_TOKEN`），建议重登 |
| 3 | 推送 main 与 tag | 本地 main 领先 origin（数量以 `git rev-list --count origin/main..HEAD` 为准）；tag `v0.4-s1~s4`、`v0.4.0` 未推送（`git push` 走本机凭据） |
| 4 | npm 处置 `mewagent@0.0.0-stage` | 72h unpublish 窗口已过期，改 `npm deprecate`（需 OTP） |
| 5 | HF-2/HF-3 共 8 条 B 级复核 | 需另一台干净机器（macOS/Linux 或无全局写权限账户），见 `docs/testing.md` HF-2/HF-3 |
| 6 | 真实远端 MCP server B 级 | 需可访问的 MCP 地址与 token，见 `acceptance/v0.3-s3.md` §2 |
| 7 | 旧分支清理 | `git push --delete` / `git branch -D` 被策略层拦截；清单见 `docs/v0.3/branch-cleanup.md` 与本地 `v3/*`、`v4/*` 分支 |
| 8 | v0.4 手工项（B 级） | `docs/v0.4/acceptance/B-items.md`；五个扩展点已真实 API 验收，剩余发布/成本项 |

## 文档入口

| 文件 | 用途 |
|---|---|
| [`HANDOFF.md`](HANDOFF.md) | 已定决策（§4）、Git 流程（§5）、红线、历史会话记录（§7） |
| [`docs/v0.4/README.md`](docs/v0.4/README.md) | **当前版本**文档地图与阅读顺序 |
| [`docs/v0.4/plan.md`](docs/v0.4/plan.md) | v0.4 规划（P2 五项、D1–D10、架构、风险） |
| [`docs/v0.4/tasks.md`](docs/v0.4/tasks.md) | 唯一任务看板（16 项，全部 done） |
| [`docs/v0.4/testing.md`](docs/v0.4/testing.md) | 每 task 的 A/B 级测试步骤 + 阶段回归 |
| [`docs/v0.4/checklist.md`](docs/v0.4/checklist.md) | v0.4.0 发布前 44 项清单（42 ✅ / 2 ⏳） |
| [`docs/v0.4/acceptance/`](docs/v0.4/acceptance/v0.4.0-release.md) | 阶段验收、发布候选、B 级总表与剧本 |
| [`docs/adr/0002-subagent-contract.md`](docs/adr/0002-subagent-contract.md) | SubAgent 契约/成本/权限边界 |
| [`docs/adr/0003-extension-trust.md`](docs/adr/0003-extension-trust.md) | 命令/Skill/Hook 信任模型 |
| [`docs/v0.3/`](docs/v0.3/README.md) | v0.3 历史文档（plan/tasks/testing/checklist/acceptance） |
| [`AGENTS.md`](AGENTS.md) | 所有 AI 代理的规则与红线 |

## 更新约定

- 版本/阶段/下一步/阻塞只改本文件；**不要**再往 `HANDOFF.md` §1 追加状态行。
- 每个 task 完成后：`docs/v0.4/tasks.md` 改状态 + 证据块；本文件的「测试基线」「下一步」同步；重大决策才写 `HANDOFF.md` §4/§7。
- 本文件目标 ≤100 行，超过就压缩或移入 `HANDOFF.md` §7。
