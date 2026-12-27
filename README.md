# MewAgent

> 终端里的个人版 CLI Coding Agent：和模型对话，让它读你的仓库、改文件、跑命令——每条写操作都先问过你。

MewAgent 是一个类 Claude Code 的命令行编程助手，用 TypeScript + [Ink](https://github.com/vadimdemedes/ink) 写成。v0.2.0 在 v0.1 的「对话 → 调工具 → 看结果 → 继续对话」闭环之上，新增 LLM 摘要压缩、多会话管理、Slash 命令、MCP 工具接入；v0.3.0 补上网络重试、真实 token 成本、跨会话记忆、TUI 打磨与 MCP 远程传输，并发布到 npm（`npx mewagent` 即可试用）。

- 运行环境：Windows Terminal + Node.js ≥ 22（macOS / Linux 也可用，CI 在 Ubuntu 上跑）
- 模型：任意 OpenAI 兼容的 `/chat/completions`（DeepSeek、OpenAI、GLM、MiniMax、OpenRouter 等）
- 状态：**v0.3.0**（MIT）；个人自用项目，按「够用就好」推进。安装方式见下方「安装」

**导航**：特性 · 安装 · 快速开始 · 配置 · MCP 工具 · 命令与参数 · 架构 · 工具 · 加工具教程 · 权限与安全 · 会话与上下文压缩 · 测试 · 已知限制 · License

---

## 特性

- **对话式编程**：流式输出，边生成边显示；Esc 中断当前请求，Ctrl+C 退出。
- **6 个内置工具**：`read_file`、`write_file`、`edit_file`、`glob`、`grep`、`bash`，覆盖读、写、找、搜、跑。
- **写操作先审批**：交互模式下每次写文件/执行命令都弹 `y / a / n`；危险命令（如 `rm -rf /`）直接硬拦，不询问。
- **edit 显示红绿 diff**：`edit_file` 成功后显示带行号的 unified diff（删除红、新增绿），不只给一句“已替换”。
- **多会话（v0.2）**：会话存 `.mewcode/sessions/<id>.json`，`--list` 列出、`--resume [id]` 恢复（无 id 进入 ↑↓ 选择器）、`--new` 新建；索引损坏可扫描重建，v0.1 会话文件自动迁移并保留 `.bak`。
- **LLM 摘要压缩（v0.2）**：超出预算时把旧轮滚动合并成结构化摘要（目标/约束/决策/文件/待办），保留最近 2 轮原文；摘要失败自动回退整轮丢弃、不中断本轮。
- **统一的错误说明**：网络、HTTP、工具、权限、超步数错误都带“发生了什么 + 下一步怎么办”。
- **两种入口**：交互 TUI，或 `--print` headless（便于脚本化/CI）；`--mock` 可完全离线跑通。
- **工作区边界**：所有文件工具限制在 `--workspace` 内，拒绝 `../`、越界绝对路径、`%VAR%`、`~`、盘符相对路径与 junction 逃逸。
- **Slash 命令**：`/help`、`/clear`、`/model`、`/cost`、`/compact`、`/init`、`/memory`、`/mcp`；输入 `/` 出现候选，↑↓ 选择、Tab/Enter 补全；命令只写历史区、不发给模型；生成中会拒绝并提示先按 Esc。
- **MCP 工具（v0.2 stdio / v0.3 远程）**：读取 `.mewcode/mcp.json`，stdio server 与远程 server（SSE / Streamable HTTP）都支持，工具名 `mcp__<server>__<tool>`；`headers` 支持 `${ENV}` 引用且 `/mcp` 只显示变量名；默认走审批、`trustReadOnly` 默认关、单 server 失败不影响其它工具。
- **网络重试（v0.3）**：5xx、429、连接重置等自动指数退避重试（默认 3 次，429 遵循 `Retry-After`）；**只在收到第一个字之前重试**，已显示的内容不会重复；Esc 可随时中断。
- **真实用量与成本（v0.3）**：解析供应商返回的 `usage`，供应商不给时按字符估算并标注 `≈`；`/cost` 显示本会话输入/输出/累计 token、估算轮次，配置单价后显示金额；会话文件记录用量，`--resume` 后继续累计。
- **跨会话记忆（v0.3）**：`<工作区>/.mewcode/memory.md` 与 `~/.mewcode/memory.md` 按序注入 system prompt 的「项目约定」，单文件 4KB 上限并截断提示；`MEWCODE_MEMORY=0` 完全关闭；`/init` 生成四节模板。
- **TUI 打磨（v0.3）**：行级 Markdown 渲染（标题/列表/引用/代码块/行内 code）、工具输出 >8 行默认折叠且 `Ctrl+O` 展开、`MEWCODE_THEME=plain` 与 `NO_COLOR` 去色、窗口 resize 自适应。
- **npm 发布（v0.2 起）**：`npx mewagent` 零安装体验；v0.3 起用 Trusted Publishing + provenance 自动发布；MIT 许可。

## 环境要求

| 项 | 要求 |
| --- | --- |
| Node.js | **≥ 22（推荐）**；开发机实测 v26.7.0。低于 20.12 的 Node 缺少 `process.loadEnvFile`，程序会自动退回内置 `.env` 解析（已兜底，`--mock` 可跑），但未做完整兼容验证，建议升级到 Node 22 LTS |
| npm | 随 Node 提供 |
| 终端 | **Windows 建议 Windows Terminal**（cmd / 旧版 PowerShell 窗口的 TUI 观感与中文输入体验较差） |
| 真实 API | 任意 OpenAI 兼容的 `/chat/completions` 端点与 API key |
| 网络 | 国内环境：npm 可用 npmmirror 镜像；访问 GitHub 通常需要代理 |
| git | 仅"从 GitHub 一行安装"需要（脚本用它拉取源码；无 git 时脚本会退回下载 zip/tar.gz）；用源码开发时本来就需要 |

> 中文输入法提示：在 Windows Terminal + 微软拼音下可正常输入中文（候选框位置略有偏移，可接受）。详见 `spikes/RESULT.md`。

## 安装

### 方式 A：npm（v0.2 起，推荐）

```bash
npx mewagent --version          # 零安装试用
npm install -g mewagent         # 或全局安装
mewagent --setup                # 首次运行：base-url / 模型 / API key 三步向导
npx mewagent --mock --print "你好"   # 没有 API key 也能验证安装
```

- 升级 `npm install -g mewagent@latest`；卸载 `npm uninstall -g mewagent`。
- 需要 Node ≥ 22；国内网络可先设置 `HTTP_PROXY`/`HTTPS_PROXY`（见「环境要求」）。
- 只想离线玩：`npx mewagent --mock`。

### 方式 B：一键安装脚本（从 GitHub 拉取源码）

如果你只是想用、不打算改代码，可以用一行安装脚本（会检查 Node ≥ 22、下载源码、安装依赖、构建并全局安装）：

**Windows（PowerShell）**

```powershell
irm https://raw.githubusercontent.com/zcslack17858645276-del/MewAgent/main/scripts/install.ps1 | iex
```

**macOS / Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/zcslack17858645276-del/MewAgent/main/scripts/install.sh | bash
```

脚本最后会打印 `mewagent --version` 供确认。装好后任意目录：

```bash
mewagent --version        # 0.3.0
mewagent                  # 首次运行弹出配置向导：base-url / 模型 / API key
mewagent --mock --print "你好"   # 没有 API key 也能先验证安装
```

- **升级**：重新执行同一条安装命令（会重新拉取 main 并构建）；卸载：`npm uninstall -g mewagent`。
- **权限**：如果当前账号没有全局目录（如 `/usr/local`、`C:\Program Files` 级 npm prefix）的写权限，脚本会自动改为装到用户目录（Windows `%APPDATA%\npm`，macOS/Linux `~/.npm-global`），并打印把该目录加入 `PATH` 的方法；也可以先手动 `npm config set prefix` 到自己的目录再运行。
- **固定版本**：`MEWAGENT_REF=v0.1.0`（PowerShell 用 `$env:MEWAGENT_REF='v0.1.0'`，bash 用 `MEWAGENT_REF=v0.1.0`）。
- **备选（直接用 npm 装 GitHub 仓库）**：
  ```bash
  npm install -g --allow-git=all github:zcslack17858645276-del/MewAgent
  ```
  npm 12+ 默认禁用 git 依赖，所以需要 `--allow-git=all`；npm 11 及更早版本可省略该参数。它同样会触发 `prepare` 自动构建。
- 下面的 1~7 节是"从源码开发/调试"的方式；只想使用的话到本节为止就够。

## 快速开始

### 1. 离线跑通（不需要 API key，30 秒）

```bash
git clone https://github.com/zcslack17858645276-del/MewAgent.git
cd MewAgent
npm install
npm run dev -- --mock --print "你好"
```

输出示例：

```text
mewagent 0.3.0 · headless（mock 离线两轮）
workspace: D:\work\my-project
model: mock
base-url: https://api.deepseek.com
mock: true
prompt: 你好
--- 第 1 轮：模型 → 工具调用 ---
tool_call: read_file {"path":"README.md"}

--- 第 2 轮：模型 → 最终文本 ---
你好！我是 MewAgent 的离线 mock。两轮链路已跑通：第一轮我请求调用 read_file，
第二轮收到工具结果后给出这段总结。真实工具执行在 S2 接入。
finish: stop
```

### 2. 交互界面（离线 mock 也能玩）

```bash
npm run dev -- --mock
```

示意（不是真实截图）：

```text
┌─ MewAgent 0.3.0 ────────────────────────────────────────────┐
│ > 帮我看看 src/index.ts 的入口逻辑                          │
│                                                             │
│ ⚙ 工具运行中 read_file                                     │
│ ✅ read_file (12ms)                                        │
│ src/index.ts 的入口按顺序做三件事：解析参数、加载 .env、…    │
│                                                             │
│ > █                                                         │
└─────────────────────────────────────────────────────────────┘
```

- 输入中文/英文均可；输入框支持多行（`Shift+Enter` 换行，`Enter` 发送）。
- 写文件/执行命令时会弹出审批：`y` 允许一次，`a` 允许同类操作本次会话，`n` 拒绝。
- `Esc` 中断正在进行的请求（或清空提示），`Ctrl+C` 退出。

### 3. 接真实模型

```bash
cp .env.example .env      # Windows: copy .env.example .env
# 编辑 .env，至少填 MEWCODE_API_KEY 与 MEWCODE_MODEL
npm run dev
```

headless 跑一轮（适合脚本）：

```bash
npm run dev -- --print "解释 src/index.ts 的入口逻辑"
```

### 4. 指定工作区

所有文件工具只作用于工作区目录：

```bash
npm run dev -- --workspace D:\work\my-project
```

### 5. 构建后运行

```bash
npm run build
npm start -- --mock --print "你好"
npm start                      # 交互 TUI（dist 版本）
```

> Windows PowerShell 5.1 的 `>` 重定向会写成 UTF-16LE；需要保存输出时建议用 `cmd /c "... > out.txt"`，或直接看终端。

### 6. 全局命令（`npm link` / `npx`）

本仓库已在 `package.json` 配置 `bin`（`mewagent` → `dist/index.js`）。在仓库根目录执行：

```bash
npm link              # 构建 dist 并把 mewagent 链接到全局（Windows 默认 %APPDATA%\npm，无需管理员）

mewagent --help       # 任意目录可用
mewagent --mock --print "你好"
```

不想装全局时，可以直接让 npm 从本目录打包运行（`prepare` 会在安装/打包前自动构建）：

```bash
npx . --mock --print "你好"   # 从仓库根目录执行
npx .                          # 交互 TUI（--mock 离线）
```

卸载全局链接：

```bash
npm unlink -g mewagent
```

> 如果 `mewagent` 提示找不到命令，确认 `%APPDATA%\npm`（或 `npm prefix -g` 的输出）在 `PATH` 中；重新打开终端即可刷新。

### 7. 3 分钟演示

跟着 [`docs/demo.md`](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/demo.md) 走一遍，可以在 3 分钟内看到：流式对话与中断 → 多工具读项目回答架构问题 → 改真实文件（红绿 diff）+ 跑测试 → 审批、危险命令拦截与会话恢复。没有 API key 时可全程加 `--mock` 离线演示。

### 8. v0.2 新功能速览（会话 / Slash / MCP）

```bash
mewagent --list                          # 列出当前工作区的所有会话（非交互表格）
mewagent --resume                        # 进入 ↑↓ 会话选择器（Enter 进入 / Esc 取消并新建）
mewagent --resume 20261201-143000-a1b2   # 直接恢复指定会话
mewagent --new                           # 忽略历史，开新会话
```

TUI 里输入斜杠命令（输入 `/` 会弹出候选，↑↓ 选择、Tab/Enter 补全）：

| 命令 | 作用 |
| --- | --- |
| `/help` | 显示命令与快捷键帮助 |
| `/clear` | 清空上下文并开启新会话（旧会话文件保留） |
| `/model` | 查看当前模型；`/model <name>` 只切换本次运行的模型（不修改配置文件） |

MCP 工具：把 `mcp.example.json` 复制为 `.mewcode/mcp.json` 并改好 server 命令即可，详见下方「MCP 工具」。

## 配置

配置优先级：**命令行参数 > 环境变量 > 项目 `.env` > 用户级 `.env` > 用户级 `config.json` > 内置默认值**。两处 `.env` 都会被加载（加载时不会覆盖已存在的环境变量），`.env` 已在 `.gitignore` 中，别提交真实 key。

**首次启动向导**（推荐，尤其是 `npm link`/`npx` 全局安装后）：在交互式终端里第一次运行 `mewagent`（且当前没有可用配置）会自动弹出 3 步向导：

1. API 地址（默认 `https://api.deepseek.com`）
2. 模型名（例如 `deepseek-chat`）
3. API key（输入时不显示；已有 key 时可留空保留）

确认页可以按 Enter **先测试连接再保存**，或按 `s` 跳过测试直接保存。结果写入用户级 `config.json`（Windows `%USERPROFILE%\.mewcode\config.json`，`MEWCODE_HOME` 可改目录），之后在任何目录启动都会自动使用，不必手写 `.env`。想重新配置运行：

```bash
mewagent --setup
```

非交互终端（`--print`、CI）不会弹向导，仍可用环境变量 / `.env` 配置。

**项目级**（适合单个项目内使用）：

```bash
copy .env.example .env
```

**用户级 / 全局**（推荐给全局安装：配一次，任何目录都能用真实模型）：

- Windows：`%USERPROFILE%\.mewcode\.env`
- macOS / Linux：`~/.mewcode/.env`

文件格式与 `.env.example` 一致，至少写 `MEWCODE_API_KEY` 与 `MEWCODE_MODEL`。配置后可在任意目录直接运行（不必在仓库目录）：

```bash
mewagent --print "你好"
```

项目目录里的 `.env` 仍会覆盖用户级配置；想换用户级配置目录可设 `MEWCODE_HOME`（如 `MEWCODE_HOME=D:\my-config` → 读取 `D:\my-config\.env`）。

Windows PowerShell 创建示例：

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\.mewcode" | Out-Null
@"
MEWCODE_API_KEY=sk-你的密钥
MEWCODE_BASE_URL=https://api.deepseek.com
MEWCODE_MODEL=deepseek-flash
"@ | Set-Content -Encoding UTF8 "$env:USERPROFILE\.mewcode\.env"
```

| 环境变量 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `MEWCODE_API_KEY` | 真实 API 必填 | — | API key；`--mock` 时不需要 |
| `MEWCODE_BASE_URL` | 否 | `https://api.deepseek.com` | OpenAI 兼容根地址；OpenAI 官方需写 `https://api.openai.com/v1` |
| `MEWCODE_MODEL` | 真实 API 必填 | 无（mock 用内置 `mock` 模型） | 模型名；也可用 `--model` 覆盖 |
| `MEWCODE_DEBUG` | 否 | 空 | 设为 `1` 时把请求体打到 stderr（不含 key）；压缩时打印 `[压缩] …`（摘要策略/丢弃轮数/tokens），MCP 启动时打印连接统计 |
| `MEWCODE_MOCK_DELAY_MS` | 否 | `0` | mock 慢速流式块间延迟（毫秒），用于观察流式/中断 |
| `MEWCODE_CONTEXT_TOKENS` | 否 | `128000` | 上下文预算（token）× 0.7 为压缩阈值；v0.2 起优先用 LLM 摘要，摘要失败回退整轮丢弃 |
| `MEWCODE_SHELL` | 否 | 自动 | 覆盖 `bash` 工具使用的 shell（Windows 默认 Git Bash，其次 `ComSpec`） |
| `MEWCODE_HOME` | 否 | `~/.mewcode` | 用户级配置目录；程序读取其中的 `.env`（全局安装后跨目录共用配置，见上） |
| `MEWCODE_MCP` | 否 | 空（启用） | 设为 `0`/`false`/`off`/`no` 时完全关闭 MCP（不读 `.mewcode/mcp.json`、不连 server） |

国内网络提示：安装依赖如遇 `registry.npmjs.org` 超时，可先设置代理（开发机使用 Clash mixed-port）：

```powershell
$env:HTTP_PROXY = "http://127.0.0.1:7890"
$env:HTTPS_PROXY = "http://127.0.0.1:7890"
npm install
```

## 命令与参数

```text
mewagent [选项] [prompt...]
npm run dev -- [选项] [prompt...]
```

| 选项 | 说明 |
| --- | --- |
| `-h, --help` | 显示帮助并退出 |
| `-v, --version` | 显示版本号并退出 |
| `--model <name>` | 模型名（覆盖 `MEWCODE_MODEL`） |
| `--base-url <url>` | OpenAI 兼容 API 根地址（覆盖 `MEWCODE_BASE_URL`） |
| `--workspace <dir>` | 工作区目录（默认当前目录） |
| `--new` | 开始新会话（忽略历史会话文件） |
| `--resume [id]` | 恢复会话：不带 id 进入 ↑↓ 选择器；带 id 直接进入指定会话 |
| `--list` | 列出当前工作区的会话（非交互表格，列出后退出） |
| `--mock` | 离线 mock 模型：不联网、不需要 API key |
| `--print` | headless 模式：不启动 TUI，跑一轮后输出（prompt 取自位置参数或 stdin） |
| `--setup` | 运行首次配置向导（base-url / 模型 / API key，保存到用户级 `config.json`）；需要交互式终端 |
| `--` | 其后的内容都当作 prompt 文本 |

示例：

```bash
npm run dev -- --help
npm run dev -- --mock --print "你好"
npm run dev -- --print "总结这个仓库"            # 真实 API，无 TTY 也能跑
npm run dev -- --workspace D:\work\my-project
npm run dev -- --print -- --help                # prompt 就是 "--help" 这两个字符
mewagent --setup                                 # 重新配置 API 地址/模型/key
```

> `--` 是 POSIX 的“选项结束”标记，由**紧挨着它的程序**消费。经 `npm run dev` 时 shell 先把参数传给 npm，npm 用第一个 `--` 传给脚本；如果 prompt 本身要以 `-` 开头，需要再写一个 `--`（`-- -- -rf`）。原则：包装几层，就写几个 `--`。

### TUI 内的 Slash 命令

输入框整行以 `/` 开头才当命令；生成过程中会拒绝并提示先按 Esc。输入 `/` 或前缀会弹出候选（↑↓ 选择、Tab/Enter 补全、Esc 关闭）。

| 命令 | 说明 |
| --- | --- |
| `/help` | 命令与快捷键帮助 |
| `/clear` | 清空上下文并开启新会话（旧会话文件保留） |
| `/model` | 查看当前模型 |
| `/model <name>` | 只切换本次运行的模型，不修改用户配置文件；下一条请求生效 |
| `/cost` | 本会话累计 token 用量与估算金额（真实 usage 优先，缺失时按字符估算并标 `≈`） |
| `/compact` | 手动压缩早期对话（摘要后保留最近 2 轮原文） |
| `/init` | 生成项目级 `.mewcode/memory.md` 模板（已存在不覆盖） |
| `/memory` | 查看 memory.md 的来源、字符数与截断/开关状态 |
| `/mcp` | 查看 MCP server 状态：传输方式、工具数/工具名、失败原因（headers 只显示变量名） |

## 架构

```text
┌────────────────────────────────────────────────────────────────────┐
│  src/index.ts（入口：解析参数 / 加载 .env / 分派 TUI 或 headless）  │
└───────────────┬────────────────────────────────────────────────────┘
                │
      ┌─────────┴──────────┐
      ▼                    ▼
┌──────────────┐    ┌──────────────────────┐
│ src/ui/*.tsx │    │ runRealHeadless      │
│ Ink TUI      │    │ （--print，流式 stdout）│
└──────┬───────┘    └──────────┬───────────┘
       │ AgentEvent（单一事件流）│
       ▼                        ▼
┌──────────────────────────────────────────┐
│ src/agent/loop.ts（Agent Loop，maxSteps=30）│
└──────┬──────────────────────┬────────────┘
       │                      │
       ▼                      ▼
┌──────────────┐      ┌────────────────────────┐
│ LlmClient    │      │ ToolRegistry           │
│ openai.ts    │      │ 6 工具（fs/search/bash）│
│  + sse.ts    │      └──────────┬─────────────┘
└──────────────┘                 │ 写操作/命令
                                 ▼
                        ┌──────────────────┐
                        │ Gate 权限闸       │
                        │ safety/*.ts       │
                        └──────────────────┘

辅助模块：
  src/agent/messages.ts     消息 ↔ OpenAI 格式
  src/agent/prompt.ts       系统提示词
  src/session/store.ts      多会话持久化（.mewcode/sessions/<id>.json + 可重建索引 + v1 迁移）
  src/context/tokens.ts     上下文 token 估算
  src/context/summarize.ts  滚动结构化摘要（目标/约束/决策/文件/待办）
  src/context/compress.ts   压缩策略（摘要优先，失败回退整轮丢弃）
  src/mcp/                  MCP 配置 / 客户端 / 工具适配 / 运行时装配
  src/errors.ts             错误 →「发生了什么 + 下一步」统一描述
  src/ui/commands.ts        Slash 解析/执行器与候选补全
  src/ui/diff-view.ts       edit diff 解析与渲染
```

数据流（一次对话）：

1. 用户输入 → `runAgent(messages, options)`；
2. Loop 把消息（超预算时先摘要压缩）发给 `LlmClient.chat()`，SSE 增量文本通过 `assistant_text` 事件推给 UI；
3. 模型返回 `tool_calls` → Loop 对每个调用先过 Gate（读工具自动放行，写工具弹审批），再交给 `ToolRegistry.run()`（含本地 6 个工具与 MCP 工具）；
4. 工具结果作为 `tool` 消息回填，继续下一轮；工具失败/被拒也会回填，模型能看到原因；
5. 达到 `stop`、`max_steps` 或中断时发 `turn_end`；UI 更新历史并持久化会话。

### 目录结构

```text
MewAgent/
├── src/
│   ├── index.ts            入口：参数、.env、TUI/headless 分派
│   ├── config.ts           CLI 解析、默认值、usage
│   ├── types.ts            全部公共契约（Message/Tool/LlmClient/AgentEvent…）
│   ├── errors.ts           HTTP/网络/工具错误 →「发生了什么 + 下一步」
│   ├── agent/
│   │   ├── loop.ts         Agent Loop（工具调用循环、事件流）
│   │   ├── messages.ts     消息 ↔ OpenAI 请求格式
│   │   └── prompt.ts       系统提示词构建
│   ├── llm/
│   │   ├── openai.ts       OpenAI 兼容客户端（tool_calls 聚合、错误脱敏）
│   │   ├── sse.ts          SSE 流解析（手写）
│   │   └── mock.ts         离线 mock 模型（两轮剧本）
│   ├── tools/
│   │   ├── registry.ts     工具注册与执行（永不抛异常）
│   │   ├── index.ts        默认 6 工具组装
│   │   ├── paths.ts        工作区内路径解析与拒绝
│   │   ├── fs.ts           read_file / write_file / edit_file
│   │   ├── search.ts       glob / grep
│   │   ├── bash.ts         bash 命令执行（超时、截断）
│   │   └── diff.ts         行级 unified diff 生成
│   ├── safety/
│   │   ├── danger.ts       危险命令识别
│   │   └── permissions.ts  权限闸（白名单、审批、headless 只读）
│   ├── session/store.ts    多会话持久化（sessions/<id>.json + 索引 + v1/v2→v3 迁移 + usage 汇总）
│   ├── context/            token 估算 + 摘要压缩 + usage 解析 + memory.md
│   ├── mcp/                MCP 配置 / 客户端 / 工具适配 / 运行时装配
│   └── ui/                 Ink TUI（App、输入框、历史、审批、diff、会话选择器、slash）
├── tests/                  node:test 单元/集成测试（64 个测试文件，797 例；含 MCP fixture）
├── docs/                   spec / tasks / testing / checklist / rollback / v0.2 / v0.3 / v0.4 / v0.4.1 / adr
├── .github/workflows/ci.yml
├── HANDOFF.md              交接文档（阶段状态、决策、会话记录）
├── MewCode-TS实施方案.md    总体实施方案（S0~S4 拆解）
├── MewAgent-v0.1.0-开发复盘.md   v0.1.0 收尾复盘（规划/执行/设计/复现）
├── MewAgent-v0.2.0-开发复盘.md   v0.2.0 收尾复盘（增量演进/机制/复现）
├── MewAgent-v0.3.0-开发复盘.md   v0.3.0 收尾复盘（个人化加固/发布/复现）
├── MewAgent-v0.4.0-开发复盘.md   v0.4.0 收尾复盘（五个扩展点/发布链路/复现）
└── MewAgent-项目总复盘.md        四版总复盘（规划、执行、方法、复现与访谈素材）
```

## 工具

| 工具 | 作用 | 只读 | 关键行为 |
| --- | --- | --- | --- |
| `read_file` | 读文件 | ✅ | 输出行号；支持 `offset`/`limit`。超长行按提示同时传 `offset` 和 `column`（行内 Unicode 码点从 1 起算），含提示最多 30 KiB |
| `write_file` | 写文件（覆盖/新建） | ❌ 需审批 | 自动建父目录；先写临时文件再原子替换 |
| `edit_file` | 精确替换文本 | ❌ 需审批 | 默认要求唯一匹配；支持 `replace_all`；保留 CRLF；成功后输出红绿 diff |
| `glob` | 按模式找文件 | ✅ | 支持 `*`/`?`/`**`/`[abc]`；跳过 `.git`、`node_modules`；最多 200 条 |
| `grep` | 按正则搜内容 | ✅ | `文件:行号:内容`；跳过二进制与 >5MB 文件；最多 100 条 |
| `bash` | 执行 shell 命令 | ❌ 需审批 | 工作区内执行；超时 kill；输出最多 30KB；Windows 默认 Git Bash，其次 cmd |

工具调用示例（模型侧 JSON，用户无需手写）：

```json
{"name":"grep","arguments":"{\"pattern\":\"runAgent\\\\(\",\"include\":\"*.ts\"}"}
```

每个工具都会把异常收敛成 `{ ok: false, output: "Error: …\n下一步：…" }`，模型和用户都能看到可操作的下一步。

## MCP 工具（v0.2 新增，v0.3 支持远程）

MewAgent 支持通过 [Model Context Protocol](https://modelcontextprotocol.io/) 接入外部工具：既能启动本地 stdio server，也能连接远程 HTTP/SSE server（只有出站客户端，不把本机暴露成 server）。配置文件固定为工作区下的 `.mewcode/mcp.json`，模板见仓库根 [`mcp.example.json`](https://github.com/zcslack17858645276-del/MewAgent/blob/main/mcp.example.json)：

```json
{
  "servers": {
    "filesystem": {
      "command": "cmd",
      "args": ["/c", "npx", "-y", "@modelcontextprotocol/server-filesystem", "D:\\work\\my-project"],
      "env": {},
      "trustReadOnly": false
    },
    "remote-tools": {
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer ${MCP_TOKEN}" },
      "timeoutMs": 8000
    }
  }
}
```

- 模板里同时保留了 stdio 与远程示例 server：实际使用时删掉不需要的（留着会尝试连接、失败只在状态行提示，不影响本地工具）。
- **stdio server**：`command` 必填，`args` / `env` / `trustReadOnly` 可选。
- **远程 server（v0.3）**：`url` 必填，`headers` / `timeoutMs` / `type` / `trustReadOnly` 可选。`command` 与 `url` 只能二选一，同现或都不写都会在加载时报错。
  - 传输方式：URL 以 `/sse` 结尾 → SSE（旧式端点）；其余 http/https → Streamable HTTP；也可用 `"type": "sse"` / `"type": "http"` 显式指定。
  - 超时：stdio 连接 5s、调用 60s；远程连接默认 8s（`timeoutMs` 可覆盖，上限 600000），调用仍 60s；远程连接失败会自动重试一次。
  - `headers` / `url` 的值支持 `${ENV}` 展开（如 `"Authorization": "Bearer ${MCP_TOKEN}"`）：真实密钥放环境变量，不落文件；`$$` 转义为字面 `$`。**任一变缺失会让整份 `mcp.json` 失效并指出变量名**（避免半可用状态掩盖配置错误）；不需要 MCP 时可 `MEWCODE_MCP=0` 整体关闭。
  - `headers` 不会被打印：`/mcp` 只显示 `Authorization=${MCP_TOKEN}` 或 `***`，错误信息里也只出现变量名。
- **Windows 注意**：stdio 子进程不经过 shell，启动 `npx` 需要写成 `"command": "cmd", "args": ["/c", "npx", ...]`（macOS/Linux 直接写 `"command": "npx"`）。
- 工具命名 `mcp__<server>__<tool>`；启动时在 TUI header / headless stderr 打印 `MCP：N 个 server / M 个工具`；坏配置或连接失败只降级提示，不影响本地 6 个工具。
- TUI 里输入 **`/mcp`** 可随时查看每个 server 的名称、传输方式（stdio / SSE / HTTP）、工具数/工具名与失败原因；关闭时显示恢复方式。
- **权限**：MCP 工具默认 `readOnly: false`，调用会走审批；`--print` headless 会直接拒绝。只有显式 `"trustReadOnly": true` 的 server 且工具带 `readOnlyHint` 时才自动放行（默认关闭）。
- **安全警告**：stdio server 是**在你本机执行的任意命令**，只配置你信任的 server；远程 server 只会收到你配置里指定的请求，但同样要确认地址可信。MewAgent 不会自动安装 server，也不会读取除 `.mewcode/mcp.json` 以外的配置。
- 关闭：设置环境变量 `MEWCODE_MCP=0`（只是开关，不能用来指定配置文件路径；配置位置固定为工作区 `.mewcode/mcp.json`）。

## 加工具教程

以新增一个 `hello` 工具为例，3 步。

### 第 1 步：写工具定义

新建 `src/tools/hello.ts`：

```ts
import type { ToolDefinition, ToolResult, ToolRunContext } from "../types.js";

export const helloTool: ToolDefinition = {
  name: "hello",
  // 模型据此判断什么时候用：写清楚“做什么 / 不做什么”。
  description: "向指定名字打招呼。仅用于演示新增工具，不做其它事。",
  // JSON Schema，模型靠它填参数。
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: "要问候的名字，例如 Ada" },
    },
    required: ["name"],
  },
  // 只读工具自动放行；写文件/执行命令必须设 false，让权限闸接手。
  readOnly: true,
  run: async (args: Record<string, unknown>, ctx: ToolRunContext): Promise<ToolResult> => {
    const name = args["name"];
    if (typeof name !== "string" || name.trim() === "") {
      return {
        ok: false,
        output: 'Error: 缺少参数 name。\n下一步：传入形如 {"name":"Ada"} 的参数。',
      };
    }
    return { ok: true, output: `Hello, ${name}!（workspace: ${ctx.workspace}）` };
  },
};
```

约定：

- 工具必须自己校验参数并返回 `{ ok: false, output: "Error: 原因\n下一步：…" }`；
- 文件路径一律用 `src/tools/paths.ts` 的 `resolveInside(ctx.workspace, input)` 解析，不要自己拼绝对路径；
- 输出超过 30KB 要自己截断（参考 `src/tools/fs.ts` 的 `MAX_TOOL_OUTPUT_BYTES` 与 `OutputBuilder`）；
- 复杂逻辑用 `safeRun` 包起来，保证异常不会冒泡到 Loop（Loop 也有兜底，但错误信息不如工具自己给的清楚）。

### 第 2 步：注册到默认工具集

编辑 `src/tools/index.ts`：

```ts
import { helloTool } from "./hello.js";

export const defaultTools: readonly ToolDefinition[] = [
  ...fsTools,
  ...searchTools,
  ...bashTools,
  helloTool,
];
```

想临时裁剪工具集（例如 headless 只留只读），自己 `new ToolRegistry([...])` 传入即可。

### 第 3 步：加测试并验证

新建 `tests/hello.test.ts`：

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { helloTool } from "../src/tools/hello.js";

test("hello 工具返回问候", async () => {
  const result = await helloTool.run({ name: "Ada" }, { workspace: process.cwd() });
  assert.equal(result.ok, true);
  assert.match(result.output, /Hello, Ada/);
});
```

然后：

```bash
npm run typecheck
npm test
npm run dev -- --mock --print "用 hello 工具向 Ada 问好"
```

如果新工具需要新的 UI 展示（例如自定义卡片），再扩展 `src/types.ts` 的 `AgentEvent` 与 `src/ui/HistoryItem.tsx`；一般情况下直接复用 `tool_start` / `tool_end` 即可。

## 权限与安全

- **审批**：交互模式下写文件/执行命令会弹出 `y / a / n`：
  - `y` 只允许这一次；
  - `a` 允许本次会话内同类操作（如所有 `write_file`）；
  - `n` 拒绝；被拒绝的原因会回填给模型，模型可以换一种方式继续。
- **危险命令硬拦**：`rm -rf /`、`del /f /s`、`format`、`shutdown`、`diskpart`/`mkfs`/`cipher /w`、`dd` 写设备、`bcdedit`、删除注册表 SYSTEM/SAM/SECURITY 等，直接拒绝且不询问（会剥掉 `sudo`、`cmd /c`、`powershell -c` 等包装再判断）。
- **headless 只读**：`--print` 模式下写工具与命令被直接拒绝，避免脚本无人值守时误改文件。
- **工作区边界**：`../`、工作区外绝对路径、`%TEMP%` 这类环境变量展开、`~`、`C:foo` 盘符相对路径、指向工作区外的符号链接/junction 全部拒绝，并在错误里说明原因与下一步。
- **密钥安全**：`.env` 被 git 忽略；HTTP 错误信息里的 key 会被替换成 `[REDACTED]`；`MEWCODE_DEBUG=1` 打印的请求体不含 key，可安全粘贴。

> 安全建议：模型生成的命令仍可能出错，审批时请看一眼；不要在有生产凭据的目录里随意授权。

## 会话与上下文压缩

- **会话文件**：`.mewcode/session.json`（当前工作区），每轮 `finally` 落盘，只保存 user/assistant/tool 消息；损坏时自动降级为“新会话”并提示。
- **恢复**：默认启动时读取上次会话并提示“已恢复 N 条消息”；`--new` 忽略历史。
- **压缩**：发送给模型前，按“用户轮次”分组；system 永远保留，最新一轮无条件保留，从新到旧累加，直到预算（`MEWCODE_CONTEXT_TOKENS × 0.7`，默认 89600）用完，装不下的旧轮**整轮丢弃**；最新一轮自身超预算时，tool 结果截到 2000 字符、assistant 文本截到 4000 字符。
- **可观察**：`MEWCODE_CONTEXT_TOKENS=300 MEWCODE_DEBUG=1` 时可以立刻看到 `[压缩] 丢弃 N 轮，tokens X → Y`。
- **说明**：压缩只作用于“发给模型的副本”，UI 历史与磁盘会话始终保留完整内容；v0.2 计划改为 LLM 摘要压缩（见 `docs/v0.2/plan.md`），v0.1 行为保持不变。

## 错误展示

所有错误都按“发生了什么 + 下一步”输出，TUI 与 headless 共用同一套描述（`src/errors.ts`）：

| 场景 | 示例提示 |
| --- | --- |
| HTTP 401/403 | `LLM 请求失败（HTTP 401）：…` + `下一步：检查 MEWCODE_API_KEY 是否有效` |
| HTTP 404 | 检查 `MEWCODE_BASE_URL` 是否正确（注意 `/v1`） |
| HTTP 429 | 触发限流，稍后重试 |
| 网络错误 | `网络请求失败：fetch failed` + 代理提示 |
| 工具失败 | `Error: …` + 工具自己的“下一步” |
| 权限拒绝 | `权限被拒绝：…` + 换一种被允许的方式 |
| 达到最大步数 | `（已达到最大步数 30，已停止）` + 回复“继续”或拆小任务 |
| 用户中断 | `（已中断）如果您还要继续，重新输入问题即可。` |

## 测试与 CI

```bash
npm run typecheck     # tsc --noEmit（strict）
npm test              # node:test，55 个测试文件 / 665 个用例（664 pass + 1 skip）
npm run build         # 输出 dist/
```

- 测试覆盖：SSE 解析、OpenAI 客户端（含重试与 usage）、消息格式、Agent Loop（含压缩/中断/超步数）、6 个工具、路径边界、危险命令、权限闸、审批、会话 v3 迁移与多会话、摘要压缩与超时配置、Slash 解析/执行/候选补全（八条命令）、MCP 配置/客户端/远程传输/适配器/权限集成、diff 生成与解析、Markdown 渲染与工具输出折叠、TUI 组件辅助函数等。
- CI：`.github/workflows/ci.yml`，Ubuntu + Node 22，执行 `npm ci` → `npm run typecheck` → `npm test`；每次 push 全绿。
- v0.4.1 分级验收见 `docs/v0.4.1/testing.md`，发布检查见 `docs/v0.4.1/checklist.md`，证据见 `docs/v0.4.1/acceptance/`。已发布版本的验收记录保留在 `docs/v0.4/acceptance/` 和 `docs/v0.3/acceptance/`。

## 维护者发布（Trusted Publishing）

发布由 `.github/workflows/release.yml` 自动完成，不需要在仓库里保存 `NPM_TOKEN`：GitHub Actions 用 OIDC 换取短时 npm 令牌，`npm publish --provenance` 生成可核验的构建来源。

**一次性配置（维护者，约 10 分钟）**

1. 登录 npmjs.com，进入 `mewagent` 包 → **Settings → Trusted Publisher**；
2. 选择 **GitHub Actions**，填写：
   - Organization or user：`zcslack17858645276-del`（**GitHub 账号，不是邮箱，也不是 npm 用户名**）
   - Repository：`MewAgent`（大小写与 GitHub 一致）
   - Workflow filename：`release.yml`（只写文件名）
   - Environment：**留空**（workflow 未使用 GitHub Environment，填写会导致发布失败）；
3. **Allowed actions**：勾上直接 `npm publish`（2026-09-03 之后新建的连接默认只允许 `npm stage publish`，不勾会返回 `403 OIDC permission denied for this action`）；
4. 保存后不需要额外令牌。新配置会显示 `Pending validation`，首次成功发布后转 `Active`；长期未使用的连接可能过期，需要删掉重建。

**排障**

- `ENEEDAUTH` + `npm publish` 失败：npm 默认不打印真正原因，先用 `gh workflow run release.yml --ref main -f diagnose=true` 打印 OIDC claims 并试换票（不发布）。
  - 换票 `404 package not found` → 上面四个字段至少一个不一致（最常见是 owner 填成邮箱/`airice`，或 repo 写成 `MewCode`）；
  - 换票 `201` 但发布 `403 OIDC permission denied` → 没勾直接 `npm publish`。
- 失败后无需重打 tag：`gh run rerun <id> --failed` 即可。

**发布步骤**

1. 确认 `STATUS.md` 与 `docs/v0.4.1/checklist.md` 的发布门禁全绿；
2. 合并版本号与 CHANGELOG 到 `main`；
3. 打并推送发布 tag：`git tag vX.Y.Z && git push origin vX.Y.Z`；
4. workflow 自动执行：判定 tag 形态 → 版本一致性 → typecheck → test → build → `npm pack` 文件清单校验 → `npm publish --provenance` → `gh release create`。

**手动触发**：Actions → Release → Run workflow。`publish=false`（默认）只跑校验；`publish=true` 才真正发布（`diagnose=true` 只诊断 OIDC）。阶段 tag（如 `v0.4-s2`）不会触发发布。

**应急手工发布**（Trusted Publisher 不可用时）：`npm publish --access public`（需要维护者 OTP），随后 `gh release create vX.Y.Z --generate-notes`，并在 `docs/v0.3/playbook.md` §3.3 记录原因。

## Windows 注意事项

1. **终端**：用 Windows Terminal。cmd/旧版 PowerShell 窗口下 TUI 的重绘与中文输入体验差。
2. **中文输入**：微软拼音可正常输入、候选、退格；候选框位置略有偏移（已知且可接受），详见 `spikes/RESULT.md`。
3. **代理**：访问 GitHub / npm 官方源需要代理时，设置 `HTTP_PROXY`/`HTTPS_PROXY`（例如 `http://127.0.0.1:7890`）。
4. **重定向**：PowerShell 5.1 的 `>` 会写 UTF-16LE；保存程序输出请用 `cmd /c`，或用 `Get-Content -Encoding UTF8` 读。
5. **`--` 规则**：经 `npm run dev` 传参时，npm 会吃掉第一个 `--`；prompt 以 `-` 开头时要再加一个 `--`。
6. **shell**：`bash` 工具默认优先 Git Bash；没有 Git Bash 时退回 `cmd.exe`，可用 `MEWCODE_SHELL` 指定。
7. **MCP**：子进程不经过 shell，Windows 上启动 `npx` 需写成 `"command": "cmd", "args": ["/c", "npx", ...]`；连接超时 5s，首次 `npx` 下载慢时可能失败，可先手动预热或全局安装 server。

## 已知限制与 Roadmap

当前限制：

- 多会话已支持 `--resume`/`--list`/`--new` 与启动选择器，但暂不支持跨机器同步或分页（单索引）；
- MCP 支持 stdio 与远程 SSE / Streamable HTTP，但远程暂不支持 OAuth / 企业代理认证（凭据用 `headers` 的 `${ENV}` 引用）；Windows 上 stdio 启动 `npx` 仍需写成 `"command": "cmd", "args": ["/c", "npx", ...]`；
- 摘要压缩需要额外一次 LLM 调用：首次压缩可能耗时 10s+（`MEWCODE_SUMMARY_TIMEOUT_MS` 可调，默认 15s；压缩时状态行可见、Esc 可取消；超时会回退整轮丢弃，不中断对话）；
- 重试只覆盖「收到第一个字之前」；已经输出部分文本后断流需要重新发送；
- 供应商不返回 `usage` 或响应中断时，`/cost` 的数字是估算值（带 `≈`）；
- TUI 只做行级 Markdown（标题/列表/引用/代码块/行内 code），不支持表格、脚注、嵌套列表与链接跳转；
- 工具单次输出上限 30KB、glob 200 条、grep 100 条；
- 主要在 Windows 上开发与验收，macOS/Linux 仅保证 CI 单测通过；
- Node < 20.12 时没有 `process.loadEnvFile`，程序会自动改用内置 `.env` 解析（已模拟验证）；其他 Node 22 相关差异未逐一适配。
- `.env` 只在两处查找：**当前工作目录**与用户级配置目录（`~/.mewcode/.env`，可用 `MEWCODE_HOME` 改）；从项目子目录启动时不会自动向上查找仓库根目录的 `.env`（可改用 `--workspace` 或用户级配置）。
- 首次配置向导只在**交互式终端**弹出；`--print`、管道、CI 等非交互场景不会弹（仍可用环境变量 / `.env` 配置）。

v0.3.0 已完成（2026-12-04，见 [CHANGELOG.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/CHANGELOG.md) 与 [docs/v0.3/acceptance/](https://github.com/zcslack17858645276-del/MewAgent/tree/main/docs/v0.3/acceptance)）：

- 网络错误重试与断流恢复（首个 delta 前、429 遵循 `Retry-After`、abort 立即退出）；
- 真实 token 用量与 `/cost`（含会话 v3 汇总与估算回退）；
- 压缩过程可见（状态行 + Esc）+ `MEWCODE_SUMMARY_TIMEOUT_MS`；
- 跨会话记忆 `memory.md`（项目级 + 用户级、4KB 上限、`MEWCODE_MEMORY=0`）；
- 新命令 `/compact` `/init` `/memory` `/mcp`；
- TUI 打磨（行级 markdown、工具输出折叠 + `Ctrl+O`、plain 主题、resize）；
- MCP 远程传输（SSE / Streamable HTTP、`${ENV}` 展开、headers 脱敏、失败隔离）；
- 发布自动化（Trusted Publishing + provenance）、`STATUS.md`、分支清理清单。

v0.4.0 已完成并发布（2026-12-08，见 [CHANGELOG.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/CHANGELOG.md) 与 [docs/v0.4/acceptance/](https://github.com/zcslack17858645276-del/MewAgent/tree/main/docs/v0.4/acceptance)）：补齐个人版计划的 P2 五项扩展点——**自定义命令**（`~/.mewcode/commands/*.md`）、**Skill**（会话级技能包）、**Hook**（工具/会话事件钩子）、**SubAgent**（独立上下文子 loop）、**Plan 模式**（`/plan` 只读规划）；`src/types.ts` 零改动、零新依赖、项目级扩展默认关闭；发布链路升级为 Trusted Publishing（OIDC + provenance）。

v0.4.1 稳定性修复进展见[看板](docs/v0.4.1/tasks.md)。[S1](docs/v0.4.1/acceptance/s1.md)、[S2](docs/v0.4.1/acceptance/s2.md)、[S3](docs/v0.4.1/acceptance/s3.md) 自动回归通过，[真实验收](docs/v0.4.1/acceptance/B-items.md) 待完成。

不做（v0.4 仍不做）：多模型路由、Agent Teams、Git Worktree 隔离、桌面 GUI / OpenTUI、图片多模态、Skill/Hook 市场与安装器、把 MewAgent 作为 MCP server 供他人接入。

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [STATUS.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/STATUS.md) | **当前状态单一入口**：版本、阶段、下一步、阻塞（≤100 行） |
| [docs/v0.4.1/README.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/v0.4.1/README.md) | **当前维护计划** · 15 项稳定性修复、唯一任务看板、分级测试与验收 |
| [docs/v0.4/README.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/v0.4/README.md) | v0.4.0 已发布，含 P2 五项扩展点、16 个 task、阶段 tag、开工前提 |
| [docs/v0.4/plan.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/v0.4/plan.md) | v0.4 方案：范围与验收、D1–D10 决策、架构影响、与个人版计划 §4.1 的 P2 对照、风险 |
| [docs/v0.4/tasks.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/v0.4/tasks.md) | v0.4 历史任务看板 |
| [docs/v0.4/testing.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/v0.4/testing.md) | v0.4 分级验收：16 个 task 的 A/B 步骤、阶段回归表、临时目录夹具约定 |
| [docs/v0.4/playbook.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/v0.4/playbook.md) | v0.4 执行规则：单模型单会话、分支、DoD、停止条件、扩展点特有失败模式 |
| [docs/v0.4/checklist.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/v0.4/checklist.md) | v0.4.0 发布前 44 项验收门 |
| [docs/adr/0002-subagent-contract.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/adr/0002-subagent-contract.md) | ADR-0002：SubAgent 的契约、成本与权限边界 |
| [docs/adr/0003-extension-trust.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/adr/0003-extension-trust.md) | ADR-0003：命令 / Skill / Hook 的信任模型与目录约定 |
| [docs/v0.2/README.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/v0.2/README.md) | v0.2 历史文档入口：范围、28 个 task（含 1 个计划外）、测试手册、执行规范、发布清单 |
| [docs/v0.2/plan.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/v0.2/plan.md) | v0.2 方案：五件事、D1–D10 决策、契约变更、风险 |
| [docs/v0.2/tasks.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/v0.2/tasks.md) | v0.2 任务看板（唯一状态来源） |
| [docs/v0.2/testing.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/v0.2/testing.md) | v0.2 分级验收步骤与阶段回归 |
| [docs/v0.2/playbook.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/v0.2/playbook.md) | 单模型执行规则：开工/分支/提交/DoD/停止条件 |
| [docs/v0.2/checklist.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/v0.2/checklist.md) | v0.2.0 发布前 37 项验收门 |
| [docs/v0.2/acceptance/](https://github.com/zcslack17858645276-del/MewAgent/tree/main/docs/v0.2/acceptance) | 阶段验收记录（v0.2-s1 ~ v0.2-s4） |
| [docs/v0.3/README.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/v0.3/README.md) | v0.3 历史文档入口：九件事范围、18 个 task、5 个阶段 tag、开工前提 |
| [docs/v0.3/plan.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/v0.3/plan.md) | v0.3 方案：范围与验收、D1–D14 决策、契约变更（token/会话 v3/MCP 远程）、与个人版计划 §4.1 的完整对照、风险 |
| [docs/v0.3/tasks.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/v0.3/tasks.md) | v0.3 任务看板（唯一状态来源，V3-0-1 起） |
| [docs/v0.3/testing.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/v0.3/testing.md) | v0.3 分级验收：18 个 task 的 A/B 步骤、阶段回归、MCP 假 server 夹具约定 |
| [docs/v0.3/playbook.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/v0.3/playbook.md) | v0.3 执行规则：口径、分支、DoD、停止条件、发布与回滚 |
| [docs/v0.3/checklist.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/v0.3/checklist.md) | v0.3.0 发布前 44 项验收门（含 34 ✅ / 6 ⚠️ / 4 ⏳ 结果） |
| [docs/v0.3/acceptance/](https://github.com/zcslack17858645276-del/MewAgent/tree/main/docs/v0.3/acceptance) | 阶段验收记录（v0.3-s1 ~ v0.3-s3、v0.3.0 发布候选与最终总结） |
| [docs/adr/0001-dependency-policy.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/adr/0001-dependency-policy.md) | ADR-0001：依赖策略与 MCP SDK 选型 |
| [CHANGELOG.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/CHANGELOG.md) | 版本变更记录（0.1.0 / 0.2.0 / 0.3.0 / 0.4.0） |
| [docs/spec.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/spec.md) | v0.1 规格说明（历史，回归依据） |
| [docs/tasks.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/tasks.md) | v0.1 任务看板（历史） |
| [docs/testing.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/testing.md) | v0.1 分级验收（历史） |
| [docs/demo.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/demo.md) | 3 分钟演示脚本 |
| [docs/rollback.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/docs/rollback.md) | 回滚手册（tag 锚点、unpublish/deprecate 预案） |
| [HANDOFF.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/HANDOFF.md) | 交接文档：当前状态、决策、会话记录 |
| [MewCode-TS实施方案.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/MewCode-TS实施方案.md) | 总体实施方案（S0~S4 拆分与风险） |
| [MewAgent-v0.1.0-开发复盘.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/MewAgent-v0.1.0-开发复盘.md) | v0.1.0 收尾复盘 |
| [MewAgent-v0.2.0-开发复盘.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/MewAgent-v0.2.0-开发复盘.md) | v0.2.0 收尾复盘：五个能力的规划、执行、机制与复现 |
| [MewAgent-v0.3.0-开发复盘.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/MewAgent-v0.3.0-开发复盘.md) | v0.3.0 收尾复盘：个人化加固、发布链路与复现路线 |
| [MewAgent-v0.4.0-开发复盘.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/MewAgent-v0.4.0-开发复盘.md) | v0.4.0 收尾复盘：五个扩展点、OIDC 发布与复现路线 |
| [MewAgent-项目总复盘.md](https://github.com/zcslack17858645276-del/MewAgent/blob/main/MewAgent-项目总复盘.md) | 四版总复盘：项目如何从选型走到 0.4.0，规划/执行/方法/复现路线 |
| [LICENSE](https://github.com/zcslack17858645276-del/MewAgent/blob/main/LICENSE) | MIT 许可 |

## License

本项目采用 [MIT License](https://github.com/zcslack17858645276-del/MewAgent/blob/main/LICENSE)：可以自由使用、修改、分发（保留版权声明与免责声明）。仓库为 public；仓库内不要提交真实 API key 或 `.env`（`.env` 已被 `.gitignore` 忽略，只有 `.env.example` 会入库）。
