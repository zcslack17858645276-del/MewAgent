# STATUS：MewAgent 当前状态

> 单一状态入口（2026-12-04 起）。`HANDOFF.md` §1 保留历史决策与 hotfix 记录，日常只需看本文件。
> 更新于 2026-12-27 · 会话 108（v0.4.1 稳定性修复）

## 版本与阶段

| 项目 | 状态 |
|---|---|
| 已发布 | `mewagent@0.4.0`（npm latest，MIT，含 provenance）；GitHub Release `v0.4.0` 已创建 |
| 待发布 | `v0.3.0`（远端 tag 在，补跑 Release run `47481788516` 即可） |
| 已完成 | v0.4「P2 扩展点」16/16 task（V4-0-1 ~ V4-6-1）；S1–S4 阶段 tag 与 `v0.4.0` 均已推送远端 |
| 当前阶段 | v0.4.1 修复 15/15，S5 本地候选 `b6fb39f` 通过。远端 CI 和 B 级待验，发布阻塞 |
| v0.4 范围 | 自定义命令、Skill、Hook、SubAgent、Plan 模式；`src/types.ts` 零改动、零新依赖 |
| 测试基线 | Windows Node 22.24.0 / 26.7.0 各 882 项，881 通过，0 失败，Windows 跳过 POSIX 0600 |
| 类型/构建 | 两个版本均退出 0，Node 26 打包预览退出 0 |
| 上版验收 | `docs/v0.4/acceptance/v0.4.0-release.md`（A 级 41 项全绿）、`v0.4.0-final.md`、checklist 42 ✅ / 2 ⏳ |

## tag

| tag | 状态 |
|---|---|
| `v0.3-s1` / `v0.3-s2` / `v0.3-s3` / `v0.3.0` | 已推送远端 |
| `v0.4-s1` / `v0.4-s2` / `v0.4-s3` / `v0.4-s4` | 已推送远端（annotated，指向各自阶段验收提交） |
| `v0.4.0` | 已推送远端（annotated，指向发布提交 `acb3693`） |

## 下一步

1. [S5 候选记录](docs/v0.4.1/acceptance/candidate.md) 对应本地 `test/v041-candidate`，`main` 保留 `a1f09b0`。本轮未授权远端写入，尚无 Ubuntu Node 22 CI 结果。
2. [B01–B09](docs/v0.4.1/acceptance/B-items.md) 均待用户实测，B01–B04、B09 含 P0。完成前保持发布阻塞，未打标签、发布或补发。

## 旧版发布与遗留（不属于本轮修复）

1. ~~推送~~ **已完成**：`main`（`8af0aa2`）与 `v0.4-s1~s4`、`v0.4.0` 均已推送；`git push` 走本机 Git Credential Manager，无需 `gh` 登录。
2. ~~npm 发布 0.4.0~~ **已完成**（2026-12-08）：Trusted Publisher 修正为 GitHub owner + 勾选直接发布后，Release run `48000725185` 第 3 次尝试成功；`npm view mewagent version` = 0.4.0，provenance 已上 sigstore，GitHub Release 已建。
3. **v0.3.0 补发**：Trusted Publisher 现已可用，`gh run rerun 47481788516 --failed` 即可（远端 tag 已在，无需重打）。
4. **B 级回填**：`docs/v0.4/acceptance/B-items.md`（B01–B21 当前 5 ✅ / 2 待补 / 12 ⏳ / 2 未到阶段）；checklist #41 已可回填，#44 与 §7 发布后五项仍待。
5. 发布后 24h：干净目录 `npx mewagent@0.4.0`（已手工跑通一次 mock）、五个扩展点各真实用一次、成本对账、收集 v0.5 候选。

## 待用户（阻塞或需你操作）

| # | 事项 | 卡点 |
|---|---|---|
| 1 | ~~npm Trusted Publisher 一次性配置~~ **已完成** | 关键：`Organization or user` 必须是 GitHub 账号 `zcslack17858645276-del`（不是邮箱/`airice`）；`Allowed actions` 必须勾上直接 `npm publish`（默认只有 `npm stage publish`，否则 403 `OIDC permission denied`） |
| 2 | `gh auth login -h github.com` | `gh auth status` 仍 401；当前用 Git Credential Manager 的 token 代替（`GH_TOKEN`），建议重登 |
| 3 | （已完成）推送 main 与 tag | 2026-12-08 已推送 `main`（`8af0aa2`）与 `v0.4-s1~s4`、`v0.4.0` |
| 4 | npm 处置 `mewagent@0.0.0-stage` | 72h unpublish 窗口已过期，改 `npm deprecate`（需 OTP） |
| 5 | HF-2/HF-3 共 8 条 B 级复核 | 需另一台干净机器（macOS/Linux 或无全局写权限账户），见 `docs/testing.md` HF-2/HF-3 |
| 6 | 真实远端 MCP server B 级 | 需可访问的 MCP 地址与 token，见 `acceptance/v0.3-s3.md` §2 |
| 7 | 旧分支清理 | `git push --delete` / `git branch -D` 被策略层拦截；清单见 `docs/v0.3/branch-cleanup.md` 与本地 `v3/*`、`v4/*` 分支 |
| 8 | v0.4 手工项（B 级） | `docs/v0.4/acceptance/B-items.md`；五个扩展点已真实 API 验收，剩余发布/成本项 |

## 文档入口

| 文件 | 用途 |
|---|---|
| [`HANDOFF.md`](HANDOFF.md) | 已定决策（§4）、Git 流程（§5）、红线、历史会话记录（§7） |
| [`docs/v0.4.1/README.md`](docs/v0.4.1/README.md) | **当前维护版本**的方案、执行顺序和验收入口 |
| [任务看板](docs/v0.4.1/tasks.md) · [测试手册](docs/v0.4.1/testing.md) · [验收表](docs/v0.4.1/checklist.md) | v0.4.1 任务状态、测试与发布条件 |
| [`docs/v0.4/README.md`](docs/v0.4/README.md) | v0.4 历史文档地图 |
| [`docs/v0.4/plan.md`](docs/v0.4/plan.md) | v0.4 规划（P2 五项、D1–D10、架构、风险） |
| [`docs/v0.4/tasks.md`](docs/v0.4/tasks.md) | v0.4 历史看板（16 项，全部 done） |
| [`docs/v0.4/testing.md`](docs/v0.4/testing.md) | 每 task 的 A/B 级测试步骤 + 阶段回归 |
| [`docs/v0.4/checklist.md`](docs/v0.4/checklist.md) | v0.4.0 发布前 44 项清单（42 ✅ / 2 ⏳） |
| [`docs/v0.4/acceptance/`](docs/v0.4/acceptance/v0.4.0-release.md) | 阶段验收、发布候选、B 级总表与剧本 |
| [`docs/adr/0002-subagent-contract.md`](docs/adr/0002-subagent-contract.md) | SubAgent 契约/成本/权限边界 |
| [`docs/adr/0003-extension-trust.md`](docs/adr/0003-extension-trust.md) | 命令/Skill/Hook 信任模型 |
| [`docs/v0.3/`](docs/v0.3/README.md) | v0.3 历史文档（plan/tasks/testing/checklist/acceptance） |
| [`AGENTS.md`](AGENTS.md) | 所有 AI 代理的规则与红线 |
| [`MewAgent-v0.1.0-开发复盘.md`](MewAgent-v0.1.0-开发复盘.md) ~ [`MewAgent-v0.4.0-开发复盘.md`](MewAgent-v0.4.0-开发复盘.md) | 四个版本的开发复盘（各版规划/执行/机制/复现） |
| [`MewAgent-项目总复盘.md`](MewAgent-项目总复盘.md) | 四版总复盘：选型、规划、执行、方法、复现与访谈素材 |

## 更新约定

- 版本/阶段/下一步/阻塞只改本文件；**不要**再往 `HANDOFF.md` §1 追加状态行。
- 每个 task 完成后更新 `docs/v0.4.1/tasks.md` 状态和证据，同步本文「测试基线」「下一步」及 `HANDOFF.md` §7。重大决策补充 §4。
- 本文件目标 ≤100 行，超过就压缩或移入 `HANDOFF.md` §7。
