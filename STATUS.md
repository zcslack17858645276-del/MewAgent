# STATUS：MewAgent 当前状态

> 单一状态入口（2026-12-04 起）。`HANDOFF.md` §1 保留历史决策与 hotfix 记录，日常只需看本文件。
> 最后更新：2026-12-06 · 会话 100（V4-4-3 S3 阶段验收）

## 版本与阶段

| 项目 | 状态 |
|---|---|
| 已发布 | `mewagent@0.2.0`（npm latest，MIT） |
| 待发布 | `v0.3.0`：tag 已推送、Release run 失败在 npm `ENEEDAUTH`（Trusted Publisher 未配置）；代码与文档已就绪 |
| 进行中 | v0.4：S1/S2/S3 已验收（tag `v0.4-s1`/`v0.4-s2`/`v0.4-s3` 均在本地）、V4-5-1 已完成（控制器 / prompt 段 / `/plan`），下一 task V4-5-2（权限闸包装） |
| v0.4 范围 | 自定义命令、Skill、Hook、SubAgent、Plan 模式；16 task / 约 12–15 会话；`src/types.ts` 零改动、零新依赖 |
| 测试基线 | `npm test` → 789（788 pass + 1 skip + 0 fail），34 suites |
| 类型/构建 | `tsc --noEmit` 0 错；`npm run build` 0 |

## tag

| tag | 状态 |
|---|---|
| `v0.3-s1` / `v0.3-s2` / `v0.3-s3` / `v0.3.0` | 已推送远端 |
| `v0.4-s1` | **已创建（本地 annotated，未推送）**，指向 S1 验收提交 |
| `v0.4-s2` | **已创建（本地 annotated，未推送）**，指向 S2 验收提交 |
| `v0.4-s3` | 已创建（本地，annotated） |
| `v0.4-s4` / `v0.4.0` | 未创建（随阶段验收） |

## 下一步

1. **V4-5-2（权限闸包装）**：在 `src/index.ts` 包一层 `gate`，计划模式下只读工具（`read_file`/`glob`/`grep`/`subagent`）放行、`write_file`/`edit_file`/`bash` 拒绝并给可操作原因，未知工具交回原 `permissionGate`；新增 `tests/plan-mode-gate.test.ts`。
2. **S1/S2 的 B 级手工项**：`acceptance/v0.4-s1.md` §2 的 5 项、`acceptance/v0.4-s2.md` §2 剩余 4 项（拦截/超时/headless/session 输出），需在真 TUI 里过一遍并回填 ⏳ → ✅。
3. **v0.3.0 发布（用户操作）**：npmjs.com 配 Trusted Publisher（repo `zcslack17858645276-del/MewAgent`、workflow `release.yml`、environment 留空）→ `gh run rerun 47481788516 --failed`（tag 已在远端，无需重打）。
4. **B 级回填**：`docs/v0.3/checklist.md` 的 6 ⚠️ + 4 ⏳；`acceptance/v0.3.0-release.md` 签字。
5. 发布后：24h 真实使用复核，收集 v0.3 复盘素材。
## 待用户（阻塞或需你操作）

| # | 事项 | 卡点 |
|---|---|---|
| 1 | npm Trusted Publisher 一次性配置 | npmjs.com → mewagent → Settings → Trusted Publisher（repo/workflow/环境见上）；不配则 `v0.3.0`/`v0.4.0` 的 `npm publish` 均会 `ENEEDAUTH` |
| 2 | `gh auth login -h github.com` | `gh auth status` 仍 401；当前用 Git Credential Manager 的 token 代替（`GH_TOKEN`），建议重登 |
| 3 | npm 处置 `mewagent@0.0.0-stage` | 72h unpublish 窗口到 **2026-12-07 09:24**，需 OTP；过期改 `npm deprecate` |
| 4 | HF-2/HF-3 共 8 条 B 级复核 | 需另一台干净机器（macOS/Linux 或无全局写权限账户），见 `docs/testing.md` HF-2/HF-3 |
| 5 | 真实远端 MCP server B 级 | 需可访问的 MCP 地址与 token，见 `acceptance/v0.3-s3.md` §2 |
| 6 | 旧分支清理 | `git push --delete` / `git branch -D` 被策略层拦截；清单见 `docs/v0.3/branch-cleanup.md` 与本地 `v3/*`、`v4/*` 分支 |
| 7 | v0.3.0 发布复核 | push 后看 `release.yml`、`npm view mewagent version`、`npx mewagent@0.3.0 --mock --print "你好"` |
| 8 | v0.4 手工项（B 级） | 清单位于 **`docs/v0.4/acceptance/B-items.md`**（B01–B21）：当前 3 ✅ / 2 待补 / 12 ⏳ / 4 未到阶段 |

## 文档入口

| 文件 | 用途 |
|---|---|
| [`HANDOFF.md`](HANDOFF.md) | 已定决策（§4）、Git 流程（§5）、红线、历史会话记录（§7） |
| [`docs/v0.4/README.md`](docs/v0.4/README.md) | **当前版本**文档地图与阅读顺序 |
| [`docs/v0.4/plan.md`](docs/v0.4/plan.md) | v0.4 规划（P2 五项、D1–D10、架构、风险） |
| [`docs/v0.4/tasks.md`](docs/v0.4/tasks.md) | 唯一任务看板（16 项） |
| [`docs/v0.4/testing.md`](docs/v0.4/testing.md) | 每 task 的 A/B 级测试步骤 + 阶段回归 |
| [`docs/v0.4/checklist.md`](docs/v0.4/checklist.md) | v0.4.0 发布前 44 项清单 |
| [`docs/adr/0002-subagent-contract.md`](docs/adr/0002-subagent-contract.md) | SubAgent 契约/成本/权限边界 |
| [`docs/adr/0003-extension-trust.md`](docs/adr/0003-extension-trust.md) | 命令/Skill/Hook 信任模型 |
| [`docs/v0.3/`](docs/v0.3/README.md) | v0.3 历史文档（plan/tasks/testing/checklist/acceptance） |
| [`AGENTS.md`](AGENTS.md) | 所有 AI 代理的规则与红线 |

## 更新约定

- 版本/阶段/下一步/阻塞只改本文件；**不要**再往 `HANDOFF.md` §1 追加状态行。
- 每个 task 完成后：`docs/v0.4/tasks.md` 改状态 + 证据块；本文件的「测试基线」「下一步」同步；重大决策才写 `HANDOFF.md` §4/§7。
- 本文件目标 ≤100 行，超过就压缩或移入 `HANDOFF.md` §7。
