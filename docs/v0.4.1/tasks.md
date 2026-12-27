# MewAgent v0.4.1 任务看板

本版唯一任务看板。共 15 项，按表中顺序推进。每次只认领一项，状态 `todo → doing → done`。点击编号查看定向测试。依赖列表示代码或验收依赖，阶段顺序见 [方案](./plan.md)。源文件默认相对 `src/`。

## S0 · 基线

[基线记录](./acceptance/baseline.md) 已列出原行为、复现输入和自动化结果。每项开工先把原行为转为可重复的失败测试，再进入实现。S0 不占用修复编号。

## S1 · 权限与数据完整性

| ID | 优先级 | 任务与主要文件 | 验收要点 | 依赖 | 估时 | 状态 |
|---|---|---|---|---|---|---|
| [FIX-01](./testing.md#fix-01) | P0 | 会话权限隔离 · `safety/permissions.ts`、`index.ts` | 同会话授权复用，`/clear` 后主、子代理重新审批，Plan 和硬拦截有效 | — | 0.5 天 | done |
| [FIX-04](./testing.md#fix-04) | P0 | 换行符编辑 · `tools/fs.ts`、`tools/diff.ts` | CRLF 跨行删除无孤立回车，预览与实际一致，匹配失败不写入 | — | 0.5 天 | done |
| [FIX-02](./testing.md#fix-02) | P0 | 手动压缩 · `context/compress.ts`、`index.ts`、`ui/App.tsx`、`session/store.ts` | 完整历史可恢复，最近两轮原文保留，连续摘要不重复，取消无损 | — | 1.5 天 | done |
| [FIX-03](./testing.md#fix-03) | P0 | 异常恢复 · `agent/loop.ts`、`ui/App.tsx`、`index.ts` | 后续模型请求失败仍保存已完成调用、结果和用量，恢复不自动重放 | FIX-02 | 1 天 | done |

## S2 · 协议与模型调用

| ID | 优先级 | 任务与主要文件 | 验收要点 | 依赖 | 估时 | 状态 |
|---|---|---|---|---|---|---|
| [FIX-05](./testing.md#fix-05) | P0 | 流内错误 · `llm/openai.ts`、`errors.ts`、`index.ts` | 有输出后报错不重试，明确未完成，headless 退出非零，正常 usage 有效 | FIX-03 | 0.5–1 天 | done |
| [FIX-12](./testing.md#fix-12) | P1 | 结束标记 · `llm/sse.ts` | `[DONE]` 在 EOF 前有无换行均被识别，普通末帧不丢 | FIX-05 | 0.25 天 | done |
| [FIX-07](./testing.md#fix-07) | P1 | 子代理模型同步 · `index.ts`、`tools/subagent.ts` | 切换后主、子请求均使用当前模型，非法切换不改变原值 | — | 0.5 天 | done |
| [FIX-08](./testing.md#fix-08) | P1 | 成本统计 · `context/summarize.ts`、`context/compress.ts`、`index.ts` | 四类请求仅累计一次，支持估算、异常和恢复 | FIX-03、FIX-07 | 0.5–1 天 | done |

## S3 · 工具与配置

| ID | 优先级 | 任务与主要文件 | 验收要点 | 依赖 | 估时 | 状态 |
|---|---|---|---|---|---|---|
| [FIX-09](./testing.md#fix-09) | P1 | 分段读取 · `tools/fs.ts` | 按提示续读能重建正文，长单行可前进，完整输出 ≤30,720 字节 | — | 0.5 天 | done |
| [FIX-10](./testing.md#fix-10) | P1 | 子代理输出 · `tools/subagent.ts` | 按 UTF-8 字节限制完整结果，截断不拆字符 | — | 0.25 天 | done |
| [FIX-11](./testing.md#fix-11) | P1 | MCP 分页 · `mcp/client.ts`、`mcp/runtime.ts` | 取齐所有页，游标循环、超时和后续页失败可控 | — | 0.5–1 天 | done |
| [FIX-13](./testing.md#fix-13) | P1 | 配置优先级 · `config.ts`、`index.ts` | 逐层移除同名项，核对最终生效值和缺省行为 | — | 0.5 天 | done |

## S4 · 工程与发布

| ID | 优先级 | 任务与主要文件 | 验收要点 | 依赖 | 估时 | 状态 |
|---|---|---|---|---|---|---|
| [FIX-06](./testing.md#fix-06) | P0 | 诊断与发布互斥 · `.github/workflows/release.yml` | 冲突提前失败，默认校验和诊断均不发布，两个发布步骤共用判据 | — | 0.25 天 | done |
| [FIX-15](./testing.md#fix-15) | P2 | 阶段标签 · `.github/workflows/release.yml` | 阶段标签不比较正式版本且不发布，正式标签版本不一致仍失败 | FIX-06 | 0.25 天 | done |
| [FIX-14](./testing.md#fix-14) | P2 | 只读列表 · `session/store.ts`、`index.ts` | `--list` 不重建、不迁移、不写入，正常恢复仍支持历史格式 | FIX-02 | 0.5 天 | done |

## S5 · 候选验收

[候选 b6fb39f](./acceptance/candidate.md) 已完成 15 项本地 A/C 验证。合并定向 501 项中 500 通过，Windows Node 22.24.0、26.7.0 全量各 882 项中 881 通过，均 0 失败、1 跳过。类型检查、构建、打包预览退出 0。远端 CI 和 [B01–B09](./acceptance/B-items.md) 未验，见 [验收清单](./checklist.md)。

## 证据

在此按完成顺序追加每个 FIX 的证据，使用 [测试手册](./testing.md) 末尾模板。定向测试、全量回归、手工项分别记录。已知失败和未执行的项目保留原始状态。

### FIX-01 · 会话权限隔离

- Windows / Node v26.7.0，基于 a1f09b0。在隔离目录执行 `node --import tsx --test tests/permissions.test.ts tests/session-lifecycle.test.ts tests/plan-mode-gate.test.ts tests/subagent.test.ts`，修复前退出 1，主、子代理在 /clear 后均只审批 1 次，预期 2 次。
- 修复后同命令退出 0，51 项，51 通过，0 失败，0 跳过。主子双向复用 a，清空后 n 拒写且文件仍为 2。Plan 保持开启，迟到审批、越界、危险命令和 headless 写入均被拒。
- `npm.cmd run typecheck`、`npm.cmd test`、`npm.cmd run build` 均退出 0。801 项，800 通过，0 失败，1 跳过（Windows 跳过 POSIX 0600）。B01 等待真实终端实测。

### FIX-04 · 统一跨行编辑的换行匹配与预览

- Windows / Node v26.7.0，基于 dd171b5。在隔离目录执行 `node --import tsx --test tests/fs.test.ts tests/diff.test.ts`，修复前退出 1，删除 LF+b 后多出 0d，混合换行歧义也错误写入。
- 修复后同命令退出 0，31 项，31 通过，0 失败，0 跳过。删除后字节为 61 0d 0a 63，LF、中文表情、首尾跨行、全替换及预览一致，失败不写入。
- `npm.cmd run typecheck`、`npm.cmd test`、`npm.cmd run build` 均退出 0。808 项，807 通过，0 失败，1 跳过（Windows 跳过 POSIX 0600）。B04 待用户实测。

### FIX-02 · 手动压缩保留完整会话与摘要覆盖数

- Windows / Node v26.7.0，基于 e76b2bb。在隔离目录执行 `node --import tsx --test tests/commands-compact.test.ts tests/context-compress-summary.test.ts tests/agent-loop-compress.test.ts tests/session-v3.test.ts`，修复前退出 1，恢复后只剩 6/8 条，另有过期结果错误提交。
- 修复后同命令退出 0，54 项，54 通过，0 失败，0 跳过。同 ID 恢复 8/8，长回复及工具尾标完整。切模型及恢复后只增量汇总，覆盖轮数 1→2。短历史、失败、超时、取消、卸载及排队单发均验证。
- `npm.cmd run typecheck`、`npm.cmd test`、`npm.cmd run build` 均退出 0。814 项，813 通过，0 失败，1 跳过（Windows 跳过 POSIX 0600）。B02 待用户实测，旧版已丢失原文无法重建。

### FIX-03 · 模型异常时保留已完成工具和用量

- Windows / Node v26.7.0，基于 e943e9d。在隔离目录执行 `node --import tsx --test tests/loop.test.ts tests/session-lifecycle.test.ts tests/cost.test.ts tests/ui.test.ts`，修复前退出 1，多工具失败回调缺失，内存 Ink 写入后 HTTP 400 恢复仅见 user。
- 修复后同命令退出 0，55 项，55 通过，0 失败，0 跳过。重读后保留 user、assistant 与同 ID 工具结果，原错误可见。继续对话未重放，累计 17→28，首步错误和中断不虚增。
- `npm.cmd run typecheck`、`npm.cmd test`、`npm.cmd run build` 均退出 0。817 项，816 通过，0 失败，1 跳过（Windows 跳过 POSIX 0600）。B03 待用户实测。

### FIX-05 · 识别流内错误并拒绝残缺响应

- Windows / Node v26.7.0，基于 ec92a2f。在隔离目录执行 `node --import tsx --test tests/openai.test.ts tests/retry.test.ts tests/usage-parse.test.ts tests/config.test.ts`，修复前退出 1，HTTP 200 错误帧被忽略，partial 错报成功。
- 修复后同命令退出 0，87 项，87 通过，0 失败，0 跳过。已有文字或工具增量后不重试，退出 1 且错误脱敏，首帧 503 可重试。独立用量末帧和 finish_reason 仍有效。
- `npm.cmd run typecheck`、`npm.cmd test`、`npm.cmd run build` 均退出 0。822 项，821 通过，0 失败，1 跳过（Windows 跳过 POSIX 0600）。B03 待用户实测。

### FIX-12 · 统一 EOF 与空行的结束标记处理

- Windows / Node v26.7.0，基于 9522a10。在隔离目录执行 `node --import tsx --test tests/sse.test.ts tests/openai.test.ts`，修复前退出 1，末尾没有或仅一个换行时把 [DONE] 当成普通数据。
- 修复后同命令退出 0，33 项，33 通过，0 失败，0 跳过。零至两个换行、分块、LF 与 CRLF 均不输出结束标记。普通尾帧仅处理一次，损坏 JSON 仍报错。
- `npm.cmd run typecheck`、`npm.cmd test`、`npm.cmd run build` 均退出 0。828 项，827 通过，0 失败，1 跳过（Windows 跳过 POSIX 0600）。无专项 B 项。

### FIX-07 · 派发子代理时读取当前模型

- Windows / Node v26.7.0，基于 41e41f9。在隔离目录执行 `node --import tsx --test tests/ui-commands.test.ts tests/subagent.test.ts tests/subagent-status.test.ts`，修复前退出 1，切换到 B 后实际为 B、A、B。
- 修复后同命令退出 0，72 项，72 通过，0 失败，0 跳过。切换、非法切换与切回的三组请求分别为 BBB、BBB、AAA。
- `npm.cmd run typecheck`、`npm.cmd test`、`npm.cmd run build` 均退出 0。829 项，828 通过，0 失败，1 跳过（Windows 跳过 POSIX 0600）。B05 待真实模型实测。

### FIX-08 · 补齐两种摘要与子代理异常用量

- Windows / Node v26.7.0，基于 6a4be9d。在隔离目录执行 `node --import tsx --test tests/cost.test.ts tests/context-summarize.test.ts tests/commands-compact.test.ts tests/session-v3.test.ts`，修复前退出 1，手动与自动摘要 11+9 记为零，子代理异常漏计。
- 修复后同命令退出 0，71 项，71 通过，0 失败，0 跳过。摘要实测 20，主子合计后 40（含子代理 7），恢复续算 43，清空归零。缺失估算、失败保留和复用不重计均通过。
- `npm.cmd run typecheck`、`npm.cmd test`、`npm.cmd run build` 均退出 0。833 项，832 通过，0 失败，1 跳过（Windows 跳过 POSIX 0600）。B06 待服务账单对照。

### FIX-09 · 按未读行列续读并限制整页字节

- Windows / Node v26.7.0，基于 711c348。在隔离目录执行 `node --import tsx --test tests/fs.test.ts`，修复前退出 1，原输出超限，column 未生效。
- 修复后同命令退出 0，27 项，27 通过，0 失败，0 跳过。逐页复原 30700 字符首行、无末尾换行、中文表情和超长单行，标题及提示计入 30720 字节，越界有提示。
- `npm.cmd run typecheck`、`npm.cmd test`、`npm.cmd run build` 均退出 0。838 项，837 通过，0 失败，1 跳过（Windows 跳过 POSIX 0600）。无专项 B 项。

### FIX-10 · 按 UTF-8 字节限制子代理结果

- Windows / Node v26.7.0，基于 9d9c6e5。在隔离目录执行 `node --import tsx --test tests/subagent.test.ts tests/subagent-status.test.ts`，修复前退出 1，两万汉字结果达到 60000 字节，高用量提示被截掉。
- 修复后同命令退出 0，29 项，29 通过，0 失败，0 跳过。30720 字节原样，超限正文及错误保留完整码点、截断标记和超过 40k 的提示。
- `npm.cmd run typecheck`、`npm.cmd test`、`npm.cmd run build` 均退出 0。843 项，842 通过，0 失败，1 跳过（Windows 跳过 POSIX 0600）。无专项 B 项。

### FIX-11 · 按游标完整加载工具列表

- Windows / Node v26.7.0，基于 7b80de3。在隔离目录执行 `node --import tsx --test tests/mcp-client.test.ts tests/mcp-adapter.test.ts tests/commands-mcp.test.ts`，修复前退出 1，两页只取首个 echo，第二页错误被隐藏。
- 修复后同命令退出 0，44 项，44 通过，0 失败，0 跳过。声明和 /mcp 同时可见 echo 与 big，游标重复、后页异常和超时仅停用该服务。原有 300ms 启动断言曾超时，未改阈值重跑通过。
- `npm.cmd run typecheck`、`npm.cmd test`、`npm.cmd run build` 均退出 0。847 项，846 通过，0 失败，1 跳过（Windows 跳过 POSIX 0600）。B07 待远端验证。

### FIX-13 · 优先加载项目配置并跳过空值

- Windows / Node v26.7.0，基于 f623f54。在隔离目录执行 `node --import tsx --test tests/config.test.ts tests/user-config.test.ts`，修复前退出 1，内存加载得到用户层值而非项目层值。
- 修复后同命令退出 0，53 项，52 通过，0 失败，1 跳过。CLI、系统、项目、用户环境、用户 JSON 和默认逐层移除后值正确，空值回落、非法值、缺模型和路径去重通过。
- `npm.cmd run typecheck`、`npm.cmd test`、`npm.cmd run build` 均退出 0。854 项，853 通过，0 失败，1 跳过（Windows 跳过 POSIX 0600）。B08 待跨工作区实测。

### FIX-06 · 使诊断与实际发布互斥

- Windows / Node v26.7.0，基于 6adb762。在隔离目录执行 `node --import tsx --test tests/release-workflow.test.ts`，修复前退出 1，正式标签两个开关同时为真时 guard 退出 0 且允许发布。
- 修复后同命令退出 0，9 项，9 通过，0 失败，0 跳过。冲突在 guard 退出 1，校验和诊断不允许发布。npm 与 GitHub Release 共用 release 输出，脚本仅离线判定。
- `npm.cmd run typecheck`、`npm.cmd test`、`npm.cmd run build` 均退出 0。863 项，862 通过，0 失败，1 跳过（Windows 跳过 POSIX 0600）。B09 待真实非发布运行记录。

### FIX-15 · 仅正式标签校验包版本

- Windows / Node v26.7.0，基于 e7a5157。在隔离目录执行 `node --import tsx --test tests/release-workflow.test.ts tests/packaging.test.ts`，修复前退出 1，版本检查条件覆盖所有标签。
- 修复后同命令退出 0，17 项，17 通过，0 失败，0 跳过。模拟 v0.4-s1 跳过版本比对，v0.4.1 配 0.4.0 拒绝，配 0.4.1 通过，允许的模拟发布步骤数依次 0、0、2。
- `npm.cmd run typecheck`、`npm.cmd test`、`npm.cmd run build` 均退出 0。866 项，865 通过，0 失败，1 跳过（Windows 跳过 POSIX 0600）。B09 待真实非发布运行记录。

### FIX-14 · 仅在内存中查询会话列表

- Windows / Node v26.7.0，基于 cbd35e7。在隔离目录执行 `node --import tsx --test tests/config-resume.test.ts tests/session-store-v2.test.ts tests/session-v3.test.ts`，修复前退出 1，空目录产生索引，损坏索引被重写，旧文件触发迁移或备份。
- 修复后同命令退出 0，45 项，45 通过，0 失败，0 跳过。七类快照的目录、字节、mtime 均一致，损坏文件有标识，正常启动仍迁移，带摘要会话仍可恢复。
- `npm.cmd run typecheck`、`npm.cmd test`、`npm.cmd run build` 均退出 0。873 项，872 通过，0 失败，1 跳过（Windows 跳过 POSIX 0600）。无专项 B 项。

### S5 复核补测

- S5 复核 FIX-05（基于 5efa5a0，Windows Node v26.7.0）沿用上方同编号命令，修复前退出 1。修复非用户触发的 AbortError、错误结束原因和非独立用量帧后的断流误报，已有增量不再重试。复测退出 0，tests 98 / pass 98 / fail 0 / skipped 0。类型检查、全量、构建均退出 0，tests 876 / pass 875 / fail 0 / skipped 1（Windows POSIX 0600）。

- S5 复核 FIX-08（基于 beeca19，Windows Node v26.7.0）沿用上方同编号命令，修复前退出 1。空摘要立即恢复时用量从 0 修正为 20，原始消息与上次有效摘要保持不变。复测退出 0，tests 72 / pass 72 / fail 0 / skipped 0。类型检查、全量、构建均退出 0，tests 877 / pass 876 / fail 0 / skipped 1（Windows POSIX 0600）。

- S5 复核 FIX-11（基于 9acfa64，Windows Node v26.7.0）沿用上方同编号命令，修复前退出 1。跨页重名仅停用异常服务，前页结构化输出与任务执行限制在汇总后仍由 SDK 校验。复测退出 0，tests 46 / pass 46 / fail 0 / skipped 0。类型检查、全量、构建均退出 0，tests 879 / pass 878 / fail 0 / skipped 1（Windows POSIX 0600）。

- S5 复核 FIX-01（基于 3c776ed）。Windows Node v22.24.0 首次全量 880 项中原有 junction 拒绝断言失败。追加区内外、已有和待建深层路径测试，按 [FIX-01 定向命令](./testing.md#fix-01) 复现 69 项中 2 项失败，退出 1。Windows 改用原生真实路径解析后，Node 22.24.0 和 26.7.0 均 69/69，退出 0。两版类型检查、全量与构建最终均退出 0，881 项，880 通过，0 失败，Windows 跳过 POSIX 0600。Node 22 中途一次全量有 3 个原有 Hook 测试耗时超过默认 5 秒且断言失败，单跑 hooks、hooks-registry 31/31 后原参数复跑通过，未改超时或重试策略。

- S5 跨模块补测。提交 `3c776ed` 串联切换模型、手动摘要、写文件、半段流内报错与恢复。提交 `b6fb39f` 补齐子代理返回后主代理续答失败的用量恢复，并在 POSIX 使用绝对 Bash 路径隔离版本检查环境。运行 `node --import tsx --test tests/cost.test.ts tests/release-workflow.test.ts` 退出 0，33/33 通过。汇总与重跑命令见 [候选记录](./acceptance/candidate.md)。

## 计划外问题

暂无。发现范围外问题先记录现象、影响和建议归属，不混入当前修复。
