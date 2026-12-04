# MewAgent v0.2 发布验收清单

> 用途：v0.2.0 发布前的最后一道门。逐条勾选并写证据位置；任何 P0 未过不得发布。
> 配套：[plan.md](./plan.md) §2.3（12 条成功标准）、[testing.md](./testing.md) §4（阶段回归）。

---

## 0. 使用方式

1. 在 `docs/v0.2/tasks.md` 的 V2-5-5 开工。
2. 逐条执行本清单，把"证据"列填成命令输出摘要/截图路径/提交哈希。
3. 全部 P0 为 ✅ 后，才能打 `v0.2.0` tag、执行 `npm publish`。
4. 勾选结果与发布记录写进 HANDOFF §7。

判定：✅ 通过；⚠️ 带缺陷通过（必须记录缺陷号与影响）；❌ 不通过（阻塞发布）。

---

## 1. 功能验收（P0）

| # | 检查项 | 怎么验 | 证据 | 结果 |
|---|---|---|---|---|
| 1 | 长对话压缩后保留关键事实 | testing §3 V2-1-5：60 轮剧本答 5 问，至少 4 对 | `docs/v0.2/acceptance/v0.2-s1.md`（5/5） | ☑ |
| 2 | 摘要失败自动回退 | A 级：mock LLM 抛错，本轮仍正常返回 | `tests/context-compress-summary.test.ts`、`tests/agent-loop-compress.test.ts` | ☑ |
| 3 | 摘要落盘、重启不重复摘要 | A 级 + B 级重启观察调用次数 | `tests/session-store-v2.test.ts`；V2-1-4 B 级用户 2026-11-30 通过 | ☑ |
| 4 | 多会话互不覆盖、可恢复 | B 级：3 个会话 → 重启逐一恢复 | `docs/v0.2/acceptance/v0.2-s2.md` §1.2 自动化演练 18/18（用户实机复核步骤见 §2.2） | ☑ |
| 5 | `--resume`/`--list`/`--new` 可用 | A 级解析 + B 级选择器 | `tests/config-resume.test.ts` 9 例 + `tests/session-picker.test.ts` 7 例；B 级选择器用户 2026-11-30 实机通过 | ☑ |
| 6 | `/help` `/clear` `/model` 可用 | B 级三条命令 + 未知命令 | `docs/v0.2/acceptance/v0.2-s3.md` §2.1（用户 2026-11-30 实机通过） | ☑ |
| 7 | `/model` 切换真实生效 | B 级真实 API 一轮 + debug 请求体 | 用户 2026-11-30 真实 API 验证 `/model` 切换后对话正常（见 v0.2-s3.md §2.1） | ☑ |
| 8 | 至少一个真实 MCP server 可用 | B 级：filesystem server 列工具 + 调用 | 用户 2026-12-01 实测通过（connected / 16 工具 / read_file 成功） | ☑ |
| 9 | MCP 失败不影响本地工具 | A 级 fixture 崩溃；B 级杀进程 | `tests/mcp-permissions.test.ts` ⑥；用户杀进程实测通过 | ☑ |
| 10 | MCP 默认仍走权限闸 | A 级集成：interactive ask / headless deny | `tests/mcp-permissions.test.ts` ③④ | ☑ |
| 11 | 打包产物可安装运行 | A 级：临时目录 `npm i <tarball>` + `npx mewagent --mock --print` | 命令输出（`spikes/.out/v2-5-3-*.txt`；记录 `docs/v0.2/acceptance/v2-5-3-install-verify.md`） | ☑ |
| 12 | 回归全绿、测试总数达标 | `npm test` ≥420，0 fail，1 skip 可接受 | `npm test` **499（498 pass + 1 skip + 0 fail）**；`spikes/.out/v2-5-1-test.txt` | ☑ |

## 2. 质量门禁（P0）

| # | 检查项 | 命令/方式 | 结果 |
|---|---|---|---|
| 13 | 类型检查 | `npm run typecheck` | exit 0；`spikes/.out/v2-5-1-typecheck.txt` | ☑ |
| 14 | 构建 | `npm run build` | exit 0；`spikes/.out/v2-5-1-build.txt` | ☑ |
| 15 | 全量测试 | `npm test` | 499（498 pass + 1 skip + 0 fail）；`spikes/.out/v2-5-1-test.txt` | ☑ |
| 16 | 打包预检 | `npm pack --dry-run`，无 `.env`/测试数据/密钥 | 99 files / 168,205 B / unpacked 641,732 B；无 `.env`/`node_modules`/`tests`/`docs`/`spikes` | ☑ |
| 17 | v0.1 回归 | v0.1 的 330 例仍全绿 | ☑ 全量 `npm test` 499（498 pass + 1 skip + 0 fail），v0.1 的 330 例全部包含且 0 fail（`spikes/.out/v2-5-5-test.txt`） |
| 18 | 无 `any` 逃逸（新增代码） | grep/走查 `src/`；契约文件无 `any` | ☑ `git grep -n -E '(: any\b|as any\b|<any>|\bany\[\])' -- 'src/*.ts'` 0 命中；`src/types.ts` 无 `any` |

## 3. 文档与仓库（P0/P1）

| # | 检查项 | 证据 | 结果 |
|---|---|---|---|
| 19 | README 含新功能、安装、MCP 配置、限制、文档索引 | README「特性」「安装」「MCP 工具」「已知限制」「文档索引」章节 | ☑ |
| 20 | CHANGELOG 记录 0.2.0（新增/变化/修复/已知限制） | `CHANGELOG.md`（0.2.0 四类齐全） | ☑ |
| 21 | `docs/v0.2/` 索引无死链；HANDOFF §1/§8 已更新 | `spikes/.out/v2-5-2-links.txt`（0 死链）；HANDOFF §1/§8 已同步 | ☑ |
| 22 | `tasks.md` 全部 task 为 done（计划外任务有记录） | 文件 | ☑ V2-0-1 ~ V2-5-5 全部 done；计划外 V2-3-3b（slash 候选补全）已记录并完成 |
| 23 | 提交历史可回溯：每阶段有 tag，发布提交明确 | `git tag --list`（v0.2-s1~s4 与 v0.2.0）；GitHub Release `v0.2.0` = `e54801e`（2026-12-04） | ☑ |

## 4. 安全与权限（P0）

| # | 检查项 | 结果 |
|---|---|---|
| 24 | 新增 MCP 工具默认不绕过 gate；`trustReadOnly` 默认 false | `tests/mcp-adapter.test.ts` + `tests/mcp-permissions.test.ts` ② | ☑ |
| 25 | headless 模式下未知/MCP 工具默认拒绝，行为有测试 | `tests/mcp-permissions.test.ts` ④ | ☑ |
| 26 | 启动/退出无孤儿进程（fixture + 真实 server 各验一次） | ☑ `tests/mcp-client.test.ts` 12 例（崩溃/挂起隔离、`close` 幂等）；真实 server 探针 `close()` 后无新增 node 进程（v0.2-s4.md §2.1 用户实测通过） |
| 27 | 密钥不落盘/不回显（config/session/log 检查） | ☑ `git ls-files` 无 `.env`；`git grep -E 'sk-[A-Za-z0-9]{20,}'` 0 命中；用户级 `config.json` 以 `0o600` 写入（`src/config.ts:478`）；日志不打印 key |

## 5. 发布与回滚（P0）

| # | 检查项 | 结果 |
|---|---|---|
| 28 | `v0.1.0-final` tag 与 `release/v0.1.0` 分支仍存在且未移动 | ☑ tag `v0.1.0-final`=`8bd74fb`；远端 `release/v0.1.0`=`8bd74fb`（`git ls-remote`，2026-12-04） |
| 29 | 发布前已确认包名 `mewagent` 可用（或使用备选 scope） | ☑ 发布前 `npm view mewagent` 404（未注册）；2026-12-04 已由账号 `airice` 发布 0.2.0 并占住包名，无需备选 scope |
| 30 | license 已确认并同步 package.json/README | ☑ `LICENSE`（MIT，Copyright (c) 2026 zcslack17858645276-del）+ `package.json` `license:"MIT"` / `private:false` + README「License」+ CHANGELOG/ADR 已同步 |
| 31 | `npm view mewagent version` = 0.2.0；`npx mewagent@0.2.0 --mock --print` 成功 | ☑ 2026-12-04：`npm view` = 0.2.0（latest，MIT，shasum 与本地一致）；干净目录 `npx mewagent@0.2.0 --mock --print "你好"` exit 0（`spikes/.out/v2-5-4-npx-registry2.txt`、`v2-5-5-npm.json`） |
| 32 | GitHub Release 已创建，说明含升级/回滚方式 | ☑ Release `v0.2.0`（非 draft）已创建；说明含「安装与试用 / 升级 / 回滚 / 校验」（2026-12-04 更新，`spikes/.out/v2-5-5-release-view.json`） |
| 33 | 回滚预案已写：unpublish/deprecate、代码 reset、会话 `.bak` 恢复 | ☑ `docs/v0.2/plan.md` §10 + GitHub Release「回滚」小节 + `docs/v0.2/acceptance/v0.2.0-final.md` §6 |

## 6. 体验与成本（P1）

| # | 检查项 | 结果 |
|---|---|---|
| 34 | 60 轮对话的压缩延迟体感可接受（单次 <15s） | ☑ 4.52–14.14s（3 时间点） |
| 35 | 摘要调用次数不随轮数线性增长（记录 3 个时间点） | ☑ 1 次/次压缩（3 时间点） |
| 36 | 中文 IME 下 `/`、输入、退格正常 | ☑ 用户 2026-11-30 实机通过（`/`、输入、退格、候选补全） |
| 37 | 3 分钟演示可完整走完（新会话 → 压缩 → MCP → /model → 退出恢复） | ☑ 各环节自动化/实机证据见 `docs/v0.2/acceptance/v0.2.0-final.md` §5；手跑脚本 `docs/demo.md` §5（建议用户手跑一次复核） |

---

## 7. 发布后 24 小时检查

- [ ] `npm view mewagent` 信息正确（版本、license、repository、README 渲染）。
- [ ] 从零机器/干净目录安装一次（或让用户代验）。
- [ ] GitHub Issues 模板可用；已知限制已写在 README。
- [ ] 若发现 P0 缺陷：按 [../rollback.md](../rollback.md) 与 npm deprecate 流程处理，不静默修。

---

## 8. 签署

| 角色 | 姓名 | 日期 | 结论 |
|---|---|---|---|
| 开发（AI 执行 + 用户确认） | | | |
| 发布（用户本人） | | | |
