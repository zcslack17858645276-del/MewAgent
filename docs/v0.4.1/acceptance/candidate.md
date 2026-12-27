# MewAgent v0.4.1 · S5 候选验收

2026-12-27 · 本地代码候选 `b6fb39f` · 分支 `test/v041-candidate` · 起点 `a1f09b0`。

[任务看板](../tasks.md) 15/15 项完成，复现与回归证据按编号保存。**发布仍阻塞**。[B01–B09](./B-items.md) 均待真实验收，其中 B01–B04、B09 涉及 P0。GitHub Actions 的 Ubuntu Node 22 CI 尚未运行。

## 1. 候选检查

Windows / Codex 内置 PowerShell 7.7.0，命令按仓库的 Windows PowerShell 5.1 兼容写法逐条执行。独立临时工作区、`MEWCODE_HOME` 和模拟凭据。交互测试将 Ink 输入输出接到内存流，模型走注入响应，MCP 使用本地测试服务。未操作真实终端、远端服务或发布账号。

| 环境 | 命令 | 退出码 | 结果 |
|---|---|---:|---|
| Node v26.7.0 · npm 12.0.2 | 下方 15 项定向命令合并去重 | 0 | 30 个文件，501 项，500 通过，0 失败，1 跳过 |
| 同上 | `npm.cmd run typecheck` | 0 | 无类型错误 |
| 同上 | `npm.cmd test` | 0 | 35 组，882 项，881 通过，0 失败，0 取消，1 跳过 |
| 同上 | `npm.cmd run build` | 0 | TypeScript 构建成功 |
| 同上 | `npm.cmd pack --dry-run` | 0 | 131 个文件，256.0 kB，解包 994.2 kB。含 `dist/index.js`、`README.md`、`.env.example`、`mcp.example.json`，无 `src/`、`tests/`、真实配置或日志 |
| Node v22.24.0 | `node node_modules/typescript/bin/tsc -p tsconfig.json` | 0 | 无类型错误 |
| 同上 | `node --import tsx --test 'tests/*.test.ts'` | 0 | 35 组，882 项，881 通过，0 失败，0 取消，1 跳过 |
| 同上 | `node node_modules/typescript/bin/tsc -p tsconfig.build.json` | 0 | TypeScript 构建成功 |
| Git | `git diff --exit-code v0.4.0 HEAD -- src/types.ts package.json package-lock.json` | 0 | 契约、包清单、依赖锁未改，版本保持 0.4.0 |
| Git | `git diff --check a1f09b0..HEAD` | 0 | 无空白错误 |

```powershell
node --import tsx --test tests/subagent.test.ts tests/subagent-status.test.ts tests/mcp-client.test.ts tests/mcp-adapter.test.ts tests/commands-mcp.test.ts tests/sse.test.ts tests/openai.test.ts tests/config.test.ts tests/user-config.test.ts tests/config-resume.test.ts tests/session-store-v2.test.ts tests/session-v3.test.ts tests/release-workflow.test.ts tests/packaging.test.ts tests/permissions.test.ts tests/session-lifecycle.test.ts tests/plan-mode-gate.test.ts tests/fs.test.ts tests/diff.test.ts tests/commands-compact.test.ts tests/context-compress-summary.test.ts tests/agent-loop-compress.test.ts tests/loop.test.ts tests/cost.test.ts tests/ui.test.ts tests/retry.test.ts tests/usage-parse.test.ts tests/ui-commands.test.ts tests/context-summarize.test.ts tests/paths.test.ts
```

对比 [S0](./baseline.md)，797 → 882，净增 85 项。唯一跳过项仍为 POSIX 配置文件权限 0600，Windows 权限语义不同。阶段、定向与全量存在重叠，统计不累加。Node 22 使用隔离的 Windows 运行时和现有依赖。远端 CI 还需在 Ubuntu 从锁文件执行 `npm ci`，验证平台与全新安装。仅本机保留 `spikes/.out/v041-b6fb39f/0.log` 至 `4.log` 与 `spikes/.out/v041-S5-node22/b6fb39f.log`。

## 2. 分阶段证据和提交

| 阶段 | 阶段回归（通过 / 总数） | 修复编号与本地提交 |
|---|---|---|
| [S1](./s1.md) | 184/184 | 01 · `dd171b5`，04 · `e76b2bb`，02 · `e943e9d`，03 · `ec92a2f` |
| [S2](./s2.md) | 249/249 | 05 · `9522a10`，12 · `41e41f9`，07 · `6a4be9d`，08 · `711c348` |
| [S3](./s3.md) | 152/153，1 跳过 | 09 · `9d9c6e5`，10 · `7b80de3`，11 · `f623f54`，13 · `6adb762` |
| [S4](./s4.md) | 62/62 | 06 · `e7a5157`，15 · `cbd35e7`，14 · `5efa5a0` |
| S5 | 复核与联调 | 05 · `beeca19`，08 · `9acfa64`，11 · `47786cd`，01 · `02d4ddb`。联调测试 `3c776ed`、`b6fb39f` |

## 3. 跨模块场景

- **压缩、写入、断流和恢复**。切换模型并压缩三轮历史后，在临时目录写入一次。续答先输出部分文字再返回流内错误。界面提示未完成，恢复时原始三轮、摘要、调用与工具结果齐全，续答没有重写已修改的文件。用量从 37 累加到 48。
- **模型切换与子代理用量**。四次请求均发往 B。摘要 20、主代理派发 4、子代理返回 7、主代理续答 HTTP 400。重启前后总数均为 31，子代理明细为 7，恢复没有自动请求。空摘要已产生的用量也能恢复。
- **流尾与错误**。有无尾换行的结束标记、普通末帧和独立用量帧均识别。异常中止与用户取消分开处理，已有增量时不重试，半段结果不会成为完成的回答。
- **压缩与只读列表**。七类目录在 `--list` 前后文件、目录、内容和修改时间一致。已压缩会话正常恢复，旧版迁移与备份留到正常加载时执行。历史版本已丢失的原文无法补回。
- **发布条件**。离线执行工作流中的标签和版本判定脚本。手动诊断与发布同选时判定失败，默认校验和仅诊断不发布。阶段标签、正式版本不符、正式版本匹配三种输入允许的模拟发布步骤数依次为 0、0、2。未执行 OIDC、npm 发布或 GitHub Release。

## 4. 失败记录与剩余限制

- 早期候选 `3c776ed` 在 Windows Node 22.24.0 全量退出 1。目录联接指向工作区外的旧断言失败，追加测试后同一组 69 项中 2 项失败。原生路径解析修复后两个运行时均 69/69。夹具单独移除联接，避免递归清理目标。
- S3 曾遇一次 MCP 启动 300 ms 断言超时。S5 Node 22 中途一次全量的三个 Hook 用例耗时超过 5 秒且断言失败，单独重跑 31 项和原命令全量均通过。没有修改超时阈值，繁忙机器仍可能出现计时波动。
- 本地 `main` 保留 `a1f09b0`，没有推送、合入主线、打标签、发布或补发。按 [交接记录 §5.8](../../../HANDOFF.md) 和 [执行手册](../playbook.md) 保留本地分支，旧版远端授权仅限 `v2/*`。若需回退，先核对依赖和后续复核提交，按 [回退说明](../../rollback.md) 逐项撤销并重跑相关回归，保留原始会话与其他工作。
