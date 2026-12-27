# MewAgent v0.4.1 测试与验收

配合[修复计划](./plan.md)和[任务看板](./tasks.md)使用。下文列出待验证的行为和建议补测位置。已有测试文件仍需补齐对应场景。历史能力继续按 [v0.4 测试文档](../v0.4/testing.md)回归。

## 0. 分级与判定

| 级别 | 验证范围 | 证据 |
|---|---|---|
| A · 自动化 | 每项修复的复现、正常流程、失败或边界场景 | 命令、退出码、关键断言、实际输出 |
| B · 手工 | 真实终端、真实服务、用量对账和工作流观测 | 用户结论及脱敏截图或日志，统一记入 [B 级清单](./acceptance/B-items.md) |
| C · 回归 | 每项修复后的类型检查、全量测试和阶段回归 | 测试总数、通过、失败、跳过及原因，附本次代码版本 |

在当前 FIX 下先补复现用例，记录修复前失败点，再用相同输入验证修复。每项至少覆盖一个失败路径。没有实际运行证据的项目保持待验。模拟服务的结果仅作为 A 级证据。

## 1. S0 · 建立基线

从仓库根目录逐条运行，PowerShell 5.1 下每条命令结束后立即用 `$LASTEXITCODE` 读取退出码。

```powershell
git status --short --branch
git rev-parse --short HEAD
node --version
npm.cmd --version
npm.cmd run typecheck
npm.cmd test
```

v0.4.0 发布提交为 `acb3693`，审查起点为 `ab31cc2`。[S0 全量基线](./acceptance/baseline.md) 共 797 项，其中 796 项通过、1 项跳过。只读审查选跑的 344 项属于子集。新增 68–99 项是工作量估算，验收看场景覆盖和实际结果。

## 2. 环境与夹具

- Node ≥ 22，CI 对照 Node 22。以下定向命令使用仓库已有的 `tsx` 和 `node:test`。
- 每个文件用例用 `mkdtemp` 创建独立工作区和用户目录，注入 `cwd`、`MEWCODE_HOME`。只清理该用例创建的夹具。不要使用真实用户配置、会话或凭据。配置测试通过内存注入同名变量，不读写 `.env`。
- 模型请求用脚本化 `LlmClient` 或模拟 `fetch`，SSE 用字节流，MCP 用模拟 transport。记录请求顺序、模型名、工具调用 ID、执行次数及 usage。仅用虚构参数，证据中去掉敏感信息。
- 入口联调可注入 `startTui`，调用实际传入的 `slash`、`runTurn`、审批控制器与保存回调。涉及 UI 错误分支时同时覆盖实际提交和保存逻辑。恢复测试重新加载文件，避免只断言内存状态。

## 3. 各任务 A 级测试

### FIX-01

**S1 · P0 · 会话权限隔离**

`node --import tsx --test tests/paths.test.ts tests/permissions.test.ts tests/session-lifecycle.test.ts tests/plan-mode-gate.test.ts tests/subagent.test.ts`

1. 同一会话连续两次申请相同写工具，首次选 `a`。断言只问一次。调用真实 `/clear` 后再申请，审批累计两次。第二次审批选 `n`，确认没有第三次写入。
2. 分别从主代理、子代理触发新会话首次写入，两者都须重新询问。原有路径检查、危险命令拒绝和 headless 只读规则继续生效。
3. 开启 Plan 后清空会话，Plan 仍开启。写操作直接被拒，退出 Plan 后同类写操作重新询问。
4. Windows 上分别用 Node 22 与本机版本核验目录联接。工作区外的已有文件、待创建的深层路径均应拒绝，区内联接仍可读写。

### FIX-04

**S1 · P0 · 文件换行符**

`node --import tsx --test tests/fs.test.ts tests/diff.test.ts`

1. 以原始字节写入 `a\r\nb\r\nc`，删除 `\nb`。读回字节应等于 `a\r\nc`，无孤立回车。对 LF 重跑，核对 diff 与文件内容一致。
2. 覆盖片段首尾跨行、中文、表情、多行替换及 `replace_all`。未命中或多处命中且未允许全替换时返回可读错误，原文件逐字节不变。

### FIX-02

**S1 · P0 · 手动压缩与完整历史**

`node --import tsx --test tests/commands-compact.test.ts tests/context-compress-summary.test.ts tests/agent-loop-compress.test.ts tests/session-v3.test.ts`

1. 构造至少三轮对话，在最新轮放入配对工具调用、超过 2,000 字符的工具结果和超过 4,000 字符的助手回复，末尾各加唯一标记。执行 `/compact`，保存后按同一 ID 恢复。
2. 比较压缩前后持久化的全部用户、助手、工具消息。核对下一次请求携带摘要和最近两轮原文，已摘要部分不重复注入。连续压缩及恢复后再次压缩，断言旧轮不被重复摘要。
3. 对话不足两轮、刚好两轮、摘要失败、超时和取消均不破坏原始消息。压缩期间排队的普通消息只发送一次，界面提示与实际保留内容相符。

### FIX-03

**S1 · P0 · 工具执行后的异常恢复**

`node --import tsx --test tests/loop.test.ts tests/session-lifecycle.test.ts tests/cost.test.ts tests/ui.test.ts`

1. 让模型请求一次可计数的工具操作，工具成功后下一次请求返回 HTTP 400。经过实际失败处理和保存路径，恢复后应存在助手调用和同 ID 的工具结果。继续对话时模型能看到该结果，已完成的工具没有自动重放。
2. 重跑多工具、首步失败、用户中断场景。工具消息逐一配对，首步失败不产生虚构步骤。核对已完成步骤的用量只累计一次，错误信息仍然可见。

### FIX-05

**S2 · P0 · 流内错误与退出码**

`node --import tsx --test tests/openai.test.ts tests/retry.test.ts tests/usage-parse.test.ts tests/config.test.ts`

1. 将 HTTP 200 的 SSE 序列设为文本 `partial`、带 `error.message` 的错误帧、结束标记。断言只输出一次已有文本，错误明确提示回答未完成，`--print` 返回非零，stderr 不包含测试凭据。
2. 分别覆盖首帧错误、已有工具增量后失败、流读取异常。仅零输出且符合既有重试条件的请求可重试。正常的 `choices: []` 用量帧仍计费，成功响应退出码为 0。

### FIX-12

**S2 · P1 · SSE 结束标记**

`node --import tsx --test tests/sse.test.ts tests/openai.test.ts`

1. 同一正常响应以 `data: [DONE]` 收尾，分别附零个、一个、两个换行，覆盖 LF、CRLF 及分块到达。解析器均不输出标记，客户端收到一次完整文本。
2. 无末尾换行的普通 JSON 仍被处理一次。损坏的普通 JSON 仍报错，不能因放宽结束标记处理而被吞掉。

### FIX-07

**S2 · P1 · 主代理与子代理模型同步**

`node --import tsx --test tests/ui-commands.test.ts tests/subagent.test.ts tests/subagent-status.test.ts`

以模型 A 启动，执行 `/model B` 后派发子代理，记录主请求、子请求和主代理续答的实际请求体。三个模型名都应为 B。再切回 A 并重跑。非法切换失败后仍使用最后一次成功选定的模型。

### FIX-08

**S2 · P1 · 用量完整性**

`node --import tsx --test tests/cost.test.ts tests/context-summarize.test.ts tests/commands-compact.test.ts tests/session-v3.test.ts`

1. 分别给主代理、子代理、自动摘要和手动摘要返回已知 usage，按请求记录求和，与 `/cost` 的输入、输出、合计及子代理明细对比。仅手动摘要返回 11 输入、9 输出时，增量应为 20。
2. 覆盖缺 usage 的估算标记、摘要复用时无新请求、下一步失败、恢复后续算和 `/clear` 归零。估算与实测分别断言，防止重复计费。

### FIX-09

**S3 · P1 · 分段读取**

`node --import tsx --test tests/fs.test.ts`

1. 第一行写入 30,700 个 ASCII 字符，第二行末尾加唯一标记，第三行无末尾换行。按工具每次返回的续读提示读到末尾，重建正文并与输入比对，确认第二行尾部未跳过。
2. 测试单行超过 30 KiB、中文字符跨界、偏移越界。检查每次续读有进展，无乱码、漏读或无限重复。越界时给出可操作提示。按 UTF-8 检查完整返回值的字节数。

### FIX-10

**S3 · P1 · 子代理输出上限**

`node --import tsx --test tests/subagent.test.ts tests/subagent-status.test.ts`

用 ASCII、20,000 个汉字及中英文和表情混排，覆盖恰好达到和刚超过 30,720 字节的结果。断言 `Buffer.byteLength(output, "utf8") <= 30720`，计入标题、提示与截断标记。未超限的正文完整，超限时标记可见，末尾无残缺字符。

### FIX-11

**S3 · P1 · MCP 工具分页**

`node --import tsx --test tests/mcp-client.test.ts tests/mcp-adapter.test.ts tests/commands-mcp.test.ts`

模拟首个 `tools/list` 返回工具 A 和 `nextCursor`，第二页核对请求游标并返回工具 B。断言两页工具都进入模型声明和 `/mcp`，单页服务只请求一次。再模拟第二页失败、超时、游标重复，确认能终止、给出提示，其他服务和本地工具仍可用。

### FIX-13

**S3 · P1 · 配置优先级**

`node --import tsx --test tests/config.test.ts tests/user-config.test.ts`

通过内存加载器向各层注入不同的同名模型和地址，逐层移除高优先级值，断言最终生效值按 CLI → 系统环境 → 项目级配置文件 → 用户级环境配置文件 → 用户级 `config.json` → 默认值选取。模型缺省且无可用默认值时验证缺配置提示。另测空值、非法配置、同路径去重，测试结束恢复进程环境。

### FIX-06

**S4 · P0 · 发布与诊断互斥**

建议新增 `tests/release-workflow.test.ts`，执行 `node --import tsx --test tests/release-workflow.test.ts`。离线验证实际工作流中的判定及下游步骤条件，使用模拟事件和执行计数，不调用真实发布服务。

| 手动输入 | 引用 | 期望 |
|---|---|---|
| 两项均关闭 | 分支或正式标签 | 只校验 |
| 仅 `diagnose` | 分支或正式标签 | 只诊断，不发布 |
| 两项均开启 | 正式标签 | 提前报错，诊断和两个发布步骤均不执行 |
| 仅 `publish` | 分支或阶段标签 | 拒绝发布 |
| 仅 `publish` | 匹配包版本的正式标签 | 校验通过后两个模拟发布步骤均可执行 |

同时检查 npm 与 GitHub Release 的执行条件一致，任一前置校验失败时两者均不得执行。

### FIX-15

**S4 · P2 · 阶段标签**

`node --import tsx --test tests/release-workflow.test.ts tests/packaging.test.ts`

沿用 FIX-06 的离线夹具。模拟推送阶段标签 `v0.4-s1`，应跳过正式版本相等检查和发布步骤。模拟正式标签 `v0.4.1`，包版本一致时允许进入模拟发布步骤，版本不一致时校验失败且不发布。复跑手动输入矩阵。

### FIX-14

**S4 · P2 · 会话列表只读**

`node --import tsx --test tests/config-resume.test.ts tests/session-store-v2.test.ts tests/session-v3.test.ts`

对空目录、缺失或损坏的索引、旧版单会话、正常及损坏的多会话分别执行 `--list`。比较调用前后的目录树、文件内容及修改时间。列表应能显示可用条目或给出清晰提示，不创建目录、索引或备份，不改名、不迁移。另测正常会话恢复仍能按原规则迁移。

## 4. 阶段回归表

| 阶段 | 定向检查 | 回归重点 |
|---|---|---|
| S0 | §1 基线 | 环境、版本、历史失败与跳过原因 |
| S1 | FIX-01 → FIX-04 → FIX-02 → FIX-03 | 同进程切会话，压缩、失败后重新加载，文件字节比对 |
| S2 | FIX-05 → FIX-12 → FIX-07 → FIX-08 | 流式错误、模型路由、用量及重试次数 |
| S3 | FIX-09 → FIX-10 → FIX-11 → FIX-13 | 读取完整性、输出上限、工具列表和配置生效值 |
| S4 | FIX-06 → FIX-15 → FIX-14 | 工作流输入矩阵与只读查询无副作用 |
| S5 | 15 项定向检查及全量回归 | [发布检查表](./checklist.md)、B 级结果与遗留风险 |

每项修复后执行类型检查和全量测试。S5 在候选提交上依次执行以下命令，确认构建成功、打包清单包含入口且未带入源码与测试。复核契约和依赖差异，说明任何已批准的变更。

```powershell
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
npm.cmd pack --dry-run
git diff v0.4.0 -- src/types.ts package.json package-lock.json
```

## 5. B 级手工验收

操作步骤、证据和状态统一维护在 [B01–B09 手工验收表](./acceptance/B-items.md)。B01–B04 检查授权、压缩恢复、异常恢复和 Windows 换行。B05–B08 核对模型切换、用量、MCP 分页和跨工作区配置。B09 观察仅校验与仅诊断模式，不触发正式发布。

## 附录 · 单项证据模板

将实际结果记入[任务看板](./tasks.md)的对应证据块。真实验收另附 B 项编号。

| 字段 | 应记录内容 |
|---|---|
| 版本 | FIX 编号、提交或工作树基线、平台、Node 版本 |
| 复现 | 最小输入、原行为、失败断言及退出码 |
| 修复后 | 同一用例的命令、退出码、关键输出和异常分支结果 |
| 回归 | 类型检查、全量测试统计、跳过原因，阶段验收时附构建和打包结果 |
| 未覆盖 | 待手工确认项、未运行原因及已知限制 |
