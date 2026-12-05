# MewAgent v0.4 执行手册（playbook）

> 前提：**单模型、单人、单会话推进**（与 v0.3 一致）。本文只写 v0.4 期间有效的规则与新增经验；工程红线、Git 工作流、发布边界以 [../../AGENTS.md](../../AGENTS.md)、[../../HANDOFF.md](../../HANDOFF.md) 与 [../v0.3/playbook.md](../v0.3/playbook.md) 为准。

## 0. 三条硬规则

1. **一个会话只做一个 task**；开工前把 tasks.md 对应行置 `doing`，收尾置 `done` 并贴证据。
2. **先计划、后动手**：改超过 3 个文件或动契约相关文件（prompt/gate/commands）前，先在会话里写清"改哪些文件、怎么验收"。
3. **没有证据不算完成**：至少一条命令 + 退出码 + 关键输出行；B 级没跑就写 ⏳。

## 1. 会话开工清单

```powershell
git switch main; git pull              # 或从 main 切出 v4/<task-id>-<slug>
node -v; npm test                      # 基线（应为 665+，无红）
Get-Content STATUS.md -TotalCount 40 -Encoding UTF8
Select-String -Path docs/v0.4/tasks.md -Pattern "<task-id>" -Encoding UTF8
```

- 读当前 task 的 testing 小节，确认 A/B 级与夹具。
- 涉及 V4-1/V4-4 时先确认 ADR-0002/0003 已存在。

## 2. 分支、提交、tag

- 分支：`v4/<task-id>-<slug>`（例 `v4/v4-1-1-custom-commands`）；文档类小改动可直接在 `main`。
- 提交：`type(scope): 摘要`，一次 task 一个主题；中文正文，≤1 句摘要。
- 合并：gh 可用时走 PR + CI；gh token 仍 401 时按 v0.3 的本地流程（squash 到 main，待用户统一 push）。
- tag：阶段验收通过后打 annotated tag（`v0.4-s1`…`v0.4.0`），推送沿用 release.yml 流程。
- **不动历史 tag**（`v0.1.0-final`…`v0.3.0`）。

## 3. 完成定义（DoD）

- `npx tsc -p tsconfig.json --noEmit` 0 错（用 npx 版本，避开 npm 脚本的 stderr 噪声）。
- `npm test` 全绿，且总数 ≥ 基线 665 + 本 task 新增。
- `npm run build` exit 0（改了源码的 task）。
- `git diff v0.3.0 -- src/types.ts` 为空。
- 新增行为有失败路径测试；新增 env 开关有非法值测试。
- 文档：tasks 状态 + 证据；必要时 testing 补步骤；STATUS 的下一步更新。

## 4. 自审清单（提交前 8 问）

1. 有没有动 `src/types.ts`？（必须是"没有"）
2. 新代码是否只依赖注入的接口，没 import Ink 到 loop/工具层？
3. 默认配置（不开任何扩展）下，行为是否与 v0.3 逐字节一致？
4. 项目级扩展是否默认关闭？开关解析是否有非法值用例？
5. 所有外部输入（文件名、frontmatter、hooks.json、模型参数）是否都做了收窄与上限？
6. 失败是否都转成可读提示且带"下一步"，没有静默 catch？
7. 测试是否覆盖了至少一个失败路径？
8. 文档索引是否仍指向正确版本（STATUS/README/AGENTS/HANDOFF）？

## 5. 提示词模板

**新 task 开工**：

> 读 `docs/v0.4/tasks.md` 的 `<task-id>` 与 `docs/v0.4/testing.md` 对应小节；用 3 行说明你要改哪些文件、怎么验证；等我确认后开工。

**实现**：

> 按计划实现 `<task-id>`；每改完一个文件跑一次相关单测；不许改 `src/types.ts`；不许加依赖；遇到必须改契约的情况立刻停下报告。

**收尾**：

> 跑 typecheck + 全量测试 + build；把证据写进 tasks 的证据块；更新 STATUS 的下一步；给出本次 diff 的一句话摘要。

## 6. 停止条件（遇到就停）

1. 需要改 `src/types.ts` 或会话 schema。
2. 需要新增依赖（先写 ADR）。
3. 需要改权限模型的语义（除 V4-5 计划内的 gate 包装）。
4. 测试需要放宽/跳过才能过。
5. 需要操作 npm 账号、删远端分支或 tag（用户手动）。
6. 连续两次尝试同一问题失败 → 停下来写"已试/现象/怀疑"，交用户决策。

## 7. 回滚

| 场景 | 动作 |
|---|---|
| 某扩展点行为异常 | 先关开关（`MEWCODE_*`）验证是否扩展引起；不必回滚代码 |
| 阶段 tag 后发现问题 | `git revert` 对应 squash 提交，重新打下一个 s tag（已推 tag 不动） |
| 需要整体回退 | `git reset --hard v0.3.0`；会话 schema 未变，无需迁移 |
| npm 已发布 | 72h 内 unpublish；超时 deprecate + 0.4.1 |

## 8. 常见失败模式（v0.4 特有）

| 现象 | 先查 |
|---|---|
| 自定义命令不生效 | `MEWCODE_HOME` 是否指到正确目录；文件名是否匹配 `^[a-z][a-z0-9_-]{0,31}$`；是否被内置同名覆盖 |
| 项目级命令/技能/Hook 没加载 | 对应 `MEWCODE_PROJECT_*` 是否为 `1`；工作区是否有 `.mewcode/` |
| Hook 不触发 | `hooks.json` 的 event 拼写；`match` 正则；`MEWCODE_HOOKS=0`；TUI 是否真的调用了该工具 |
| 子代理看不到进度 | `subagentStatus` 是否透传到 `App`；工具是否真的被调用（看 tool_start） |
| 计划模式仍写文件 | gate 包装是否套在 `runTurn` 的 gate 上（不是 permissions.gate） |
| 测试里读到真实 `~/.mewcode` | 夹具没设 `MEWCODE_HOME`；用临时目录 |
| prompt 断言全挂 | 新增段落顺序变了；先确认"无扩展时逐字节一致"用例 |

## 9. 会话记录格式

`HANDOFF.md` §7 每条包含：日期/会话号、做了什么、验证（命令+数字）、产出（分支/提交/tag）、当前状态、遗留坑、下次第一步。
