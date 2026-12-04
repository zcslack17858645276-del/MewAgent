# MewAgent v0.3 计划

> 状态：**已定稿，待开工**（2026-12-04）｜适用基线：`v0.2.0`（`e54801e`），起点提交 `c30fb44`
> 配套文档：[tasks.md](./tasks.md)（唯一看板）｜[testing.md](./testing.md)（验收步骤）｜[playbook.md](./playbook.md)（执行规则）｜[checklist.md](./checklist.md)（发布门）
> 阅读顺序：本文 §1 → §3 → §6，然后按 tasks 的 V3-0 开工。

## 1. 一页结论

| # | 功能 | 一句话价值 | 主要风险 |
|---|---|---|---|
| 1 | 网络错误重试与退避 | 480 行对话跑到第 7 轮遇到一次 502 不再从头再来 | 重试造成重复文本/重复工具调用 |
| 2 | 真实 token 计数与成本 | 每轮花多少 token 看得见，`/cost` 能查，压缩预算从估算变实测 | 供应商 usage 字段不一致；动 `types.ts` 与会话 schema |
| 3 | 压缩过程可见 | 首次压缩 10s+ 不再像卡死，Esc 能取消 | UI 状态行被 MCP/重试占用，需合并显示 |
| 4 | MCP 远程传输（仅客户端） | 能接只提供 HTTPS 端点的 MCP 服务，不用本机起子进程 | 远程认证与副作用；远程可用性不受控 |
| 5 | v0.2 遗留收口 | 0.0.0-stage、8 条 B 级复核、HANDOFF 978 行、旧分支一次扫清 | 依赖用户 OTP / 另一台机器 / 手动删远端分支 |
| 6 | 发布自动化 | 打 tag 即发布，不再被 2FA 卡住 | 需用户一次性配置 trusted publisher |
| 7 | 跨会话记忆 `memory.md` | 项目约定写一次，每个新会话自动带上（个人版实施计划 P1 未完成项） | 注入放大 token；记忆可能过期或与其他指令冲突 |
| 8 | `/compact` `/init` `/memory` | 想压缩就压缩、想初始化就初始化，不用等"聊到阈值" | 与既有 slash 架构、压缩路径的边界要一次定清 |
| 9 | TUI 打磨（markdown / 折叠 / 主题） | 流式回复有结构、长输出不刷屏、配色可读可换 | 渲染回归（宽字符/ANSI/中文）；不能引入新依赖 |

**不做**：多模型路由/fallback、SubAgent、Skill/Hook、Agent Teams、Git Worktree、桌面 GUI、OpenTUI 迁移、图片多模态、流中断续传、自定义命令加载、**把 MewAgent 当 MCP server 供他人接入**（§4、§4.1）。
**预计**：18 个 task / 约 15–17 个会话 / 5 个阶段 tag（`v0.3-s1` → `v0.3-s2` → `v0.3-s3` → `v0.3.0`）。运行依赖仍为 4 个，**不新增依赖**。

## 2. 起点、目标与成功标准

### 2.1 起点（v0.2.0 实际状态）

| 项 | 事实 |
|---|---|
| 发布点 | npm `mewagent@0.2.0`（MIT）、tag `v0.2.0` = `e54801e`、GitHub Release 已建 |
| 规模 | 源码 47 文件（38 `.ts` + 9 `.tsx`）/ 8,090 行；测试 42 文件 / 8,985 行 |
| 测试 | 499 例（498 pass + 1 skip）全绿；`typecheck` 0 错误；`build` 通过 |
| 会话与 task | v0.2 共 29 个会话（第 40–68）、28 个 task（27 计划 + 1 计划外），65 个提交 |
| 运行依赖 | `@modelcontextprotocol/sdk@1.32.2`、`ink@8.0.0`、`ink-text-input@6.0.0`、`react@19.3.1` |
| 已知限制 | 见根 `README.md` §已知限制；影响本计划的是：压缩首次 10s+ 无反馈、MCP 仅 stdio、无重试、成本不可见 |

### 2.2 目标

1. **不打断**：一次可重试的网络错误不再让整轮对话报废。
2. **可度量**：每轮 token 与累计成本可见、可查、可判断是否该压缩。
3. **可感知**：压缩、重试这类"等很久"的动作有明确的进度提示与取消手段。
4. **可扩展**：MCP 从"只能本地子进程"扩到"能连远端 URL"，为将来接云端工具留口子。
5. **可重复**：v0.2 的尾巴扫干净，发布不再依赖人工 OTP（应急手工流程仍保留）。
6. **记得住**：项目约定写进 `memory.md` 后跨会话生效，不用每次重述背景（个人版实施计划 P1 未完成项）。
7. **好看好用**：回复有基本结构、长输出可折叠、配色可切换，TUI 达到"日常愿意用"的程度（同 P1）。

### 2.3 成功标准（v0.3.0 发布门）

| # | 标准 | 验收方式 |
|---|---|---|
| 1 | 连续两次 500 / ECONNRESET 后第 3 次成功，本轮对话不中断 | A 级：fake `fetch` 序列（testing V3-1-1） |
| 2 | 429 带 `Retry-After: 2` 时按 2s 退避后重试 | A 级：注入时钟断言间隔（V3-1-2） |
| 3 | 400/401/403/404/422 立即失败、不重试 | A 级：断言 `fetch` 只调 1 次（V3-1-1） |
| 4 | 已经向 UI 输出首个 delta 后断流，不重试、不重复文本 | A 级：断言只调 1 次且文本无重复（V3-1-1） |
| 5 | 真实模型一轮后 `/cost` 显示输入/输出 token；估算值带「≈」标记 | B 级：真实 API + 截图/日志（V3-2-2） |
| 6 | 压缩触发时状态行显示「正在压缩上下文」，Esc 可中断并回到空闲 | B 级：长会话触发（V3-2-4） |
| 7 | `MEWCODE_SUMMARY_TIMEOUT_MS=3000` 生效，超时走既有回退路径 | A 级：单测 + 手工设置（V3-2-4） |
| 8 | 远程 MCP（假 server + 一个真实远端）能 `listTools` / `callTool` | A 级集成 + B 级真实远端（V3-3-2） |
| 9 | 远程 server 401 / 超时 / 断流只让该 server 工具不可用，其余照常 | A 级：3 个故障用例（V3-3-2） |
| 10 | 远程 server 的 token 不出现在日志、错误信息、`/mcp` 输出中 | A 级：grep 断言（V3-3-3） |
| 11 | v1/v2 会话自动迁移到 v3 并留 `.bak`；0.2.0 读 v3 给出明确「不支持版本」错误 | A 级：迁移测试 + 反向读取（V3-2-3） |
| 12 | v0.1 的 330 例 + v0.2 的 499 例回归全绿；新增后总数 ≥ 580；`typecheck`/`build` 0 错误 | A 级：`npm test`、`npm run typecheck`、`npm run build`（V3-4-3） |
| 13 | `memory.md` 存在时 system prompt 含「项目约定」段；超 4KB 截断并提示；`MEWCODE_MEMORY=0` 关闭 | A 级：注入/截断/关闭单测 + B 级新会话复述约定（V3-2-5） |
| 14 | `/compact` 立即压缩并显示「已压缩 N 轮（保留最近 2 轮）」；无可压轮次给提示 | A 级：单测 + B 级长会话（V3-2-6） |
| 15 | `/init` 在工作区生成 `.mewcode/memory.md` 模板；已存在时不覆盖、只提示 | A 级：临时工作区断言文件与内容（V3-2-6） |
| 16 | 流式回复渲染标题/列表/代码块；>8 行工具输出默认折叠、`Ctrl+O` 展开；`MEWCODE_THEME=plain` 去色；窗口 resize 不崩不叠字 | B 级：三种宽度 + 中文/ANSI 混排手工验收（V3-2-7） |

## 3. 范围与验收

### 3.1 网络错误重试与退避（V3-1）

**问题**：v0.2 一次 `fetch` 失败就抛 `LlmHttpError` 终止整轮（`openai.ts` 无任何重试）。用户常在长对话第 N 轮遇到一次 502/超时，前面所有工具调用的结果随本轮报废，只能整段重发，既费钱又打断心流。

**做法**：
- 新增 `src/llm/retry.ts`：`withRetry(fn, policy)` 包装单次 `chat()` 调用，`openai.ts` 内部接上。
- **只在"零输出"时重试**：尚未向 `onText` 发出任何 delta、且未拿到 `finishReason`/`toolCalls`。已出过文本就不重试（否则重复文本），已收到工具调用也不重试（工具执行在 loop 层，天然不重放）。
- 可重试：网络错误（`ECONNRESET`/`ETIMEDOUT`/`EAI_AGAIN`/`ENOTFOUND`）、408、409、425、429、5xx。不可重试：400/401/403/404/422、请求体超长、内容安全拦截、用户 abort。
- 429 优先读 `Retry-After`（秒或 HTTP 日期），其次指数退避 `min(2^n × 500ms, 8s)` ± 20% jitter；最多 **2 次重试（共 3 次尝试）**；单次等待上限 30s，总预算 45s，超预算立刻失败并提示"已重试 N 次"。
- 重试提示走**注入回调 `onRetry`**（`createOpenAiLlmClient({ onRetry })`），不新增 `AgentEvent`。
- abort：`signal` 在退避期间被触发时立刻退出，不再发起新请求。

**验收**：testing V3-1-1 / V3-1-2 的 8 个用例（500→200、429+Retry-After、ECONNRESET、400 不重试、首 delta 后断流不重试、退避中 abort、`MEWCODE_RETRY_MAX=0` 关闭、真实 429 手工复现）。

### 3.2 真实 token 计数与成本（V3-2）

**问题**：`context/tokens.ts` 只能估算；用户不知道每轮花了多少，也不知道累计成本；压缩阈值靠估算，容易压缩过早或过晚；会话重启后累计清零。

**做法**：
- 请求体加 `stream_options: { include_usage: true }`；`sse.ts` 解析末块的 `usage`（`prompt_tokens`/`completion_tokens`/`total_tokens`），落进 `LlmChatResult.usage`（**可选字段**）。
- 拿不到 usage（abort、断流、供应商不返回）时用 `estimateTokens` 估算，并标 `estimated: true`；UI 与 `/cost` 对估算值加「≈」。
- `loop.ts` 聚合每步 usage 到 `AgentLoopResult.usage`；`index.ts` 传给 UI 与 `/cost`。
- `/cost`（`ui/commands.ts`）：显示本次会话输入/输出 token、累计、估算轮次数；配置了价格（`MEWCODE_PRICE_INPUT`/`MEWCODE_PRICE_OUTPUT`，每百万 token 美元）才显示金额。
- 会话持久化：`store.ts` 升 **v3**，`SessionFile.usage = { prompt, completion, estimatedTurns }` 汇总值；v1/v2 自动迁移、先写 `.bak`。
- 摘要调用（压缩）产生的 token 单独计入 `estimatedTurns` 之外的 `summarize` 计数，不混进对话轮次。

**验收**：testing V3-2-1 ~ V3-2-3（8 个 SSE 形态、无 usage 回退、abort 回退、v2→v3 迁移、反向读 v3 报错、`/cost` 输出、真实一轮与账单对比偏差）。

### 3.3 压缩过程可见（V3-2）

**问题**：首压实测 10s+（`SUMMARY_TIMEOUT_MS = 15_000`），期间 UI 只有一个转圈，用户以为卡死；Esc 是否生效没有明确反馈；超时值写死在代码里，弱网络下无法调大。

**做法**：
- `loop.ts` 已有 `onCompress(start|end)` 回调，App 增加 `compressing` 状态：状态行显示「正在压缩上下文（Esc 取消）」，与 MCP 状态、重试提示**合并到同一行**（优先级：压缩 > 重试 > MCP）。
- 压缩中 Esc 触发 `abort`，回到空闲并保留原历史（压缩失败即回退整轮丢弃，与 v0.2 一致）。
- `SUMMARY_TIMEOUT_MS` 允许 `MEWCODE_SUMMARY_TIMEOUT_MS` 覆盖（夹取 500–120000ms，非法值回落默认并提示一次）。
- 压缩结束显示一行「已压缩 N 轮（≈X token）」系统消息，不再静默。

**验收**：testing V3-2-4（A 级 env 夹取、B 级长会话触发、B 级 Esc 中断）。

### 3.4 跨会话记忆 `memory.md`（V3-2）

**问题**：每个新会话都要重述项目背景与约定；`MewCode-个人版实施计划.md` §8 决策 5 要求"项目根目录 `memory.md`，每次会话开场自动注入，可控开关"，至今未实现（`src/` 全量 grep 无 `memory` 实现）。

**做法**：
- 读取顺序：`<workspace>/.mewcode/memory.md`（项目级）优先，其次 `~/.mewcode/memory.md`（用户级）；两者都存在时拼接（项目级在前，总长按上限夹取）。
- 注入：`agent/prompt.ts` 在 system prompt 末尾追加「## 项目约定」段，段首一行说明「以下是用户维护的项目约定，与当前用户消息冲突时以用户消息为准」。
- 上限：单文件 4096 字符，超限截断并在状态行提示一次「memory.md 超过 4KB，已截断」；不静默丢弃。
- 开关：`MEWCODE_MEMORY=0` 完全关闭（读取与注入都跳过）；`1` 或未设置则开启。
- 新增 `src/context/memory.ts`：`loadMemory(workspace, env)` → `{ text, sources, chars, truncated }`，纯函数、可单测。
- **不改 `types.ts`**：注入发生在 prompt 拼装阶段，`Message` 形状不变。

**验收**：testing V3-2-5（A 级：无文件→无段、有文件→含段、超 4KB 截断标记、`MEWCODE_MEMORY=0` 不注入、项目级与用户级拼接顺序；B 级：新会话直接复述约定、不再追问背景）。

### 3.5 `/compact` `/init` `/memory`（V3-2）

**问题**：压缩只能等阈值自动触发，用户想"现在就压"没有入口；新项目第一次用要手写 `memory.md`；slash 命令只有 3 条（`/help` `/clear` `/model`）。

**做法**：
- `/compact`：走既有压缩通道（复用 `AgentLoopOptions.compress` 与 `onCompress` 状态行），完成后插系统消息「已压缩 N 轮（保留最近 2 轮原文）」；无可压轮次时提示「没有可压缩的轮次（当前 N 轮）」；不新增模型调用（摘要调用照旧计入 token）。
- `/init`：在工作区创建 `.mewcode/memory.md` 模板（"项目简介 / 技术栈 / 约定 / 禁区"四节），并扫描 `README.md`、`package.json` 草拟 3–5 条建议填入；**纯本地，不调模型**；文件已存在时不覆盖，只提示路径与"如何手动合并"。
- `/memory`：只读展示当前生效的记忆来源路径、字符数、是否截断、开关状态。
- 命令注册沿用 `ui/commands.ts` 既有表，`/help` 自动列出新命令。

**验收**：testing V3-2-6（A 级：`/compact` 压缩计数与保留轮数、无可压提示、`/init` 生成内容断言、重复 `/init` 不覆盖、`/memory` 字段；B 级：长会话手动压缩后继续对话不丢上下文）。

### 3.6 TUI 打磨（V3-2）

**问题**：根 `README.md` §已知限制写明"纯文本，无 Markdown 高亮"；工具输出超过 30KB 直接刷屏；只有一套配色，禁色终端下不可读；`MewCode-个人版实施计划.md` 的 P1 二期列了语法高亮、输出折叠、主题切换，均未实现（`src/ui` 无 markdown/highlight/theme 文件）。

**做法**（**不新增依赖**，全部手写词法级渲染）：
- 新增 `src/ui/markdown.ts`：行级渲染标题（`#`→加粗+颜色）、列表（`-`/`1.`→缩进+符号）、引用（`>`→前缀+暗色）、代码块（围栏→边框+缩进）、行内 `` `code` ``（反引号→反色）；**不做**完整 Markdown（表格、脚注、嵌套列表、链接跳转）。
- 代码块粗高亮：按语言名选内置词表（`ts`/`js`/`json`/`bash`/`python`/`md`），只着色关键字、字符串、注释三类；未知语言不着色。
- 工具输出折叠：`ui/tool-display.ts` 输出 >8 行时只显示前 3 行 + 「…（共 N 行，Ctrl+O 展开）」，`Ctrl+O` 切换最近一条工具输出的展开/折叠；单条仍受 30KB 截断约束。
- 主题：新增 `src/ui/theme.ts`，`MEWCODE_THEME=default|plain`；`plain` 不使用任何 ANSI 颜色（`NO_COLOR` 存在时自动 plain）。
- resize：App 监听 stdout `resize`，重算 `ui/width.ts` 宽度并重渲染；只对 Windows Terminal / 常见类 Unix 终端承诺。

**验收**：testing V3-2-7（A 级：markdown 行级用例 8 个、折叠阈值与展开切换、`plain` 无 ANSI 断言；B 级：80/120/40 列三种宽度 + 中文与 ANSI 混排不叠字、`Ctrl+O` 在长输出下可用）。

### 3.7 MCP 远程传输（V3-3）

**问题**：`mcp/config.ts` 只接受 `{command,args,env,trustReadOnly}`，`client.ts` 只 `import StdioClientTransport`。想让 MewAgent 接一个只提供 HTTPS 端点的 MCP 服务（企业内网、云端 SaaS），目前做不到。

**做法**：
- `mcp.json` 的 server 支持 `url`（`http://`/`https://`）、`headers`、`timeoutMs`；`command` 与 `url` **二选一**，同时出现或都不出现都报清晰错误。
- transport 选择：URL 以 `/sse` 结尾或显式 `"type": "sse"` 时用 `SSEClientTransport`，否则用 `StreamableHTTPClientTransport`（SDK 已自带，无需新依赖）。
- `headers` 值支持 `${ENV_NAME}` 引用，连接时从 `process.env` 解析；缺失变量报错并指明变量名（不打印其他 header 值）。
- 默认仍需审批：`trustReadOnly` 语义不变（默认 false）；远程工具与本地工具走同一套权限闸。
- 失败隔离：单个 server 连接失败（401/超时/断流）只让它的工具不可用，`/mcp` 显示原因；启动不被拖住（连接超时 8s，调用超时 60s，断线重连 1 次）。
- **明确不做**：把本机变成 MCP server、把本机当云端供他人接入。该形态用户已明确不发布；自用多设备连接自己的 server 属于同一份 `url` 配置即可覆盖的场景，不额外写代码、不写公开文档。

**验收**：testing V3-3-1 ~ V3-3-3（配置校验 6 例、假 HTTP server 握手/listTools/callTool、401/超时/断流隔离、token 脱敏 grep、一个真实远端 B 级）。

### 3.8 v0.2 遗留收口（V3-4）

**问题**：①npm 上还有 `0.0.0-stage` 占位包；②HF-2/HF-3 的 8 条 B 级仍是「⏳ 待用户」；③HANDOFF 978 行里找"当前状态"太慢（复盘 §7.3 第一条）；④远端还挂着 12+ 条旧分支；⑤3 分钟 demo 在 v0.2 之后没再手跑。

**做法**：
- `0.0.0-stage`：优先在 72h 窗口内 `npm unpublish mewagent@0.0.0-stage`（需用户 OTP）；过期则 `npm deprecate` 并记录理由。
- HF-2/HF-3：跨平台 8 条 B 级在另一台机器/CI 上复核，结果回填 `docs/testing.md` 对应小节（只改状态与证据，不改验证步骤）。
- HANDOFF 拆分：新增 ≤100 行 `STATUS.md`（当前版本/阶段/下一步/待办/阻塞），HANDOFF §1 改为指向它；同步 AGENTS.md §0、CLAUDE.md、README 索引。
- 旧分支：产出待删清单交用户手动执行（本机策略层拦截 `git push --delete`）；只保留 `v3/*` 在用分支。
- demo：按 README 3 分钟 demo 手跑一遍，录像/日志存档到 `demo/`。

**验收**：testing V3-4-1（`npm view mewagent versions` 只剩 `0.2.0` 或记录 deprecate、`STATUS.md` 存在且 ≤100 行、索引可达、清单交用户）。

### 3.9 发布自动化（V3-4）

**问题**：12-04 发布卡在 npm 2FA + 包名归属，人工 OTP 且不可重放；发布步骤散落在 checklist 文档里靠人记。

**做法**：
- `.github/workflows/release.yml`：`workflow_dispatch` + 推 `v*` tag 双触发；权限 `contents: write` + `id-token: write`；步骤 = checkout → setup-node 22 → `npm ci` → `typecheck` → `test` → `build` → `npm pack --dry-run` 校验文件清单 → `npm publish --provenance --access public` → `gh release create`（若 tag 无 Release）。
- npm 侧配置 Trusted Publisher（用户一次性网页操作，约 10 分钟）：repo = `zcslack17858645276-del/MewAgent`，workflow = `release.yml`。
- 手工发布保留为应急路径（写入 playbook §8 回滚表）。
- `ci.yml` 不动。

**验收**：testing V3-4-2（workflow lint/`act` 级 dry-run 或首次真实发布成功、provenance 出现在 npm 包页、失败时 CI 日志可定位）。

## 4. 非目标（v0.3 不做，理由与再评估时机）

| 不做 | 原因 | 何时考虑 |
|---|---|---|
| 多模型路由 / 供应商 fallback | 用户明确"暂不做"；换模型改变行为，需要新的验收基线 | v0.4 以后，先做 1 天 spike |
| SubAgent / 任务分解 | 要同时动 `AgentEvent`、`ToolSpec`、权限、成本四处，风险最高 | v0.4，**必须先写 ADR** |
| Skill / Hook / slash 插件化 | 信任模型（第三方脚本注入上下文）尚未定义 | v0.4，先定信任与安装边界 |
| Agent Teams / Git Worktree 隔离 | 依赖 SubAgent 先落地 | 多 Agent 并行成为真实需求时 |
| 桌面 GUI / OpenTUI 迁移 | 与 CLI 定位冲突，回归面积过大 | 另立项目评估 |
| 图片 / 多模态输入 | 需改协议层与 UI 渲染，单独设计 | 有明确使用场景时 |
| 流中断续传（resume） | v0.3 只做"零输出重试"，续传要处理半截文本/工具状态 | 出现稳定复现的长流中断需求时 |
| MewAgent 作为 MCP server / 本机当云端 | 用户明确不发布该形态；涉及并发、鉴权、网络暴露 | 不排期（自用多设备靠 `url` 客户端配置覆盖） |
| 会话跨机同步 / 索引分页 | 单机单人足够；分页要改 store 契约 | 会话数 >200 或有多设备同步需求时 |
| 全量语法高亮 / 完整 Markdown（表格、脚注、嵌套列表）/ 自定义主题文件 | 词法级行渲染已能解决 80% 可读性；完整解析器要引依赖或自写数千行 | v0.4 以后，或有真实可读性投诉时 |

### 4.1 与 `MewCode-个人版实施计划.md` §4.1 的完整对照

| # | 个人版计划项 | 级别 | v0.3 处置 | 依据 / 说明 |
|---|---|---|---|---|
| 1 | 对话流（流式 + 多轮 + 上下文管理） | P0 | ✅ 已完成（v0.1） | 摘要压缩、按 user 轮压缩（`context/compress.ts`） |
| 2 | 基础工具 read/write/edit/bash/glob/grep | P0 | ✅ 已完成（v0.1） | 6 个工具，工具输出 30KB 截断 |
| 3 | 权限确认 | P0 | ✅ 已完成（v0.1） | `safety/permissions.ts`，`y/a/n` 三选项 |
| 4 | 错误处理（报错提示、超时、重试 1 次） | P0 | 🟡 半成 | 有可读报错与超时分级；**重试缺失 → V3-1-1** |
| 5 | Session 持久化（断线续聊） | P0 | ✅ 已完成（v0.2） | `.mewcode/sessions/*.json` + 可重建索引 |
| 6 | TUI 基础（输入框/消息区/状态行/快捷键） | P0 | ✅ 已完成（v0.1） | Ink 8 + React 19 |
| 7 | TUI 打磨（语法高亮、折叠、主题） | P1 | ⏳ 本期 → **V3-2-7** | 词法级 markdown + 粗高亮 + 折叠 + `plain` 主题 + resize |
| 8 | Slash 命令（`/clear` `/compact` `/init`） | P1 | 🟡 部分 → **V3-2-6** | 现有 `/help` `/clear` `/model`；补 `/compact` `/init` `/memory` |
| 9 | 跨会话记忆 `memory.md` | P1 | ⏳ 本期 → **V3-2-5** | 项目级 + 用户级注入、4KB 上限、`MEWCODE_MEMORY=0` 关闭 |
| 10 | 会话内总是允许 | P1 | ✅ 已完成（v0.2） | 审批面板 `a` = 本会话总是允许此工具 |
| 11 | 多会话切换 | P1 | ✅ 已完成（v0.2） | `--resume` 会话列表 + 切换 |
| 12 | 分层保留策略（旧轮摘要 / 保留最近） | P1 | 🟡 半成 | 已保留最近 2 轮 + 摘要更早轮 + 最新轮超预算截断；v0.3 在 `/compact` 中显式展示保留轮数，不新增策略 |
| 13 | MCP 客户端接入 | P1 | ✅ stdio 已完成（v0.2）→ 本期补 **V3-3** | 远程 HTTP/SSE（仅客户端） |
| 14 | 自定义命令加载 | P2 | ❌ 不做（v0.4） | 需求未出现；先定信任边界 |
| 15 | Skill（可复用指令包） | P2 | ❌ 不做（v0.4） | 与 memory.md 有重叠，等 memory 稳定后再设计 |
| 16 | Hook（事件钩子） | P2 | ❌ 不做（v0.4） | 执行任意命令，安全边界未定义 |
| 17 | SubAgent | P2 | ❌ 不做（v0.4） | 要同时动事件契约、权限、成本，先写 ADR |
| 18 | Plan 模式 | P2 | ❌ 不做（v0.4） | 依赖协作/审批改造 |

**口径说明**：`docs/v0.2/plan.md` §4 曾把 SubAgent、Skill/Hook/slash 插件化、OpenTUI 迁移的"何时考虑"写成 v0.3；按用户 2026-12-04 的决定（v0.3 只补 P1 未完成项），这三项正式推迟到 v0.4。v0.2 文档不改，以本表为准。

## 5. 架构影响

### 5.1 分层与数据流

```
用户输入 ──► ui/App ──► agent/loop ──► llm/retry ──► llm/openai ──► fetch + SSE
                ▲            │                              │
                │            ├── context/compress ── summarize（可配超时）
                │            │            └── onCompress(start|end) ──► UI 状态行
                │            ├── context/memory ──► agent/prompt（「项目约定」注入）
                │            ├── usage 聚合 ──► AgentLoopResult.usage ──► ui /commands(/cost)
                │            └── tools/*（含 mcp/adapter）
                │                          ▲
                └── mcp/runtime ──► mcp/client ──► StdioClientTransport | SSEClientTransport | StreamableHTTPClientTransport
                                                    （transport 由 mcp.json 的 command / url 决定）
渲染：ui/markdown（行级结构 + 粗高亮）+ ui/theme（default | plain，NO_COLOR 自动去色）
会话持久化：session/store v3（+ usage 汇总，v1/v2 自动迁移留 .bak）
```

六条关键数据流：
1. **对话**：`loop` → `retry` 包装（零输出才重试）→ `openai` 流式解析 → `AssistantMessage` + `usage` → UI。
2. **压缩**：步数/上下文超阈值 → `onCompress("start")` → UI "正在压缩" → `summarize`（可超时配置）→ `onCompress("end")` + 系统消息。
3. **成本**：每步 `usage` → loop 累加 → `AgentLoopResult.usage` → `/cost` 与会话持久化。
4. **远程工具**：`mcp.json` server 带 `url` → 选 transport → `listTools`/`callTool` → `adapter` 转 `ToolSpec`（权限闸不变）。
5. **记忆**：启动/每轮前 `context/memory` 读项目级 + 用户级 → `agent/prompt` 拼 system prompt（4KB 截断、`MEWCODE_MEMORY=0` 跳过）。
6. **命令与渲染**：`/compact` 触发压缩通道、`/init` 写模板、`/memory` 只读展示；流式文本经 `ui/markdown` 行级渲染，配色由 `ui/theme` 决定。

### 5.2 契约变更

| 契约 | v0.2 | v0.3 | 兼容性 |
|---|---|---|---|
| `LlmChatResult`（types.ts） | `content` / `toolCalls` / `finishReason` | **+ `usage?: Usage`** | 只增可选字段；mock 不返回也能编译 |
| `AgentEvent`（types.ts） | `assistant_text` / `tool_start` / `tool_end` / `turn_end` | **不变** | UI 契约不动，重试用注入回调而非事件 |
| `AgentLoopResult` | `messages`/`stopReason`/`finishReason`/`steps`/`toolCallCount`/`durationMs` | **+ `usage?: UsageSummary`** | 可选字段，调用方不读也不崩 |
| `SessionFile` | `version: 2`（`SESSION_VERSION`） | **`version: 3` + `usage` 汇总** | v1/v2 自动迁移留 `.bak`；0.2.0 读 v3 报「不支持的会话版本：3（期望 2）」 |
| `McpServerConfig` | `command` / `args` / `env` / `trustReadOnly` | **+ `url` / `type` / `headers` / `timeoutMs`** | `command` 与 `url` 二选一；旧配置无需改 |
| `memory.md` / 主题 / slash 命令 | — | **不改契约** | 新增 `context/memory.ts`、`ui/markdown.ts`、`ui/theme.ts`；命令沿用 `ui/commands.ts` 既有表 |
| `ToolSpec` / `Gate` / `ToolResult` | — | **不变** | 工具与权限层零改动 |
| `LlmChatOptions` | `signal` / `onText` | **不变** | `onRetry` 落在 `createOpenAiLlmClient` 工厂参数，不进 options |

新增类型**不放进** `types.ts`（保持唯一契约文件的最小集）：`RetryPolicy`（`llm/retry.ts`）、`UsageSummary`（`agent/loop.ts` 导出）、`CompressEvent`（`context/compress.ts`）、`MemorySnapshot`（`context/memory.ts`）、`ThemeName`（`ui/theme.ts`）。

#### 类型定稿（V3-0-1 核对后）

```ts
// src/types.ts —— 只动这两处，其余字段一字不改
export interface Usage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** 供应商没给 usage、由客户端按字符数估算时为 true */
  estimated?: boolean;
}
export interface LlmChatResult {
  content: string;
  toolCalls: ToolCall[];
  finishReason: string;
  usage?: Usage; // 新增
}

// src/agent/loop.ts —— 不进 types.ts
export interface UsageSummary {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** 累加过程中走估算的步数；全为供应商数据时为 0 */
  estimatedTurns: number;
}

// src/session/store.ts —— version 3（v2 迁移时补 { 0, 0, 0, 0 }）
readonly usage?: UsageSummary;

// src/mcp/config.ts —— 判别联合：command 与 url 恰有一个（V3-3-1 按实现定稿）
export type McpServerConfig = McpStdioServerConfig | McpRemoteServerConfig;

export interface McpStdioServerConfig {
  readonly kind: "stdio";
  readonly command: string;
  readonly args: string[];
  readonly env: Record<string, string>;
  readonly trustReadOnly?: boolean;
}

export interface McpRemoteServerConfig {
  readonly kind: "remote";
  readonly url: string;                      // 仅 http(s)
  readonly headers: Record<string, string>;  // JSON 键 headers；值支持 ${ENV}（V3-3-3）
  readonly timeoutMs?: number;               // 调用超时，默认 60000，夹取 1000–600000；连接超时固定 8000
  readonly transport?: "sse" | "http";       // JSON 键 type；缺省按 URL /sse 后缀推断，否则 Streamable HTTP
  readonly trustReadOnly?: boolean;
}
```

核对结论（V3-0-1，按当前代码逐条比对）：

- `LlmChatResult` 现为 `content` / `toolCalls` / `finishReason`（`src/types.ts:77-84`），加 `usage?` 不破 mock 与既有测试。
- `AgentEvent` 四类未变（`src/types.ts:105-110`）；`LlmChatOptions` 未变（`src/types.ts:69-74`）→ **`onRetry` 落在 `createOpenAiLlmClient` 工厂参数，不进契约**。
- `SessionFile.version = 2`（`src/session/store.ts:32`），v3 只加 `usage` 字段，`messages` 结构不动。
- `McpServerConfig.command` 现为必填（`src/mcp/config.ts:8-13`），V3-3-1 改为判别联合（`kind: "stdio" | "remote"`）+ 二选一校验；JSON 形状不变，解析结果多一个 `kind` 字段（V3-3-1 的测试夹具与 `deepEqual` 断言已同步）；`parseServer` 只读已知键、**忽略未知字段**（`src/mcp/config.ts:122-183`）。
- 由此推出兼容性事实：0.2.0 读到只含 `url` 的配置不会报「未知字段」，而是在 `src/mcp/config.ts:133-139` 报「command 必须是非空字符串」→ 远程配置是**单向升级**，V3-3-3 的 README「从 0.2.0 升级」小节必须写清「升级到 0.3 后再把该 server 改成 `url`」。

> 说明：按 v0.2 先例，`docs/spec.md` 保持冻结（v0.1 历史依据）。本次契约增量记录在本文 §5.2 与 `HANDOFF.md` §4/§7；若用户要求回写 `docs/spec.md`，在 V3-0-1 一并执行。

### 5.3 新增 / 改动模块

| 路径 | 动作 | 说明 |
|---|---|---|
| `src/llm/retry.ts` | 新增 | 重试策略、错误分类、退避与 `Retry-After` 解析、abort 感知 |
| `src/llm/openai.ts` | 改 | 加 `stream_options`、接 retry、把 usage 回传给调用方、`onRetry` 透传 |
| `src/llm/sse.ts` | 改 | 解析末块 `usage`（`prompt_tokens`/`completion_tokens`） |
| `src/types.ts` | 改 | `Usage` 类型 + `LlmChatResult.usage?`（仅此一处） |
| `src/agent/loop.ts` | 改 | 聚合 usage、`AgentLoopResult.usage`、压缩阶段事件更明确 |
| `src/context/memory.ts` | 新增 | 项目级/用户级 `memory.md` 读取、拼接、4KB 截断、开关 |
| `src/agent/prompt.ts` | 改 | 注入「## 项目约定」段（含冲突优先级说明） |
| `src/ui/markdown.ts` | 新增 | 行级 markdown 渲染 + 代码块粗高亮（内置词表，无依赖） |
| `src/ui/theme.ts` | 新增 | `default` / `plain` 两套色板，`NO_COLOR` 自动去色 |
| `src/ui/tool-display.ts` | 改 | >8 行折叠为前 3 行，`Ctrl+O` 展开最近一条 |
| `src/context/summarize.ts` | 改 | 超时可配（env 夹取）、把摘要 token 回报 |
| `src/session/store.ts` | 改 | `SESSION_VERSION = 3`、`usage` 字段、v1/v2→v3 迁移 |
| `src/ui/App.tsx` | 改 | `compressing` 状态行（与重试/MCP 合并）、压缩结束系统消息、重试提示、`Ctrl+O` 展开、stdout resize 监听、主题选择 |
| `src/ui/commands.ts` | 改 | `/cost` `/compact` `/init` `/memory` 命令 + help 文本 |
| `src/mcp/config.ts` | 改 | `url`/`headers`/`timeoutMs` 校验与二选一 |
| `src/mcp/client.ts` | 改 | transport 选择、远程连接超时、失败隔离 |
| `src/index.ts` | 改 | 接线：onRetry、usage、`/cost`、压缩状态、mcp 远程、memory 注入、主题 env |
| `.github/workflows/release.yml` | 新增 | trusted publishing 发布 |
| `STATUS.md` | 新增 | 状态从 HANDOFF 拆出（≤100 行） |
| `tests/fixtures/mcp-http-server.mjs` | 新增 | 假 Streamable HTTP / SSE server（`node:http`，可注入 401/断流/慢响应） |

不改：`src/tools/**`（除 mcp adapter 保持）、`src/safety/**`、`src/ui/InputBox.tsx`、`src/ui/SetupWizard.tsx`、`docs/spec.md`、`docs/v0.2/**`。

### 5.4 兼容与迁移

- **会话**：v0.3 写 v3。读 v1/v2 时先备份 `<id>.json.bak` 再迁移；字段只增不改，`messages` 结构不动。**降级不兼容**：0.2.0 打开 v3 会话会报「不支持的会话版本：3（期望 2）」并跳过该会话（不崩、不丢文件）。
- **mcp.json**：旧 `{command,args}` 配置继续可用；新增字段对旧版本是未知字段——**V3-0-1 已核对**：0.2.0 的 `parseServer` 忽略未知字段，但会在 `command` 缺失时报「command 必须是非空字符串」，所以「只带 `url`」的配置是单向升级，README「从 0.2.0 升级」小节要写清「升级后再改远程」。
- **types.ts**：仅加可选字段，不涉及 `AgentEvent`，UI/工具层无需改动；语义版本按 minor 升到 `0.3.0`。
- **环境变量**：全部可选，缺省行为与 v0.2 完全一致（`MEWCODE_SUMMARY_TIMEOUT_MS` / `MEWCODE_PRICE_INPUT` / `MEWCODE_PRICE_OUTPUT` / `MEWCODE_RETRY_MAX` / `MEWCODE_MEMORY` / `MEWCODE_THEME`）。
- **`memory.md`**：纯新增文件，不读就不生效；`MEWCODE_MEMORY=0` 可完全退回 v0.2 行为。旧工作区没有 `.mewcode/memory.md` 时不注入任何内容。
- **默认行为变化**：重试默认开启（`MEWCODE_RETRY_MAX=2`），这是 v0.3 唯一的"默认行为变化"，需在 CHANGELOG 与 README 变更说明里显著标注。

## 6. 关键设计决策

### D1 重试放在客户端层，且只在"零输出"时重试

- **决策**：`withRetry` 包在 `openai.ts` 内部 `chat()` 外层；判定条件是"尚未发出任何 delta + 未收到 finishReason/toolCalls"。
- **理由**：重复文本和重复工具调用是重试最大的坑。工具执行在 loop 层，重试只发生在单次 chat 内，天然不会重放工具；把幂等边界定在"零输出"最容易验证。
- **代价**：已经流式输出一半才断的情况仍会失败（用户重发整轮），这是 v0.3 有意的取舍（续传在 §4 非目标）。

### D2 退避参数：429 优先 `Retry-After`，指数退避封顶 8s，总预算 45s

- **决策**：`min(2^n × 500ms, 8s)` ± 20% jitter；最多 2 次重试；单次等待上限 30s；总预算 45s 用尽即失败。
- **理由**：`Retry-After` 是服务端明确的节奏，比自算准；封顶避免"静默卡 3 分钟"比报错更难受。
- **代价**：网络长期不可用时用户最多等 45s 才看到错误——用 `onRetry` 每次提示「第 N 次重试（2s 后）」缓解。

### D3 重试不新增 `AgentEvent`，用注入回调

- **决策**：`createOpenAiLlmClient({ onRetry })`；`index.ts` 接到 UI 状态行与 debug 日志。
- **理由**：`AgentEvent` 是 UI/loop 的公共契约，加事件要动 3 处与全部测试；重试只是提示信息。将来要"重试按钮"再升级为事件。
- **代价**：UI 只能显示文本提示，不能交互（v0.3 接受）。

### D4 usage 有则用真值，无则估算并标注

- **决策**：解析成功用 `usage`，`estimated: false`；缺失时 `estimateTokens` 估算并 `estimated: true`。
- **理由**：估算不是账单，不能当账单展示；DeepSeek 等供应商在 `include_usage` 下会返回 usage，但 abort/断流一定没有。
- **代价**：UI 需要区分「≈」与精确值；成本统计里会混一小部分估算。

### D5 金额只由用户配置的价格决定，不内置任何供应商价格

- **决策**：`MEWCODE_PRICE_INPUT` / `MEWCODE_PRICE_OUTPUT`（每百万 token 的美元价），两者齐全才显示金额，否则只显示 token。
- **理由**：价格会变、每家不同、折扣不同；内置价格过时就是错账，比不显示更糟。
- **代价**：默认只看到 token 数，需要用户自己配一次。

### D6 会话 v3 只存 usage 汇总，不逐条存

- **决策**：`SessionFile.usage = { prompt, completion, estimatedTurns, summarize }` 累加值；`messages` 结构完全不动。
- **理由**：逐条 usage 会把会话文件变成账单流水，体积与迁移复杂度都上升；`/cost` 与跨重启累计只需要汇总。
- **代价**：看不到"哪一轮花了多少"（v0.3 不需要，v0.4 若做成本归因再补）。

### D7 压缩状态复用 `onCompress`，不阻塞输入，超时值可配

- **决策**：App 增加 `compressing` 状态；Esc → abort；`MEWCODE_SUMMARY_TIMEOUT_MS` 覆盖（500–120000 夹取）。
- **理由**：`loop.ts` 已有 `onCompress(start|end)` 钩子，零契约改动即可让压缩可见；超时值写死是 v0.2 实际痛点（弱网下 15s 不够）。
- **代价**：状态行空间有限，压缩/重试/MCP 三种提示要合并（见 §3.3 优先级）。

### D8 MCP 只做出站客户端，不做服务端

- **决策**：`mcp.json` server 支持 `url` + `headers` + `timeoutMs`；不实现把 MewAgent 暴露为 MCP server，也不把"本机当云端供他人接入"写进发布范围。
- **理由**：客户端风险可控（认证、TLS、副作用都在我们自己这侧）；服务端要处理并发、鉴权、网络暴露与多租户，是另一个产品的边界；用户已明确不希望发布该形态。
- **代价**：自用多台设备连自己的 server 只能靠"配 `url` 的那个客户端"实现，没有专用文档与支持承诺。

### D9 远程 MCP 的安全边界

- **决策**：`trustReadOnly` 默认 false、远程工具与本地工具同权限闸；`headers` 支持 `${ENV}` 且日志/错误只显示变量名；连接超时 8s、调用超时 60s、断线重连 1 次；单 server 故障不影响其他 server 与启动。
- **理由**：远程端点的行为不可控，宁可慢一点失败，也不要静默放行或阻塞启动。
- **代价**：远程服务不稳定时用户会看到更慢的失败；重连一次可能带来重复的 `tools/list` 请求（幂等，无害）。

### D10 发布走 trusted publishing，手工流程保留为应急

- **决策**：`release.yml` 用 OIDC（`id-token: write`）+ `npm publish --provenance`；trigger 支持 tag 与手动；npm 侧 Trusted Publisher 由用户一次性配置。
- **理由**：12-04 发布被人肉 OTP 卡住的成本是半天；OIDC 发布可重放、带 provenance 可追溯。
- **代价**：首次需要用户网页配置；workflow 本身要一次真实发布才能完全验证（V3-4-2 的 dry-run 只能覆盖到 `npm pack` 前的步骤）。

### D11 HANDOFF 拆分：状态从交接文档里独立出来

- **决策**：新增 `STATUS.md`（≤100 行：当前版本、阶段、下一步、待办、阻塞），`HANDOFF.md` §1 改为一行指向它；同步 AGENTS.md §0、CLAUDE.md、README 的索引。
- **理由**：复盘 §7.3 第一条——978 行文档里找"当前状态"太慢，每会话开工都要多读几百行。
- **代价**：多一个必读文件；过渡期 HANDOFF §1 与 STATUS.md 要同步一次（V3-4-1 内完成，之后只改 STATUS.md）。

### D12 `memory.md` 在 prompt 层注入，4KB 上限

- **决策**：注入发生在 `agent/prompt.ts` 拼 system prompt 时（**不写进 `Message` 历史、不改 `types.ts`、不落会话文件**）；读项目级 `<workspace>/.mewcode/memory.md` 与用户级 `~/.mewcode/memory.md`，项目级在前拼接，单文件按 4096 字符夹取，超限截断并在状态行提示一次。
- **理由**：注入点放 prompt 层，`Message`/`AgentEvent`/会话 schema 都不用动；memory 是"用户维护的约定"，若写进会话历史会污染上下文（`/clear` 后仍残留、还会被当成模型发言持久化）。
- **代价**：每轮读一次文件（本地 IO，可忽略）；memory 内容会占上下文，超长只能截断不能全量注入。

### D13 `/compact` 复用既有压缩通道，不新增模型调用

- **决策**：`/compact` 直接走 loop 的 `compress` + `onCompress` 通道，完成后插系统消息；保留轮数沿用 `DEFAULT_KEEP_RECENT_TURNS = 2`；没有可压缩轮次时不报错、只提示。
- **理由**：v0.2 的压缩路径已含备份、阈值、超时回退，另写一条"手动压缩"会分叉出第二套行为与测试。
- **代价**：`/compact` 受与自动压缩相同的 15s 超时与失败回退约束，用户不能"强制压得更狠"。

### D14 TUI 打磨以"词法级、无依赖、可退色"为边界

- **决策**：markdown 只做行级结构 + 关键字/字符串/注释三类粗高亮；工具输出 >8 行折叠为前 3 行；主题只有 `default`/`plain`；不做完整 Markdown、不引渲染库、不做主题文件。
- **理由**：README 已把"纯文本、无高亮"列为已知限制，但完整渲染是独立项目；P1 的诉求是"能看清结构、不被刷屏"，词法级足够且能用纯函数测。
- **代价**：表格/嵌套列表/链接仍按纯文本显示；代码高亮只到三类词法。

## 7. 阶段与排期

| 阶段 | 内容 | task 数 | 估时（业余） | 完成标志 |
|---|---|---|---|---|
| V3-0 | 基线核对、契约变更方案、故障与夹具剧本 | 2 | 1–1.5 天 | 契约清单定稿、假 server 夹具可跑 |
| V3-1 | 网络错误重试与退避 | 2 | 1.5 天 | `v0.3-s1` 打 tag，8 个用例绿 |
| V3-2 | 真实 token 与成本、压缩过程可见、记忆与命令、TUI 打磨 | 8 | 5.5–6.5 天 | `v0.3-s2` 打 tag，`/cost` `/compact` `/init` 可用、v3 迁移通过、TUI 三种宽度手工通过 |
| V3-3 | MCP 远程传输（出站客户端） | 3 | 2.5–3 天 | `v0.3-s3` 打 tag，假 server + 真实远端通过 |
| V3-4 | v0.2 遗留收口、发布自动化、发布 | 3 | 2.5–3 天 | `v0.3.0` 发布，checklist 44 项全勾 |
| 合计 | 九项功能 | **18** | **13–15.5 天 / 约 15–17 会话** | 5 个 tag |

关键依赖：V3-1 独立；V3-2-2 依赖 V3-2-1；V3-2-3 依赖 V3-2-2；V3-2-4 独立于 V3-2-1~3；V3-2-5（memory）独立；V3-2-6（`/compact`）依赖 V3-2-4，`/init` 建议在 V3-2-5 之后；V3-2-7（TUI）独立但建议在 V3-2-6 之后（命令回显也走渲染）；V3-2-8 依赖 V3-2-5~7；V3-3-2 依赖 V3-0-2 与 V3-3-1；V3-4-2 依赖 V3-4-1（需先清干净再发版）；V3-4-3 依赖全部。

## 8. 依赖、成本与体积

| 项 | 决策 | 说明 |
|---|---|---|
| 新增运行时依赖 | **不加** | 远程 MCP 用 SDK 自带 `SSEClientTransport`/`StreamableHTTPClientTransport`（`@modelcontextprotocol/sdk@1.32.2` 已含）；假 server 夹具用 `node:http` |
| 新增 dev 依赖 | **不加** | 重试用注入 `fetchImpl` + 注入时钟，不需要 sinon/vitest |
| 源码体积 | 预计 +1,600~2,400 行 | `retry.ts` ~180、`openai.ts`/`sse.ts` +120、`store.ts` +150、`App.tsx` +110、`mcp/*` +200、`markdown.ts` ~200、`theme.ts` ~80、`memory.ts` ~110、`commands.ts` +90、`tool-display.ts` +40、测试 +1,150 |
| 包体积 | 170.6KB → 约 185–200KB | `files` 白名单不变，`npm pack --dry-run` 复核 |
| 测试数 | 499 → 约 580–620 | 重试 ~14、usage ~16、成本 ~10、v3 迁移 ~10、压缩状态 ~8、memory ~8、命令 ~10、TUI 渲染 ~12、MCP 远程 ~20 |
| CI 时间 | +5~10s | 假 HTTP server 集成测试在进程内起停 |
| 真实 API 验收成本 | 一次性 < 10 万 token | 按 DeepSeek 定价约 $0.02–0.05；只在 V3-2-2 与 V3-4-3 各跑一次 |

## 9. 风险与缓解

| 风险 | 概率 | 影响 | 缓解 |
|---|---|---|---|
| R1 重试造成重复文本 / 重复工具调用 | 中 | 高（用户可见的数据错乱） | "零输出"边界 + 8 个故障序列测试 + 首 delta 后断流单独用例 |
| R2 供应商不返回 usage 或字段名不同 | 中 | 中（成本不准） | `include_usage` + 缺失回退估算并标注；只用 `prompt_tokens`/`completion_tokens` 两个标准字段 |
| R3 v2→v3 迁移损坏会话 | 低 | 高（丢历史） | 迁移前写 `.bak`、只增字段、迁移测试覆盖 v1/v2/损坏文件、反向读 v3 报错不崩 |
| R4 远程 MCP token 泄露到日志/错误 | 中 | 高 | `${ENV}` 引用 + 错误只显示变量名 + `/mcp` 脱敏 + grep 断言 |
| R5 远程 server 不稳定拖慢启动 | 中 | 中 | 连接 8s 超时、失败隔离、`MEWCODE_MCP=0` 兜底、启动不等待非必需 server |
| R6 0.2.0 读到含 `url` 的 mcp.json 报错 | 中 | 低 | V3-3-1 确认旧版校验策略；若拒绝未知字段，在 README 升级说明里要求先升级 |
| R7 trusted publishing 配置错误 / 首次发布失败 | 中 | 中 | 先 dry-run 到 `npm pack`、保留手工发布路径、失败立刻停下报告（不重试发版） |
| R8 范围蔓延（SubAgent/Skill 被顺手加进来） | 中 | 中 | §4 冻结 + 计划外任务只记录不开工 + playbook §1 一会话一 task |
| R9 `memory.md` 放大 token / 把敏感内容带进上下文 | 中 | 中 | 4KB 硬上限 + 截断提示 + `MEWCODE_MEMORY=0` 一键关闭 + 文档写明"不要放密钥" |
| R10 TUI 渲染回归（宽字符/ANSI/中文错位） | 中 | 中 | 行级纯函数 + 三种宽度手工验收 + `plain` 主题兜底 + 不做嵌套渲染 |

## 10. 发布与回滚

- **版本**：`0.2.0 → 0.3.0`（minor：新增能力，无破坏性 API 变更；会话 schema v3 属数据格式升级，按"读旧写新 + 明确报错"处理）。
- **阶段 tag**：`v0.3-s1` / `v0.3-s2` / `v0.3-s3`（阶段验收通过即打，指向 `main` 上的验收提交）；最终 `v0.3.0`。
- **分支**：`v3/<task-id>-<slug>` → push → PR → squash 进 `main` → 删分支；文档与一行配置可直接 `main`。
- **回滚**：
  - 代码：`git reset --hard v0.2.0`（tag 不动）；已发 npm 包 72h 内 `npm unpublish`，否则 `npm deprecate` + 发 `0.3.1` 修复。
  - 会话数据：降级前先导出/备份 `.mewcode/sessions/`；0.2.0 无法读 v3，属已知限制，需回滚时先换回 v0.3 或手工降级文件（迁移脚本留档）。
  - 远程 MCP：`MEWCODE_MCP=0` 或从 `mcp.json` 移除该 server 即恢复。
  - 记忆与主题：删除 `.mewcode/memory.md`（或 `MEWCODE_MEMORY=0`）、设 `MEWCODE_THEME=plain` 即回到 v0.2 体验。
- **发布后验证**：`npm view mewagent version` = 0.3.0；干净目录 `npx mewagent@0.3.0 --mock --print "你好"`；GitHub Release 资产；provenance 标识；tag 指向发布提交。

## 11. 验收清单摘要（详见 checklist.md）

1. 九项功能各自 A 级测试全绿，且每项至少一个失败路径用例。
2. `npm run typecheck` / `npm run build` 0 错误，`npm test` 全绿且总数 ≥580。
3. v0.1 的 330 例与 v0.2 的 499 例回归全绿（阶段回归见 testing §4）。
4. 契约变更仅限 §5.2 所列，`AgentEvent` 未变，`src/types.ts` 无多余类型。
5. 文档：v0.3 六件套 + 阶段 acceptance + CHANGELOG + README/HANDOFF 索引同步 + `STATUS.md` 就位 + P1 三项（memory/命令/TUI）各有 B 级手工证据。
6. 安全：无密钥入库、远程 token 不落日志、默认仍需审批、`MEWCODE_MCP=0` 可完全禁用。

## 12. 变更记录

| 日期 | 变更 | 原因 |
|---|---|---|
| 2026-12-04 | 初稿：范围锁定 C1 重试 + C2 token/成本 + C8 压缩状态 + C3 MCP 远程 + C7 遗留收口 + C6 发布自动化；落 V3-0~V3-4 共 15 个 task | 用户拍板「MCP 远程可以做，A+C3+C6」，并同意契约变更；C8 由 v0.2 复盘"首压无反馈"补入 |
| 2026-12-04 | 估时修正：口头估算 10–11 会话 → 拆细后 12–14 会话 | C2 拆成契约/聚合/迁移/状态 4 个 task，C3 拆出夹具与安全收口，按 v0.2 一个 task 约一个会话的口径重算 |
| 2026-12-04 | **范围修订**：补 P1 未完成三项（`memory.md` → V3-2-5、`/compact` `/init` `/memory` → V3-2-6、TUI 打磨 → V3-2-7），原 V3-2-5 阶段验收改为 V3-2-8；总计 15 → 18 个 task，12–14 → 15–17 会话 | 用户对照 `MewCode-个人版实施计划.md` §4.1 指出 v0.3 漏项，决定"只做 P1 未完成的内容，P2 留到之后的版本" |
| 2026-12-04 | 口径澄清：v0.2 plan §4 曾把 SubAgent / Skill-Hook / OpenTUI 的"何时考虑"写成 v0.3，本版改为 v0.4；新增 §4.1 与个人版计划 §4.1 的 18 项完整对照 | 避免"承诺 v0.3 做、v0.3 又列为不做"的自相矛盾；不改 v0.2 历史文档 |
