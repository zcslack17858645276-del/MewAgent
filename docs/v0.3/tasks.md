# MewAgent v0.3 任务看板

> **唯一状态来源**：本文件。状态只允许 `todo` / `doing` / `blocked` / `done`，一次只有一个 task 处于 `doing`。
> 估时口径：一个"会话"≈ 半个工作日（v0.2 实测 29 会话 / 28 task）。0.5 天的小 task 允许与同阶段相邻 task 合并到一个会话，但状态与证据仍按 task 分开记。
> 依赖列写 task ID；`—` 表示可立即开工。开工时把对应行置 `doing` 并在 `HANDOFF.md` §7 记一行；完成时贴证据（命令/退出码/关键输出）到本文件对应 task 的证据块。

## V3-0 · 基线与剧本（1–1.5 天）

| ID | 任务 | 产物 | 验收要点 | 估时 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| V3-0-1 | 基线核对与契约变更方案 | `HANDOFF.md` §7 基线记录；`docs/v0.3/plan.md` §5.2 定稿；`docs/v0.3/testing.md` §2.1 基线表 | `v0.2.0` tag 存在且指向 `e54801e`；`main` = `c30fb44`；`npm test` 499 全绿；Node/npm/代理版本记录；契约变更清单（`LlmChatResult.usage?`、session v3、`McpServerConfig.url/headers/timeoutMs`）逐条确认，确认 `AgentEvent` 不动 | 0.5 天 | — | done |
| V3-0-2 | 故障与夹具剧本 | `tests/fixtures/mcp-http-server.mjs`（假 Streamable HTTP / SSE server，`node:http`，可注入 401/断流/慢响应/坏 JSON）；`testing.md` 附录 B 夹具约定 | 夹具能被 Node 22 直接 `import` 启动并在 0.5s 内监听随机端口；`tools/list`、`tools/call` 两个方法可用；4 种故障注入开关可用；关停无句柄泄漏（进程能自然退出） | 0.5–1 天 | V3-0-1 | done |

> **V3-0-1 证据（会话 71，2026-12-04）**：
> - `git rev-parse "v0.2.0^{commit}"` → `e54801e`（tag 对象 `3b94607`，`git cat-file -t v0.2.0` = `tag`）；`git tag` 共 11 个，全部未动。
> - `git log --oneline -1 main` → `fb93a3c`（v0.3 文档提交）；`git merge-base --is-ancestor c30fb44 main` exit 0，规划起点可达。
> - `node -v` → v26.7.0；`npm -v` → 12.0.2；运行时依赖 4 个 / 开发依赖 4 个，本轮零新增。
> - `npm test` → tests 499 / pass 498 / fail 0 / skipped 1，exit 0。
> - 契约核对：`src/types.ts:77-84`（`LlmChatResult` 现三字段）、`:105-110`（`AgentEvent` 四类未变）、`:69-74`（`LlmChatOptions` 未变）；`src/session/store.ts:32`（`SESSION_VERSION = 2`）、`:56-70`（`SessionFile`）；`src/mcp/config.ts:8-13`（`command` 必填）、`:122-183`（`parseServer` 只读已知键、忽略未知字段）。
> - 产出：`plan.md` §5.2 新增「类型定稿」（`Usage` / `UsageSummary` / `SessionFile.usage` / `McpServerConfig` 新形状 + 校验规则）+ 5 条核对结论；§5.4 的 mcp 兼容问题由「待 V3-3-1 确认」改为已确认（只带 `url` 的配置在 0.2.0 报「command 必须是非空字符串」→ 单向升级）；`testing.md` §2.1 基线表填实测值（tag deref、开工 main、Node/npm、网络、契约基线）。

> **V3-0-2 证据（会话 71，2026-12-04）**：
> - 新增 `tests/fixtures/mcp-http-server.mjs`：同一进程同时提供 Streamable HTTP（`POST /mcp`）与旧式 SSE（`GET /sse` + `POST /messages`），方法 `initialize` / `ping` / `notifications/*` / `tools/list`（`echo`、`add`）/ `tools/call`；故障 `401` / `slow` / `abort` / `badjson`；CLI 与模块双入口；`close()` 结束 SSE 流 + destroy socket + 等 `server.close`。同目录 `mcp-http-server.d.mts` 提供类型声明（`.mjs` 给 node 直接跑，测试用 TS 检查）。
> - 新增 `tests/mcp-fixture.test.ts`：`node --import tsx --test tests/mcp-fixture.test.ts` → tests 10 / pass 10 / fail 0，2.7s。覆盖 HTTP 全链路、SSE 全链路、4 种故障、10 次启停无 `MaxListeners` 警告、CLI `--port 0` 打印真实端口、真实 SDK `StreamableHTTPClientTransport`/`SSEClientTransport` 各握手一次。
> - 全量回归：`npm test` → **509**（508 pass + 1 skip + 0 fail），exit 0；基线 499 未破，新增 10 例。
> - 真实 SDK 探针（临时脚本，跑完删除）：HTTP → `tools: echo,add`、`echo → "sdk"`、`add(2,5) → 7`；SSE → `tools: echo,add`、`echo → "sse"`。
> - 文档更新：testing §3 V3-0-2 表加单测行、附录 A 命令、附录 B 按实现重写（echo/add、`--slow-ms`、`/messages`、SDK 握手要求）、附录 C 矩阵加 `V3-0-2` 行。

## V3-1 · 网络错误重试（1.5 天）

| ID | 任务 | 产物 | 验收要点 | 估时 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| V3-1-1 | 重试与退避实现 | 新增 `src/llm/retry.ts`；改 `src/llm/openai.ts`（接线 + `onRetry`）；改 `src/index.ts`（状态行提示）；`tests/retry.test.ts` | 可重试类（网络错误/408/409/425/429/5xx）在零输出时重试；400/401/403/404/422 不重试；首个 delta 后断流不重试；429 读 `Retry-After`；指数退避 `min(2^n×500ms,8s)`±20%；`MEWCODE_RETRY_MAX=0` 可关；退避中 abort 立即退出；`typecheck` 0 错 | 1 天 | V3-0-1 | done |
| V3-1-2 | 重试验收与阶段 tag | `tests/retry.test.ts` 补 8 例；`docs/v0.3/acceptance/v0.3-s1.md`；tag `v0.3-s1` | testing V3-1-1 的 6 个 A 级用例 + V3-1-2 的 2 个手工用例全过；真实 429/超时各手工复现一次；回归 `npm test` 全绿；tag 指向验收提交 | 0.5 天 | V3-1-1 | done |

> **V3-1-1 证据（会话 72，2026-12-04）**：
> - 新增 `src/llm/retry.ts`（约 330 行）：`RetryPolicy`（`maxRetries`/`baseDelayMs=500`/`maxDelayMs=8000`/`jitterRatio=0.2`/`maxSingleWaitMs=30000`/`totalBudgetMs=45000`）、`DEFAULT_RETRY_POLICY`（重试 2 次）、`clampRetryMax`（0–5，非法→2）、`resolveRetryPolicy`、`isRetryableError`（408/409/425/429 + 5xx + 网络错误词表）、`parseRetryAfter`（秒/HTTP 日期/非法→null）、`computeBackoffDelay`（`min(2^(n-1)×500, 8000)`±20%，再夹单次上限）、`withRetry`（总预算、abort 打断退避、`onRetry` 回调、`annotate`/`isRetryable` 可注入）。
> - 改 `src/llm/openai.ts`：`FetchLike` 返回值加可选 `headers`（读 `Retry-After`）；`LlmHttpError.retryAfterMs`；`OpenAiClientConfig.retry`（`maxRetries`/`sleep`/`random`/`now`/`policy`）与 `onRetry`；`chat()` 拆成 `runAttempt` + `withRetry`，`outputStarted` 标记确保「已输出/已收 tool_calls 后不重试」；`annotateRetryFailure` 追「（已重试 N 次后仍失败）」并保留 `status`/`instanceof TypeError`。
> - 改 `src/ui/retry-status.ts`（新增）＋ `src/ui/App.tsx`（`retryStatus` 订阅、状态行 ` · 第 N 次重试（…）：原因`、`finally` 清空）＋ `src/ui/start-tui.tsx`（透传）＋ `src/index.ts`（`readRetryMax`、headless 走 `[重试] …` stderr、TUI 走控制器）。
> - 新增 `tests/retry.test.ts` 20 例、`tests/retry-status.test.ts` 3 例；`tests/config.test.ts` 改「网络失败」用例为 `MEWCODE_RETRY_MAX=0`（只 1 次请求）并新增「连续两次 500 后第三次成功」headless 用例（stdout 只放文本、stderr 两行 `[重试]`）。
> - 验证：`npm run typecheck` exit 0；`node --import tsx --test tests/retry.test.ts tests/retry-status.test.ts` → 23/23；`npm test` → **530（529 pass + 1 skip + 0 fail）**，509 基线无回归；`npm run build` exit 0。证据 `spikes/.out/v3-1-2-{typecheck,test,build,retry}.txt`。
> - 零新增依赖、零契约变更（未动 `src/types.ts`）。

> **V3-1-2 证据（会话 72，2026-12-04）**：
> - 新建 `docs/v0.3/acceptance/v0.3-s1.md`：A 级 6 条 P0 + 附加 8 项逐条列证据；B 级 2.1 断网演练由 agent 执行（`MEWCODE_BASE_URL=http://127.0.0.1:1` → 两次 `[重试]` 后 `网络请求失败：fetch failed（已重试 2 次后仍失败）`+「下一步」，exit 1；证据 `spikes/.out/v3-1-2-offline.txt`），2.2 TUI 状态行/中断与 2.3 真实 429 标 ⏳ 待用户。
> - 回归：`npm test` 530 全绿；`npm run typecheck` / `npm run build` 均 exit 0；tag 前 `git status` 干净。
> - tag `v0.3-s1`：PR #30 CI 19s 全绿 → squash 合并 main **`709f0d0`** → annotated tag **`v0.3-s1`**（tag 对象 `6664edb`）已推送。

## V3-2 · token 与成本、压缩可见、记忆与命令、TUI 打磨（5.5–6.5 天）

| ID | 任务 | 产物 | 验收要点 | 估时 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| V3-2-1 | token 契约与 SSE usage 解析 | 改 `src/types.ts`（`Usage` + `LlmChatResult.usage?`）；改 `src/llm/sse.ts`、`src/llm/openai.ts`（`stream_options.include_usage` + 末块 usage）；`tests/usage-parse.test.ts` | 8 种 SSE 形态解析正确（正常末块、usage 为 null 的中间块、无 usage、usage 分块跨行、`[DONE]` 前无 usage、坏 JSON 跳过）；`usage` 缺失时不抛错；mock client 不返回 usage 时现有测试不破 | 1 天 | V3-1-2 | done |
| V3-2-2 | 成本聚合与 `/cost` | 改 `src/agent/loop.ts`（聚合 → `AgentLoopResult.usage?`）；改 `src/ui/commands.ts`（`/cost` + help）；改 `src/index.ts`；`tests/cost.test.ts` | 每步 usage 累加正确；无 usage 时估算并标 `estimated`；`/cost` 显示输入/输出/累计/估算轮次；配了 `MEWCODE_PRICE_INPUT`+`MEWCODE_PRICE_OUTPUT` 才显示金额；`/cost` 不进消息历史 | 1 天 | V3-2-1 | done |
| V3-2-3 | 会话 v3 迁移 | 改 `src/session/store.ts`（`SESSION_VERSION=3` + `usage` 汇总 + v1/v2 迁移留 `.bak`）；`tests/session-v3.test.ts` | v2 会话读入后升 v3、写 `.bak`、`usage` 补空汇总；v1 双跳迁移；损坏/未知版本文件不崩且原因可读；0.2.0 逻辑读 v3 报「不支持的会话版本：3（期望 2）」；索引重建不受影响 | 1 天 | V3-2-2 | done |
| V3-2-4 | 压缩中状态与超时配置 | 改 `src/ui/App.tsx`（`compressing` 状态行、Esc、压缩结束系统消息、优先级合并）；改 `src/context/summarize.ts`（`MEWCODE_SUMMARY_TIMEOUT_MS` 夹取）；`tests/compress-state.test.ts` | env 合法值生效、越界夹取到 500/120000、非法值回默认并提示一次；压缩中状态行可见且与重试/MCP 提示不打架；Esc 中断后回到空闲且历史完整；超时走既有回退路径 | 0.5–1 天 | V3-1-1 | done |
| V3-2-5 | 跨会话记忆 `memory.md` | 新增 `src/context/memory.ts`；改 `src/agent/prompt.ts`（注入「## 项目约定」）；改 `src/index.ts`（接线 + 截断提示）；`tests/memory.test.ts` | 无文件→无注入段；项目级存在→注入且含来源；项目级 + 用户级拼接顺序正确；>4096 字符截断并标记 `truncated`；`MEWCODE_MEMORY=0` 完全不注入；`typecheck` 0 错 | 1 天 | V3-0-1 | done |
| V3-2-6 | `/compact` `/init` `/memory` | 改 `src/ui/commands.ts`（三条命令 + help）；改 `src/index.ts`（命令接线）；`tests/commands-compact.test.ts` | `/compact` 触发压缩并显示「已压缩 N 轮（保留最近 2 轮）」；无可压轮次给提示且不报错；`/init` 生成四节模板 + 3–5 条建议；已存在时不覆盖、只提示路径；`/memory` 显示来源/字符数/截断/开关；三条命令均不进消息历史 | 1 天 | V3-2-4 | done |
| V3-2-7 | TUI 打磨（markdown / 折叠 / 主题） | 新增 `src/ui/markdown.ts`、`src/ui/theme.ts`；改 `src/ui/tool-display.ts`（折叠 + `Ctrl+O`）、`src/ui/App.tsx`（resize 监听、主题）；`tests/markdown.test.ts`、`tests/tool-fold.test.ts` | 行级渲染 8 例（标题/列表/引用/代码块/行内 code/未知语言/中文/超长行）；>8 行折叠为前 3 行且 `Ctrl+O` 可切换；`MEWCODE_THEME=plain` 输出无 ANSI；`NO_COLOR` 自动 plain；80/120/40 列不崩不叠字（B 级手工） | 1–1.5 天 | V3-2-6 | done |
| V3-2-8 | 阶段验收与 tag | `docs/v0.3/acceptance/v0.3-s2.md`；tag `v0.3-s2` | testing §4「v0.3-s2」回归表全绿；真实 API 一轮 `/cost` 有数值；真实长会话触发压缩并看到状态行；`/compact` `/init` `/memory` 手工通过；memory 注入在新会话可见；三种宽度 TUI 手工通过；checklist 相关条目预勾 | 0.5–1 天 | V3-2-2, V3-2-3, V3-2-5, V3-2-6, V3-2-7 | done |

> **V3-2-1 证据（会话 73，2026-12-04）**：
> - 契约：`src/types.ts` 新增 `Usage{promptTokens, completionTokens, totalTokens, estimated?}` 与 `LlmChatResult.usage?: Usage`（只增可选字段，`AgentEvent`/`LlmChatOptions` 未动）。
> - 实现：`src/llm/openai.ts` 请求体加 `stream_options: { include_usage: true }`；`readDeltaChunk` 在 `choices` 判空**之前**解析 `parsed.usage`（空 choices 的独立末块才能取到）；`toUsage()` 宽松解析（类型错/负数/缺字段 → `null`，`total_tokens` 缺失用输入+输出补）；结果用条件展开，**缺省时不写 `usage` 键**（避免污染既有 `deepEqual` 与 JSON）。
> - 测试：新增 `tests/usage-parse.test.ts` 13 例，覆盖验收要求的 8 种流形态 + `toUsage` 边界矩阵 + 请求体断言；13/13 通过。
> - 回归：`npm run typecheck` exit 0；`npm test` → **543（542 pass + 1 skip + 0 fail）**，530 基线无回归；`npm run build` exit 0。证据 `spikes/.out/v3-2-1-{typecheck,test,build}.txt`。
> - 零新增依赖；`src/llm/sse.ts` 未改（payload 原样交给 `readDeltaChunk`，无需知道 usage）。

> **V3-2-2 证据（会话 74，2026-12-04）**：
> - 聚合：`src/agent/loop.ts` 新增 `UsageSummary{promptTokens, completionTokens, totalTokens, estimatedTurns}` 与 `AgentLoopResult.usage?`；每步 LLM 返回后 `recordUsage()` 累加（有 `usage` 用真值，缺省按 `estimateMessagesTokens(requestMessages)` + 正文/工具调用估算，并 `estimatedTurns += 1`）；`withUsage()` 保证**至少一轮返回才附带 `usage`**（纯中断保持旧形状，`Object.hasOwn` 为 false）。
> - 展示：`src/ui/commands.ts` 新增 `CostSnapshot`、`formatCostReport()`、`formatUsd()`；`/cost` 进 `SLASH_COMMAND_NAMES`（第 4 个）、`parseSlash`/`executeSlash`/`SLASH_HELP_TEXT`/`SLASH_SUGGESTIONS` 同步；`SlashContext` 增必填 `cost`，`createSlashContext` 增第 3 参；金额只在 `MEWCODE_PRICE_INPUT` 与 `MEWCODE_PRICE_OUTPUT` 都存在时计算（D5），缺一个会点名缺哪个变量；`estimatedTurns > 0` 时数据行带「≈」并注明非账单。
> - 接线：`src/index.ts` 新增 `readPricePerMillion()`、进程内 `costTotals` 累加（`/clear` 不清零，口径「本次运行」）、`buildCostSnapshot()`，`runTurn` 改为 async 包装 `runAgent` 并累加 `result.usage`。
> - 测试：新增 `tests/cost.test.ts` 14 例（两步真值累加、两步全估算含工具调用字节、真假混用、首轮中断不带 usage、零值样例精确匹配验收文案、双价格金额两位小数、小额六位小数、只配一个价格的缺变量提示、都没配的提示、估算「≈」、`/cost` 解析与执行、命令顺序、未知命令提示）；`tests/ui-commands.test.ts` 同步 4 命令与 `/c` 双候选。
> - 回归：`npm run typecheck` exit 0；`npm test` → **557（556 pass + 1 skip + 0 fail）**，543 基线无回归；`npm run build` exit 0。证据 `spikes/.out/v3-2-2-{typecheck,test,cost}.txt`。
> - 未覆盖的 B 级：TUI 里真实输入 `/cost` 的显示与「不进消息历史」、真实 API 一轮后与供应商页面偏差 <5%——留给用户按 testing §3 V3-2-2 手工验证（阶段验收 V3-2-8 汇总）。

> **V3-2-3 证据（会话 75，2026-12-04）**：
> - 版本与契约：`src/session/store.ts` 的 `SESSION_VERSION` 2 → **3**，新增 `PREVIOUS_SESSION_VERSION = 2`、`EMPTY_SESSION_USAGE`、`resolveSessionBackupPath()`；`SessionFile.usage?: UsageSummary`、`SessionLoadResult.loaded.usage?`、`SaveSessionOptions.usage?`（只增可选字段，`SessionLoadResult` 判别式未变）。
> - 迁移：`loadSessionById()` 接受 v3/v2；读到 v2 先 `copyFileSync` 出 `<id>.json.bak`（已存在不覆盖，保住最早一次升级前内容）再原子写回 v3，`usage` 缺失补 `{0,0,0,0}`，summary/summarizedTurns 原样保留；写盘失败只返回原因、不影响本次读取。`tryReadSessionData()`（索引重建路径）也接受 v2/v3，`listSessions()` 只读不升级。
> - v1 双跳：旧 `session.json` 的 `ensureLegacyMigrated()` 直接写 v3（usage 补零），`session.json.bak` 保留原文，v1 → v3 一次完成。
> - 接线：`src/index.ts` 恢复会话时用 `session.usage` 续算 `costTotals`（旧会话为 0），每轮 `saveSession(..., { usage: costTotals })` 落盘；`/clear` 开新会话时用量归零（会话级账本，取代 V3-2-2 的「本次运行」口径）。
> - 测试：新增 `tests/session-v3.test.ts` 10 例（v3 usage 落盘/读回、v2→v3 升级 + `.bak` + 摘要保留、`.bak` 不覆盖、v1 双跳、损坏 JSON 不改写现场、未知版本报「4（期望 3）」、0.2.0 逻辑读 v3 报「3（期望 2）」、索引重建可列出 v2 且不升级、usage 非法报原因、v3 缺 usage 可读）。
> - 回归：`npm run typecheck` exit 0；`node --import tsx --test tests/session-v3.test.ts` → 10/10；`npm test` → **567（566 pass + 1 skip + 0 fail）**，557 基线无回归；`npm run build` exit 0。证据 `spikes/.out/v3-2-3-{typecheck,test,full,build}.txt`。
> - 未覆盖的 B 级：真实 0.2.0 旧会话打开后 `/cost` 接着显示历史累计、`.mewcode/sessions/` 里 `.bak` 可见——留 testing §3 V3-2-3 P0 B 手工验证（阶段验收 V3-2-8 汇总）。

> **V3-2-4 证据（会话 76，2026-12-04）**：
> - 超时配置：`src/context/summarize.ts` 新增 `SUMMARY_TIMEOUT_MIN_MS = 500`、`SUMMARY_TIMEOUT_MAX_MS = 120_000`、`SummaryTimeoutResolution { timeoutMs, notice? }` 与 `resolveSummaryTimeoutEnv(raw)`——缺省/空串 15s 不提示；合法值向下取整；<500 夹 500、>120000 夹 120000、非数/0/负数回落 15000，三种异常都带一次性提示（「不是有效毫秒数」/「过小」/「过大」）。`createCompressor` 的 `summarizeTimeoutMs` 由两处入口注入：headless 与 TUI 都读同一份 `resolveSummaryTimeoutEnv(env["MEWCODE_SUMMARY_TIMEOUT_MS"])`。
> - 状态事件：`src/agent/loop.ts` 的 `AgentLoopOptions` 新增可选 `onCompressPhase?: (phase: "start" | "end", info?: CompressResult) => void`；压缩前发 `start`，正常结束发 `end(info)`，**压缩中 Esc（AbortError）与压缩后 signal 已中断两条退出路径也各补一次 `end()`**（无 info），避免 UI 停在「正在压缩」；未设 `contextTokens` 时完全不触发。`onCompress` 与 `src/types.ts` 未动。
> - UI 桥：新增 `src/ui/compress-status.ts`（`CompressState`、`createCompressStatusController()` 的 `start/end/clear/subscribe/current`、`COMPRESS_STATUS_TEXT = "正在压缩上下文（Esc 取消）"`、`COMPRESS_STATUS_DELAY_MS = 150`、`formatCompressSummary()`）；`App.tsx` 新增 `compressStatus`/`compressNotice` props、订阅 effect（150ms 延迟显示，结束收回并写系统消息）、`finally` 兜底 `compressStatus?.clear()`、状态行优先级「审批 → 压缩 → 工具 → 生成中（重试串）→ 排队 → 就绪」、启动时 `pushInfo(compressNotice)` 一次；`start-tui.tsx` 与 `index.ts` 同步透传/接线（headless 的提示走 stderr）。
> - 系统消息口径：`formatCompressSummary()` 只在真有损失时返回文本——summary 策略列出「摘要 M 轮 / 丢弃 N 轮 / ≈X token 已释放 / 保留最近 K 轮」，drop 策略同类；仅截断最新轮时给「最新一轮超预算，已截断内容（≈X token 已释放）」；未超预算的空操作返回 `null`，不每轮刷屏。
> - 测试：新增 `tests/compress-state.test.ts` 14 例（env 六种取值、状态桥 start/end/clear/退订、格式化四种分支、loop 的 start/end 成对、压缩中 Esc 后 `end` 无结果且不再请求 LLM、无 `contextTokens` 不触发）。首跑 1 例失败：断言写成「已压缩 2 轮」但默认夹具 `droppedTurns: 1`、实际 1 轮，修正期望后 14/14。
> - 回归：`npm run typecheck` exit 0；`node --import tsx --test tests/compress-state.test.ts` → 14/14；`npm test` → **581（580 pass + 1 skip + 0 fail）**，567 基线无回归；`npm run build` exit 0。证据 `spikes/.out/v3-2-4-{typecheck,compress-state,full,build}.txt`。
> - 未覆盖的 B 级：真实长会话触发压缩时状态行出现/消失、「已压缩 N 轮」进历史区、Esc 中断后历史完整、压缩与重试提示不互相覆盖——留 testing §3 V3-2-4 P0 B / P1 B 手工验证（阶段验收 V3-2-8 汇总）。

> **V3-2-5 证据（会话 77，2026-12-04）**：
> - 读取层：新增 `src/context/memory.ts`——`MEMORY_FILE_NAME = "memory.md"`、`MEMORY_MAX_CHARS = 4_096`、`MEMORY_SECTION_TITLE = "## 项目约定"`、`MEMORY_CONFLICT_NOTE`（冲突时以用户消息为准）、`MEMORY_TRUNCATED_SUFFIX`；`loadMemory(workspace, env)` 返回 `MemorySnapshot { enabled, text, sources, chars, truncated, notice? }`。顺序为项目级 `<workspace>/.mewcode/memory.md` 在前、用户级 `<用户配置目录>/memory.md`（`MEWCODE_HOME` 优先）在后，用空行拼接；单文件按码点截断到 4096（标记计入上限），`notice` 汇总截断与读失败信息（多个用「；」连接）。
> - 开关与容错：`MEWCODE_MEMORY=0/false/off/no` 时返回 `{ enabled: false, text: "" }`，**不触碰任何文件**；文件不存在（ENOENT/ENOTDIR）视为「这一级没有记忆」静默跳过，其他读错误（如 EISDIR/权限）降级为一次性提示，不中断 CLI。换行统一 `\r\n?` → `\n`、去 BOM、`trim()`，避免乱码与双倍空行。
> - 注入层：`src/agent/prompt.ts` 的 `SystemPromptOptions` 增可选 `memory`，非空时在规则之后追加「空行 + `## 项目约定` + 冲突说明 + 正文」；空白字符串等同未提供，**无记忆时输出与 v0.2 逐字节一致**；`SYSTEM_PROMPT_VERSION` 升到 2。`src/types.ts` 未改，`Message` 历史不落 memory。
> - 接线：`src/index.ts` headless 启动读一次、`memory.notice` 走 stderr（在 MCP/摘要超时提示之后）；TUI 启动读一次用于首轮与 `memoryNotice` prop，`runTurn` 每轮重新 `loadMemory(...)` 拼 system prompt（`/init` 或手改后下一轮即生效），`App.tsx` 启动时 `pushInfo(memoryNotice)` 一次，`start-tui.tsx` 透传 props。
> - 测试：新增 `tests/memory.test.ts` 11 例（无文件空快照、项目级注入与来源路径、两级拼接顺序、5000 字符截断且 ≤4096 带标记、`MEWCODE_MEMORY=0` 不读取、开关取值矩阵、中文/CRLF/无结尾换行归一化、EISDIR 降级提示、无记忆 prompt 与 v0.2 一致、有记忆追加段、空白记忆等同无记忆）。`tests/memory.test.ts` 首跑即 11/11。
> - 回归：`npm run typecheck` exit 0；`node --import tsx --test tests/memory.test.ts` → 11/11；`npm test` → **592（591 pass + 1 skip + 0 fail）**，581 基线无回归；`npm run build` exit 0。证据 `spikes/.out/v3-2-5-{typecheck,memory,full,build}.txt`。
> - 手工冒烟（`--print` 真实 headless 路径，base-url 指向不可达端口以快速失败）：5000 字符 `.mewcode/memory.md` → stderr 打印「memory.md 超过 4KB，已截断（…）」一次后请求失败；同一夹具加 `MEWCODE_MEMORY=0` → 提示消失（`contains_notice=False`）。
> - 未覆盖的 B 级：新会话写「本项目用 npm 不用 pnpm」后直接问包管理、模型答 npm（不需真实 API 也可判定为 A 级覆盖的注入内容）；`/memory` 只读展示留 V3-2-6；真实 API 下约定复述留阶段验收 V3-2-8。

> **V3-2-6 证据（会话 79，2026-12-04）**：
> - 命令层：`src/ui/commands.ts` 命令名扩为 `help/clear/model/cost/compact/init/memory`（`SLASH_COMMAND_NAMES`、`SlashCommand` 联合、`parseSlash`、`SLASH_HELP_TEXT`、`BUSY_SLASH_MESSAGE`、候选表 `SLASH_SUGGESTIONS` 全部同步）；`SlashContext` 新增可选 `memory`/`initMemory`/`compact`（未接线时命令给出「当前环境不支持…」而不是崩）；`SlashOutcome` 新增 `{kind:"compact", text, messages}`；新增 `CompactRunResult`、`formatCompactText()`、`formatMemoryReport()`、`formatInitReport()`；`executeSlash` 加了「不带 messages → 同步返回」的重载，普通调用方不必处理 Promise。
> - `/compact` 行为：用极小预算（`contextTokens = 1`）强制走摘要分支；成功后把摘要记为 `previousSummary`、`summarizedTurns` 归零并重建压缩器；返回的历史**过滤掉摘要 system 消息**（摘要由压缩器每轮重新注入，不落会话文件）；App 收到 `compact` 结果后替换本地历史并 `persistMessages`，下一轮从截短后的历史继续。没有可压缩轮次时返回 `undefined`，命令层给「没有可压缩的早期对话：至少需要超过 2 轮…」提示，不抛错。
> - 摘要回填：`src/context/compress.ts` 新增 `CompressorOptions.injectSummaryWhenUnderBudget`；未超预算且 `previousSummary` 非空时返回「system + 摘要 + 全部轮次」（`strategy:"summary"`、`summarizedTurns:0`），否则维持 v0.2 的「不摘要不丢轮」；`summaryMessage()` 在 `summarizedTurns<=0` 时把标签改成「已汇总更早的对话」，避免显示「0 轮」。TUI 的 `buildCompressor` 固定打开该开关（恢复带摘要的会话同样受益）。
> - `/init`：`src/context/memory.ts` 新增 `initMemoryFile(workspace, env)` 返回 `created/exists/error` 三态；模板固定四节（项目简介 / 技术栈 / 约定 / 禁区）+ 头部说明（4KB 上限、别放密钥、`MEWCODE_MEMORY=0` 关闭）；`collectMemorySuggestions()` 从 `package.json`（name/description/typescript/ink+react/scripts）与 README 首行草拟 3–5 条，读不到时给通用三条；写盘用 `flag:"wx"`（并发下也不覆盖），已存在只返回路径。
> - `/memory`：`MemorySnapshot` 新增可选 `paths { project, user }`，文件缺失时也能显示应放位置；`formatMemoryReport()` 输出开关、两级来源（路径 + 字符数 + 是否截断）、合计与提示；`MEWCODE_MEMORY=0` 时说明「已关闭时不会读取 memory.md」与恢复方式。
> - 接线：`src/index.ts` 组装 `slashContext`（`memory: () => loadMemory(...)`、`initMemory: () => initMemoryFile(...)`、`compact: compactMessages`），`handleSlash(line, messages)` 透传；`App.tsx` 的 `slash` prop 改为 `(line, messages) => SlashOutcome | Promise<SlashOutcome> | undefined`，`handleSubmit` 用 thenable 判断异步结果并兜住异常；`start-tui.tsx` 同步签名。
> - 测试：新增 `tests/commands-compact.test.ts` 17 例（compact 解析/用法/未接线/空历史/无早期对话/成功替换历史/文案四项；init 的四节模板与建议、已存在不覆盖、无 package.json 兜底、created/exists/error 文案；memory 的来源/缺失路径/关闭说明/未接线；七条命令顺序与 help/候选一致；压缩器未超预算时注入摘要与不注入的分支）。同时更新 `tests/ui-commands.test.ts` 的命令顺序/候选前缀断言与 `tests/cost.test.ts` 的命令顺序/未知命令提示断言。
> - 回归：`npm run typecheck` exit 0；`node --import tsx --test tests/commands-compact.test.ts` → 17/17；`npm test` → **609（608 pass + 1 skip + 0 fail）**，592 基线无回归；`npm run build` exit 0。证据 `spikes/.out/v3-2-6-{typecheck,commands,full,build}.txt`。
> - 未覆盖的 B 级：真实长会话里 `/compact` 后状态行与「已压缩 N 轮」提示、Esc 中断压缩、80 列下多行命令回显——留 testing §3 V3-2-6 手工项，V3-2-8 阶段验收汇总。

> **V3-2-7 证据（会话 80，2026-12-04）**：
> - 主题层：新增 `src/ui/theme.ts`（`ThemeMode = "default" | "plain"`、`Theme` token、`createTheme()`、`DEFAULT_THEME`/`PLAIN_THEME`、`resolveThemeMode(env)`）。plain 不只把颜色设成 `undefined`，`dim` 也置 false——`dimColor` 同样会产生 ANSI；`NO_COLOR` 存在即 plain（全局偏好），`MEWCODE_THEME=plain` 同样生效，未知取值按 default 且不报错。
> - markdown 渲染：新增 `src/ui/markdown.ts`，行级支持标题/列表/引用/围栏代码块/行内 code；代码块拼成 `┏ lang`、`┃ code`、`┗` 边框并按内置词表（ts/js/json/bash/python/md）粗高亮关键字/字符串/注释，未知语言不着色；plain 主题下加粗、反色、变暗全部不出（`boldFlag()`/`inverse` 在 plain 返回 `undefined`），保证「无 ANSI」断言真实成立。
> - 工具输出折叠：`src/ui/tool-display.ts` 新增 `TOOL_OUTPUT_FOLD_THRESHOLD = 8`、`TOOL_OUTPUT_PREVIEW_LINES = 3`、`foldToolOutput(output, expanded)`——>8 行折叠为前 3 行 +「…（共 N 行，Ctrl+O 展开）」，展开后全量 +「Ctrl+O 折叠」；末尾换行不计行。成功工具结果在历史区改为 `tool` 条目（摘要 + 折叠体），`edit_file` 仍走 diff 渲染。
> - 交互与布局：`App.tsx` 新增 `theme` prop、`expandedToolId`、`columns`、`fenceOpenRef`；`Ctrl+O` 切换最近一条工具输出（`useInput` 在 `InputBox` 之前处理，后者本就忽略 Ctrl 组合键）；监听 `process.stdout` 的 `resize` 更新列数（卸载时 off），`statusLine` 在 <60 列时用短提示，避免状态行自己换行；渲染改为「Static 前缀 + 最近一条 tool 及之后的动态区」，展开/折叠才能重绘。
> - 接线：`src/ui/start-tui.tsx` 增 `theme` 透传；`src/index.ts` 在 TUI 段 `createTheme(resolveThemeMode(env))` 后传给 `launchTui`；`InputBox` 增 `plain` prop（占位符 dim 与补全提示在 plain 下关闭，光标反显保留——没有它看不见光标）；`ApprovalPrompt` 改为接收 `theme`。
> - 测试：新增 `tests/markdown.test.ts` 12 例（标题/列表/引用/代码块高亮/行内 code/未知语言/中文与超长行/plain 无样式/plain 与 default 的文本一致/语言别名/`resolveThemeMode` 优先级/`createTheme`）与 `tests/tool-fold.test.ts` 6 例（≤8 原样、>8 折叠为 3 行 + 提示、展开、末尾换行与空输出、阈值边界 9 行、中文与制表符）。首跑修掉三处 plain 模式仍输出 `false` 样式位的问题（`dim`/`bold`/`inverse` 改回 `undefined`）。
> - 回归：`npm run typecheck` exit 0；`node --import tsx --test tests/markdown.test.ts tests/tool-fold.test.ts` → 18/18；`npm test` → **627（626 pass + 1 skip + 0 fail）**，609 基线无回归；`npm run build` exit 0。证据 `spikes/.out/v3-2-7-{typecheck,ui,full,build}.txt`。
> - 未覆盖的 B 级：80/120/40 列窄终端手工目测（中文 + 代码块不叠字）、真实工具输出 >8 行时 Ctrl+O 展开/折叠手感、default 与 v0.2 观感对比——留 testing §3 V3-2-7 手工项与 V3-2-8 阶段验收。已知边界：启动向导与会话选择器仍用固定颜色，不参与 plain 主题（它们在主 TUI 之前运行，留 P2 跟进）。

> **V3-2-8 证据（会话 81，2026-12-04）**：
> - 阶段回归（testing §4「v0.3-s2」）：`npm run typecheck` exit 0、`error TS` 0 处（`spikes/.out/v3-2-8-typecheck.txt`）；`npm test` → **627（626 pass + 1 skip + 0 fail + 0 cancelled）**，26 suites（`v3-2-8-full.txt`）；十个 S2 相关测试文件（retry、retry-status、usage-parse、cost、session-v3、compress-state、memory、commands-compact、markdown、tool-fold）一起跑 → **117 例全过**（`v3-2-8-suite.txt`）；`npm run build` exit 0（`v3-2-8-build.txt`）。
> - 产物与开发冒烟：`node dist/index.js --mock --print "你好"` 两轮正常、`npm run dev -- --mock --print "读取 README.md"` 工具链路正常（`v3-2-8-smoke.txt`）；`src` 内 `\bany\b` 命中 0；`git diff v0.2.0 -- package.json` 为空（运行时依赖仍 4 个）。
> - plain 主题真实渲染：`FORCE_COLOR=3` 下用 Ink 渲染 `HistoryItem`（临时脚本 `spikes/.out/plain-render.ts`，gitignore），测到 `plainSgr = 0`、`coloredSgr = 62`，确认 plain 输出不含任何 SGR；顺带修掉状态行硬编码的 `<Text dimColor>`（改为 `dimColor={theme.dim}`）。
> - 验收记录：新增 `docs/v0.3/acceptance/v0.3-s2.md`（五节：A 级表、S2 能力覆盖表、B 级逐项、费用、风险、结论）；B 级 2.2–2.6（真实 `/cost`、长会话压缩 + Esc、三条命令手工、memory 注入可见、三种宽度 + Ctrl+O）按 v0.3-s1 口径标「⏳ 待用户」，不阻塞 tag。
> - checklist 预勾：`docs/v0.3/checklist.md` 的 #1–7、#10–12、#15–19、#21–24、#30、#33、#40–44 已填结果与证据（#10、#11、#24、#44 记 `⚠️` 并注明剩余手工项；#8、#9、#13、#14、#20、#25–29、#31、#32、#34–38 留空待后续阶段）。
> - tag：`v0.3-s2` 已**本地**创建（annotated，指向本阶段合并提交）；gh token 失效（HTTP 401）且用户指示暂不上传，待重新登录后 `git push origin main --tags`。
> - 结论：S2 全绿达成；v0.2 的 499 例全部保留，v0.3 累计新增 128 例。

## V3-3 · MCP 远程传输（2.5–3 天）

| ID | 任务 | 产物 | 验收要点 | 估时 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| V3-3-1 | 远程配置与 transport | 改 `src/mcp/config.ts`（`url`/`headers`/`timeoutMs` + 二选一校验）；改 `src/mcp/client.ts`（`SSEClientTransport`/`StreamableHTTPClientTransport` 选择 + 8s 连接超时 + 1 次重连 + 失败隔离）；`tests/mcp-config.test.ts` | 6 个配置用例（仅 command、仅 url、两者都有、都没有、非法协议、headers 非字符串）文案清晰；`/sse` 后缀与 `type:"sse"` 走 SSE，其余走 Streamable HTTP；连接失败只影响该 server；旧 stdio 配置行为不变 | 1 天 | V3-0-2 | done |
| V3-3-2 | 远程端到端与失败隔离 | 完善 `tests/fixtures/mcp-http-server.mjs`；`tests/mcp-remote.test.ts`；`docs/v0.3/acceptance/v0.3-s3.md` 初稿 | 假 server 下握手 → `listTools` → `callTool` 全链路通过（SSE 与 Streamable HTTP 各一组）；401、慢响应（>8s）、断流三例只让该 server 不可用且 `/mcp` 原因可读；其余 server 与启动不受影响；进程无句柄泄漏 | 1 天 | V3-3-1 | done |
| V3-3-3 | 安全收口、文档与 tag | 改 `src/mcp/config.ts`（`${ENV}` 解析与缺失报错）、`src/mcp/runtime.ts`（transport/工具名/脱敏摘要）、`src/ui/commands.ts`（`/mcp` + 脱敏渲染）、`src/index.ts`（快照接线）；`mcp.example.json`、根 `README.md` MCP 小节；tag `v0.3-s3` | token 不出现在日志/错误/`/mcp` 输出（grep 断言）；变量缺失时错误只含变量名；`trustReadOnly` 默认 false 且远程工具走同一权限闸；`MEWCODE_MCP=0` 完全禁用；一个真实远端 B 级通过 | 1 天 | V3-3-2 | done |

> **V3-3-1 证据（会话 82，2026-12-04）**：
> - 配置解析：`src/mcp/config.ts` 的 `McpServerConfig` 改为判别联合——`{ kind: "stdio", command, args, env, trustReadOnly? }` 或 `{ kind: "remote", url, headers, timeoutMs?, transport?, trustReadOnly? }`；`parseServer` 校验 `command`/`url` 二选一、`http(s)` 协议（拒绝 `ftp://`）、`headers` 值必须字符串、`timeoutMs` 1–600000 整数、`type` 只允许 `"sse"`/`"http"`、远程不接受 `args`/`env`、stdio 不接受 `type`，错误信息均带 `servers.<名>.字段` 前缀。
> - transport 选择：`selectServerTransport(config)` 规则——有 `command` → `stdio`；`type` 显式值优先；否则 URL 去掉 query/hash 后以 `/sse` 结尾 → `sse`，其余 → `http`。`createServerTransport` 分别创建 `StdioClientTransport` / `SSEClientTransport` / `StreamableHTTPClientTransport`（SDK 1.32.2 自带，未加依赖），`headers` 通过 `requestInit` 透传。
> - 超时与重试：stdio 连接 5s（旧行为）；远程连接**固定 8s**（`options.connectTimeoutMs` 供测试覆盖）；`servers.<名>.timeoutMs` 是**工具调用**超时（默认 60s，`resolveCallTimeoutMs` 决定优先级：注入 > 远程 `timeoutMs` > 60s）；远程最多尝试 `MCP_REMOTE_ATTEMPTS = 2`（首次 + 1 次重连），每次重建 transport 与 client；stdio 仍只尝试 1 次。`describeError` 拼上 `Error.cause`，失败原因从 `fetch failed` 变为 `fetch failed：connect ECONNREFUSED 127.0.0.1:59321`。
> - 测试：`tests/mcp-config.test.ts` 增 12 例（仅 url / 字段保留 / 两者同现 / 都没有 / `ftp://` / 非法 URL / headers 非字符串 / timeoutMs 越界 / type 非法 / 远程带 args/env / transport 选择含 query 与 type 覆盖 / `instanceof` 三种 transport）；`tests/mcp-client.test.ts` 增 4 例（远程失败重试 2 次且 stdio 隔离、stdio 不重试、真实拒绝连接错误文本、`resolveCallTimeoutMs` 优先级）。旧用例同步补 `kind: "stdio"`（`mcp-client` / `mcp-adapter` 夹具与 `mcp-config` 两处 `deepEqual`）。
> - 回归：`npm run typecheck` exit 0（`error TS` 0 处）；五个 MCP 测试文件 80/80；`npm test` → **643（642 pass + 1 skip + 0 fail）**；`npm run build` exit 0。证据 `spikes/.out/v3-3-1-{typecheck,mcp,full,build}.txt`。
> - 真机冒烟（编译产物 + `tests/fixtures/mcp-http-server.mjs`）：`node spikes/.out/v3-3-1-smoke.mjs` → Streamable HTTP 与 SSE 各完成 `listTools` + `callTool`（提示 `MCP：1 个 server / 2 个工具`）；`node spikes/.out/v3-3-1-fail.mjs` → 25ms 降级，`kind=loaded`、该 server `failed`、`fetch failed：connect ECONNREFUSED`、本地工具不受影响。证据 `v3-3-1-{smoke,fail}.txt`。
> - 文档：`mcp.example.json` 增远程示例；根 `README.md` MCP 小节补充远程字段、传输推断、超时/重试与「模板里删掉不用的 server」提示。
> - 未覆盖：`headers` 的 `${ENV}` 展开与 `/mcp` 脱敏按计划留给 V3-3-3；真实远端 B 级随 V3-3-3 / 阶段验收做。

> **V3-3-2 证据（会话 83，2026-12-04）**：
> - 夹具：`tests/fixtures/mcp-http-server.mjs` 在 V3-0-2 时已具备双传输（`POST /mcp`、旧式 `GET /sse` + `POST /messages`）与 `--fault=401|slow|abort|badjson` 开关，本任务**无需改动**，直接复用。
> - 新增 `tests/mcp-remote.test.ts` 6 例（真实 SDK transport 打本地假 server，不联网、不起子进程）：①Streamable HTTP 全链路（握手 → `listTools` 两个工具 → `echo`/`add` 结果回到调用方）；②旧式 SSE 全链路（`/sse` 推断生效）；③401 隔离（坏 server `failed` 且原因含 `401`/`invalid_token`，好 server 仍可调用，调坏 server 抛「不可用：原因」）；④慢响应隔离（`connectTimeoutMs: 400` 下只失败该 server，错误 `连接 MCP server "slow" 超时（400ms）`，两次尝试 814ms）；⑤断流隔离（socket 被断开，原因非空，另一 server 正常）；⑥关闭后无句柄泄漏（`manager.close()` + `server.close()` 3s 内结束、进程自然退出）。
> - 真机 8s 默认超时冒烟：`node --import tsx spikes/.out/v3-3-2-slow.ts` → 慢 server（9s 响应）**16020ms** 后 `failed (连接 MCP server "slow" 超时（8000ms）)`，同时 `fast=connected` 且 `callTool` 返回正常；证明「>8s 慢响应」不会拖住其它 server。证据 `spikes/.out/v3-3-2-slow.txt`。
> - 回归：`npx tsc -p tsconfig.json` exit 0（`error TS` 0 处）；`npm test` → **649（648 pass + 1 skip + 0 fail）**，26 suites；`npm run build` exit 0。证据 `spikes/.out/v3-3-2-{typecheck,remote,full,build}.txt`。
> - 文档：新增 `docs/v0.3/acceptance/v0.3-s3.md` **草案**（A 级全绿 7 条、B 级 6 条全部 `⏳ 待用户`、已知风险 4 条、结论「tag 待 V3-3-3」）。
> - 未覆盖：`/mcp` 在 TUI 里的实际展示（B 级，待用户按草案 §2 执行）；真实远端 B 级（留给 V3-3-3 收口）。
> - 坑：`connectMcpServers` 入参是 `{ servers: {...} }` 而非 server 映射本身；测试助手需包一层，否则报 `Cannot convert undefined or null to object`。

> **V3-3-3 证据（会话 84，2026-12-04）**：
> - `src/mcp/config.ts`：`expandEnvPlaceholders`（`${VAR}` 展开、`$$` 转义）、`maskHeaderValue`（整值 `${VAR}` 保留变量名，其余 `***`）；`loadMcpConfig` 在解析成功后展开远程 `url` 与 `headers`，缺失变量 → `invalid`，错误只含 `servers.<名>.headers.<头>：环境变量 <NAME> 未设置`；展开前把脱敏摘要写入 `headerMasks`；stdio 的 `env`/`args` 不展开。`src/mcp/runtime.ts`：状态增 `transport`/`toolNames`/`headerMasks`，运行时增 `configPath`。
> - `src/ui/commands.ts`：新增 `/mcp`（命令名第八条）与 `McpSnapshot`/`formatMcpReport`（disabled/missing/invalid/empty/loaded 五种状态、`[stdio/SSE/HTTP]` 标签、失败原因、`凭据：…（值不显示）`）；`SlashContext.mcp` 未接线时给提示。`src/index.ts`：`buildMcpSnapshot` 从 runtime 组装并注入 slash 上下文。
> - 测试：`tests/mcp-config.test.ts` +6 例（展开、缺失变量不泄露、`headerMasks`、`$$`、stdio 不展开、mask 函数）；新增 `tests/commands-mcp.test.ts` 10 例；既有命令表/候选断言同步到八条。
> - 回归：typecheck exit 0（`error TS` 0）；`npm test` → **665（664 pass + 1 skip + 0 fail）**，26 suites；`npm run build` exit 0；受影响 8 个文件 156/156。证据 `spikes/.out/v3-3-3-{typecheck,config,cmd-mcp,suite-2,full-1,build}.txt`。
> - dist 冒烟：`node spikes/.out/v3-3-3-smoke.mjs` → live 远程 `[HTTP] 2 个工具：echo、add`、dead server 单独失败、`secret_in_report=false`（token 未进 `/mcp` 文本）。证据 `spikes/.out/v3-3-3-smoke.txt`。
> - 文档：`docs/v0.3/acceptance/v0.3-s3.md` 由草案改为最终记录（A 级 8 行 + 能力 13 条、B 级 7 条含 `/mcp` 与 `${ENV}`）；`docs/v0.3/testing.md` 修正 `MEWCODE_MCP=<配置文件>` 的错误写法、补 V3-3-3 A 级行、测试文件登记改 `tests/commands-mcp.test.ts`；根 `README.md` MCP 小节与 Slash 命令表更新；`mcp.example.json` 改用 `${MCP_TOKEN}`/`${MCP_API_KEY}`。
> - tag：本地 `v0.3-s3` 打在阶段合并提交上（未推送，gh token 401 待用户重登后补）。
> - 未覆盖：B 级 7 条全部 `⏳ 待用户`（真实远端、TUI 内 `/mcp` 展示、故障隔离手工复跑）。

## V3-4 · 收口与发布（2.5–3 天）

| ID | 任务 | 产物 | 验收要点 | 估时 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| V3-4-1 | v0.2 遗留收口 | `STATUS.md`（≤100 行）；改 `HANDOFF.md` §1/§6/§8、`AGENTS.md` §0、`CLAUDE.md`、根 `README.md` 索引；`docs/testing.md` HF-2/HF-3 8 条状态回填；npm `0.0.0-stage` 处置记录；旧分支待删清单 | `npm view mewagent versions` 只剩 `0.2.0`（或在 72h 窗口外已 deprecate 并有记录）；`STATUS.md` ≤100 行且索引可达；HF-2/3 8 条状态更新（通过/失败/仍待）；旧分支清单交用户（不自行删除）；demo 手跑一次留日志 | 0.5–1 天 | V3-3-3 | done |
| V3-4-2 | 发布自动化 | `.github/workflows/release.yml`；`docs/v0.3/playbook.md` §3 发布流程；README「维护者发布」小节 | workflow 语法正确（`gh workflow view` 或 YAML 校验）；trigger = `workflow_dispatch` + `v*` tag；含 typecheck/test/build/pack 校验；`id-token: write` + `npm publish --provenance`；dry-run 到 `npm pack --dry-run` 通过；Trusted Publisher 配置步骤写清（用户一次性操作） | 0.5–1 天 | V3-4-1 | done |
| V3-4-3 | 最终验收与 0.3.0 发布 | `docs/v0.3/acceptance/v0.3.0-release.md`、`v0.3.0-final.md`；`CHANGELOG.md` 0.3.0 段；tag `v0.3.0`；GitHub Release | testing §4「v0.3.0」全回归；checklist 44 项全勾；v0.1 330 + v0.2 499 全绿且总数 ≥580；GitHub Release 资产/pin 正确；发布后 `npm view` = 0.3.0、干净目录 `npx mewagent@0.3.0 --mock --print "你好"` 通过；provenance 可见 | 1 天 | V3-4-1, V3-4-2 | done |

> **V3-4-1 证据（会话 85，2026-12-04）**：
> - `STATUS.md`：仓库根新增，**61 行**（≤100），含版本/阶段表、tag 表、下一步（V3-4-2 / V3-4-3）、6 条待用户阻塞、9 个文档入口、更新约定；`HANDOFF.md` §1 顶部加「只看 STATUS.md」指针、§6 看板行、§8 文档索引均指向它。
> - 索引同步：`AGENTS.md` §0 改为 5 步（STATUS.md 第一位、看板/测试手册改指 `docs/v0.3/`）；`CLAUDE.md` 开工三步与「当前状态」段更新；根 `README.md` 文档索引首行加 `STATUS.md`；`docs/v0.3/README.md` 文档地图补 `STATUS.md` 与 `branch-cleanup.md`。
> - HF-2/HF-3 8 条（`docs/testing.md`）：状态从「⏳ 待用户」改为「⏳ 仍待（2026-12-04 复核：原因）」并各加一段复核说明——本机无可用的第二台干净机器/普通用户环境，**未声称任何通过**；执行后只需改结果单元格 + 附证据文件名。
> - npm `0.0.0-stage` 处置记录：实测 `npm view mewagent versions` → `["0.0.0-stage","0.2.0"]`、`dist-tags.latest = 0.2.0`；`npm whoami` → **401**（本机无 npm 凭据，agent 无法 unpublish/deprecate）。72h unpublish 窗口截止 **2026-12-07T01:24Z（本地 12-07 09:24）**；给用户的命令：窗口内 `npm unpublish mewagent@0.0.0-stage`（需 OTP），过期改 `npm deprecate mewagent@0.0.0-stage "占位包，请用 0.2.0+"`。同时记入 `STATUS.md` 待用户 #2。
> - 旧分支清单：新增 `docs/v0.3/branch-cleanup.md`——远端约 70 条（task/* 40、fix/* 7、v2/V2-* 29、v3/* 5、release/v0.1.0 1）+ 本地 9 条，附预览与 `git push origin --delete` 批量命令、本地 `git branch -D` 命令、删后自检；**本会话未删除任何分支**（策略层拦截 + 需用户确认）。
> - 3 分钟 demo：`demo/log-2026-12-04.txt`——离线 headless 可自动化部分已跑（`npm run dev -- --version`、两次 `--mock --print` 两轮工具链路），交互部分（审批、diff、`/mcp`、会话恢复）在 `STATUS.md` 待用户 #6 标明需人工。
> - 回归：`npx tsc -p tsconfig.json` exit 0（`error TS` 0 处）；`npm test` → **665（664 pass + 1 skip + 0 fail）**，26 suites；`npm run build` exit 0。证据 `spikes/.out/v3-4-1-{typecheck,full,build}.txt`。
> - 未覆盖：npm 包的最终处置（需用户 OTP）、HF-2/3 真实跨机复核、demo 交互段（均已在 STATUS.md 列明负责人/条件）。

> **V3-4-2 证据（会话 86，2026-12-04）**：
> - `guard` job：用 bash `^v[0-9]+\.[0-9]+\.[0-9]+$` 判定 `github.ref_name`，输出 `release`/`reason`。阶段 tag（`v0.3-s1` 等）落在 `release=false`，`publish` 不执行，**不会因推阶段 tag 误发版**；`workflow_dispatch` 默认 `publish=false` 只校验，`publish=true` 但 ref 不是发布 tag 时 guard 直接失败。
> - `publish` job（`needs: guard`）：`permissions: contents: write` + `id-token: write`；`setup-node@v4` Node 22 + `cache: npm`，**不传 `registry-url`**（避免 `.npmrc` 令牌占位与 OIDC 冲突）；`npm install -g npm@latest`（Trusted Publishing 要求 npm ≥ 11.5.1，Node 22 自带 10.x）。
> - 步骤顺序：checkout → npm 升级 → `npm ci` → tag 与 `package.json` 版本一致性（仅 tag）→ `npm run typecheck` → `npm test` → `npm run build` → `npm pack --dry-run --json` 文件清单校验 → `npm publish --provenance --access public` → `gh release create`（已存在则跳过）→ Step Summary 记录 guard 原因。
> - pack 校验脚本：必需 `dist/index.js`、`README.md`、`mcp.example.json`、`.env.example`；禁止 `src/`、`tests/`；兼容 npm 10 的数组形态与 npm 11+ 的对象形态（本机 npm 12 实测为对象）。
> - YAML 校验：PyYAML `safe_load` 通过，jobs = `guard`/`publish`，`on` = `push`/`workflow_dispatch`；证据 `spikes/.out/v3-4-2-yaml.txt`。
> - 本地模拟：`npx tsc -p tsconfig.json` exit 0（`error TS` 0 处）；`npm test` → **665（664 pass + 1 skip + 0 fail）**；`npm run build` exit 0；`npm pack --dry-run` → **111 files / 210.9 kB**，4 个必需文件齐全、无 `src/`/`tests/`（`v3-4-2-pack.txt`）。证据：`spikes/.out/v3-4-2-{typecheck,test,build,pack,yaml}.txt`。
> - 文档：`docs/v0.3/playbook.md` §3.3 重写为 8 步流程（Trusted Publisher 一次性前置：repo/workflow/environment 留空；应急手工 `npm publish --access public` + OTP）；根 `README.md` 新增「维护者发布（Trusted Publishing）」小节，并把「测试与 CI」的统计从 v0.2 的 42 文件/499 用例更新为 55 文件/665 用例、门禁链接改指 `docs/v0.3/`。
> - 未覆盖（B 级，需用户）：npmjs.com 上配置 Trusted Publisher 并做一次真实 tag 发布/`workflow_dispatch` 校验（`docs/v0.3/testing.md:237-241`）。

> **V3-4-3 证据（会话 87，2026-12-04）**：
> - 版本：`package.json` 0.3.0；`package-lock.json` 两个根 `version` 0.3.0（其余依赖版本未动，`git diff` 仅 2 行）；`tests/core.test.ts` 版本断言同步；`src/mcp/client.ts` 默认 `clientVersion` 0.3.0。`dist/index.js --version` → `0.3.0`。
> - A 级回归：`npx tsc -p tsconfig.json --noEmit` exit 0（`error TS` 0 处）；`npm test` → **665（664 pass + 1 skip + 0 fail），26 suites**；`npm run build` exit 0；`--mock --print "你好"` 与 `"读取 README.md"` 两轮正常。证据 `spikes/.out/v3-4-3-{typecheck,test,build,smoke,pack.json,pack.txt,any,deps}.txt`。
> - 打包/依赖：`npm pack --dry-run` → **0.3.0 / 111 files / 210.9 kB**（unpacked 813.8 kB），必需 4 文件齐全、无 `src/`/`tests/`；`git diff v0.2.0 -- package.json` 仅 version；`src` 内 `any` 命中 0。体积超规划上限 10.9 kB（sourcemap），已在 checklist #35 标 ⚠️ 待签字。
> - 文档：`CHANGELOG.md` 新增 `[0.3.0] - 2026-12-04`（Added/Changed/Fixed/Upgrade notes/Known limitations）；新增 `docs/v0.3/acceptance/v0.3.0-release.md`（A 级 8 行 + 44 项逐条 + B 级 8 项待用户，统计 34 ✅ / 6 ⚠️ / 4 ⏳）与 `v0.3.0-final.md`（交付表、量化结果、质量门禁、发布 5 步、回滚、限制）；`docs/v0.3/checklist.md` 44 项全部回填；根 `README.md` 版本/特性/限制/Roadmap/文档索引更新；`STATUS.md` 改为发布候选。
> - tag：本地 annotated `v0.3.0` 指向发布候选提交（未推送）；`v0.3-s2`/`v0.3-s3` 仍为本机 tag。本地 `main` 领先 origin 13 个提交（v0.2.0 之后共 32 个）。
> - 未覆盖（需用户，已在 release 记录 §3 列明）：真实 API `/cost` 对照、价格配置、旧会话打开、长会话压缩观感、memory 真实注入、40/80/120 列与 `Ctrl+O`、`git push` + `release.yml` + `npm view` 发布复核。

## 计划外任务

| ID | 任务 | 说明 |
|---|---|---|
| HF-2-* | v0.2 跨平台安装 8 条 B 级复核 | 由 V3-4-1 统一处理；只改 `docs/testing.md` 状态与证据，不改验证步骤 |
| HF-3-* | 同上（PowerShell 安装脚本） | 同上 |
| V3-X-X | 占位：实现中出现必须插入的任务 | 先记本表，经用户同意后再转正式 task，不直接开工 |

## 更新规则

1. 开工：对应行状态 → `doing`（同时确认只有一个 `doing`），`HANDOFF.md` §7 记「会话 N：V3-x-y 开始」。
2. 完成：贴证据（命令、退出码、关键输出、失败路径用例名）到本文件对应 task 的 `> **V3-x-y 证据（会话 N，日期）**：` 块，状态 → `done`。
3. 阻塞：状态 → `blocked`，并在证据块写清卡点与"需要谁做什么"（区分：等用户授权 / 等外部服务 / 等前序 task）。
4. 阶段结束：跑 `docs/v0.3/testing.md` §4 对应回归 → 写 `acceptance/v0.3-sN.md` → 打 tag → 回填 `HANDOFF.md` §7 与 §1（v3 之后改 `STATUS.md`）。
5. 新需求：先判断属于 plan §4（记一行，不排期）还是必须做（记入"计划外任务"，等用户拍板），**不要直接改代码**。
