# ADR-0001：依赖策略与 MCP SDK 选型

- **状态**：已接受（Accepted）
- **日期**：2026-11-30
- **决策者**：MewAgent 维护者（拍板）+ AI 编码代理（调研与起草）
- **关联**：[plan.md §8 依赖、成本与体积](../v0.2/plan.md)；[tasks.md V2-0-2](../v0.2/tasks.md)；实测已回填（V2-4-1，2026-11-30）

---

## 1. 背景

v0.2 范围包含「MCP stdio 接入」（见 [plan.md](../v0.2/plan.md)），需要引入一个 MCP 客户端实现；而 v0.1 定下的依赖纪律是：

- 不引入新依赖，除非 spec 明确要求并说明理由（[AGENTS.md](../../AGENTS.md) §1）；
- 依赖锁定精确版本，`package-lock.json` 进仓；
- LLM 协议自研（原生 `fetch` + 手写 SSE），不用 LangChain / Vercel AI SDK / 厂商 SDK。

本 ADR 记录：现有依赖账本、MCP SDK 的实测数据与选型理由、依赖准入/隔离/移除规则，避免后续每个 task 重复论证。

---

## 2. 现状：v0.1.0 依赖账本（2026-11-30 实测）

体积为工作区 `node_modules/<包>` 磁盘占用（未计传递依赖）：

| 包 | 版本（精确锁定） | 类型 | 许可 | 体积 | 用途 | 移除成本 |
|---|---|---|---|---|---|---|
| `ink` | 8.0.0 | 运行时 | MIT | 605 KB | TUI 渲染框架 | 高：UI 层需整体重写 |
| `react` | 19.3.1 | 运行时 | MIT | 174 KB | Ink 的 peer 依赖（JSX/组件） | 高：同上 |
| `ink-text-input` | 6.0.0 | 运行时 | MIT | 492 KB | 输入框组件 | 中：可手写输入组件 |
| `tsx` | 4.23.15 | 开发 | MIT | 388 KB | dev/test 的 TS 运行时 | 中：改用先 build 再跑 |
| `typescript` | 7.0.2 | 开发 | Apache-2.0 | 2,439 KB | 编译 / typecheck | 中：仅构建链 |
| `@types/node` | 26.6.6 | 开发 | MIT | 2,526 KB | 类型 | 低 |
| `@types/react` | 19.3.0 | 开发 | MIT | 399 KB | 类型 | 低 |

结论：运行时依赖仅 3 个且全部 MIT；开发依赖不随 npm 包分发。合计约 7 MB（node_modules 估算）。

---

## 3. 决策

### D-1 口径：「核心自研、周边用库」

**自研（不交给依赖）**：LLM 协议（OpenAI 兼容 `chat/completions`、原生 `fetch` + 手写 SSE）、Agent Loop、工具执行/审批/权限、会话与压缩、Slash 命令、UI 编排。

**允许用库（周边）**：TUI 渲染（Ink/React）、MCP 客户端协议实现（官方 SDK，见 D-2）。

**明确不引入**：LangChain / LangGraph / Vercel AI SDK / 各 LLM 厂商 SDK / MCP 封装框架（mcp-use 等）。

理由：核心链路是本项目的价值与调试重点，自研才可控、可测、可回滚；协议细节与生态兼容性交给成熟库。

### D-2 MCP 客户端选用官方 SDK：`@modelcontextprotocol/sdk@1.32.2`

| 项 | 数值（2026-11-30 查询 registry.npmmirror.com） |
|---|---|
| 包名 / 版本 | `@modelcontextprotocol/sdk` **1.32.2**（精确锁定，不加 `^`/`~`） |
| 许可 | **MIT**（兼容未来 MIT 发布） |
| engines | `node >=18`（项目要求 >=22，满足） |
| 发布产物体积 | unpacked **4.28 MB** / 701 files；tarball ≈ **616 KB**（gzip） |
| 直接依赖 | 17 个：`ajv`、`zod`、`cors`、`hono`、`jose`、`express`、`raw-body`、`ajv-formats`、`cross-spawn`、`eventsource`、`content-type`、`pkce-challenge`、`@hono/node-server`、`json-schema-typed`、`eventsource-parser`、`express-rate-limit`、`zod-to-json-schema` |
| peer 依赖 | `zod`（`^3.25 \|\| ^4.0`，必选）；`@cfworker/json-schema`（可选） |
| 实际安装新增（2026-11-30 实测） | 新增 **95** 个包（SDK 本体 1 + 直接依赖 17 + 其余传递 77），合计 unpacked **16.66 MiB**；其中 SDK 本体 4.28 MiB、最大单包 `zod@4.6.7` 6.15 MiB |
| 传递依赖许可 | MIT / ISC / BSD-3-Clause，**无 copyleft** |

**选它的理由**：

1. 协议覆盖完整：initialize/capabilities、`tools/list`、`tools/call`、notifications、progress、cancellation、pagination、错误码；自研成本高且易与社区 server 不兼容。
2. 官方维护、与 MCP 规范同步，社区 server 兼容性最好。
3. TypeScript 类型齐全，符合 strict TS 与 `noUncheckedIndexedAccess` 等约束。
4. MIT 许可无合规负担。

**已知代价（接受）**：为只用一个 stdio 客户端，安装时仍会拉下整套 HTTP/OAuth 依赖（express/hono/cors/jose 等）。安装体积与供应链面明显增大；V2-4-1 记录实测体积后复核，若不可接受则执行备选方案 B（见 §4）。2026-11-30 实测复核：新增 95 个包 / 16.66 MiB unpacked，体积在可接受范围，继续方案 A（实测数据见 §6）。

### D-3 依赖准入规则（后续 task 沿用）

1. 运行时新依赖必须由 plan/spec 明确点名，或先更新本 ADR；禁止「顺手加库」。
2. 许可白名单：MIT / ISC / BSD-2/3 / Apache-2.0；禁止 GPL/AGPL/LGPL 与来源不明代码。
3. 精确版本锁定；升级单独开 task，并在本 ADR 记录变更。
4. 每个新增运行时依赖必须写明：版本、许可、体积、封装边界、移除成本（本 ADR §D-2 即模板）。
5. 能用 Node 内置能力（`fetch`、`crypto`、`fs`、`child_process`）解决就不加包。
6. 运行时依赖保持精简；UI 依赖维持现状，不做「更酷的 TUI 库」类替换。

### D-4 隔离与可移除性

- `@modelcontextprotocol/sdk` **只允许被 `src/mcp/**` import**；其他模块只依赖 `src/types.ts` 的既有契约（`ToolDefinition` / `ToolResult` 等），不把 MCP 类型塞进契约（v0.2 契约变更见 plan §5.2）。
- MCP 工具在启动期注册进现有工具表，命名 `mcp__<server>__<tool>`；Agent Loop、本地 6 工具、UI 均不感知 SDK 存在。
- **移除演练（V2-4-5 验证，不实际合并）**：删除 `src/mcp/` 目录 + `package.json` 中 1 条依赖 → 配置里的 MCP server 被忽略或提示「当前构建未启用 MCP」→ 其余测试应保持全绿。满足此条件才算「可移除」。
- **失败隔离**（plan D9）：MCP 连接/调用失败不影响本地工具；连接 5s、调用 60s 超时；错误以 `Error:` 开头回给模型。

### D-5 许可与发布

- npm 发布包只含 `files` 白名单内容；3 个运行时依赖由使用方安装，全部 MIT，兼容发布许可。
- `typescript`（Apache-2.0）仅开发期使用、不随包分发；若将来分发其产物，按 Apache-2.0 保留声明。
- 本仓库 license 由 `UNLICENSED` 改为 MIT 属 plan §8 待拍板事项，不在本 ADR 决策范围内；但依赖许可已逐项确认兼容该选择。

---

## 4. 备选方案

| 方案 | 说明 | 结论 |
|---|---|---|
| **A. 官方 SDK（选定）** | 见 D-2：MIT、体积可接受、类型与兼容性最好 | ✅ 采用 |
| B. 自研最小 stdio JSON-RPC 客户端（约 300–500 行，只做 initialize / tools list / tools call + 基础错误处理） | 零第三方依赖、体积最小；但需自行跟进规范演进与社区 server 兼容性，测试成本高 | ❌ 暂不选；保留为 V2-4-1 的体积/供应链回退项 |
| C. LangChain / LangGraph 的 MCP 适配 | 现成封装 | ❌ 不选：引入框架与大量依赖，违背「核心自研」 |
| D. 其他第三方 MCP 客户端库 | 体积/维护/许可需逐个重评 | ❌ 不选：无收益，生态兼容性不如官方 |

---

## 5. 后果

**正面**：MCP 接入风险最低、类型安全、社区兼容性最好；依赖准入、隔离、移除都有明文规则。

**负面/代价**：

- 安装体积从「3 个运行时依赖」变为「新增 95 个包（SDK 本体 1 + 直接 17 + 其余传递 77）、约 16.66 MiB unpacked」；npm 安装耗时与磁盘占用上升。
- 供应链面变大：多出 HTTP/OAuth 栈，需关注安全公告。
- 若 SDK 升级引入 breaking change，MCP 层需适配（因隔离在 `src/mcp/`，影响面受控）。

**待办回填（V2-4-1，2026-11-30 已完成）**：

- `npm ls @modelcontextprotocol/sdk` 实际依赖树：SDK 1.32.2 直接依赖 17 个；本次安装新增 95 个包（含 SDK 本体）、合计 16.66 MiB unpacked（最大单包 `zod@4.6.7` 6.15 MiB）。实测脚本 `spikes/.out/measure-mcp-deps.mjs`，结果 `spikes/.out/v2-4-1-deps.json`。
- `npm pack --dry-run`：`mewagent@0.1.0` 109 files / tarball 336,991 bytes（≈329 KB）/ unpacked 1,004,029 bytes（≈0.96 MB），只含 `dist` 与文档等白名单，不含依赖。
- CI Node 22：含新锁的 PR #19 首次运行通过；安装耗时以 GitHub Actions 记录为准。

---

## 6. 验证与证据（2026-11-30）

复现命令（registry 镜像，避免 npmjs 代理波动）：

```powershell
npm view @modelcontextprotocol/sdk@1.32.2 version license engines dist.unpackedSize dist.fileCount --registry=https://registry.npmmirror.com
npm view @modelcontextprotocol/sdk@1.32.2 dependencies --json --registry=https://registry.npmmirror.com
```

- 版本 / 许可 / engines / 体积：见 §D-2 表格（直接取 registry 元数据）。
- 实际安装（2026-11-30 V2-4-1）：新增 95 个包、16.66 MiB unpacked（SDK 本体 4.28 MiB），直接依赖 17 个；脚本 `spikes/.out/measure-mcp-deps.mjs`，结果 `spikes/.out/v2-4-1-deps.json`。原「86 包 / 约 12.3 MB」为 registry `latest` 近似估算，已用实测替代。
- 现存依赖体积：本地 `node_modules` 目录实测（见 §2）。

---

## 7. 参考

- [v0.2 plan.md](../v0.2/plan.md)（§8 依赖、成本与体积；§5.2 契约变更）
- [v0.2 tasks.md](../v0.2/tasks.md)（V2-0-2、V2-4-1）
- [AGENTS.md](../../AGENTS.md)（依赖与代码红线）
- MCP 官方文档：https://modelcontextprotocol.io
- `@modelcontextprotocol/sdk` npm 页面：https://www.npmjs.com/package/@modelcontextprotocol/sdk
