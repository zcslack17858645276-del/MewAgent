# v0.4 B 级手工项总表（唯一权威清单）

> 用途：把散落在 `docs/v0.4/testing.md` 各 task 小节、`§5 汇总` 和三份阶段验收记录里的 B 级手工项，**去重后收成一张表**。
> 规则（与 `testing.md` §4 一致）：**A 级失败阻塞 tag；B 级未完成不阻塞本地 tag，但阻塞 `v0.4.0` 的 npm 发布。**
> 状态约定：`⏳ 待用户` / `✅ 通过（日期 + 证据一句话）` / `⚠️ 待补记录`（测过但没留证据）/ `— 不适用`。
> 完成后：改本文档状态列，并在对应 `acceptance/v0.4-sX.md` §2 补一行结果；`v0.4.0` 发布前要求除 B20/B21 外全部 `✅`。
> **逐步操作剧本见 [`B-items-manual.md`](B-items-manual.md)**：离线可测项（B06/B08-离线/B09/B11/B12/B17）与需真实 API 的项（B03/B04/B05/B08-真机/B10/B13–B16）分节，含夹具脚本、期望输出与失败排查。

## 0. 已就绪的夹具（用户级，位于 `C:\Users\Administrator\.mewcode`）

| 夹具 | 路径 | 用途 |
|---|---|---|
| 自定义命令 ×2 | `commands/review.md`、`commands/args-probe.md` | B01、B02 |
| 技能 | `skills/reply-mark/SKILL.md` | B05、B06 |
| Hook 脚本 | `hooks.json` + `hooks/before-write.mjs`（**当前已清理，需按 B07 重建**） | B07–B11 |
| 项目级开关 | `<repo>\.mewcode\` 下各目录 | B12 |

> 清理命令（测完不想留）：`Remove-Item -Recurse -Force "$env:USERPROFILE\.mewcode\commands","$env:USERPROFILE\.mewcode\skills","$env:USERPROFILE\.mewcode\hooks.json","$env:USERPROFILE\.mewcode\hooks"`

## 1. S1 阶段（命令 + Skill）：tag `v0.4-s1` 已打，B 级尚未收口

| ID | 前置 | 操作 | 通过标准 | 状态 |
|---|---|---|---|---|
| B01 | `commands/review.md`、`args-probe.md` 存在 | `npm run dev` → 输入 `/help`；再输入 `/rev` 按 **Tab** | 命令列表含 `review` 与其描述；Tab 补全出 `/review` | ✅ 用户口述 2026-12-06（未记录证据行） |
| B02 | 同上 | 输入 `/review README` 回车 | 历史区出现展开后的消息（含 `README`），模型据此回答 | ✅ 用户口述 2026-12-06 |
| B03 | 一段长会话（≥6 轮） | `/compact` → 出现「正在执行命令…」时**快速**输入一条普通消息并回车；再敲 `/compact`；再敲 `/clear` | 普通消息进排队；两条 slash 都提示「正在执行命令…」；压缩结束后历史 = 压缩结果 + 排队消息，**不丢消息、不跨会话写入** | ⏳ 待用户 |
| B04 | 同上 | `/compact` 期间按 `Esc`（或 `Ctrl+C`） | 状态行回就绪；历史逐字节不变；提示「已取消；历史未改变。」 | ⏳ 待用户 |
| B05 | `skills/reply-mark/SKILL.md` | `/skill reply-mark` 激活 → 问任意问题 | 回答首行 `[SKILL-ON]`、末行 `[SKILL-OFF]`、无 emoji | ⚠️ 待补记录（夹具已加载，未记录具体回答） |
| B06 | 同上 | 激活后看空闲状态行；把终端缩到 <60 列再看；`/clear` | 宽屏「技能: reply-mark」；窄屏不换行不叠字；`/clear` 后后缀消失 | ⚠️ 待补记录 |

## 2. S2 阶段（Hook）：tag `v0.4-s2` 已打

| ID | 前置 | 操作 | 通过标准 | 状态 |
|---|---|---|---|---|
| B07 | `hooks.json` + `hooks/before-write.mjs` | 让模型写一个文件 | 历史区出现 `Hook before_tool：…`，随后写文件成功 | ✅ 2026-12-06（真 TUI，`hook-demo2.txt`） |
| B08 | `hooks.json` 指向一个 `process.exit(2)` 的脚本 | 让模型写文件 | 历史区红色 `Hook 阻止了工具调用 write_file：<原因>`；**文件未创建** | ⏳ 待用户 |
| B09 | `timeoutMs: 200` + 脚本 `await sleep(1000)` | 让模型写文件 | 出现超时告警，工具**照常执行**并成功 | ⏳ 待用户 |
| B10 | 任意 before 脚本 | headless 跑一次带工具调用的任务（需 API key；或先 `bash` 跑 `echo`） | **stderr** 出现 `[Hook] …` 一行 | ⏳ 待用户 |
| B11 | `session_start`/`session_end` 各配一个打印脚本 | 启动 → 退出 | 启动后与退出后各看到一行 | ⏳ 待用户 |
| B12 | 清空/改名所有扩展目录，取消 `MEWCODE_PROJECT_*` | 日常一轮对话（工具 + `/cost` + `/mcp`） | 行为与 v0.3 一致，无错误条、无额外 spawn | ⏳ 待用户 |

**B07 夹具模板**（重建用，注意 `match` 匹配真实工具名 `write_file`/`edit_file`）：

```json
// C:\Users\Administrator\.mewcode\hooks.json
{ "hooks": { "before_tool": [ { "command": "node C:/Users/Administrator/.mewcode/hooks/before-write.mjs", "match": "^(write_file|edit_file)$", "timeoutMs": 5000 } ] } }
```

```js
// C:\Users\Administrator\.mewcode\hooks\before-write.mjs
console.log("[hook] 即将执行 " + JSON.parse(require("node:fs").readFileSync(0, "utf8")).tool.name);
```

## 3. S3 阶段（SubAgent）：tag `v0.4-s3` 已打，**当前主要缺口在这里**

| ID | 前置 | 操作 | 通过标准 | 状态 |
|---|---|---|---|---|
| B13 | 真实 API key | 让模型：「用 subagent 看 `src/context` 的结构并给一句话结论」 | 历史区出现 `⚙ subagent <描述>`；状态行短暂「子代理运行中…」后回就绪；**主历史不出现子代理流式文本** | ⏳ 待用户 |
| B14 | 同上 | 调用前后各跑一次 `/cost` | 出现「其中子代理：输入 X / 输出 Y」，且合计增加量与差值对得上 | ⏳ 待用户 |
| B15 | 同上 | 让子代理写文件（「用 subagent 在 demo 下建 a.txt」） | 审批提示来自**主会话**；拒绝后子代理收到失败原因并收敛 | ⏳ 待用户 |
| B16 | 同上 | 子代理运行中按 `Esc` | 状态行清除；主历史保留已产生内容；无挂起进程 | ⏳ 待用户 |
| B17 | 无 key 也可 | `npm run dev -- --mock` → `/help`、`/cost` | 九条命令齐全、无异常；子代理工具已注册（mock 下不真正调用） | ⏳ 待用户（可选） |

## 4. S4 阶段（Plan 模式）：**尚未开发**，先留位

| ID | 前置 | 操作 | 通过标准 | 状态 |
|---|---|---|---|---|
| B18 | 真实 API | `/plan on` → 让模型改文件 | 拒绝原因含「计划模式」与「下一步」；模型改为输出计划文本 | ✅ 2026-12-08（用户真实 API 复验通过） |
| B19 | 同上 | `/plan off` → 同一请求 | 正常弹权限审批，批准后文件写出 | ✅ 2026-12-08（用户真实 API 复验通过） |

## 5. 发布后（v0.4.0）

| ID | 前置 | 操作 | 通过标准 | 状态 |
|---|---|---|---|---|
| B20 | npm Trusted Publisher 已配置 + tag 推送 | `gh run rerun <id> --failed` 或 `gh workflow run release.yml -f publish=true` | `npm view mewagent version` = `0.4.0` | — 未到阶段 |
| B21 | B20 通过 | 干净目录 `npx mewagent@0.4.0 --mock --print "你好"` | 正常输出两轮 mock | — 未到阶段 |

## 6. 建议执行顺序（省时间）

1. **B08 + B09**（Hook 两个失败路径，约 5 分钟，无需 API key 也能用 mock 之外的直接工具触发）。
2. **B13 → B16**（子代理四项，需要 API key，约 15 分钟；B13 顺手就能看 B14）。
3. **B03 + B04**（`/compact` 竞态与取消，需长会话，约 10 分钟）。
4. **B05 + B06**（技能，2 分钟）、**B10–B12**（headless / 会话事件 / 无扩展回归，约 10 分钟）。
5. **B20/B21** 等发布（B18/B19 已由用户在真实 API 下验收通过）。
