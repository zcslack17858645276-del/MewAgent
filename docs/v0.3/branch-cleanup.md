# 旧分支待删清单（V3-4-1）

> 生成时间：2026-12-04 · 会话 85。**本机策略层（cc-safety-net）拦截 `git push --delete` 与 `git branch -D`，必须由你在自己的终端执行。**
> 这里只给清单与命令；未删除任何分支、未改动任何 tag。

## 保留

| 分支 | 原因 |
|---|---|
| `main` | 主分支 |
| `v3/v3-3-3-mcp-redact`（本地） | 最近一次 squash 的分支，留作对照；确认无误后可删 |
| 未来新建的 `v3/*` | 正在使用的新任务分支 |

> 说明：v0.3 的 `v2/*`、`task/*`、`fix/*` 分支都是历史 PR 分支，PR 已 squash 合并（`v0.2.0` 之后已全部合并或废弃）；这些分支保留不影响代码，只是远端列表噪音。

## 远端待删（约 70 条）

分类与条数（`git branch -r` 实测）：

- `origin/task/*`：v0.1 阶段的 40 条（`s0-1` ~ `s4-4`、`hf-2`、`hf-3`）
- `origin/fix/*`：7 条（`env-fallback`、`env-user-config`、`env-wizard`、`s2-1-ci-paths`、`s2-3-read-offset`、`s2-7-stream-overlap`、`s3-1-ci-posix`）
- `origin/v2/V2-*`：29 条（v0.2 的每个 task 一条）
- `origin/v3/*`：5 条（`v3-0-baseline-fixtures`、`v3-1-retry`、`v3-2-1-usage`、`v3-2-2-cost`、`v3-2-3-session-v3`）
- `origin/release/v0.1.0`：1 条（v0.1 发布分支，tag 已保留）

## 一条命令批量删（在你自己终端执行）

```powershell
# 预览：只列出将被删除的分支
git branch -r | ForEach-Object { $_.Trim() } |
  Where-Object { $_ -match '^origin/(task|fix|v2)/|^origin/v3/v3-[012]-' } |
  ForEach-Object { $_ -replace '^origin/', '' }

# 确认无误后执行删除（逐条推送删除）
git branch -r | ForEach-Object { $_.Trim() } |
  Where-Object { $_ -match '^origin/(task|fix|v2)/|^origin/v3/v3-[012]-' } |
  ForEach-Object { git push origin --delete ($_ -replace '^origin/', '') }
```

> 若只想删一部分，把正则改成对应前缀即可，例如只删 v0.1 的 `task/*`：`^origin/task/`。

## 本地待删（9 条）

```powershell
git branch --list 'v3/*' | ForEach-Object { $_.Trim() } | ForEach-Object { git branch -D $_ }
```

本地现有：`v3/v3-2-4-compress-status`、`v3/v3-2-5-memory`、`v3/v3-2-6-slash-compact`、`v3/v3-2-7-tui-polish`、`v3/v3-2-8-acceptance-s2`、`v3/v3-3-1-mcp-remote`、`v3/v3-3-2-mcp-remote`、`v3/v3-3-3-mcp-redact`，外加 `release/v0.1.0`（可选删除）。
注意：这些分支是 squash 合并的，`git branch -d` 会报「not fully merged」，所以用 `-D`（强制）——这正是被策略层拦截的操作，需要你手动执行。

## 删除后自检

```powershell
git branch -r | Measure-Object | Select-Object Count
git tag --list 'v0.3*'
```

预期：远端只剩 `origin/main`（如保留 `origin/release/v0.1.0` 则再多一条）；tag 不受影响。
