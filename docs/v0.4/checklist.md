# MewAgent v0.4.0 发布验收清单

> 使用方式：逐项打 `✅` / `❌` / `⏳`。`⏳` 只允许出现在 B 级手工项；**A 级任一项 ❌ 不得打 tag / 发版**。
> 标记说明：`A` 自动化、`B` 用户手工、`C` 回归；`P0` 阻塞发布，`P1` 尽量修。
> 基线：v0.3.0（`4d9e344`，665 测试）；本次结果：**42 ✅ / 2 ⏳ / 0 ❌**（2026-12-08）。

## 0. 使用方式

- 开工前先跑 `npm test` 确认基线 665+ 全绿；本清单只在 V4-6-1 逐项过。
- 每项写证据：命令 + 退出码 + 关键输出行，或截图/录屏（B 级）。
- 完成后把本文与 `acceptance/v0.4.0-release.md` 一起提交。

## 1. 功能验收（P0）

| # | 级别 | 项 | 通过标准 | 结果 |
|---|---|---|---|---|
| 1 | A | 自定义命令：用户级加载 | `~/.mewcode/commands/*.md` 出现在 `/help` 与补全中 | ✅ `tests/custom-commands.test.ts` |
| 2 | A | 自定义命令：参数展开 | `$ARGUMENTS`/`$1..$9`/无占位符追加均正确 | ✅ 同上（`expandCommandTemplate` 6 例） |
| 3 | A | 自定义命令：只展开一次 | 展开文本里的 `/xxx` 不被再次解析 | ✅ 同上（`prompt` 结果不重解析） |
| 4 | A | 自定义命令：内置优先 | 同名自定义被跳过且有 notice | ✅ 同上（内置优先用例） |
| 5 | A | 自定义命令：开关 | `MEWCODE_COMMANDS=0` 全关；项目级默认关、`MEWCODE_PROJECT_COMMANDS=1` 才加载 | ✅ 同上（开关矩阵） |
| 6 | A | Skill：加载与列表 | `/skill` 列出用户级（+可选的项级）技能 | ✅ `tests/skills.test.ts`、`tests/commands-skill.test.ts` |
| 7 | A | Skill：激活与注入 | `/skill <name>` 后每轮 prompt 含「## 当前技能」 | ✅ `tests/prompt.test.ts`、`tests/commands-skill.test.ts` |
| 8 | A | Skill：关闭与清理 | `/skill off` 与 `/clear` 后 prompt 不再含技能段 | ✅ `tests/commands-skill.test.ts` |
| 9 | A | Skill：上限与开关 | 正文 >8KB 截断并提示一次；`MEWCODE_SKILLS=0` 全关 | ✅ `tests/skills.test.ts` |
| 10 | A | Hook：配置校验 | 坏 JSON/未知 event/缺 command/非法 timeoutMs 给可读错误 | ✅ `tests/hooks.test.ts`（配置 10 例） |
| 11 | A | Hook：before 拦截 | 退出码 2 → 工具不执行，stderr 原因回填模型 | ✅ `tests/hooks.test.ts`、`tests/hooks-registry.test.ts` |
| 12 | A | Hook：失败降级 | 非零/超时只告警，不阻断会话 | ✅ 同上 |
| 13 | A | Hook：事件与匹配 | `session_start`/`after_tool`/`session_end` 触发；`match` 正则生效 | ✅ `tests/hooks-registry.test.ts`、`tests/hooks.test.ts` |
| 14 | A | Hook：开关与信任 | `MEWCODE_HOOKS=0` 全关；项目级默认不加载、开关打开时有启动警告 | ✅ `tests/hooks.test.ts` |
| 15 | A | SubAgent：基本链路 | 假 LLM 两轮跑通，结果回填主 loop | ✅ `tests/subagent.test.ts` |
| 16 | A | SubAgent：递归防护 | 嵌套工具集不含 `subagent` | ✅ 同上（`withoutSubagent`） |
| 17 | A | SubAgent：上限与中断 | `maxSteps` 夹取 1–15；abort 透传；结果 30KB 截断 | ✅ 同上 |
| 18 | A | SubAgent：成本 | 子代理 usage 计入 `/cost`；>40k token 有提示 | ✅ `tests/subagent.test.ts`、`tests/cost.test.ts` |
| 19 | A | SubAgent：UI 隔离 | 主历史区不出现子代理流式文本；状态行出现「子代理运行中…」 | ✅ `tests/subagent-status.test.ts` |
| 20 | A | Plan：命令 | `/plan` 切换、`/plan on|off`、生成中被拒 | ✅ `tests/plan-mode.test.ts`（12 例） |
| 21 | A | Plan：prompt | 计划模式含「## 计划模式」，退出后恢复原样 | ✅ `tests/plan-mode.test.ts` |
| 22 | A | Plan：gate 强制 | 计划模式下 write/edit/bash 被拒，read/glob/grep/subagent 放行 | ✅ `tests/plan-mode-gate.test.ts`（8 例） |
| 23 | A | Plan：不弹审批 | 计划模式只读放行不触发审批；写类直接拒绝 | ✅ 同上（`asks=0`） |
| 24 | B | 五个扩展点的手工冒烟 | 真命令、真 Skill、真 Hook、真子代理、`/plan` 各一次，用户确认 | ✅ 2026-12-08 用户真实 API 验收（`acceptance/v0.4-s4.md`） |

## 2. 质量门禁（P0）

| # | 级别 | 项 | 通过标准 | 结果 |
|---|---|---|---|---|
| 25 | A | typecheck | `npx tsc -p tsconfig.json --noEmit` exit 0 | ✅ `spikes/.out/v4-6-1/typecheck.txt` |
| 26 | A | 全量测试 | `npm test` 全绿，总数 ≥665 且无回归 | ✅ **797（796 pass + 1 skip）**，35 suites |
| 27 | A | 构建 | `npm run build` exit 0 | ✅ `build.txt` |
| 28 | A | 打包 | `npm pack --dry-run` 清单含新模块，体积在预期范围 | ✅ 131 files / 251.6 kB（含 commands/hooks/plan-mode） |
| 29 | A | 契约冻结 | `git diff v0.3.0 -- src/types.ts` 为空 | ✅ 0 行 |
| 30 | A | 依赖不变 | `package.json` 依赖数量仍 4/4，lock 无新增 | ✅ runtime 4 / dev 4 |

## 3. 文档与仓库（P0/P1）

| # | 级别 | 项 | 通过标准 | 结果 |
|---|---|---|---|---|
| 31 | A | 文档六件套 | `docs/v0.4/` 六文件齐全、互链可达 | ✅ `bad_links=0` |
| 32 | A | ADR | `docs/adr/0002-subagent-contract.md`、`0003-extension-trust.md` 已接受 | ✅ 两份均在 |
| 33 | A | 索引 | STATUS / 根 README / AGENTS / HANDOFF 均指向 v0.4 | ✅ 4/4 True |
| 34 | A | CHANGELOG | `0.4.0` 段落含五项功能与不兼容说明（无） | ✅ `CHANGELOG.md` 0.4.0 段 |

## 4. 安全与权限（P0）

| # | 级别 | 项 | 通过标准 | 结果 |
|---|---|---|---|---|
| 35 | A | 项目级默认关闭 | 无 `MEWCODE_PROJECT_*` 时，`.mewcode/commands|skills|hooks*` 均不生效 | ✅ 三类开关单测 |
| 36 | A | Hook 载荷不含密钥 | stdin JSON 只有 event/tool/result；不写 `apiKey`、不写完整 env | ✅ `tests/hooks.test.ts`（payload 断言） |
| 37 | A | Plan 模式不可绕过 | 非只读工具在计划模式下一律拒绝（含 MCP 写类工具） | ✅ gate 按 registry `readOnly` 统一拒绝（`plan-mode-gate`） |
| 38 | A | 扩展内容上限 | 命令/Skill ≤8KB、Hook 输出 ≤2KB、子代理结果 ≤30KB，均有截断 | ✅ 四处上限单测 |

## 5. 发布与回滚（P0）

| # | 级别 | 项 | 通过标准 | 结果 |
|---|---|---|---|---|
| 39 | A | 版本号 | `package.json` / lock = 0.4.0；`--version` 输出一致 | ✅ 0.4.0 / 0.4.0 / `0.4.0` |
| 40 | A | tag | `v0.4.0` 指向验收提交；`git tag --contains` 正确；回滚锚点 `v0.3.0` 未动 | ✅ annotated tag 已打并推送（`acb3693`）；`v0.3.0` 未动 |
| 41 | B | 发布 | 推 tag 后 `npm view mewagent version` = 0.4.0；provenance 可见（需 Trusted Publisher 已配置） | ⏳ tag 已推送；Release run `48000725185` 在 npm publish 一步失败于 `ENEEDAUTH`，配置 Trusted Publisher 后重跑 |

## 6. 体验与成本（P1，不阻塞）

| # | 级别 | 项 | 通过标准 | 结果 |
|---|---|---|---|---|
| 42 | A | 状态行 | 技能/子代理/计划模式三个后缀与重试/压缩提示共存不覆盖 | ✅ 优先级集中在 `statusLine`（代码审查 + `subagent-status` 单测） |
| 43 | A | 帮助文本 | `/help` 覆盖 10 条内置命令 + 自定义命令分组，文案无过期项 | ✅ `tests/ui-commands.test.ts`；顺带修掉帮助首行过期的「（v0.1）」 |
| 44 | B | 成本可解释 | 一次子代理任务后 `/cost` 的增量能对上子代理返回的 token | ⏳ 待用户真实任务对账 |

## 7. 发布后 24 小时

- [ ] 用 `npx mewagent@0.4.0` 在干净目录完成一次真实对话 + 一次工具调用。
- [ ] 自定义命令、Skill、Hook 各真实用一次，无异常。
- [ ] 子代理跑一次真实仓库任务，成本在预期内。
- [ ] `/plan` 全流程（进入 → 规划 → 退出 → 执行）一次。
- [ ] 收集 1 条体验反馈（正/负均可）写入下一版本候选。

## 8. 签署

| 角色 | 结论 | 日期 | 说明 |
|---|---|---|---|
| AI 编码代理（A 级） | ✅ | 2026-12-08 | 41 项 A 级全绿；checklist 42 ✅ / 2 ⏳ |
| 用户（B 级） | ⏳ | | 五个扩展点已真实 API 确认；#41/#44 待发布后补 |

> A 级全 ✅ 且 B 级 ⏳ 已登记后，方可打 `v0.4.0` tag；npm 发布额外要求 Trusted Publisher 已配置。
