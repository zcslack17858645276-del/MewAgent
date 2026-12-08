# MewAgent v0.4 任务看板

> **唯一状态来源**：本文件。状态只允许 `todo` / `doing` / `blocked` / `done`，一次只有一个 task 处于 `doing`。
> 估时口径：一个"会话"≈ 半个工作日。0.5 天的小 task 允许与同阶段相邻 task 合并到一个会话，但状态与证据仍按 task 分开记。
> 依赖列写 task ID；`—` 表示可立即开工。开工时把对应行置 `doing` 并在 `HANDOFF.md` §7 记一行；完成时贴证据（命令/退出码/关键输出）到本文件对应 task 的证据块。
> 回归基线：v0.3 的 665 例必须继续全绿；`src/types.ts` 必须与 v0.3.0 逐字节一致。

## V4-0 · 文档与信任边界（1–1.5 天）

| ID | 任务 | 产物 | 验收要点 | 估时 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| V4-0-1 | v0.4 规划文档与 ADR | `docs/v0.4/{README,plan,tasks,testing,playbook,checklist}.md`；`docs/adr/0002-subagent-contract.md`、`docs/adr/0003-extension-trust.md`；STATUS / 根 README / AGENTS / HANDOFF 索引 | 六件套齐全、相互链接可达；两份 ADR 有状态/背景/决策/后果；`STATUS.md` ≤100 行且指向 v0.4；根 README 文档索引能进 v0.4；`git status` 只有文档改动 | 1 天 | — | done |

## V4-1 · 自定义命令加载（1–1.5 天）

| ID | 任务 | 产物 | 验收要点 | 估时 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| V4-1-1 | 命令加载器 | 新增 `src/commands/custom.ts`；`tests/custom-commands.test.ts` | 用户级默认加载、项目级需 `MEWCODE_PROJECT_COMMANDS=1`、`MEWCODE_COMMANDS=0` 全关；非法名/超 8KB/坏 frontmatter/读失败跳过并汇总 notice；文件名→命令名；frontmatter 只认 `description` | 1 天 | V4-0-1 | done |
| V4-1-2 | 模板展开与 slash 集成 | 改 `src/ui/commands.ts`（`prompt` 结果、help、候选）、`src/ui/App.tsx`（路由）、`src/index.ts`（查表接线）；`tests/ui-commands.test.ts` 增例 | `$ARGUMENTS`/`$1..$9`/无占位符追加三种展开正确且只展开一次；内置优先、同名跳过提示；`/help` 列出自定义命令；补全候选包含自定义名；未知名提示带排查建议 | 1 天 | V4-1-1 | done |

> **V4-1-1 证据（会话 90，2026-12-05）**
> - `node ./node_modules/typescript/bin/tsc --noEmit` → exit 0。
> - `node --import tsx --test tests/custom-commands.test.ts` → 16/16 pass（默认加载与排序、项目级默认关/开关、`MEWCODE_COMMANDS=0` 不列目录、开关解析矩阵、非法文件名、超 8KB、坏 frontmatter 三类、未知键与引号、单文件读失败、目录读失败、目录不存在、项目级覆盖用户级、`expandCommandTemplate` 三种占位符 + `$&` 不被二次展开 + 有占位符不追加参数）。
> - `spikes/.out/v4-1-1-tests.txt`。

> **V4-1-2 证据（会话 90，2026-12-05）**
> - `/review src/a.ts` 命中自定义命令 → 返回 `{ kind: "prompt", text: "审查 src/a.ts 的改动…", name: "review" }`，App 入队、命令本身不进消息历史（`tests/ui-commands.test.ts`「自定义命令（V4-1-2）」4 例）。
> - 未命中 → 未知命令提示含 `.mewcode/commands/` 排查建议；`/help` 有自定义清单、无自定义时输出与 v0.3 一致；补全候选内置在前、自定义在后并做前缀过滤。
> - `node --import tsx --test tests/custom-commands.test.ts tests/ui-commands.test.ts` → 63/63；`npm test` → **685（684 pass + 1 skip + 0 fail）**；`npm run build` → exit 0。
> - dist 冒烟 `spikes/.out/v4-1-2-smoke.mjs`（真实 `dist/commands/custom.js` + 临时 `~/.mewcode/commands/review.md`）→ `enabled: true`、`names: ["review"]`、`expanded: "审查 src/a.ts 的改动，重点看边界条件。"`。
> - 证据：`spikes/.out/v4-1-2-{typecheck,typecheck-exit,tests,smoke}.txt`。
>
> **V4-1-2 补充：`/compact` 异步竞态修复（会话 90 复盘，用户 review 提出）**
> - 问题：`/compact` 等待摘要期间 `phase` 仍是 `idle`，期间新消息 / `/clear` / 再按 `/compact` 都会导致结果 `commitMessages` 整体覆盖历史（会话文件也被整份重写），造成丢消息或跨会话污染。
> - 修复：`App.tsx` 增 `compacting` 相（`routeSubmit` 对 slash 返回忙碌拒绝、普通消息排队）+ `historyVersionRef` 返回时核对快照版本、不一致就丢弃并提示；新增 `commandAbortRef`，`Esc`/`Ctrl+C` 可取消等待中的摘要（`SlashContext.compact` 增可选 `signal`，`index.ts` 透传给压缩器）。
> - 测试：`tests/commands-compact.test.ts` 增 2 例（signal 透传、abort 以 `AbortError` 拒绝）；`npm test` → **687（686 pass + 1 skip + 0 fail）**；typecheck 0；build 0；证据 `spikes/.out/v4-1-2-fix/{typecheck,test}.txt`。

## V4-2 · Skill（1–1.5 天）

| ID | 任务 | 产物 | 验收要点 | 估时 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| V4-2-1 | Skill 加载器 | 新增 `src/context/skills.ts`；`tests/skills.test.ts` | 扫描用户级/项目级目录；frontmatter `name`/`description` 缺省回退目录名；正文 ≤8KB 超限截断并提示一次；`MEWCODE_SKILLS=0` 全关；项目级需 `MEWCODE_PROJECT_SKILLS=1` | 1 天 | V4-1-2 | done |
| V4-2-2 | `/skill` 与会话级注入 | 改 `src/ui/commands.ts`（`/skill` 三条用法）、`src/agent/prompt.ts`（「## 当前技能」）、`src/index.ts`（激活状态与每轮重读）、`src/ui/App.tsx`（状态行）、`src/ui/skill-status.ts`；`tests/commands-skill.test.ts` | `/skill` 列表、`/skill <name>` 激活、`/skill off` 关闭、未知技能给可操作错误；激活后每轮 prompt 含技能段且顺序为记忆→技能；`/clear` 清空激活；状态行显示技能名 | 1 天 | V4-2-1 | done |
| V4-2-3 | 阶段验收与 tag `v0.4-s1` | `docs/v0.4/acceptance/v0.4-s1.md`；tag `v0.4-s1` | testing §4「v0.4-s1」回归表全绿；命令与技能 B 级手工项（真文件、`/help`、状态行）有记录；全量测试 ≥665 且无回归；tag 指向验收提交 | 0.5 天 | V4-1-2, V4-2-2 | done |

> **V4-2-1 证据（会话 92，2026-12-05）**
> - 新增 `src/context/skills.ts`：用户级 `<用户配置目录>/skills/<name>/SKILL.md` 默认启用、项目级 `<workspace>/.mewcode/skills/` 需 `MEWCODE_PROJECT_SKILLS=1`、`MEWCODE_SKILLS=0` 全关；`readdirSync` 列举 + 逐目录读 `SKILL.md`；frontmatter 只认 `name`/`description`（未知键忽略），`name` 缺省或非法时回退目录名，`description` 缺省取正文首个非空行（去 `#` 前缀）；正文 >8KB 截断到 8192 并追加「…（技能正文超过 8KB，已截断）」，`truncated: true` 且 notice 只出现一次；坏 frontmatter/空正文/坏目录名/读失败跳过并汇总一条 notice；项目级覆盖用户级同名；只有项目级目录真实存在且未开启时才提示开关。
> - `tests/skills.test.ts` 16 例：加载、缺省名/描述、非法 frontmatter name 回退、项目级默认关与开关、覆盖与提示、`MEWCODE_SKILLS=0`、坏目录名、无 `SKILL.md` 静默、5000 字符不截断、9000 字符截断（≤8192 + 标记 + 只提示一次）、缺结束 `---`、未知键与空正文、读失败降级、排序、CRLF/无 frontmatter。
> - `node ./node_modules/typescript/bin/tsc --noEmit` exit 0；`node --import tsx --test tests/skills.test.ts` → 16/16；`npm test` → **703（702 pass + 1 skip + 0 fail）**；`npm run build` exit 0；dist 冒烟（真实 `dist/context/skills.js` + 临时技能目录）→ `enabled:true`、`names:["demo"]`、描述与正文正确。
> - 证据：`spikes/.out/v4-2-1/{typecheck,skills,full,build}.txt`。

> **V4-2-2 证据（会话 93，2026-12-05）**
> - `src/agent/prompt.ts`：`SystemPromptOptions` 增可选 `skill: { name, body }`；`SYSTEM_PROMPT_VERSION` 2→3；技能段在记忆段之后追加 `## 当前技能：<name>` + 正文；正文空白/缺省时不追加，输出与 v0.3 逐字节一致。
> - 新增 `src/ui/skill-status.ts`：`createSkillStatusController()`（`set`/`clear`/`subscribe`/`current`，同名重复设置不通知）+ `formatSkillStatus()`（未激活为空串）。index.ts 持有 `activeSkillName`，`/clear` 时清空。
> - `/skill` 三种用法：无参列表（数量/来源/当前激活/截断标记/开关与放置路径）；`<name>` 激活（未知名字转述原因、附可用名单与「下一步：/skill 查看」）；`off` 关闭；参数超过一个给用法。命令名、`/help`、候选同步为九条，顺序 `memory → skill → mcp`；未知命令提示同步。
> - index.ts：启动读一次技能清单作为 `skillsNotice`；`/skill <name>` 每次激活前重读磁盘校验；每轮 `buildTurnSystemPrompt` 重读记忆与激活技能正文（编辑 SKILL.md 后下一轮生效，技能被删除则静默跳过注入）。
> - `src/ui/App.tsx`：新增 `skillsNotice`/`skillStatus` props；订阅状态桥，空闲状态行后缀「技能: <name>」（窄终端「技能:<name>」）；`start-tui.tsx` 透传。
> - 测试：`tests/commands-skill.test.ts` 12 例（解析、命令表/help/候选、未接线、关闭、空列表、列表标记、激活成功/失败、off、参数过多、createSlashContext 透传、状态桥）；`tests/prompt.test.ts` 追加 2 例（记忆→技能顺序、无技能逐字节一致）；`ui-commands`/`cost`/`commands-compact` 的命令表断言同步九条。
> - 验证：`node ./node_modules/typescript/bin/tsc --noEmit` exit 0；`node --import tsx --test tests/commands-skill.test.ts tests/prompt.test.ts` → 20/20；`npm test` → **717（716 pass + 1 skip + 0 fail）**；`npm run build` exit 0；dist 冒烟（真实 `dist/context/skills.js` + 临时技能目录）→ `promptHasSkillSection:true`、`promptHasBody:true`、`listedHasRelease:true`、`activated: 已激活技能：release（发布前检查）。`
> - 证据：`spikes/.out/v4-2-2/{typecheck,unit,full,build,smoke}.txt`。
> - 未做（留给 V4-2-3 阶段验收）：TUI 手工会话（激活后状态行、`/clear` 清空、真实技能目录）与 `v0.4-s1` 回归表。

> **V4-2-3 证据（会话 94，2026-12-05）**
> - 验收记录：`docs/v0.4/acceptance/v0.4-s1.md`（A 级 10 项、B 级 5 项 ⏳、费用 0、风险 4 条、结论「允许 tag」）。
> - A 级：`node ./node_modules/typescript/bin/tsc --noEmit` exit 0；定向 5 文件（`custom-commands`/`skills`/`commands-skill`/`ui-commands`/`prompt`）**99/99**；`npm test` **717（716 pass + 1 skip + 0 fail）**；`npm run build` exit 0；`git diff v0.3.0 -- src/types.ts` 0 行；依赖仍 4/4；`npm pack --dry-run` 117 files / 232.5 kB。
> - 代理冒烟：`node spikes/.out/v4-2-3/smoke.mjs` → `allOk=true`（`/help` 九条含 `/skill`、补全含自定义命令、`技能: release`、`$N` 展开）。
> - B 级 5 项（真 TUI `/help` 与补全、状态行两种宽度、真技能目录、真文件命令跑一轮）已记入验收记录，按 testing §4 不阻塞本阶段 tag、阻塞 `v0.4.0` 发布。
> - tag：`v0.4-s1`（annotated，本地），指向本验收提交；gh token 仍 401，未推送。

## V4-3 · Hook（2 天）

| ID | 任务 | 产物 | 验收要点 | 估时 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| V4-3-1 | 配置与执行器 | 新增 `src/hooks/config.ts`、`src/hooks/runner.ts`；`tests/hooks.test.ts` | 配置校验（坏 JSON/未知 event/缺 command/非法 timeoutMs）给出可读错误；spawn `shell:true`；stdin JSON 含 event/tool/result；stdout/stderr 各截 2KB；默认 5s 超时 kill；`before_tool` 退出码 2 拦截并把原因回填；其它失败只告警 | 1.5 天 | V4-2-3 | done |
| V4-3-2 | 工具钩子接线 | 新增 `src/tools/hooked-registry.ts`；改 `src/index.ts`（session 事件、配置加载、notice）；`tests/hooks-registry.test.ts` | 未配置时行为与 v0.3 一致；`match` 正则匹配；项目级需 `MEWCODE_PROJECT_HOOKS=1` 且启动告警；`MEWCODE_HOOKS=0` 全关；子代理内部工具不触发钩子 | 1 天 | V4-3-1 | done |
| V4-3-3 | 阶段验收与 tag `v0.4-s2` | `docs/v0.4/acceptance/v0.4-s2.md`；tag `v0.4-s2` | testing §4「v0.4-s2」全绿；真实脚本（成功/拦截/超时）手工过；无配置时零开销；全量测试无回归 | 0.5 天 | V4-3-2 | done |

> **V4-3-1 证据（会话 95，2026-12-06）**
> - `src/hooks/config.ts`：`hooks.json` 支持 `{"hooks":{...}}` 与顶层事件简写两种写法；四类事件（`session_start`/`before_tool`/`after_tool`/`session_end`）；`command` 非空、`match` 配置期编译、`timeoutMs` 必须 1–120000 整数；未知 event/字段/顶层多余键都给可读原因；文件 64KB、条目 64 条上限；用户级默认启用、项目级需 `MEWCODE_PROJECT_HOOKS=1`、`MEWCODE_HOOKS=0` 时完全不读文件（readFile 计数为 0）；项目级开启返回「已启用项目级扩展…请确认可信」警告；所有解析失败降级为一条 notice。
> - `src/hooks/runner.ts`：`spawn(command, { shell: true })`，stdin 写 `{event, tool:{name,arguments}, result?}`；stdout/stderr 各截 2KB 并带 `stdoutTruncated`/`stderrTruncated`；默认 5s（`hook.timeoutMs` 可覆盖，超时 kill 并标记 `timedOut`）；`before_tool` 退出码 2 → `blocked` + 原因（stderr trim 后 ≤500 字符，缺省给「脚本以退出码 2 结束但未输出原因」），其它事件退出码 2 不拦截；退出码 1/超时/spawn 失败只进 `hookFailureWarnings`；`match` 与事件筛选；命中拦截即停止后续 hook。
> - 测试：`tests/hooks.test.ts` **20 例**（配置 10 + 执行器 10），含坏 JSON、未知 event、缺 command、非法 timeoutMs、非法 match、开关不读文件、项目级默认关/开启合并、stdin payload 不含 apiKey、退出码 2 拦截与缺省原因、非 before 事件不拦截、退出码 1 告警、超时 kill、2KB 截断、500 字原因、match 筛选、短路。
> - 验证：`tsc --noEmit` exit 0；`node --import tsx --test tests/hooks.test.ts` **20/20**；`npm test` **737（736 pass + 1 skip + 0 fail）**；`npm run build` exit 0。证据 `spikes/.out/v4-3-1/{typecheck,hooks,full,build}.txt`。
> - 未做（留给 V4-3-2）：`HookedToolRegistry`、session 事件接线、启动 notice/警告打印、子代理内部工具不触发。

> **V4-3-2 证据（会话 96，2026-12-06）**
> - `src/tools/hooked-registry.ts`：`HookedToolRegistry` 继承 `ToolRegistry`，只对**已注册工具**跑钩子（未知工具/空名直接走底层，避免用不可信名字去 match）；参数 `parseHookArguments` 把 JSON 对象解析成对象、坏 JSON 原样传字符串；`before_tool` 退出码 2 → 返回 `{ok:false, output:"Error: Hook 阻止了工具调用 <name>：<原因>…"}` 且工具不执行；其它失败/超时只经 `onNotice` 告警；成功 hook 的 stdout 转成 `Hook <event>：<首行>`（≤200 字）；工具输出写进 `after_tool` 的 stdin 时截 4KB；`withoutHooks()` 返回底层注册表（子代理用，ADR-0002）。
> - 接线（`src/index.ts`）：启动时 `loadHooks` 一次，`hooks.length === 0` 时**直接用原始 registry**（零额外开销，行为与 v0.3 一致）；`MEWCODE_HOOKS=0` / 项目级默认关闭由配置层保证；headless 把 notice、项目级警告、执行提示都写 stderr（`[Hook]` 前缀），TUI 把 notice/警告合成 `hooksNotice` 首次提示、执行提示经 `src/ui/hook-status.ts` 桥写入历史区（拦截/告警用错误色）；`session_start` 在 TUI/headless 启动时、`session_end` 在 finally 中（关闭 MCP 之前）各跑一次。
> - 测试：`tests/hooks-registry.test.ts` **10 例**（无 hook 等价、before→工具→after 顺序、拦截不执行且原因回填、match 不匹配不 spawn、after 收到 ok/output、hook 失败只告警、成功输出转 info、`withoutHooks` 绕过钩子、未知工具不触发、参数解析四形态）。连同 `tests/hooks.test.ts` 20 例，本次定向 **30/30**。
> - 验证：`tsc --noEmit` exit 0；`npm test` **747（746 pass + 1 skip + 0 fail）**，31 suites；`npm run build` exit 0。证据 `spikes/.out/v4-3-2/{typecheck-2,unit-2,full,build}.txt`。
> - 编译产物冒烟 `spikes/.out/v4-3-2/smoke.mjs`（引用 `dist`）：`order=start,before,tool,after`、`info=Hook before_tool：before 输出 | Hook after_tool：after 输出`、`blocked=Hook 阻止了工具 write：路径受保护`、`MEWCODE_HOOKS=0` 时 hook 数为 0 → `ok: hooks-registry smoke passed`（`smoke.txt`）。
> - 未覆盖（B 级手工）：真实 TUI 里看到脚本输出/拦截提示、真实 headless 的 `session_start` 打印。
> - 「子代理内部工具不触发钩子」当前由 `withoutHooks()` 提供并被单测覆盖（V4-3-2 阶段子代理尚不存在）；V4-4-1/V4-4-2 接线子代理时必须使用该入口，届时用真实计数复核。


> **V4-3-3 证据（会话 97，2026-12-06）**
> - `docs/v0.4/acceptance/v0.4-s2.md`：A 级 12 项（typecheck、定向 7 文件 129/129、全量 747、build、契约 0 行、依赖 4/4、pack 125 files/242.0 kB、hooks 20/20、hooks-registry 10/10、无配置零开销、dist 冒烟、失败路径）全部通过；B 级 5 项中「真 TUI 脚本打印一行」已由用户真机验证，其余 4 项标 ⏳。
> - 无配置零开销（`spikes/.out/v4-3-3/zero-overhead.mjs`）：用户级配置 `hooks=1`；`MEWCODE_HOOKS=0` 与空配置目录均 `hooks=0`；`zero_hook_no_spawn=true`。
> - 真机手工项：`~/.mewcode/hooks.json` 的 `match` 用真实工具名 `^(write_file|edit_file)$`；`write_file` 前打印一行后历史区出现 `Hook before_tool：…`，工具随后成功（用户 2026-12-06 验证）。
> - tag：`v0.4-s2`（本地 annotated），指向本次验收提交；gh token 仍 401，未 push。
## V4-4 · SubAgent（2.5–3 天）

| ID | 任务 | 产物 | 验收要点 | 估时 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| V4-4-1 | 子代理工具 | 新增 `src/tools/subagent.ts`；`tests/subagent.test.ts` | 假 LLM 两轮（工具→文本）跑通；嵌套 registry 不含 `subagent`（递归防护）；`maxSteps` 1–15 夹取；abort 透传；结果 30KB 截断且带步数/token；`readOnly: true` | 1.5 天 | V4-3-3 | done |
| V4-4-2 | 接线、进度与成本 | 改 `src/index.ts`（注册工具、`onUsage` 累加、`onProgress`）、`src/ui/App.tsx`（状态行）、`src/ui/subagent-status.ts`；`tests/subagent-status.test.ts` | 子代理 token 计入 `/cost`；状态行「子代理运行中…」出现与消失；单次 >40k token 提示；计划模式下子代理可用而内部写操作被拒；主 UI 不出现子代理流式文本 | 1 天 | V4-4-1 | done |
| V4-4-3 | 阶段验收与 tag `v0.4-s3` | `docs/v0.4/acceptance/v0.4-s3.md`；tag `v0.4-s3` | testing §4「v0.4-s3」全绿；真实一次"读模块给结论"子代理任务（B 级）记录；`/cost` 增量可说明；全量无回归 | 0.5 天 | V4-4-2 | done |

> **V4-4-1 证据（会话 98，2026-12-06）**
> - 新增 `src/tools/subagent.ts`（约 250 行）：`createSubagentTool(options)` 返回 `readOnly:true` 的 `subagent` 工具；嵌套 `runAgent` 用 `withoutSubagent(baseTools)` 构造的 registry（结构上排除递归）；`emit` 丢弃、进度走 `onProgress("start"|"end")`、用量走 `onUsage`、`contextTokens` 透传但**不传 `compress`**、同一 `gate` 实例逐次过闸。
> - 参数与边界：`task` 必填非空；`maxSteps` 夹取 1–15（默认 10，非数字回落默认，小数取整）；`signal` 支持固定值与 `getSignal()` 动态取当前轮；结果 `ok:true` 且形如 `子代理完成（N 步，M token）：<最终回答>`，`max_steps`/`aborted` 也 `ok:true` 并在头部标注；30KB 截断（标记计入上限）；单次 >40k token 追加拆分提示。
> - 测试：`tests/subagent.test.ts` **16 / 16**（元数据、两轮工具→文本、嵌套 registry 不含 `subagent`、`resolveMaxSteps` 六种输入、15 步上限、`maxSteps=0`→1、signal 预中断、`getSignal` 优先、30KB 截断、`onUsage` 回传与 >40k 提示、gate 拒绝不执行且不崩、`onProgress` 含异常路径、空 task、嵌套 LLM 抛错收敛、system prompt 追加「## 子代理」、`truncateSubagentResult` 边界）。
> - 验证：`tsc --noEmit` exit 0；`npm test` **763（762 pass + 1 skip + 0 fail）**，31 suites；`npm run build` exit 0；dist 冒烟 `子代理完成（2 步，290 token）：结论：模块结构清晰…`、`usages=[290]`、`phases=["start","end"]`。证据 `spikes/.out/v4-4-1/{subagent,typecheck,full,build,smoke}.txt`。
> - 未接线：本 task 只提供工具定义，注册进 registry、`/cost` 与状态行在 V4-4-2；`src/types.ts` 未动、未加依赖。
> **V4-4-2 证据（会话 99，2026-12-06）**
> - 接线：`src/index.ts` 构造 `createSubagentTool`（`llm: client`、`baseTools`、惰性 `systemPrompt: () => buildTurnSystemPrompt()`、`gate` 一次性赋值、`getSignal: () => currentTurnSignal`、`contextTokens`、`onUsage` 用 `addUsage` 累加 `costTotals`、`onProgress` 驱动控制器），先注册进 `ToolRegistry` 再用 `HookedToolRegistry` 包一层——**子代理内部工具走未包装的 baseTools（不触发 Hook），子代理本身仍是普通工具（受 Hook 与权限闸约束）**；`runTurn` 在 `finally` 清空 `currentTurnSignal`，Esc 取消主循环时子代理一起停。
> - 新增 `src/ui/subagent-status.ts`（`SUBAGENT_STATUS_TEXT="子代理运行中…"`、`start/end/clear/subscribe/current`，幂等、退订安全）；`App.tsx` 加 `subagentStatus` prop + 订阅 effect + 状态行分支（优先级：审批 > 压缩 > 子代理 > 命令 > 工具 > 生成 > 排队 > 就绪）；`start-tui.tsx` 透传。`src/agent/loop.ts` 导出 `addUsage(total, delta)` 供入口与子代理回传共用。
> - 测试：新增 `tests/subagent-status.test.ts` 8 例（start/end 幂等与通知数、退订、clear、文案、`addUsage` 不可变累加、onUsage 回传、失败时 onProgress 仍以 end 收尾、`readOnly:true`）；`tests/config.test.ts` 的 TUI 工具数从 6 改 7 并断言 `subagent` 在列。
> - 验证：`tsc --noEmit` exit 0；`npm test` **771（770 pass + 1 skip + 0 fail）**，31 suites；`npm run build` exit 0；dist 冒烟 `running=true text=子代理运行中…`、`totals={"promptTokens":11,…}`、`promptCalls=1`、`notifications=2`。证据 `spikes/.out/v4-4-2/{typecheck,subagent-status,config-test,full,build,smoke}.txt`。
> - 未覆盖：真 TUI 里子代理的进度/成本（B 级手工，需真实 API）。
> - 补充（同日）：`/cost` 增「其中子代理：输入 X / 输出 Y token（合计 Z）」一行（`CostSnapshot.subagent`，为 0 时不显示）；标题文案由「本次运行」改为「本会话累计」以对齐 V3-2-3 的会话级口径；`tests/cost.test.ts` 增至 17 例（明细行、0 不显示、≈）；全量 **774（773 pass + 1 skip + 0 fail）**。
> **V4-4-3 证据（会话 100，2026-12-06）**
> - A 级回归（真实执行，证据 `spikes/.out/v4-4-3/`）：`tsc --noEmit` exit 0；10 个定向测试文件 **195/195**；`npm test` **774（773 pass + 1 skip + 0 fail）**，31 suites；`npm run build` exit 0；`git diff v0.3.0 -- src/types.ts` **0 行**；依赖 runtime 4 / dev 4；`npm pack --dry-run` → `mewagent-0.3.0.tgz`，129 files / 248.0 kB。
> - 产出 `docs/v0.4/acceptance/v0.4-s3.md`（A 级 8 项、S3 能力对照 9 条、失败路径、B 级 5 项待用户、费用 $0、风险 4 条、结论允许 tag）。
> - 打本地 annotated tag `v0.4-s3`（指向本次验收提交）；`STATUS.md` 更新为「V4-4-3 完成，下一步 V4-5-1」；`HANDOFF.md` 记会话 100。
> - 说明：首次执行时 `docs/v0.4/acceptance/v0.4-s3.md` 实际未落盘（脚本报错被忽略），本次重新按真实证据编写，数字全部来自 `spikes/.out/v4-4-3/`。
> - 未覆盖：真 TUI 的子代理任务、审批、Esc 与 `/cost` 增量（B 级手工，需真实 API）。
## V4-5 · Plan 模式（1.5–2 天）

| ID | 任务 | 产物 | 验收要点 | 估时 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| V4-5-1 | 控制器、prompt 与命令 | 新增 `src/agent/plan-mode.ts`；改 `src/agent/prompt.ts`、`src/ui/commands.ts`（`/plan`）、`src/ui/App.tsx`（状态行）；`tests/plan-mode.test.ts` | `/plan` 切换、`/plan on|off` 生效；生成中被 `BUSY_SLASH_MESSAGE` 拒绝；prompt 含「## 计划模式」且无计划模式时与 v0.3 一致；状态行后缀正确 | 1 天 | V4-4-3 | done |
| V4-5-2 | 权限闸包装 | 改 `src/index.ts`（`gate` 包装）；`tests/plan-mode-gate.test.ts` | 计划模式下 write/edit/bash 被拒且原因可操作；read/glob/grep/subagent 放行；未知工具仍走原 gate 提示；退出计划模式后恢复；不弹审批 | 1 天 | V4-5-1 | done |
| V4-5-3 | 阶段验收与 tag `v0.4-s4` | `docs/v0.4/acceptance/v0.4-s4.md`；tag `v0.4-s4` | testing §4「v0.4-s4」全绿；B 级"让模型改文件被拒"手工记录；状态行与 prompt 目测；全量无回归 | 0.5 天 | V4-5-2 | done |

> **V4-5-1 证据（会话 101，2026-12-08）**
> - 新增 `src/agent/plan-mode.ts`：`createPlanModeController(initial=false)` 提供 `current/set/toggle/subscribe`（纯状态、`Set` 订阅、同值不通知、退订幂等）；常量 `PLAN_MODE_STATUS_SUFFIX="[计划模式]"`、`PLAN_MODE_SECTION_TITLE="## 计划模式"`。计划模式按"本次运行"生效，不写会话文件。
> - `src/agent/prompt.ts`：`SYSTEM_PROMPT_VERSION` 4；`SystemPromptOptions.planMode?: boolean`；开启时在最后追加「## 计划模式」段（只读调查、先给分步计划与风险/验证、写类工具会被拒绝、等 `/plan` 退出再实现）；关闭/缺省时 prompt 与 v0.4-s3 逐字节一致。
> - `src/ui/commands.ts`：命令表加第 10 条 `plan`；`SlashCommand` 增 `{kind:"plan",args}`；`executeSlash` 支持切换/`on`/`off`/非法参数用法/未接线提示；`SlashContext.planMode`+`setPlanMode`；help、候选、未知命令提示同步。
> - 接线：`src/ui/App.tsx` 新增 `planMode` prop、订阅 effect 与状态行后缀 ` [计划模式]`；`src/ui/start-tui.tsx` 透传；`src/index.ts` 创建控制器、`buildTurnSystemPrompt` 注入 `planMode`、slash 上下文接线并传给 `launchTui`。
> - 测试 `tests/plan-mode.test.ts` **12 例**（控制器 4：默认/set+toggle/同值不通知/退订与多订阅；prompt 2：关闭逐字节一致、开启含段与关键句；命令 6：解析、切换与 on|off、非法参数、未接线、help/候选/未知提示、生成中 `routeSubmit` 拒绝）。同步把 `ui-commands`/`cost`/`commands-compact` 的命令表断言从 9 条改 10 条。
> - 验证：`tsc --noEmit` exit 0；`node --import tsx --test tests/plan-mode.test.ts` 12/12；`npm test` **789（788 pass + 1 skip + 0 fail）**，34 suites；`npm run build` exit 0；dist 冒烟 `planPrompt=true toggled=[true,false]`。证据 `spikes/.out/v4-5-1/{typecheck,unit,full,build,smoke}.txt`。
> - 未完成（留给 V4-5-2）：权限闸包装尚未做，计划模式目前只影响 prompt 与状态行，模型仍可能调用写工具并经真实审批放行。

> **V4-5-2 证据（会话 102，2026-12-08）**
> - `src/agent/plan-mode.ts` 新增 `createPlanModeGate(base, tools, isPlanMode)`：计划模式下按工具定义的 `readOnly` 判定——只读工具与 `subagent` 照旧交给原闸门（保留路径边界/危险命令判定），写类工具直接拒绝，原因含「计划模式」「下一步」「/plan off」与工具名；未知工具交回原闸门保留「未知工具 + 可用工具」提示。拦截发生在 `ask` 之前，**计划模式下审批次数为 0**。
> - `src/index.ts`：TUI 段创建 `planAwareGate` 并传给 `runTurn`；子代理持有的 `permissionGate` 也指向该包装，因此计划模式下子代理内部的写操作同样被拒；headless 不受影响（本就只允许只读工具，也没有 `/plan`）。
> - 新增 `tests/plan-mode-gate.test.ts` **8 例**：关闭时透传、写类三种工具被拒且原闸门未被调用、只读四种放行、原闸门的拒绝原样透传、未知工具回退、退出后恢复、与真实闸门组合时审批 0 且路径越界仍被拒、bash 不进入危险命令判定。
> - 验证：`tsc --noEmit` exit 0；`tests/plan-mode-gate.test.ts` 8/8；`npm test` **797（796 pass + 1 skip + 0 fail）**，35 suites；`npm run build` exit 0；dist 冒烟 `writeDenied=true readAllowed=true asks=0`。证据 `spikes/.out/v4-5-2/{typecheck,unit,full,build,smoke}.txt`。
> - 同步：`docs/v0.4/plan.md` §3.5 与模块表更新（gate 包装放在 `plan-mode.ts` 以便单测，index 只负责接线）。
> - 待 B 级手工：计划模式下让模型改文件，确认模型收到拒绝原因并改为输出计划（V4-5-3 记录）。

> **V4-5-3 证据（会话 103，2026-12-08）**
> - 新增 `docs/v0.4/acceptance/v0.4-s4.md`（A 级 9 项全绿、S4 能力对照 10 条、失败路径 4 条、B 级 6 项 ⏳、费用 $0、风险 5 条、结论：允许打本地 tag `v0.4-s4`）。
> - A 级：`tsc --noEmit` exit 0；定向 6 文件 **111/111**；`npm test` **797（796 pass + 1 skip + 0 fail）**，35 suites；`npm run build` exit 0；`git diff v0.3.0 -- src/types.ts` 0 行；依赖 4/4；`npm pack --dry-run` 131 files / 251.6 kB；dist 冒烟两条通过。证据 `spikes/.out/v4-5-3/{typecheck,suite,full,build,types-diff,deps,pack,smoke-plan-mode,smoke-gate}.txt`。
> - 本地 annotated tag `v0.4-s4` 指向本次验收提交（未推送；gh token 未恢复）。
> - B 级 6 项仍 ⏳ 待用户（核心项：计划模式下让模型改文件被拒并改为输出计划）——不阻塞本地 tag，阻塞 `v0.4.0` 发布。

## V4-6 · 验收与发布（1.5–2 天）

| ID | 任务 | 产物 | 验收要点 | 估时 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| V4-6-1 | v0.4.0 发布 | `docs/v0.4/acceptance/v0.4.0-release.md`、`v0.4.0-final.md`；`CHANGELOG.md` 0.4.0；`package.json`/lock 0.4.0；checklist 44 项；tag `v0.4.0` | testing §4「v0.4.0」全回归绿；`src/types.ts` 与 `v0.3.0` 逐字节一致；依赖数量不变；checklist 全勾（B 级 ⏳ 单列）；tag 指向验收提交；发布后 `npm view` 与干净目录 `npx` 通过（B 级） | 1.5 天 | V4-5-3 | done |

> **计划外任务**：暂无。出现时记在本节末尾，不直接开工。

## 证据

> **V4-0-1 证据（会话 89，2026-12-05）**
> - **文档**：`docs/v0.4/` 六件套（README 70 行 / plan 328 / tasks 59 / testing 233 / playbook 97 / checklist 102）+ `docs/adr/0002-subagent-contract.md`（78 行）、`docs/adr/0003-extension-trust.md`（85 行）。
> - **链接**：8 份文档内相对 `.md` 链接逐条解析 → `bad_links=0`。
> - **索引**：`STATUS.md` 63 行（≤100）改为 v0.4 规划完成口径；根 `README.md` 的 Roadmap / 不做清单 / 文档索引新增 v0.4 与两份 ADR；`AGENTS.md` §0 与 `CLAUDE.md` 的看板/测试指针改指 `docs/v0.4/`；`HANDOFF.md` §1 状态行、§4 新增「v0.4 范围」决策行、§6 看板、§7 会话 89、§8 索引。
> - **范围校验**：`git status --short` 仅 `AGENTS.md`、`CLAUDE.md`、`HANDOFF.md`、`README.md`、`STATUS.md`、`docs/adr/0002*`、`docs/adr/0003*`、`docs/v0.4/`；未改 `src/`、`tests/`、`package.json`，未动 tag，未加依赖。
> - **回归**：`node ./node_modules/typescript/bin/tsc --noEmit` exit 0；`npm test` **665（664 pass + 1 skip + 0 fail）**；`npm run build` exit 0。证据 `spikes/.out/v4-0-1/{typecheck,full,build}.txt`。

> **V4-6-1 证据（会话 104，2026-12-08）**
> - **版本**：`package.json` / `package-lock.json` = 0.4.0；`node dist/index.js --version` → `0.4.0`；`--help` 首行 `mewagent 0.4.0 — 终端里的 AI 编程助手`（顺带修掉过期的「（v0.1）」）。
> - **A 级回归**：`npx tsc --noEmit` exit 0；`npm test` **797（796 pass + 1 skip + 0 fail）**、35 suites；`npm run build` exit 0；`npm pack --dry-run` 131 files / 251.6 kB；`git diff v0.3.0 -- src/types.ts` 0 行；依赖 runtime 4 / dev 4。
> - **测试修正**：`tests/core.test.ts` 版本断言 0.3.0 → 0.4.0（发版同步项，已加注释）。
> - **checklist**：44 项 → 42 ✅ / 2 ⏳（#41 发布、#44 成本对账）；A 级 41 项全绿；§7 发布后 5 项待执行。
> - **文档**：`docs/v0.4/acceptance/v0.4.0-release.md`、`v0.4.0-final.md`、`CHANGELOG.md` 0.4.0 段；`docs/v0.4/` 全部相对链接 `bad_links=0`。
> - **tag**：本地 annotated `v0.4.0` 指向发布提交；`v0.3.0` 未动；未 push。
> - **证据**：`spikes/.out/v4-6-1/{typecheck,full,build,pack,version,help,types-diff,deps,pkg-diff}.txt`。
> - **未覆盖（B 级）**：#44 子代理成本对账、checklist §7 五项。
>
> **V4-6-1 补充证据（会话 105，2026-12-08 · 发布）**
> - 推送：`main` 与 `v0.4-s1~s4`、`v0.4.0` 全部到远端（`8af0aa2` + tag）。
> - npm：Release run `48000725185` 第 3 次尝试成功；`npm view mewagent version` = **0.4.0**，`dist-tags.latest` = 0.4.0，provenance attestation 可查（sigstore `logIndex=4298349295`）。
> - GitHub Release：`v0.4.0` 已创建（自动生成说明，无附件）。
> - 干净目录：`npx --yes mewagent@0.4.0 --mock --print "你好"` exit 0。
> - 过程中修掉 release workflow 的「干燥运行仍会发布」条件 bug，并新增 `-f diagnose=true` OIDC 诊断开关。
