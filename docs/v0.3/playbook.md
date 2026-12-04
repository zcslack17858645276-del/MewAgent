# MewAgent v0.3 执行手册（Playbook）

> 配套：[plan.md](./plan.md)（为什么做）、[tasks.md](./tasks.md)（做什么）、[testing.md](./testing.md)（怎么验）、[checklist.md](./checklist.md)（发布门）。
> 本手册约束"怎么做"。v0.1/v0.2 的工程规则仍有效（[../../AGENTS.md](../../AGENTS.md)、[../../HANDOFF.md](../../HANDOFF.md) §5）；本文只写 v0.3 增量与变化。

## 0. 执行口径（先读这一节）

1. **单人、单模型、单会话串行**：一个会话只做一个 task。若确实要并行（例如等 CI 时写文档），也只能有一个 task 处于 `doing`。
2. **不新增依赖**：运行时与开发依赖都不加。远程 MCP 用 SDK 自带的 `SSEClientTransport` / `StreamableHTTPClientTransport`；测试夹具用 `node:http`。若实现期发现必须新增，**先写 ADR**（`docs/adr/`）并等用户批准，不能先写代码后补。
3. **契约变更已预批，但只限清单内**：`LlmChatResult.usage?`、`SessionFile v3 + usage`、`McpServerConfig.url/headers/timeoutMs`、`AgentLoopResult.usage?`、`AgentLoopOptions.onRetry?`（可选）。`AgentEvent` 不动；`memory.md` / 主题 / slash 命令**不改契约**（注入在 prompt 层、命令走既有 `ui/commands.ts` 表）。清单外的契约改动需要重新拍板。
4. **文档先于代码**：v0.3 的六件套已定稿；实现中若发现计划与现实不符，先改 plan（§12 记录）再改代码。
5. **发布动作留给用户**：npm 账号、2FA/OTP、Trusted Publisher 网页配置、删远端分支、打最终发布 tag，都由用户执行或明确授权后执行；CI 自动发布仅在 V3-4-2 完成后、且用户已在 npm 侧配置好时才可用。
6. **不发布"本机当 MCP server / 云端供他人使用"**：该形态已明确排除，不写进 README、不做验收、不占排期。
7. **P1 三项（记忆/命令/TUI）不引依赖、不越界**：markdown 只做行级渲染与三类词法高亮（不引 `marked`/`highlight.js`）；`memory.md` 只读不写、4KB 硬上限；`/compact` 复用既有压缩通道，不新写第二套压缩逻辑。

## 1. 三条硬规则

1. **一个会话一个 task**：开工前在 tasks.md 认领并置 `doing`；同一时刻只有一个 `doing`。
2. **先计划后动手**：先说清"要改哪些文件、验收怎么跑、失败怎么回退"，再动代码。用户不在时按已批准的计划执行，遇到计划外决策就停。
3. **没有证据不算完成**：`typecheck` / `test` / 手工验收的输出贴进 tasks.md 证据块；"我觉得应该没问题"一律不算。

## 2. 会话生命周期

### 2.1 开工前核对（每个会话第一件事）

```powershell
git pull
git status                  # 必须干净
git log --oneline -5
node -v                     # ≥ 22
npm test                    # 全绿；v0.3 完成后总数 ≥580
Get-Content STATUS.md -TotalCount 20   # V3-4-1 之后的状态入口
```

然后：读 `STATUS.md`（V3-4-1 前读 `HANDOFF.md` §1）→ 读 tasks.md 当前阶段 → 读 testing.md 对应 task 小节 → 再开工。

### 2.2 会话中

- 每完成一个小步就 `npm run typecheck`，不要等最后一起修。
- 改 `src/types.ts` / `src/session/store.ts` / `src/mcp/config.ts` 时，先写/改测试再改实现（这三处是契约边界）。
- 新入口（`/cost`、`/compact`、`/init`、`/memory`、`/mcp` 远程、`mcp.json` 新字段）必须验证"不进入消息历史"与"失败时不崩"。
- 动 UI 渲染（markdown/折叠/主题）时，先在 40/80/120 列三种宽度手动看一眼，再跑 `tests/markdown.test.ts`、`tests/tool-fold.test.ts`；不要只信单测。
- 动 `memory.md` 注入时，确认 `MEWCODE_MEMORY=0` 仍能完全退回 v0.2 行为（这是唯一的"关掉即安全"承诺）。
- 出现"顺手重构"的冲动：记到 tasks.md 的"计划外任务"，不动手。
- 中途被用户打断：把当前状态写进 `HANDOFF.md` §7（会话记录），保证下个会话能接。

### 2.3 收尾

1. `npm run typecheck`、`npm test`、`npm run build` 三件套全过。
2. 跑 testing.md 对应 task 的 A 级；B 级标「⏳ 待用户」。
3. 更新 tasks.md（状态 `done` + 证据块）、`HANDOFF.md` §7（会话记录）、必要时 `STATUS.md`。
4. 按 §3 提交与合并。
5. 阶段结束：`testing.md` §4 回归 → 写 `acceptance/v0.3-sN.md` → 打 tag → 回填 HANDOFF/STATUS。

## 3. 分支、提交、tag 与发布

### 3.1 分支

| 用途 | 命名 | 从哪来 | 合并方式 |
|---|---|---|---|
| 功能/修复 | `v3/<task-id>-<slug>`，如 `v3/v3-1-1-retry` | 最新 `main` | PR → squash 进 `main` |
| 发布准备 | `release/v0.3.0` | `main` | 只改版本号/CHANGELOG，PR → squash |
| 紧急修复 | `hotfix/v0.3.x` | 发布 tag | 同功能分支 |

- 不直接改 `main`，**唯一例外**：纯文档（≤2 文件）或一行配置。v0.3 的六件套属于纯文档，可直接 `main`。
- agent 不执行 `git push --delete` / `git branch -D`（本机策略层拦截，交用户）。

### 3.2 提交

- 格式：`<type>(<scope>): <中文摘要，≤50 字>`；type ∈ `feat|fix|docs|test|refactor|chore`。
- 一次提交一个主题；不混"改功能 + 改文档 + 改格式"。
- 提交前 `git diff --stat` 自查：只含本 task 文件。
- PR 描述写：改了什么、为什么、怎么验（命令）、风险点。

### 3.3 tag 与发布

| tag | 时机 | 前置 |
|---|---|---|
| `v0.3-s1` | 重试实现 + 验收通过 | `npm test` 全绿、`retry` 用例全过 |
| `v0.3-s2` | token/成本/压缩可见完成 | 阶段回归全绿、`/cost` 真实可用 |
| `v0.3-s3` | MCP 远程完成 | 假 server + 真实远端通过、脱敏断言通过 |
| `v0.3.0` | checklist 44 项全勾 | 全回归 + 发布后验证准备就绪 |

发布流程（V3-4-2 起自动化，`.github/workflows/release.yml`）：

1. **一次性前置（用户，约 10 分钟）**：在 npmjs.com → mewagent 包 → Settings → Trusted Publisher 添加
   - Publisher: GitHub Actions
   - Repository: `zcslack17858645276-del/MewAgent`
   - Workflow filename: `release.yml`
   - Environment: **留空**（workflow 未使用 environment，填了会校验失败）
   - 配置后仓库不再需要 `NPM_TOKEN`；workflow 用 OIDC 换短时令牌并生成 provenance。
2. 用户确认 `STATUS.md` 与 checklist 状态。
3. 合并 `release/v0.3.0` 到 `main`（版本号 `0.2.0 → 0.3.0`、CHANGELOG 0.3.0 段）。
4. 用户打 tag `v0.3.0` 并 push（agent 不动 tag）。
5. `release.yml` 触发：
   - `guard` 判定 tag 形态：只有 `^vX.Y.Z$` 才发布；`v0.3-s1` 这类阶段 tag 会跳过（不误发版）。
   - `publish`：升级 npm 到 latest（Trusted Publishing 要求 ≥ 11.5.1）→ `npm ci` → 版本与 tag 一致性检查 → typecheck → test → build → `npm pack --dry-run` 文件清单校验（必须含 `dist/index.js`/README/示例，禁止 `src/`、`tests/`、`.map`）→ `npm publish --provenance --access public` → `gh release create`（已存在则跳过）。
6. 手动触发：Actions → Release → Run workflow。默认 `publish=false` **只校验不发布**；`publish=true` 仅在当前 ref 是 `vX.Y.Z` tag 时生效，否则 guard 直接报错。
7. 失败：立刻停下报告，不重试发版；走 §8 回滚。
8. 应急手工发布（OIDC/Trusted Publisher 不可用时）：`npm publish --access public`（需用户 OTP），步骤写进 `release/v0.3.0` 的说明里；发布后手工补 `gh release create vX.Y.Z --generate-notes`。

## 4. 标准循环与 DoD

每个 task 的循环：

```
读 task + testing 小节 → 计划（改哪些文件/怎么验/怎么回退）→ 写/改测试 → 实现
→ typecheck → 单文件测试 → 全量 test → build → 手工验收 → 更新 tasks/HANDOFF → 提交 → PR → CI → squash
```

DoD（完成定义，缺一不算完成）：

- [ ] `npm run typecheck` 0 错误
- [ ] `npm test` 全绿，且本 task 新增用例至少含一个失败路径
- [ ] `npm run build` 通过
- [ ] testing.md 本 task 的 A 级全过，B 级已标注
- [ ] tasks.md 状态 `done` + 证据块；HANDOFF §7 有会话记录
- [ ] 契约变更（若有）已写进 plan §5.2 与 HANDOFF §4/§7
- [ ] 无新依赖、无密钥入库、无 `.env`/`dist`/`node_modules` 被提交

## 5. 自审清单（提交前 8 问）

| 检查 | 问题 |
|---|---|
| 范围 | 是否只改了本 task 相关文件？无关格式化有没有进来？ |
| 契约 | 是否动了 `types.ts` / `session/store.ts` / `mcp/config.ts`？改动是否在预批清单内？ |
| 错误路径 | 网络失败、超时、abort、坏 JSON、权限拒绝，是否都有可读信息与测试？ |
| 兼容 | 旧会话、旧 `mcp.json`、旧环境变量缺省行为是否仍成立？ |
| 安全 | 新增的日志/错误是否可能带出 token、路径、环境变量值？ |
| 资源 | 新增的 timer/socket/进程是否有清理？测试是否 hang？ |
| 测试 | 是否只测了成功路径？断言是否足够（不能只断言"不抛错"）？ |
| 文档 | README/CHANGELOG/plan/tasks 是否需要同步？`STATUS.md` 该不该改？ |

## 6. 提示词模板

### 6.1 新会话开场

```
按 docs/v0.3/playbook.md §2.1 核对基线，然后读 tasks.md 的 V3-x-y 与 testing.md 对应小节。
先给计划（改哪些文件、验收命令、回退方式），我确认后再动手。不要改动计划外文件。
```

### 6.2 子步骤

```
继续 V3-x-y。这一步只做 <子步骤>。完成后跑 <命令> 并贴输出，不要顺手改别的。
```

### 6.3 修 bug

```
<task> 的 <用例> 失败了：<命令 + 关键输出>。
先定位根因（给文件:行），给两个修复方案与各自代价，我选完再改。
```

### 6.4 评审 diff

```
按 docs/v0.3/playbook.md §5 的 8 问评审这个 diff；重点看契约、失败路径、资源清理、是否夹带无关改动。
按 P0/P1/P2 给结论，不要直接改代码。
```

### 6.5 会话收尾

```
按 playbook §2.3 收尾：三件套 + testing A 级 + 更新 tasks/HANDOFF + 提交 PR。
贴命令与退出码；B 级标"⏳ 待用户"。
```

## 7. 停止条件（遇到就停，不要硬推）

1. 需要改预批清单外的契约，或需要新增依赖。
2. 需要 npm 账号、OTP、Trusted Publisher 网页配置、删除远端分支/tag。
3. 测试出现无法解释的偶发失败（先隔离，不要 `--test-skip` 掩盖）。
4. 真实远端 MCP 需要用户提供凭据或端点。
5. 计划与现实冲突且无法在 30 分钟内收敛（例如 SDK 版本不提供某 transport）。
6. 连续两次修复引入新失败（说明理解错了，回去读代码而不是继续打补丁）。

## 8. 回滚

| 场景 | 操作 |
|---|---|
| 某 task 代码有问题未合并 | 丢弃分支：`git switch main; git branch -d v3/<task>` |
| 已合并到 main | `git revert <squash 提交>`，新开 PR；不 force push |
| 会话数据损坏 | 用 `.mewcode/sessions/<id>.json.bak` 恢复；v3 降级到 0.2.0 前必须先导出 |
| 远程 MCP 出问题 | `MEWCODE_MCP=0` 或从 `mcp.json` 移除该 server |
| 已发布版本严重缺陷 | 72h 内 `npm unpublish`，否则 `npm deprecate` + 发 `0.3.1`；tag 不动 |
| 发布 workflow 失败 | 不重试发版；切手工 `npm publish`（用户 OTP）；修好后再补 tag/Release |

## 9. 常见失败模式（含 v0.2 教训）

| 模式 | 表现 | 预防 |
|---|---|---|
| 摘要被截断 | 压缩后丢"文件/待办"等信息 | 摘要 prompt 按输出上限设计（v0.2 教训：≤1800 字符）；V3-2-4 加"已压缩 N 轮"提示便于发现 |
| 新入口进了消息历史 | `/cost` 被当成用户消息发给模型 | 每个新命令都测"上下键不可见 + 不发请求" |
| 夹具后写 | MCP 集成测试边写边猜协议 | V3-0-2 先落夹具，V3-3-2 直接用 |
| 编码/换行打架 | CRLF/LF、GBK/UTF-8 导致 diff 噪音或乱码 | 新建文件统一 UTF-8 无 BOM；`core.autocrlf=true` 下提交前看 `git diff --stat` |
| task 太大 | 一个会话做不完，收尾仓促 | 超过 1 天的 task 先拆；估时按"半天=1 会话" |
| 顺手重构 | 改动范围外文件，评审变慢 | 计划写死文件清单，§5 第 1 问自查 |
| 只测成功路径 | 上线后 401/断流就崩 | 每个 task 至少一个失败路径用例（DoD 硬性） |
| 重试重复输出 | 断流重试后文本重复 | "零输出"边界 + 首 delta 后断流专用用例 |
| 成本统计当账单 | 估算值被当成真实费用 | 估算标 `≈`，金额只由用户配置价格决定 |
| 静默 catch | 远程 MCP 失败后工具凭空消失 | 失败原因必须进 `/mcp` 与错误信息 |

## 10. 会话记录格式（写进 HANDOFF §7）

```markdown
### 会话 N（2026-12-DD）：V3-x-y <任务名>

- 目标：
- 改动：<文件:行?> 列表
- 证据：`npm test` tests 5xx / pass 5xx；新增用例 …
- 决策：<若有>，理由：…
- 遗留：<若有>，下一步：…
- 提交：<hash> → PR #<n> → squash <hash>
```

## 11. FAQ

**Q：一个会话能不能做两个 0.5 天的 task？**
A：可以，但必须同阶段、同主题、且 tasks.md 分别记证据；不同阶段的 task 不要合并，避免一次改两个契约面。

**Q：AI 说测试通过但没贴输出怎么办？**
A：让他重跑并贴命令与退出码；没有输出的"通过"视为未完成（§1 第 3 条）。

**Q：能不能先跳过 testing 直接开发？**
A：不能。testing 是验收契约，先写验收再写实现能减少返工（v0.2 的 V2-4-4 就是例子）。

**Q：可以直接 push main 吗？**
A：仅限纯文档或一行配置；v0.3 六件套与 CHANGELOG/README 索引属文档，可直接 main，但要在 HANDOFF/STATUS 里记一行。

**Q：远程 MCP 能不能顺便做成 server？**
A：不能。plan §4 已冻结；自用多设备连自己的 server 用 `url` 客户端配置即可，不写公开文档、不做验收。

**Q：Trusted Publisher 配好后还需要手工发布吗？**
A：不需要，但手工路径保留为应急（§3.3 第 6 步）。首次真实发布仍需用户在场确认。
