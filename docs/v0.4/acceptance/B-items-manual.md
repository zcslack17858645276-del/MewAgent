# v0.4 B 级手工测试剧本

> 对应清单： [`B-items.md`](B-items.md)（B01–B21）。本剧本覆盖**当前可测但未完成**的项：
> **离线可测**：B08（离线变体）、B09、B11、B06、B12、B17；**需真实 API key**：B05、B10、B13–B16、B03、B04、B08（真机变体）。
> 不可测：B18/B19（V4-5 未开发）、B20/B21（发布后）。
> 每测完一项：把 `B-items.md` 状态列改成 `✅ 通过（YYYY-MM-DD，一句话证据）`，本文档 §3 表也记一行。

## 0. 通用准备

1. 所有命令都在仓库根目录 `D:\workplace\AIAgent\MewCode` 执行。
2. **用 `npm run dev`**（直接跑 `src/`，改完立即生效）；不要用 `npm start`（那是旧 `dist/`）。
3. 离线模式加 `--mock`：**`npm run dev -- --mock`**（`--` 与 `--mock` 之间只能有一个空格；写成 `-- -- mock` 不会开启 mock，会拿真实模型跑）。mock 下模型只会调 `read_file`，足够验证钩子与状态行。
4. TUI 退出：空闲时按 **Ctrl+C**；不要关窗口，否则 `session_end` 可能来不及执行。
5. **配置文件用无 BOM 的 UTF-8**：PowerShell 5.1 的 ``Set-Content -Encoding UTF8`` 会写 UTF-8 BOM，旧版本会报「不是合法 JSON（Unexpected token '…）」；当前版本已能容忍 BOM，但脚本仍建议用：

```powershell
function Save-Utf8NoBom([string]$path, [string]$text) {
  [System.IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding($false)))
}
$json = '{ "hooks": { "before_tool": [ { "command": "node C:/Users/Administrator/.mewcode/hooks/block.mjs", "match": "^read_file$" } ] } }'
Save-Utf8NoBom "$env:USERPROFILE\.mewcode\hooks.json" $json
```

6. 先建好夹具（一次即可，下面脚本可重复执行）：

```powershell
$root = "$env:USERPROFILE\.mewcode"
New-Item -ItemType Directory -Force "$root\hooks" | Out-Null

# 打印型：钩子命中时打印工具名
@'
const payload = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
console.log("[hook] 即将执行 " + payload.tool.name);
'@ | Set-Content -Encoding UTF8 "$root\hooks\before-print.mjs"

# 拦截型：退出码 2（stdout/stderr 只取首行作原因）
@'
process.stdin.resume();
process.stdin.on("end", () => {
  console.error("测试拦截：路径受保护");
  process.exit(2);
});
setTimeout(() => process.exit(2), 100);
'@ | Set-Content -Encoding UTF8 "$root\hooks\block.mjs"

# 慢脚本：1.5s，超时用
@'
setTimeout(() => console.log("[hook] slow done"), 1500);
'@ | Set-Content -Encoding UTF8 "$root\hooks\slow.mjs"

# 会话事件
@'
console.log("[hook] session event");
'@ | Set-Content -Encoding UTF8 "$root\hooks\session.mjs"

Get-ChildItem "$root\hooks" | Select-Object Name
```

> `hooks.json` 里的 `command` 用**正斜杠**路径；`match` 匹配**真实工具名**（`read_file` / `write_file` / `edit_file` / `bash`），不是中文标签。

---

## 1. 离线剧本（无需 API key）

### B08-offline：退出码 2 拦截（用 `read_file` 验证同一代码路径）

1. 写配置：

```powershell
@'
{
  "hooks": {
    "before_tool": [
      { "command": "node C:/Users/Administrator/.mewcode/hooks/block.mjs", "match": "^read_file$", "timeoutMs": 5000 }
    ]
  }
}
'@ | Set-Content -Encoding UTF8 "$env:USERPROFILE\.mewcode\hooks.json"
```

2. `npm run dev -- --mock`，随便发一条消息（mock 第一轮一定调 `read_file README.md`）。

**期望**：历史区出现一行错误色 `Hook 阻止了工具 read_file：测试拦截：路径受保护`；模型收到的是 `Error: Hook 阻止了工具调用 read_file：…`，随后的回答里会提到读取失败。
**失败排查**：没有拦截 → 检查 `hooks.json` 是否在 `C:\Users\Administrator\.mewcode\hooks.json`、`match` 是否写成了 `write_file`、启动时有没有 `Hook：…` 报错提示。若是「工具照常执行」说明退出码不是 2（脚本里 `process.exit(2)`）。

> 真机变体（写文件被拦）见 §2.8。

### B09：钩子超时只告警，工具照常执行

1. 换配置（`timeoutMs` 200，脚本要跑 1.5s）：

```powershell
@'
{
  "hooks": {
    "before_tool": [
      { "command": "node C:/Users/Administrator/.mewcode/hooks/slow.mjs", "match": "^read_file$", "timeoutMs": 200 }
    ]
  }
}
'@ | Set-Content -Encoding UTF8 "$env:USERPROFILE\.mewcode\hooks.json"
```

2. `npm run dev -- --mock`，发一条消息。

**期望**：历史区出现警告 `Hook 告警：…超时，已终止`；**工具照常执行**（模型能读到 README 并回答）。

### B11：`session_start` / `session_end` 可见

1. 换配置：

```powershell
@'
{
  "hooks": {
    "session_start": [ { "command": "node C:/Users/Administrator/.mewcode/hooks/session.mjs" } ],
    "session_end":   [ { "command": "node C:/Users/Administrator/.mewcode/hooks/session.mjs" } ]
  }
}
'@ | Set-Content -Encoding UTF8 "$env:USERPROFILE\.mewcode\hooks.json"
```

2. `npm run dev -- --mock`，等 TUI 起来后按 **Ctrl+C** 退出（空闲态）。

**期望**：启动后与退出后，终端（stderr，可能出现在 TUI 画面上下方的滚动区）各出现一行 `[Hook] [hook] session event`。

### B06：技能状态行（宽/窄、`/clear`）

1. 先把 `hooks.json` 挪走，避免干扰：`Rename-Item "$env:USERPROFILE\.mewcode\hooks.json" "hooks.json.off"`。
2. `npm run dev -- --mock` → `/skill reply-mark`。
3. 看空闲状态行；把终端窗口拖窄到 60 列以下再看；最后 `/clear`。

**期望**：宽屏空闲行右侧 `技能: reply-mark`；窄屏变成短形式 `技能:reply-mark` 且不换行、不叠字；`/clear` 后后缀消失。

### B12：无任何扩展配置时行为不变

1. 把扩展全部挪走：

```powershell
$root = "$env:USERPROFILE\.mewcode"; $bak = "$root\b-items-bak"; New-Item -ItemType Directory -Force $bak | Out-Null
foreach ($n in "commands","skills","hooks","hooks.json") { if (Test-Path "$root\$n") { Move-Item "$root\$n" "$bak\" -Force } }
```

2. `npm run dev -- --mock`：发一条消息，再跑 `/cost`、`/help`。

**期望**：与 v0.3 一致，没有任何 `[Hook]`、没有「技能/命令已忽略」类提示，`/cost` 显示 0。
3. 测完恢复：`foreach ($n in "commands","skills","hooks","hooks.json") { if (Test-Path "$bak\$n") { Move-Item "$bak\$n" "$root\" -Force } }`

### B17：mock 下 `/help` 与 `/cost` 抽查（可选）

`npm run dev -- --mock` → `/help` 应列出九条命令（含 `/skill`、`/compact`、`/mcp`）；`/cost` 全 0 且无「其中子代理」行。

---

## 2. 需要真实 API key 的剧本

> 前提：`.env` 里有可用的 base-url / api-key / model；`npm run dev` 不带 `--mock`。

### B10：headless 的钩子输出进 stderr

1. 配置 `before_tool` 匹配 `read_file`，用 `before-print.mjs`：

```powershell
@'
{
  "hooks": {
    "before_tool": [
      { "command": "node C:/Users/Administrator/.mewcode/hooks/before-print.mjs", "match": "^read_file$", "timeoutMs": 5000 }
    ]
  }
}
'@ | Set-Content -Encoding UTF8 "$env:USERPROFILE\.mewcode\hooks.json"
```

2. 跑：

```powershell
npm run dev -- --print "读 README.md 的第一行，然后原样复述"
```

**期望**：stderr 出现 `[Hook] [hook] 即将执行 read_file`（在输出最前面几行，和 `mewagent …· headless` 一起）。
说明：mock 的 `--print` 走的是「两轮演示」，不会真正执行工具，所以这一项不能用 `--mock`。

### B05：技能正文确实影响回答

1. 确认技能存在：`Get-Content "$env:USERPROFILE\.mewcode\skills\reply-mark\SKILL.md" -Encoding UTF8 | Select-Object -First 3`
2. `npm run dev` → `/skill reply-mark` → 问「用一句话说明这个仓库是做什么的」。

**期望**：回答第一行 `[SKILL-ON]`、最后一行 `[SKILL-OFF]`、无 emoji。

### B13 + B14：真实子代理任务与 `/cost` 增量

1. `npm run dev`，先跑 `/cost` 记下合计（截图或抄数字）。
2. 发：「用 subagent 看 `src/context` 的结构，给我一句话结论」。
3. 观察状态行；等回答完，再跑 `/cost`。

**期望**：
- 历史区出现 `⚙ subagent …` 工具条目；状态行短暂 `子代理运行中：…` 后回到就绪；
- **主历史里没有子代理的流式文本**；
- `/cost` 出现「其中子代理：输入 X / 输出 Y token（合计 Z）」，两次数值差额能对上。

### B15：子代理写文件触发主会话审批

1. 发：「用 subagent 在 `demo/` 下新建 `b15.txt`，内容写 ok；如果被拒绝就说明原因」。
2. 观察是否弹出**主会话**的审批提示（`write_file`）。

**期望**：审批提示出现在主会话；选 `n` 拒绝后，子代理收到失败原因并在回答里说明；再试一次选 `y` 能成功写文件。

### B16：Esc 中断子代理

1. 再发一个稍长的子代理任务（例如「用 subagent 逐个读 `src/` 下所有模块并总结」）。
2. 子代理运行中按 **Esc**。

**期望**：状态行立即清除、出现中断提示；主历史保留已产生内容；没有挂起进程（可在终端另开一个窗口看 `Get-Process node`）。

### B03：`/compact` 期间的三重保护

1. 先聊 **4 轮**短对话（每轮一句话即可，「你好」「1+1 等于几」这类都行）——`/compact` 至少需要超过 2 轮的早期对话。
2. 输入 `/compact` 回车；看到状态行变成 `正在执行命令… Esc 取消` 后，**立刻**依次做：
   - 输入一句普通消息并回车（应进入排队，显示「排队中」类提示）；
   - 输入 `/compact` 再回车（应提示 `生成中不能执行命令：请先按 Esc 中断当前回答，再输入 …`）；
   - 输入 `/clear` 再回车（同上被拒）。
3. 等压缩结束、排队消息执行完，再 `/cost` 或看历史。

**期望**：普通消息没丢（压缩结束后被发送）；两条 slash 都被拒绝；最终历史 = 压缩结果 + 排队消息的问答；**没有**「历史已变化，已丢弃」提示（那只会出现在结果真的过期时）。

### B04：`/compact` 期间 Esc 取消

1. 再聊 4 轮，输入 `/compact`，等状态行出现 `正在执行命令… Esc 取消`。
2. 按 **Esc**。

**期望**：状态行回就绪；提示 `已取消；历史未改变。`；历史**逐字节不变**（压缩前问的问题和回答都还在，且没有摘要条目）。

### B08-real：写文件被拦截（真机）

1. 把配置换成写文件拦截：

```powershell
@'
{
  "hooks": {
    "before_tool": [
      { "command": "node C:/Users/Administrator/.mewcode/hooks/block.mjs", "match": "^(write_file|edit_file)$", "timeoutMs": 5000 }
    ]
  }
}
'@ | Set-Content -Encoding UTF8 "$env:USERPROFILE\.mewcode\hooks.json"
```

2. `npm run dev` → 「在仓库根目录创建 `demo/b08.txt`，内容写 ok」。

**期望**：审批通过后，历史区出现 `Hook 阻止了工具 write_file：测试拦截：路径受保护`；**文件不存在**（`Test-Path demo\b08.txt` → `False`）；模型说明被钩子拦截。

---

## 3. 结果记录表（测完把状态同步到 `B-items.md`）

| ID | 结果 | 日期 | 证据（一句话/截图文件名） |
|---|---|---|---|
| B03 |  |  |  |
| B04 |  |  |  |
| B05 |  |  |  |
| B06 |  |  |  |
| B08 |  |  |  |
| B09 |  |  |  |
| B10 |  |  |  |
| B11 |  |  |  |
| B12 |  |  |  |
| B13 |  |  |  |
| B14 |  |  |  |
| B15 |  |  |  |
| B16 |  |  |  |
| B17 |  |  |  |

## 4. 清理

```powershell
$root = "$env:USERPROFILE\.mewcode"
Remove-Item -Recurse -Force "$root\hooks" -ErrorAction SilentlyContinue
Remove-Item -Force "$root\hooks.json" -ErrorAction SilentlyContinue
Remove-Item -Force "$root\hooks.json.off" -ErrorAction SilentlyContinue
# 命令/技能夹具可保留（B05/B06 还要用）；确认无用再删：
# Remove-Item -Recurse -Force "$root\commands","$root\skills"
Remove-Item -Recurse -Force "D:\workplace\AIAgent\MewCode\demo\b08.txt" -ErrorAction SilentlyContinue
```

## 5. 常见失败

| 现象 | 原因 | 处理 |
|---|---|---|
| 钩子完全不触发 | `match` 用了中文标签或 `write`/`edit` | 改成 `read_file` / `write_file` / `edit_file` / `bash` |
| 启动时提示「不是合法 JSON（Unexpected token '…）」 | `hooks.json` 带 UTF-8 BOM（PowerShell 5.1 `Set-Content -Encoding UTF8` 造成的） | 旧版本换无 BOM 写法（§0 第 5 条）；当前版本已能容忍 BOM |
| 显示「MewAgent 0.3.0 · 模型 deepseek-flash」并真实回答 | 命令写成了 `npm run dev -- -- mock`（多一个空格），mock 未开启 | 严格写 `npm run dev -- --mock` |
| mock 下模型没有调 `read_file` | 会话恢复后模型自己回答了（mock 语义受上下文影响） | 加 `--new`：`npm run dev -- --mock --new` |
| 启动时提示 `Hook：… 解析失败` | `hooks.json` 语法或字段名错 | 用本文档的模板覆盖；`event` 名只能是 `session_start`/`before_tool`/`after_tool`/`session_end` |
| 拦截不生效 | 脚本退出码不是 2 | `process.exit(2)`；`exit 1` 只会告警 |
| `/compact` 提示「没有可压缩的早期对话」 | 轮数不够（需要 >2 轮） | 多聊两轮再试 |
| 子代理没有任何输出 | 模型没调用 `subagent` 工具 | 明确说「调用 subagent 工具」；确认 `/help` 里有 `/skill` 等九条命令 |
| `/cost` 无「其中子代理」 | 子代理没跑，或跑在旧进程里（`npm run dev` 不热更） | 重启 `npm run dev` 再试 |
