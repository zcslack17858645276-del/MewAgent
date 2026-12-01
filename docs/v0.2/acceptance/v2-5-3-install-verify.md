# V2-5-3 安装验证记录

- 验收日期：2026-12-01
- 验收范围：V2-5-3「安装验证」（tasks.md L93 / testing.md V2-5-3）
- 环境：Windows 11 + Windows Terminal + PowerShell 5.1；默认 Node **v26.7.0** / npm **12.0.2**；另用官方 Node **v22.23.5**（Windows x64 二进制）复测
- 分支：`v2/V2-5-3-install-verify`（base `66a9c17`）；以 `npm pack` 产出的正式 tarball 为验证对象
- 证据目录：`spikes/.out/v2-5-3-*.txt`（gitignored）

## 1. A 级：临时目录安装（P0 A）

在 `%TEMP%\mew-v253` 下建立隔离目录（`pack/proj/home/other/global/node22`），先从仓库打包：

```text
npm pack --pack-destination <TEMP>\mew-v253\pack
→ mewagent-0.2.0.tgz（170,557 字节）
```

在空的 `proj` 目录安装 tarball 并运行：

```text
npm install <TEMP>\mew-v253\pack\mewagent-0.2.0.tgz --prefer-offline --no-audit --no-fund
npx mewagent --mock --print "你好"
```

结果：安装 exit 0；`npx mewagent` **exit 0**，输出：

```text
mewagent 0.2.0 · headless（mock 离线两轮）
workspace: ...\mew-v253\proj
model: mock
base-url: https://api.deepseek.com
mock: true
prompt: 你好
--- 第 1 轮：模型 → 工具调用 ---
tool_call: read_file {"path":"README.md"}
--- 第 2 轮：模型 → 最终文本 ---
你好！我是 MewAgent 的离线 mock。两轮链路已跑通：第一轮我请求调用 read_file，第二轮收到工具结果后给出这段总结。真实工具执行在 S2 接入。
finish: stop
```

安装后的包内容（`node_modules/mewagent`）：`.env.example, LICENSE, README.md, dist, mcp.example.json, package.json`（无 `.env`、`tests`、`docs`、`spikes`）；`package.json`：`name=mewagent`、`version=0.2.0`、`private=false`、`license=MIT`。

证据：`v2-5-3-pack.txt`、`v2-5-3-install.txt`、`v2-5-3-p0a-npx.txt`、`v2-5-3-package-contents.txt`。

## 2. A 级：`npm link` 全局命令（P1 A）

用隔离全局前缀（不覆盖用户真实全局旧版）：

```text
$env:npm_config_prefix = <TEMP>\mew-v253\global
npm link
# 换到另一个目录（%TEMP%\mew-v253\other）
<TEMP>\mew-v253\global\mewagent.cmd --version      → 0.2.0（exit 0）
<TEMP>\mew-v253\global\mewagent.cmd --mock --print "你好"  → exit 0，输出与本机 mock 一致
```

备注：`npm unlink` 在 npm 12 下报 `Must provide a package name to remove`；因前缀是临时隔离目录，直接删除该目录即可，未影响真实全局环境。

证据：`v2-5-3-link.txt`、`v2-5-3-p1a-link-version.txt`、`v2-5-3-p1a-link-run.txt`、`v2-5-3-unlink.txt`。

## 3. A 级：Windows + Node 22（P0 B）

`npx node@22` / `npm exec --package=node@22` 在本机未能切到 Node 22（实际仍运行系统 v26.7.0），改用官方二进制：

```text
https://nodejs.org/dist/v22.23.5/node-v22.23.5-win-x64.zip（经代理下载）
→ node.exe -v = v22.23.5
```

在该运行时下：
- 直接运行已安装包：`node.exe <proj>\node_modules\mewagent\dist\index.js --mock --print "你好"` → **exit 0**，输出正常；
- 将 Node 22 目录前置到 PATH 后：`npx mewagent --mock --print "你好"` → **exit 0**，完整两轮 mock 输出，中文无乱码、无 PowerShell `NativeCommandError`（用 `cmd /c` 重定向 + `Get-Content -Encoding UTF8` 读取）。

说明：CI（`.github/workflows/ci.yml`）为 `ubuntu-latest` + Node 22 矩阵；本记录补足「Windows + Node 22」本机证据。

证据：`v2-5-3-node22-version.txt`、`v2-5-3-p0b-node22-direct.txt`、`v2-5-3-p0b-node22-npx.txt`。

## 4. 结论与遗留

- P0 A / P1 A / P0 B 全部通过；打包产物可在空目录安装并通过 `npx mewagent --mock --print` 运行，`npm link` 全局命令正常。
- 遗留（不阻塞本 task）：
  1. 真实 `npx mewagent`（从 npm registry 下载）需 V2-5-4 发布后验证；本次用 tarball 路径完成安装链路。
  2. 本机 PowerShell 5.1 读取 UTF-8 输出需 `-Encoding UTF8`，已在命令中显式指定。
  3. Node 22 验证使用官方 Windows 二进制（v22.23.5），非包管理器切换；已验证 `dist/index.js` 与 `npx mewagent` 在该运行时下均正常。
