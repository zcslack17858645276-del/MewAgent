# MewAgent v0.3 测试与验收

> 配套 [`tasks.md`](./tasks.md) 使用。本文只写 v0.3 新增/变化的验收；v0.1 与 v0.2 的验收步骤继续有效（[`../testing.md`](../testing.md)、[`../v0.2/testing.md`](../v0.2/testing.md)）。
> **AI 自测只覆盖代码层**（单测、typecheck、build、可自动化的 CLI 冒烟）；真实网络、真实远端、跨平台安装、2FA/OTP 这类必须由用户执行的，标 `B` 且不标通过。

## 0. 分级与判定

| 级别 | 谁跑 | 含义 | 证据形式 |
|---|---|---|---|
| A | AI 自动化 | 单测 / `node --test` / `typecheck` / `build` / 可脚本化的 CLI 冒烟 | 命令 + 退出码 + 关键输出行 |
| B | 用户手工 | 真实 API、真实远端 MCP、跨平台安装、TUI 交互观感、npm 账号操作 | 截图或录屏 + 用户确认（"通过/不通过 + 一句说明"） |
| C | 回归 | 每次改动都可能踩到的历史能力 | 全量 `npm test` + 阶段回归表（§4） |

优先级：`P0` 不通过不能打 tag/发版；`P1` 发布前尽量修；`P2` 记录不阻塞。

判定原则：
1. 没有命令与输出，不得写"通过"。
2. A 级用例必须至少包含一个失败路径（错误码、超时、断流、越界），只测成功路径视为未覆盖。
3. B 级未执行时写"⏳ 待用户"，不要写"预期可过"。

## 1. 用户 5 分钟起步

```powershell
git pull
node -v            # ≥ 22
npm install
npm run typecheck  # 0 错误
npm test           # 全绿，总数 ≥ 580（v0.3 完成后）
npm run build
npm run dev -- --mock --print "你好"                      # 离线冒烟
npm run dev -- --mock --print "读一下 README 第一段"       # 工具链路冒烟
```

有 API key 时补一次真实冒烟（会花 token）：

```powershell
$env:OPENAI_API_KEY="<你的 key>"; $env:OPENAI_BASE_URL="https://api.deepseek.com"; $env:OPENAI_MODEL="deepseek-chat"
npm run dev -- --print "用一句话介绍这个项目"
```

## 2. 环境与数据

### 2.1 基线

| 项 | 值 |
|---|---|
| 基线 tag | `v0.2.0`（annotated tag `3b94607` → commit `e54801e`）；本地共 11 个 tag，全部未动 |
| 规划起点 | `c30fb44`（写入 v0.3 plan 时的 main）；**V3-0-1 开工时 main = `fb93a3c`**（v0.3 文档提交） |
| 本机 Node / npm | v26.7.0 / 12.0.2（2026-12-04 实测）；CI 固定 Node 22 |
| 网络 | 全局代理 `http://127.0.0.1:7890`（2026-12-04 19:00 实测未监听）；同日 `api.github.com` 与 `git ls-remote github.com` 直连可用 → 需要代理时再开，git 可临时 `-c http.proxy= -c https.proxy=` |
| 基线测试数 | 499（498 pass + 1 skip：POSIX 0600 用例，Windows 预期跳过） |
| 契约基线 | `src/types.ts` 110 行；`SESSION_VERSION = 2`；`McpServerConfig` 仅 stdio |

### 2.2 v0.3 新增环境变量

| 变量 | 用途 | 示例 | 缺省行为 |
|---|---|---|---|
| `MEWCODE_RETRY_MAX` | 最大重试次数（不含首次） | `0` 关闭 / `2` 默认 / `5` 上限 | `2` |
| `MEWCODE_SUMMARY_TIMEOUT_MS` | 压缩摘要超时（毫秒） | `3000` / `60000` | `15000`，夹取 500–120000 |
| `MEWCODE_PRICE_INPUT` | 输入价（每百万 token，美元） | `0.27` | 不显示金额 |
| `MEWCODE_PRICE_OUTPUT` | 输出价（每百万 token，美元） | `1.1` | 不显示金额 |
| `MEWCODE_MEMORY` | 是否注入 `memory.md` | `0` 关闭 / `1` 开启 | `1`（`0` 时完全跳过读取） |
| `MEWCODE_THEME` | TUI 配色 | `default` / `plain` | `default`；`NO_COLOR` 存在时自动 `plain` |

### 2.3 测试数据与夹具

- 重试用例靠**注入 fake `fetchImpl`**（`createOpenAiLlmClient({ fetchImpl })`），不依赖网络；退避用注入时钟，不真实 sleep。
- MCP 远程用 `tests/fixtures/mcp-http-server.mjs`：`node:http` 起随机端口，提供 `initialize`/`tools/list`/`tools/call`，支持 `--fault=401|slow|abort|badjson` 注入。
- 真实远端 B 级：任选一个公开/自建 MCP HTTP 端点（`mcp.json` 里 `{"url": "..."}）；不写入仓库示例文件。

### 2.4 费用控制

- 真实 API 只跑两次：V3-2-2 一次单轮（< 2 千 token）、V3-4-3 一次多轮（< 5 万 token）。
- 每次跑前确认 `MEWCODE_PRICE_*` 与账单对得上（用于校准估算偏差）。
- 不用真实 API 跑自动化测试；CI 里永远 `--mock`。

## 3. 逐 task 验收

### V3-0-1 基线核对与契约变更方案

| 级别 | 步骤 | 预期 |
|---|---|---|
| P0 A | `git rev-parse v0.2.0`；`git log --oneline -1 main` | `e54801e…`；`c30fb44` |
| P0 A | `npm test 2>&1 \| Select-Object -Last 12` | tests 499 / pass 498 / fail 0 / skipped 1 |
| P0 A | 打开 `plan.md` §5.2 逐条对照 `src/types.ts`、`src/session/store.ts`、`src/mcp/config.ts` | 变更清单与实际代码一致，无遗漏的契约点 |
| P0 A | `Select-String -Path src\types.ts -Pattern "AgentEvent"` 与 §5.2 对照 | `AgentEvent` 四种事件未变 |

### V3-0-2 故障与夹具剧本

| 级别 | 步骤 | 预期 |
|---|---|---|
| P0 A | `node tests/fixtures/mcp-http-server.mjs --port 0` 启动，读打印的端口 | 0.5s 内监听成功，打印真实端口 |
| P0 A | `curl -s http://127.0.0.1:<port>/mcp -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'` | 返回 `{"result":{"tools":[…]}}`，含 2 个示例工具 `echo` / `add` |
| P0 A | 分别以 `--fault 401`、`--fault slow`、`--fault abort`、`--fault badjson` 起停 | 各自返回 401 / 延迟 `slowMs`（默认 9s）/ 连接中断 / 非法 JSON，进程能 Ctrl+C 干净退出 |
| P0 A | 夹具启动/关停各 10 次 | 无 `MaxListenersExceededWarning`、无端口占用残留 |
| P0 A | `node --import tsx --test tests/mcp-fixture.test.ts` | tests 10 / pass 10；含真实 SDK `StreamableHTTPClientTransport` 与 `SSEClientTransport` 各握手一次 |

### V3-1-1 重试与退避实现

| 级别 | 步骤 | 预期 |
|---|---|---|
| P0 A | `node --import tsx --test tests/retry.test.ts` | 全绿；含：500→500→200 成功、ECONNRESET→200 成功、400 只调 1 次、首个 delta 后断流只调 1 次、退避中 abort 立即退出、`MEWCODE_RETRY_MAX=0` 只调 1 次 |
| P0 A | 429 + `Retry-After: 2` 用例（注入时钟） | 断言第二次调用发生在 ≥2s 且 ≤2.2s |
| P0 A | 连续 5xx 用例 | 第 3 次后放弃，错误信息含「已重试 2 次」与原始状态码 |
| P0 A | `npm run typecheck` | 0 错误 |
| P1 A | 指数退避序列 `[500ms, 1000ms]`（±20%） | 断言落在区间内 |

### V3-1-2 重试验收与阶段 tag

| 级别 | 步骤 | 预期 |
|---|---|---|
| P0 A | `npm test` | 全绿，无既有用例被重试逻辑影响 |
| P0 B | 真实网络下断开代理（`$env:HTTPS_PROXY="http://127.0.0.1:1"`）跑一轮 | 状态行出现「第 1 次重试…」，最终给出可读网络错误而非堆栈 |
| P0 B | 真实 429 复现（连续快速请求触发限流） | 按 `Retry-After` 等待；日志有「第 N 次重试」 |
| P0 A | 打 tag 前 `git status` | 工作区干净；tag 指向验收提交 |
| P0 B | UI 观感：重试期间输入框仍可输入、Esc 可取消 | 不卡死、不重复打印已输出文本 |

### V3-2-1 token 契约与 SSE usage 解析

| 级别 | 步骤 | 预期 |
|---|---|---|
| P0 A | `node --import tsx --test tests/usage-parse.test.ts` | 8 种 SSE 形态全过：正常末块、中间块 usage=null、全程无 usage、usage 跨多行 data、`[DONE]` 前无 usage、坏 JSON、重复 usage 块取最后、空 choices + usage 块 |
| P0 A | 请求体断言用例 | 含 `stream_options: {include_usage: true}` |
| P0 A | 无 usage 时 | 返回的 `usage` 为 `undefined`，**不抛错**、不影响 `content` |
| P0 A | 现有 `tests/openai*.test.ts` | 全绿（可选字段未破坏 mock/既有断言） |

### V3-2-2 成本聚合与 `/cost`

| 级别 | 步骤 | 预期 |
|---|---|---|
| P0 A | `node --import tsx --test tests/cost.test.ts` | 两步 usage 累加正确；无 usage 估算并 `estimated: true`；`estimatedTurns` 计数正确 |
| P0 A | `npm run dev -- --mock`，输入 `/cost` | 输出形如 `输入 0 / 输出 0 token（含 0 轮估算）`；不产生消息历史（上下键不可见该命令） |
| P0 A | 配置 `MEWCODE_PRICE_INPUT=1`、`MEWCODE_PRICE_OUTPUT=2` 再 `/cost` | 显示金额，两位小数；只配一个时不显示金额并提示缺哪个变量 |
| P0 B | 真实 API 一轮后 `/cost` | token 数与供应商用量页一致（偏差 <5%）；有估算轮次时带「≈」 |
| P1 A | `/help` | 含 `/cost` 一行说明 |

### V3-2-3 会话 v3 迁移

| 级别 | 步骤 | 预期 |
|---|---|---|
| P0 A | `node --import tsx --test tests/session-v3.test.ts` | v2 读入 → 写出 `version:3` + `usage` 空汇总 + `.bak` 存在；v1 双跳迁移；损坏 JSON 返回 corrupt 原因不抛 |
| P0 A | 反向读取用例 | 用 v2 的 `loadSession` 逻辑读 v3 文件 → 报「不支持的会话版本：3（期望 2）」，不崩溃、不删文件 |
| P0 A | 迁移后 `index.json` 重建 | 列表可列出，标题/时间不变 |
| P0 B | 真实旧会话（0.2.0 时期创建）打开 | 能继续对话、`/cost` 显示此前累计（旧会话为 0）；`.bak` 在 `.mewcode/sessions/` 可见 |

### V3-2-4 压缩中状态与超时配置

| 级别 | 步骤 | 预期 |
|---|---|---|
| P0 A | `MEWCODE_SUMMARY_TIMEOUT_MS=3000` 启动，观察摘要调用超时 | 3s 内回退；`=100` 被夹到 500；`=abc` 回落 15000 并提示一次 |
| P0 A | `tests/compress-state.test.ts` | `onCompress("start"/"end")` 触发 UI 状态切换；Esc → abort 后状态回 idle |
| P0 B | 长会话（>8 轮、长工具输出）触发压缩 | 状态行显示「正在压缩上下文（Esc 取消）」；结束后出现「已压缩 N 轮」系统消息 |
| P0 B | 压缩中按 Esc | 中断回到空闲，原历史完整可继续输入；不出现半截摘要 |
| P1 B | 压缩与重试同时发生 | 状态行优先显示压缩，结束后显示重试提示；不互相覆盖乱码 |

### V3-2-5 跨会话记忆 `memory.md`

| 级别 | 步骤 | 预期 |
|---|---|---|
| P0 A | `node --import tsx --test tests/memory.test.ts` | 无文件→返回空、prompt 无「项目约定」段；项目级有文件→注入且来源为项目路径；项目级 + 用户级都存在→拼接顺序为项目级在前 |
| P0 A | 4KB 截断用例（写入 5000 字符） | `truncated: true`，注入内容 ≤4096 字符，尾部有截断标记；控制台提示只出现一次 |
| P0 A | `MEWCODE_MEMORY=0` 用例 | 读取被跳过（不访问文件），prompt 无该段 |
| P0 A | 中文/CRLF/无结尾换行三种文件形态 | 内容原样注入，不出现乱码或双倍空行 |
| P0 B | 新开会话，`memory.md` 写「本项目用 npm 不用 pnpm」 | 直接提问"这个项目用什么包管理"时模型答 npm，不需用户重述背景 |
| P1 A | `/memory` 输出 | 显示来源路径、字符数、是否截断、开关状态 |

### V3-2-6 `/compact` `/init` `/memory`

| 级别 | 步骤 | 预期 |
|---|---|---|
| P0 A | `node --import tsx --test tests/commands-compact.test.ts` | `/compact` 调用压缩通道并插入「已压缩 N 轮（保留最近 2 轮原文）」；无可压轮次→「没有可压缩的轮次（当前 N 轮）」且不抛错 |
| P0 A | `/compact` 不进消息历史 | 命令文本不出现在 `messages`，上下键翻不到 |
| P0 A | 临时工作区执行 `/init` | 生成 `.mewcode/memory.md`，含四节标题与 3–5 条建议；`package.json` 的 name/scripts 被引用 |
| P0 A | 再执行一次 `/init` | 不覆盖（文件 mtime 不变），提示已存在路径 |
| P0 A | `/memory` 字段断言 | 来源、字符数、截断标记、开关四项齐全 |
| P0 B | 长会话（>8 轮）手动 `/compact` 后继续对话 | 上文摘要仍在，模型仍知道早前结论；`/cost` 计入摘要 token |

### V3-2-7 TUI 打磨（markdown / 折叠 / 主题）

| 级别 | 步骤 | 预期 |
|---|---|---|
| P0 A | `node --import tsx --test tests/markdown.test.ts` | 行级 8 例：`#` 标题、`-`/`1.` 列表、`>` 引用、代码围栏、行内 code、未知语言不着色、中文不裂字、超长行不抛错 |
| P0 A | `node --import tsx --test tests/tool-fold.test.ts` | ≤8 行原样输出；>8 行折叠为前 3 行 + 「…（共 N 行，Ctrl+O 展开）」；展开/折叠切换正确 |
| P0 A | `MEWCODE_THEME=plain` 渲染用例 | 输出字符串不含 `\u001b[` ANSI 序列；`NO_COLOR=1` 时自动等同 plain |
| P0 B | 80 / 120 / 40 列三种宽度跑一段含中文、代码块、ANSI 的回复 | 不叠字、不越界、不崩；40 列时折叠提示仍可读 |
| P0 B | 工具输出 >8 行后按 `Ctrl+O` | 展开最近一条；再按折叠；不影响输入框焦点与历史滚动 |
| P1 B | `MEWCODE_THEME=default` 与 v0.2 观感对比 | 仅新增结构与配色，无闪烁、无重复行 |

### V3-3-1 远程配置与 transport

| 级别 | 步骤 | 预期 |
|---|---|---|
| P0 A | `node --import tsx --test tests/mcp-config.test.ts` | 6 个配置用例全过：仅 command、仅 url、两者都有（报错指明二选一）、都没有、`ftp://`（报错）、headers 非字符串（报错） |
| P0 A | transport 选择用例（注入假 transport 构造器） | `url` 以 `/sse` 结尾 → SSE；`type:"sse"` → SSE；其余 https → Streamable HTTP |
| P0 A | 连接失败隔离用例 | 一个 server 连接超时，另一个正常 server 的工具仍可列出 |
| P0 A | 旧 stdio 配置回归 | `tests/mcp*.test.ts` 全绿，行为与 v0.2 一致 |

### V3-3-2 远程端到端与失败隔离

| 级别 | 步骤 | 预期 |
|---|---|---|
| P0 A | 起假 server（Streamable HTTP），把打印的地址写进工作区 `.mewcode/mcp.json` 的 `url`，再跑 `npm run dev` | 启动后 `/mcp` 列出该 server 的工具，传输标 `HTTP` |
| P0 A | 假 server 下调用一个远程工具 | `tool_start`/`tool_end` 正常，结果回到对话 |
| P0 A | SSE 模式再跑一组 | 同上，握手走 `/sse` |
| P0 A | `--fault=401` / `slow` / `abort` 三例 | 只有该 server 的工具不可用，`/mcp` 显示原因；其余 server 与交互不受影响 |
| P0 A | 进程退出 | 无句柄泄漏（`node --test` 能自然结束，不 hang） |
| P0 B | 一个真实远端 MCP（自备 url + token） | `listTools` + 一次 `callTool` 成功；失败时错误可读 |

### V3-3-3 安全收口、文档与 tag

| 级别 | 步骤 | 预期 |
|---|---|---|
| P0 A | `Select-String -Path src\**\*.ts -Pattern "Bearer\|Authorization"` 抽查日志路径 | 无明文 token 拼接；错误信息只出现变量名 |
| P0 A | `node --import tsx --test tests/mcp-config.test.ts` 的 V3-3-3 用例 | 注入 `headers: {Authorization: "Bearer ${T}"}`、`T=secret`；断言 `secret` 不出现在错误与 `/mcp` 文本中；`headerMasks` 只含变量名或 `***` |
| P0 A | `node --import tsx --test tests/commands-mcp.test.ts` | `/mcp` 文本覆盖 disabled/missing/invalid/empty/loaded 五种状态，失败原因与 transport 标签正确 |
| P0 A | 变量缺失用例 | 报错形如 `servers.<名>.headers.Authorization：环境变量 T 未设置`，不含其它 header 值 |
| P0 A | `trustReadOnly` 缺省 | 远程写工具触发审批（与本地一致） |
| P0 A | `MEWCODE_MCP=0` | 启动不连任何 server，`/mcp` 显示已关闭并给出恢复方式 |
| P0 B | 根 README MCP 小节、`mcp.example.json` | 示例可直接用（把 url 换成真实值、`${VAR}` 换成自己的变量名）；说明远程需自担认证风险 |
| P0 B | 一个真实远端 MCP（自备 url + token） | `/mcp` 能看到 `N 个 server 已连接 / M 个工具`，`listTools` + 一次 `callTool` 成功 |

### V3-4-1 v0.2 遗留收口

| 级别 | 步骤 | 预期 |
|---|---|---|
| P0 B | `npm view mewagent versions --json` | 只剩 `0.2.0`；或已 deprecate 且记录原因 |
| P0 A | `Test-Path STATUS.md`；行数统计 | 存在且 ≤100 行 |
| P0 A | 按 README/HANDOFF/AGENTS/CLAUDE 索引逐条点开 | 全部可达，无死链、无指向已删文件 |
| P0 B | HF-2/HF-3 8 条（另一台机器或 CI） | 逐条填「通过/失败/仍待」+ 证据文件名 |
| P0 B | 3 分钟 demo 手跑 | 完整走完，日志存 `demo/` |
| P1 A | `git branch -a` 清单导出 | 生成待删分支清单，交用户执行（agent 不删远端） |

### V3-4-2 发布自动化

| 级别 | 步骤 | 预期 |
|---|---|---|
| P0 A | YAML 校验（`npx --yes yaml-lint` 或 `gh workflow view release.yml`） | 语法通过、workflow 可见 |
| P0 A | 本地模拟：`npm run typecheck; npm test; npm run build; npm pack --dry-run` | 全过；tarball 文件清单符合预期（dist + README + 示例） |
| P0 A | 检查 workflow 权限与触发 | 含 `id-token: write`、`contents: write`；`workflow_dispatch` + `v*` tag 双触发 |
| P0 B | npmjs.com 配置 Trusted Publisher（用户） | 字段：repo、workflow 名 `release.yml`、环境（如有） |
| P0 B | 首次真实发布或 `workflow_dispatch` 到预发校验 | 成功；npm 包页出现 provenance 标识 |

### V3-4-3 最终验收与 0.3.0 发布

| 级别 | 步骤 | 预期 |
|---|---|---|
| P0 A | `npm run typecheck && npm test && npm run build` | 全 0 错、全绿、总数 ≥580 |
| P0 C | `docs/v0.3/testing.md` §4「v0.3.0」全回归 | 全绿 |
| P0 A | checklist 44 项逐条 | 全 `✅`（或 `⚠️` 有签字理由） |
| P0 B | 打 tag `v0.3.0` → 触发 release workflow | npm 上 0.3.0 可见、provenance 可见、GitHub Release 有资产 |
| P0 B | 干净目录 `npx mewagent@0.3.0 --mock --print "你好"` | 正常输出两轮 mock 对话 |
| P0 B | 发布后 24h：一次真实使用 + `/cost` | 无崩溃；token 统计与供应商后台一致 |

## 4. 阶段回归

| 阶段 | 必跑 A 级 | 必做 B 级 |
|---|---|---|
| `v0.3-s1`（重试） | `npm run typecheck`、`npm test`、`tests/retry.test.ts` | 断网重试观感、真实 429 一次 |
| `v0.3-s2`（token/成本/压缩/记忆/命令/TUI） | 同上 + `tests/usage-parse.test.ts`、`tests/cost.test.ts`、`tests/session-v3.test.ts`、`tests/compress-state.test.ts`、`tests/memory.test.ts`、`tests/commands-compact.test.ts`、`tests/markdown.test.ts`、`tests/tool-fold.test.ts` | 真实一轮 `/cost`、长会话触发压缩 + Esc、`/compact` `/init` `/memory` 手工过、memory 注入可见、三种宽度 TUI + `Ctrl+O` |
| `v0.3-s3`（MCP 远程） | 同上 + `tests/mcp-config.test.ts`、`tests/mcp-remote.test.ts`、`tests/commands-mcp.test.ts`、旧 stdio 回归 | 一个真实远端 `listTools`+`callTool` |
| `v0.3.0`（发布） | 全部 + v0.1 330 / v0.2 499 回归 + `npm pack --dry-run` | checklist §1–§7 全跑、发布后 24h |

回归判定：任一 A 级失败即阻塞打 tag；B 级「⏳ 待用户」不阻塞开发，但阻塞 `v0.3.0` 发布（checklist 会卡）。

## 5. 记录模板

### 5.1 验收记录

```markdown
### V3-x-y 验收（会话 N，2026-12-DD）

- 命令：`npm test`
- 退出码：0
- 关键输出：tests 572 / pass 571 / skipped 1
- 新增用例：retry 500→200、首 delta 后断流不重试、abort 退避
- B 级：⏳ 待用户（真实 429 复现）
- 结论：A 级通过，B 级待补
```

### 5.2 缺陷模板

```markdown
- 现象：
- 复现：命令 / 输入 / mcp.json 片段
- 期望：
- 实际输出（≤20 行）：
- 影响级别：P0 / P1 / P2
- 是否阻塞当前 task：是 / 否
```

### 5.3 让 AI 复跑的提示词

```
按 docs/v0.3/testing.md 的「V3-3-2」小节逐条执行，只跑 A 级；
每条给出命令、退出码、关键输出行；不要修改源码；
若失败，按缺陷模板记录并停下等我确认。
```

## 6. 常见问题

| 现象 | 先查 |
|---|---|
| 重试用例偶发慢 | 是否真的 sleep 了；应为注入时钟 |
| 假 MCP server 端口占用 | 是否用了 `--port 0` 并读打印值；上次进程是否残留 |
| `npm test` 卡住不结束 | 远程 MCP 连接是否没关；假 server 是否有未 `close` 的 socket |
| `/cost` 一直显示 0 | 是否 `--mock`；mock client 不产生 usage，属预期 |
| 压缩状态行看不见 | 终端宽度是否太窄被截断；是否被 MCP 提示覆盖（优先级应为压缩 > 重试 > MCP） |
| 旧会话打不开 | 是否 v3 文件被 0.2.0 读过（会报版本错误）；看 `.bak` 是否生成 |
| 远程 MCP 401 | 变量名是否拼错；`${ENV}` 是否在 `headers` 值里；代理是否影响 TLS |
| CI 上测试失败但本地绿 | Node 版本（22 vs 26）、Windows 路径分隔符、换行符（CRLF/LF） |
| `memory.md` 写了却没生效 | 是否在 `.mewcode/` 下（不是仓库根）、`MEWCODE_MEMORY` 是否被设为 `0`、是否超过 4KB 被截断 |
| 主题没变 | `MEWCODE_THEME` 拼写；是否 `NO_COLOR` 被设置；是否在启动前已读取（改完要重启） |
| `Ctrl+O` 没反应 | 是否焦点在输入框；是否最近一条输出 ≤8 行（不折叠） |
| `/init` 没写文件 | 工作区是否可写；文件是否已存在（设计上不覆盖） |

## 7. AI 不能替代的测试

1. 真实模型的"回答质量"（是否听懂、是否乱调工具）。
2. 真实网络抖动/限流的观感（重试提示是否让人安心）。
3. 真实远端 MCP 的认证、TLS、配额与副作用。
4. 跨平台安装（HF-2/HF-3 8 条）与 Windows/macOS/Linux 终端差异。
5. TUI 交互手感：Esc、上下键、中文 IME、窄终端换行、`Ctrl+O` 折叠、主题可读性。
6. npm 2FA/OTP、Trusted Publisher 配置、账号与包归属。
7. 成本判断：这个价格下用户是否愿意常用（需要用户视角）。
8. 发布后 24 小时的真实日常使用。

## 附录 A 常用命令

```powershell
# 单文件测试
node --import tsx --test tests/retry.test.ts
# 只跑名字含 429 的用例
node --import tsx --test --test-name-pattern "429" tests/retry.test.ts
# 类型与构建
npm run typecheck; npm run build
# 包内容检查
npm pack --dry-run
# 起假 MCP server（随机端口）
node tests/fixtures/mcp-http-server.mjs --port 0
# 带故障注入
node tests/fixtures/mcp-http-server.mjs --port 0 --fault 401
# 远程 MCP 冒烟
$env:MEWCODE_MCP="1"; npm run dev
```

## 附录 B 夹具约定（`tests/fixtures/mcp-http-server.mjs`）

- 纯 `node:http`，零依赖。两种用法：直接 `node tests/fixtures/mcp-http-server.mjs --port 0`（打印真实端口）；或 `import { startFakeMcpServer } from "./fixtures/mcp-http-server.mjs"`（测试首选，无子进程与端口竞态）。
- `startFakeMcpServer(options)` 返回 `{ host, port, url, sseUrl, close }`；选项：`host` / `port` / `fault` / `slowMs` / `quiet` / `sseResponse`。
- **同一进程同时提供两种传输**（不是二选一）：Streamable HTTP 走 `POST /mcp`（默认 JSON 响应，`sseResponse: true` 时用单条 `event: message` 响应）；旧式 SSE 走 `GET /sse`（先发 `event: endpoint` → `/messages?sessionId=…`，响应推回同一条流）。另有 `GET /health` 探活。
- 方法：`initialize`（响应带 `mcp-session-id`）、`ping`、`notifications/*`（202 空 body）、`tools/list`（2 个示例工具 `echo` / `add`）、`tools/call`（未知工具返回 `isError: true`，不是 JSON-RPC error）。
- 故障：`fault` = `401`（带 `WWW-Authenticate: Bearer`）/ `badjson`（200 但 body 非法 JSON）/ `abort`（直接 destroy 连接）/ `slow`（延迟 `slowMs` 后响应，默认 9000；单测传 300，避免拖慢）。
- 测试内 `await server.close()` 会结束 SSE 流、destroy 全部 socket 并等待 `server.close`；禁止 `process.exit`（CLI 入口例外，由 SIGINT/SIGTERM 触发）。
- 夹具不读网络、不读仓库外文件，CI 与本地行为一致。`tests/mcp-fixture.test.ts` 覆盖：HTTP 全链路、SSE 全链路、4 种故障、10 次启停无 `MaxListeners` 警告、CLI 启动，以及**真实 SDK** `StreamableHTTPClientTransport` / `SSEClientTransport` 各握手一次（夹具必须能被 0.3 实际使用的 transport 接受，而不只是与手写 JSON-RPC 自洽）。

## 附录 C 任务 → 测试文件矩阵

| task | 新增/改动测试文件 |
|---|---|
| V3-0-2 | `tests/mcp-fixture.test.ts`（含真实 SDK 握手） |
| V3-1-1/V3-1-2 | `tests/retry.test.ts` |
| V3-2-1 | `tests/usage-parse.test.ts` |
| V3-2-2 | `tests/cost.test.ts` |
| V3-2-3 | `tests/session-v3.test.ts` |
| V3-2-4 | `tests/compress-state.test.ts` |
| V3-2-5 | `tests/memory.test.ts` |
| V3-2-6 | `tests/commands-compact.test.ts` |
| V3-2-7 | `tests/markdown.test.ts`、`tests/tool-fold.test.ts` |
| V3-3-1/V3-3-3 | `tests/mcp-config.test.ts`、`tests/commands-mcp.test.ts` |
| V3-3-2 | `tests/mcp-remote.test.ts` |
| V3-4-2 | 无新增（workflow 用 dry-run 验证） |

## 附录 D 更新记录

| 日期 | 变更 |
|---|---|
| 2026-12-04 | 初稿：按 plan V3-0~V3-4 的 15 个 task 写验收；新增 4 个环境变量、MCP 假 server 夹具约定、阶段回归表 |
| 2026-12-04 | 范围修订：新增 V3-2-5（memory）/ V3-2-6（`/compact` `/init` `/memory`）/ V3-2-7（TUI 打磨）三节与两个环境变量；原 V3-2-5 阶段验收改为 V3-2-8；总数门槛 560 → 580，checklist 38 → 44 |
