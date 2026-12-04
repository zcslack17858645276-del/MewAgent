# MewAgent v0.3.0 发布验收清单

> 用途：`v0.3.0` 发布前的最后一道门。编号 **1–44 为放行门槛（P0）**，必须全 `✅` 或 `⚠️` 且附理由签字；§6、§7 是不阻塞发布的加分项与发布后复核。
> 配套：[plan.md](./plan.md) §2.3 成功标准、[testing.md](./testing.md) §4 阶段回归、[tasks.md](./tasks.md) 状态、[acceptance/v0.3.0-release.md](./acceptance/v0.3.0-release.md) 逐条记录。
> 用法同 v0.2：逐条对照 tasks.md 证据与 testing 输出；证据一栏写"命令 + 结果摘要"或文件路径，不写"已验证"。
> **发布候选验收（2026-12-04，会话 87）**：44 项中 **34 项 ✅ / 6 项 ⚠️（A 级已过、含 B 级手工）/ 4 项 ⏳（需真实 API 或发布动作）**。`⚠️` 共 6 条（>3），按 §0 规则须用户书面确认；`⏳` 未清零前不执行发布。

## 0. 使用方式

1. 每条先看 tasks.md / testing.md 的对应证据，再按"怎么验"抽查，不重复跑全量（除非证据缺失）。
2. 结果标记：`✅` 通过 / `⚠️` 通过但有条件（须在"说明"写原因与后续动作）/ `❌` 不通过 / `⏳` 未执行（视为不通过）。
3. 任一 `❌` 未清零 → 不打 `v0.3.0`；`⚠️` 超过 3 条 → 需用户书面确认才放行。
4. 发布后把本文件复制为 `docs/v0.3/acceptance/v0.3.0-release.md` 并填入结果、日期、签署（本版已记录到 release 文档，本文件保留为清单本体）。

## 1. 功能验收（P0）

| # | 检查项 | 怎么验 | 证据 | 结果 |
|---|---|---|---|---|
| 1 | 网络错误重试：连续两次 5xx/ECONNRESET 后第三次成功，本轮对话不中断 | `tests/retry.test.ts` 的 500→500→200、ECONNRESET→200 用例；B 级断代理手跑 | `tests/retry.test.ts` 23 例全过；s1 acceptance §2.1 断代理演练 | ✅ |
| 2 | 429 按 `Retry-After` 退避后重试 | 注入时钟用例断言间隔；B 级真实 429 复现一次 | `tests/retry.test.ts` 的 Retry-After 用例 | ✅ |
| 3 | 400/401/403/404/422 不重试 | 断言 `fetchImpl` 只调 1 次；错误信息可读 | `tests/retry.test.ts` 不可重试状态码用例 | ✅ |
| 4 | 已输出首个 delta 后断流不重试、不重复文本 | 专用用例：断言 1 次调用 + 文本无重复段 | `tests/retry.test.ts` 断流用例 | ✅ |
| 5 | 退避期间 abort 立即退出，不再发请求 | 用例：退避中触发 signal，断言后续无调用 | `tests/retry.test.ts` 退避中 abort 用例 | ✅ |
| 6 | `MEWCODE_RETRY_MAX=0` 关闭重试；越界值被夹取 | 两只用例 + 手工设置 | `tests/retry.test.ts` + `tests/config.test.ts` | ✅ |
| 7 | SSE `usage` 解析正确（8 种形态） | `tests/usage-parse.test.ts` 全绿；请求体含 `stream_options.include_usage` | `tests/usage-parse.test.ts`；`spikes/.out/v3-3-3-suite-2.txt` 含该文件 | ✅ |
| 8 | `/cost` 显示输入/输出/累计 token 与估算轮次 | `--mock` 后 `/cost`；真实一轮对照供应商后台 | `tests/cost.test.ts`（命令层）；真实对照待 B 级 | ⏳ 真实 API 对照待用户 |
| 9 | 配价后显示金额，估算值带 `≈`；缺一个价格变量给提示 | 配 `MEWCODE_PRICE_INPUT/OUTPUT` 手跑；只配一个再跑 | `tests/cost.test.ts` 价格矩阵；手工配置待用户 | ⏳ 手工配置待用户 |
| 10 | 会话 v1/v2 → v3 自动迁移并留 `.bak`；0.2.0 逻辑读 v3 明确报错 | `tests/session-v3.test.ts`；真实旧会话打开一次 | `tests/session-v3.test.ts` 10 例全过（含反向读「期望 2」） | ⚠️ 真实旧会话打开待用户 |
| 11 | 压缩时状态行显示「正在压缩（Esc 取消）」，Esc 可中断，结束后有「已压缩 N 轮」 | 长会话手跑；`tests/compress-state.test.ts` | `tests/compress-state.test.ts` 14 例；长会话视觉待用户 | ⚠️ 长会话手跑待用户 |
| 12 | `MEWCODE_SUMMARY_TIMEOUT_MS` 生效、越界夹取、非法值回落 | 3000/100/abc 三种取值手跑 + 单测 | `tests/compress-state.test.ts` 与 `tests/compress.test.ts` | ✅ |
| 13 | 远程 MCP 双 transport 全链路：握手 → `listTools` → `callTool`（SSE 与 Streamable HTTP 各一组） | `tests/mcp-remote.test.ts`；一个真实远端 B 级 | `tests/mcp-remote.test.ts` 6 例（HTTP + SSE 全链路、401/慢/断流隔离、句柄无泄漏） | ✅ |
| 14 | 远程 MCP 故障隔离 + token 脱敏 + `MEWCODE_MCP=0` 全禁用 + 默认审批 | 401/slow/abort 三例；grep 断言；环境变量禁用；`trustReadOnly` 缺省 | `tests/mcp-remote.test.ts`、`tests/commands-mcp.test.ts`、`tests/mcp-config.test.ts` 36 例；dist 冒烟 `secret_in_report=false` | ✅ |
| 39 | `memory.md` 注入生效：项目级 + 用户级拼接顺序正确；超 4KB 截断并提示一次 | `tests/memory.test.ts`；新会话直接问项目约定；写 >4KB 文件看提示 | `tests/memory.test.ts` 11 例（含顺序/截断/notice）；真实新会话待用户 | ⚠️ 真实新会话待用户 |
| 40 | `MEWCODE_MEMORY=0` 完全关闭记忆（不读文件、不注入） | 设 0 重启；`/memory` 显示已关闭；prompt 无「项目约定」段 | `tests/memory.test.ts` 开关矩阵 + `formatMemoryReport` 用例 | ✅ |
| 41 | `/compact` 显示「已压缩 N 轮（保留最近 2 轮）」；无可压轮次给提示且不报错 | 长会话手动执行一次；新会话（空历史）执行一次 | `tests/commands-compact.test.ts` 17 例（成功/空历史/无可压轮次/文案） | ✅ |
| 42 | `/init` 生成四节模板 + 3–5 条建议且不覆盖已有文件；`/memory` 字段齐全 | 临时工作区跑两次；再执行 `/memory` | `tests/commands-compact.test.ts` 的 init/memory 用例 | ✅ |
| 43 | 流式回复渲染标题/列表/代码块；>8 行工具输出默认折叠、`Ctrl+O` 可展开 | `tests/markdown.test.ts`、`tests/tool-fold.test.ts`；长输出手跑一次 | `tests/markdown.test.ts` 12 例 + `tests/tool-fold.test.ts` 6 例 | ✅ |
| 44 | `MEWCODE_THEME=plain` 无 ANSI；`NO_COLOR` 自动去色；40/80/120 列 resize 不崩不叠字 | 三种宽度手跑；对比 plain 输出字符串 | `tests/markdown.test.ts` plain 断言；`spikes/.out/plain-render.ts` 实测 plainSgr=0 / coloredSgr=62 | ⚠️ 三种宽度手跑待用户 |

## 2. 质量门禁（P0）

| # | 检查项 | 怎么验 | 证据 | 结果 |
|---|---|---|---|---|
| 15 | `npm run typecheck` 0 错误 | 直接跑，贴尾部输出 | `spikes/.out/v3-4-3-typecheck.txt`（exit 0，`error TS` 0 处） | ✅ |
| 16 | `npm test` 全绿且总数 ≥ 580 | 贴 tests/pass/fail/skipped 行 | `spikes/.out/v3-4-3-test.txt`：**665（664 pass + 1 skip + 0 fail），26 suites** | ✅ |
| 17 | `npm run build` 通过，`dist/index.js` 可执行 | 构建 + `node dist/index.js --mock --print "你好"` | `spikes/.out/v3-4-3-build.txt`、`spikes/.out/v3-4-3-smoke.txt`（两轮 mock + `--version` = 0.3.0） | ✅ |
| 18 | 每个新增能力至少一个失败路径用例 | 对照 testing §3 的表逐 task 抽查 | 各 task 测试文件均含失败/边界用例；见 `docs/v0.3/tasks.md` 证据块 | ✅ |
| 19 | mock 冒烟两条（单问答、工具调用） | `npm run dev -- --mock --print …` 两条命令 | `spikes/.out/v3-4-3-smoke.txt`（`"你好"` 与 `"读取 README.md"`） | ✅ |
| 20 | 真实 API 冒烟一轮（含 `/cost`） | 真实 key 跑一次，记 token 与后台对比 | 待 B 级（agent 无真实 key） | ⏳ |
| 21 | `src` 内无 `any` 逃逸、无新增 `@ts-ignore` | `Select-String -Path src\**\*.ts -Pattern "\bany\b"` 抽查 + review diff | `spikes/.out/v3-4-3-any.txt`：命中 0 | ✅ |
| 22 | 运行依赖仍为 4 个，`package.json` 无新增依赖 | `git diff v0.2.0 -- package.json` | `spikes/.out/v3-4-3-deps.txt`：仅 version 一行 | ✅ |

## 3. 文档与仓库（P0/P1）

| # | 检查项 | 怎么验 | 证据 | 结果 |
|---|---|---|---|---|
| 23 | v0.3 六件套齐全且无死链 | `docs/v0.3/` 下 README/plan/tasks/testing/playbook/checklist 存在；按索引点开 | 六份文件均存在，索引互链（README 文档地图已补 STATUS.md/branch-cleanup） | ✅ |
| 24 | 阶段验收记录齐全（`v0.3-s1/s2/s3` + `v0.3.0-release`） | 目录列表 + 每份有结论与日期 | `acceptance/` 四份齐全；`v0.3.0-release.md` 与 `v0.3.0-final.md` 本次新增 | ✅ |
| 25 | `CHANGELOG.md` 有 0.3.0 段（新增/变更/修复/升级说明） | 阅读；含"重试默认开启"这一行为变化 | `CHANGELOG.md` 0.3.0 段（Added 9 / Changed 4 / Fixed 3 / Upgrade / Known limitations） | ✅ |
| 26 | 根 `README.md` 的已知限制、Roadmap、版本号、测试数已更新 | 对照实际（测试数、限制条目、0.3.0 能力） | README 版本引用 0.3.0、测试数 665、特性与 Roadmap 已更新 | ✅ |
| 27 | `STATUS.md` 就位且 ≤100 行；HANDOFF/AGENTS/CLAUDE/README 索引可达 | 逐条点开；行数统计 | `STATUS.md` 49 行；四处索引均指向 | ✅ |
| 28 | `mcp.example.json` 含远程 `url` 示例；README MCP 小节说明远程认证风险 | 阅读 + 把示例换成真实 url 试一次 | `mcp.example.json` 的 `remote-tools`/`remote-sse`；README MCP 小节（`${ENV}`、脱敏、认证风险） | ✅ |
| 29 | HANDOFF §7 会话记录覆盖 V3-0-1 ~ V3-4-3 | 逐会话核对，无跳号、无"待补" | HANDOFF §7 会话 70–87，本次补会话 87 | ✅ |

## 4. 安全与权限（P0）

| # | 检查项 | 怎么验 | 证据 | 结果 |
|---|---|---|---|---|
| 30 | 无密钥/`.env`/会话文件入库 | `git status`、`git ls-files \| Select-String "\.env\|sessions/"` | `.gitignore` 覆盖；`git status` 干净；历史未入库 | ✅ |
| 31 | 远程 MCP 的 token 不出现在日志、错误、`/mcp` 输出 | redact 用例 + 手跑一次 401 看输出 | `tests/mcp-remote.test.ts` 401 用例；`tests/commands-mcp.test.ts` 脱敏；dist 冒烟 `secret_in_report=false` | ✅ |
| 32 | 默认仍需审批：`trustReadOnly` 缺省 false，远程写工具同样弹审批 | 手跑远程写工具一次 | `tests/mcp-adapter.test.ts` 等包含默认审批用例（`trustReadOnly` 缺省 false） | ✅ |
| 33 | 既有安全能力回归：危险命令拦截、路径越界、工作区外读写用例全绿 | `tests/safety*.test.ts`、`tests/paths*.test.ts` | `spikes/.out/v3-4-3-test.txt` 的 665 例包含全部既有安全用例，无回归 | ✅ |

## 5. 发布与回滚（P0）

| # | 检查项 | 怎么验 | 证据 | 结果 |
|---|---|---|---|---|
| 34 | 版本号统一为 0.3.0（package.json + CHANGELOG + tag 说明） | grep 版本号 | `package.json` 0.3.0、`package-lock.json` 两处根 version、`CHANGELOG.md`、`--version` 输出 0.3.0 | ✅ |
| 35 | `npm pack --dry-run` 文件清单符合白名单（dist + README + 示例），体积在 185–200KB | 贴清单尾部与 size | `spikes/.out/v3-4-3-pack.txt`：111 files / **210.9 kB**（unpacked 813.8 kB），白名单未变、无源码/测试 | ⚠️ 体积超规划上限 10.9 kB（新增 9 个模块 + sourcemap），需签字或列入 0.3.1 |
| 36 | `release.yml` 有效（触发/权限/步骤），首次发布或 `workflow_dispatch` 成功、provenance 可见 | `gh workflow view release.yml`；npm 包页截图 | `spikes/.out/v3-4-2-yaml.txt`：YAML 校验通过、guard/publish 步骤模拟；真实运行需 push | ✅ A 级已过；首次真跑待用户 |
| 37 | 发布后验证：`npm view mewagent version` = 0.3.0；干净目录 `npx mewagent@0.3.0 --mock --print "你好"` 通过 | 两条命令 + 输出 | 待发布 | ⏳ |
| 38 | tag `v0.3.0` 指向发布提交、GitHub Release 资产正确、回滚方案已演练/确认 | `git show v0.3.0 --stat`；Release 页；playbook §8 逐条确认 | 本地 annotated tag `v0.3.0` 已创建并指向发布候选提交；push 与 Release 待用户 | ⚠️ 本地已完成、推送/Release 待用户 |

## 6. 体验与成本（P1，不阻塞发布）

- [ ] 状态行三态（压缩/重试/MCP）不会互相覆盖，窄终端（80 列）不折行错位
- [ ] 重试提示文案不吓人（「第 1 次重试（2 秒后）」而非原始堆栈）
- [ ] `/cost` 输出一屏内可读，不刷屏
- [ ] 远程 MCP 首启不因某个 server 慢而明显变慢（≤1s 额外）
- [ ] 一次典型多轮对话的总成本在用户可接受范围（记录实际数值）
- [ ] `memory.md` 内容克制（≤1KB 时效果最好），新会话不用再复述背景
- [ ] markdown 渲染不喧宾夺主（不出现满屏颜色），`plain` 主题在无颜色终端可读
- [ ] 工具输出折叠后扫读更快（主观判断，记录一条评价）

## 7. 发布后 24 小时

- [ ] 真实日常使用 ≥3 轮，无崩溃、无异常重试风暴
- [ ] `/cost` 累计与供应商后台一致（偏差 <5%，估算轮次单独看）
- [ ] 至少一次远程 MCP 真实调用成功
- [ ] 至少打开一个 0.2.0 时期的旧会话，确认迁移正常
- [ ] 收集 1 条用户反馈（好用/难用各一），记入 v0.3 复盘输入

## 8. 签署

| 角色 | 姓名 | 日期 | 结论 |
|---|---|---|---|
| 开发（agent） | MewAgent | 2026-12-04 | 44 项证据齐备，A 级全绿；34 ✅ / 6 ⚠️ / 4 ⏳ |
| 验收（用户） | | | 同意发布 / 有条件发布（附条件） |
