# v0.3-s2 B 级手工验收剧本（对话脚本）

> 用途：把 `docs/v0.3/acceptance/v0.3-s2.md` §2.2–2.6 的手工项变成「照着敲就行」的剧本。
> 前提：仓库目录 `D:\workplace\AIAgent\MewCode`；PowerShell 5.1（或 Windows Terminal）；已配置好真实 API（`.env` 或环境变量 `MEWCODE_BASE_URL` / `MEWCODE_API_KEY` / `MEWCODE_MODEL`）。
> 每节都写了「怎么敲 → 应该看到什么 → 通过标准 → 记录什么」。四项全过就把结果回填到 `v0.3-s2.md` §2 的 ⏳ 处。

---

## 0. 通用：先让 `/cost` 显示金额（对应 §2.2）

`/cost` 只显示 token 是因为没配单价。金额需要**两个**变量同时存在才计算（美元 / 百万 token）：

```powershell
# 在当前 PowerShell 窗口里设置（只影响本窗口）
$env:MEWCODE_PRICE_INPUT  = "0.28"
$env:MEWCODE_PRICE_OUTPUT = "0.42"

npm run dev
```

开一个会话，随便问一句（例如「用一句话介绍这个项目」），然后输入 `/cost`。应该看到：

```text
成本统计（本次运行）：
输入 1234 / 输出 56 token（含 0 轮估算）
合计 1290 token
金额：约 $0.0004（按 MEWCODE_PRICE_INPUT=$0.28/百万、MEWCODE_PRICE_OUTPUT=$0.42/百万 计）
```

- 通过标准：出现「金额：约 $…」这一行，且数字随对话增长。
- 只想看提示：只设其中一个（比如只设 `MEWCODE_PRICE_INPUT`），`/cost` 会提示「缺少 MEWCODE_PRICE_OUTPUT」。
- 说明：这里填的 0.28 / 0.42 是 DeepSeek `deepseek-chat`（V3.2-Exp）的缓存未命中输入价与输出价，仅作演示；`MEWCODE_PRICE_INPUT` 无法区分缓存命中价，所以金额是**偏保守的估算**，最终以供应商账单为准。
- 记录：`金额约 $______，token 输入 ___ / 输出 ___`。

---

## 1. 长会话压缩 + 状态行 + Esc（对应 §2.3）

思路：把上下文预算调得很小（`MEWCODE_CONTEXT_TOKENS`），几轮对话就会触发压缩；压缩要调一次模型写摘要，通常够你看到状态行并按 Esc。

先说明预算怎么算：实际预算 = `MEWCODE_CONTEXT_TOKENS × 0.75`；系统提示词本身约 1300 token（中文按 1.1 token/字估算），压缩又会保留最近 2 轮原文，所以**至少要聊到第 3–4 轮**才会真正压掉内容，设得太小只会「看起来在压缩但没有任何可压的轮次」。

```powershell
$env:MEWCODE_CONTEXT_TOKENS = "2200"
npm run dev
```

然后依次输入下面三句（每句等回复完再发下一句）：

```text
第一句：记住一个暗号：蓝鲸七号。请只回答「收到」。
第二句：再记一个：红杉三号。请只回答「收到」。
第三句：把刚才两个暗号按顺序复述出来。
```

- 发第三句时（或第四句，取决于回复长度），应该先看到状态行变成：`正在压缩上下文（Esc 取消）`（可能一闪而过；压缩慢时会停留 1–3 秒）。
- 如果一直没出现：说明估算还没超预算——把 `MEWCODE_CONTEXT_TOKENS` 往下调 400 再重开，或者多聊两轮；反之如果一开局就显示「最新一轮超预算，已截断内容」，说明系统提示词就超了，把它往上调 400。
- 压缩成功后，历史区会出现一行信息（大致）：`已压缩 1 轮（摘要 1 轮，≈xxx token 已释放；保留最近 2 轮）`。
- 通过标准 A：第三句的回复能说出「蓝鲸七号、红杉三号」——说明摘要保住了早期信息。
- 通过标准 B：状态行出现时按 `Esc`，本轮立即中止、回到 `就绪`，历史区**没有**半截摘要，也没有重复文本；再发一句普通问题仍能正常回答。

想更从容地看到状态行：把摘要超时调大，让压缩那一步慢一点（只影响本窗口）：

```powershell
$env:MEWCODE_CONTEXT_TOKENS      = "1800"
$env:MEWCODE_SUMMARY_TIMEOUT_MS  = "60000"
```

- 记录：`是否看到状态行：是/否；Esc 后是否干净：是/否；摘要后暗号是否保留：是/否`。

---

## 2. `/compact` `/init` `/memory` 手工（对应 §2.4）

先清掉预算，用默认上下文启动（否则每一步都在自动压缩，手工 `/compact` 不容易看出差别）：

```powershell
Remove-Item Env:MEWCODE_CONTEXT_TOKENS -ErrorAction SilentlyContinue
npm run dev
```

### 2.1 `/compact`

先聊 3–4 轮（内容随意，例如让它列三个 Git 常用命令、再解释其中一个），然后输入：

```text
/compact
```

应看到（大致）：

```text
已手动压缩上下文：汇总 2 轮（丢弃 0 轮），保留最近 2 轮原文。
≈1500 → ≈700 token（释放 ≈800 token）。
之后每轮都会带上这段摘要；会话文件里仍保留完整历史。
```

- 通过标准：命令本身**不进消息历史**（历史区只有这条结果）；紧接着问「刚才我问过什么？」模型仍能说出更早的内容。
- 再开一个新会话（`/clear`）输入 `/compact`：应提示无可压缩的历史且不报错。

### 2.2 `/init`

```text
/init
```

应看到：

```text
已生成项目记忆：D:\workplace\AIAgent\MewCode\.mewcode\memory.md
其中 4 条建议来自项目里已有的 package.json / README，请按实际情况补全。
之后每轮对话前都会注入；随时编辑该文件即可生效。
```

- 检查生成的文件：四节标题（项目简介 / 技术栈 / 约定 / 禁区）+ `<!-- 待填写 -->` 占位 + 3–5 条建议。
- 立刻再执行一次 `/init`：应提示「项目记忆已存在：… 未覆盖」。
- 通过标准：不覆盖已有文件；重复执行不报错。

### 2.3 `/memory`

```text
/memory
```

应看到（大致）：

```text
记忆注入：已开启
项目级：D:\workplace\AIAgent\MewCode\.mewcode\memory.md（1234 字符）
用户级：C:\Users\<你>\.mewcode\memory.md（未找到）
合计：1234 字符
```

- 通过标准：两个来源路径都列出来；有截断时带「已截断」；`MEWCODE_MEMORY=0` 时显示「已关闭」并说明恢复方法。
- 记录：三命令的输出各贴一行。

---

## 3. `memory.md` 注入可见（对应 §2.5）

```powershell
Remove-Item Env:MEWCODE_MEMORY -ErrorAction SilentlyContinue
npm run dev
```

先写约定（可以直接在 TUI 里让它改，也可以自己编辑文件）：

```text
请把这条写进 .mewcode/memory.md 的「约定」一节：本项目使用 npm，不要使用 pnpm。
```

退出（`/exit` 或 Ctrl+C），重新 `npm run dev`，然后新会话直接问：

```text
这个项目用哪个包管理器？只按项目约定回答。
```

- 通过标准：回答提到 **npm**（而不是 pnpm）。
- 反证：`$env:MEWCODE_MEMORY = "0"; npm run dev` 后再问同一句，回答不应引用该约定；`/memory` 显示「已关闭」。
- 记录：`注入前回答：____；注入后回答：____；关闭后回答：____`。

---

## 4. 三种宽度 + `Ctrl+O`（对应 §2.6）

```powershell
Remove-Item Env:NO_COLOR -ErrorAction SilentlyContinue   # 本机 shell 默认 NO_COLOR=1，会强制 plain
$env:MEWCODE_THEME = "default"
npm run dev
```

1. 让模型输出一段带标题、列表、代码块的内容，例如：

   ```text
   用 markdown 写一份 5 行的 TypeScript 小抄：一个标题、一个列表、一个代码块。
   ```

2. 把 Windows Terminal 窗口拖到大约 **120 列 → 80 列 → 40 列**，每种宽度下观察上一步的内容与第二段回复。
   - 通过标准：中文不叠字、代码块边框不错位、状态行不自己折成两行（40 列时会切换成短提示）。
3. 让工具产生 >8 行输出，例如：

   ```text
   用 bash 工具执行 git log --oneline -30，把结果给我看。
   ```

   - 通过标准：历史区只显示前 3 行 + `…（共 N 行，Ctrl+O 展开）`。
4. 按 `Ctrl+O`：最近一条工具输出展开为全文，提示变成「Ctrl+O 折叠」；再按一次收起。输入框仍可正常打字（焦点不受影响）。
5. 回到 80 列按 `Ctrl+O` 多次，确认不会打乱布局、不会丢历史。
6. 记录：`120/80/40 列是否正常：____；Ctrl+O 展开/收起：____（次数）`。

---

## 5. 完成后回填

把四节记录写进 `docs/v0.3/acceptance/v0.3-s2.md` §2.2–2.6（把 ⏳ 换成 ✅ 或 ❌ + 一句话证据），并同步 `docs/v0.3/checklist.md` 的 #8、#9、#20、#39、#44。若某项失败，附上屏幕文字与当时的环境变量，不要只写「不行」。
