// V4-5-2：计划模式的权限闸包装。
//
// 只测包装层与真实闸门的组合行为，不渲染 Ink：
// - 计划模式只拦截「非只读工具」，只读工具继续走原闸门（路径边界等检查不能绕）；
// - 拦截发生在 ask 之前，所以计划模式下审批次数必须是 0；
// - 退出计划模式后行为恢复。

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createPlanModeGate } from "../src/agent/plan-mode.js";
import { createPermissionGate } from "../src/safety/permissions.js";
import { ToolRegistry } from "../src/tools/registry.js";
import type { Gate, GateResult, ToolCall, ToolDefinition, ToolResult } from "../src/types.js";

const ok = (output = "ok"): ToolResult => ({ ok: true, output });

function tool(name: string, readOnly: boolean): ToolDefinition {
  return {
    name,
    description: `${name} 测试工具`,
    parameters: {},
    readOnly,
    run: async () => ok(name),
  };
}

function registry(): ToolRegistry {
  return new ToolRegistry([
    tool("read_file", true),
    tool("glob", true),
    tool("grep", true),
    tool("subagent", true),
    tool("write_file", false),
    tool("edit_file", false),
    tool("bash", false),
  ]);
}

const call = (name: string, args = "{}"): ToolCall => ({ id: `call_${name}`, name, arguments: args });

interface Recorder {
  readonly gate: Gate;
  readonly calls: ToolCall[];
}

/** 记录被调用次数的底层闸门，默认全部放行。 */
function recordingGate(result: GateResult = { allow: true }): Recorder {
  const calls: ToolCall[] = [];
  return {
    calls,
    gate: async (incoming) => {
      calls.push(incoming);
      return result;
    },
  };
}

describe("createPlanModeGate", () => {
  it("关闭计划模式时原样透传（写工具照旧走原闸门）", async () => {
    const recorder = recordingGate();
    const tools = registry();
    const gate = createPlanModeGate(recorder.gate, tools, () => false);

    const result = await gate(call("write_file", '{"path":"a.txt"}'));

    assert.deepEqual(result, { allow: true });
    assert.equal(recorder.calls.length, 1);
    assert.equal(recorder.calls[0]?.name, "write_file");
  });

  it("计划模式下写类工具被拒，原因含计划模式与下一步，且不调用原闸门", async () => {
    const recorder = recordingGate();
    const gate = createPlanModeGate(recorder.gate, registry(), () => true);

    for (const name of ["write_file", "edit_file", "bash"]) {
      const result = await gate(call(name));
      assert.equal(result.allow, false);
      if (result.allow) {
        continue;
      }
      assert.ok(result.reason.includes("计划模式"), result.reason);
      assert.ok(result.reason.includes("下一步"), result.reason);
      assert.ok(result.reason.includes("/plan off"), result.reason);
      assert.ok(result.reason.includes(name), result.reason);
    }
    // 拦截发生在包装层，原闸门（也就没有 ask）一次都没被调用。
    assert.equal(recorder.calls.length, 0);
  });

  it("计划模式下只读工具放行，但仍经过原闸门", async () => {
    const recorder = recordingGate();
    const gate = createPlanModeGate(recorder.gate, registry(), () => true);

    for (const name of ["read_file", "glob", "grep", "subagent"]) {
      const result = await gate(call(name));
      assert.deepEqual(result, { allow: true });
    }
    assert.equal(recorder.calls.length, 4);
  });

  it("计划模式下原闸门对只读工具的拒绝原样透传（不绕过路径/危险判定）", async () => {
    const denyReason = "路径越界（read_file）：../secret";
    const gate = createPlanModeGate(recordingGate({ allow: false, reason: denyReason }).gate, registry(), () => true);

    const result = await gate(call("read_file", '{"path":"../secret"}'));

    assert.deepEqual(result, { allow: false, reason: denyReason });
  });

  it("未知工具交回原闸门，保留未知工具提示", async () => {
    const recorder = recordingGate({ allow: false, reason: "未知工具：unknown。可用工具：read_file" });
    const gate = createPlanModeGate(recorder.gate, registry(), () => true);

    const result = await gate(call("unknown"));

    assert.equal(result.allow, false);
    assert.equal(recorder.calls.length, 1);
    if (!result.allow) {
      assert.ok(result.reason.includes("未知工具"));
    }
  });

  it("退出计划模式后写工具恢复", async () => {
    let planMode = true;
    const recorder = recordingGate();
    const gate = createPlanModeGate(recorder.gate, registry(), () => planMode);

    const denied = await gate(call("write_file"));
    assert.equal(denied.allow, false);

    planMode = false;
    const allowed = await gate(call("write_file"));
    assert.deepEqual(allowed, { allow: true });
    assert.equal(recorder.calls.length, 1);
  });

  it("与真实闸门组合：计划模式下写操作不弹审批，只读仍做路径边界检查", async () => {
    const tools = registry();
    let askCount = 0;
    const permissions = createPermissionGate({
      tools,
      workspace: "C:/ws",
      mode: "interactive",
      ask: async () => {
        askCount += 1;
        return "y";
      },
    });
    const planAware = createPlanModeGate(permissions.gate, tools, () => true);

    const write = await planAware(call("write_file", '{"path":"a.txt","content":"x"}'));
    assert.equal(write.allow, false);
    assert.equal(askCount, 0);

    const readInside = await planAware(call("read_file", '{"path":"README.md"}'));
    assert.deepEqual(readInside, { allow: true });

    const readOutside = await planAware(call("read_file", '{"path":"../secret.txt"}'));
    assert.equal(readOutside.allow, false);
    if (!readOutside.allow) {
      assert.ok(readOutside.reason.includes("路径越界"), readOutside.reason);
    }
    assert.equal(askCount, 0);
  });

  it("计划模式下 bash 直接拒绝，不进入危险命令判定", async () => {
    const tools = registry();
    const permissions = createPermissionGate({
      tools,
      workspace: "C:/ws",
      mode: "interactive",
      ask: async () => "y",
    });
    const planAware = createPlanModeGate(permissions.gate, tools, () => true);

    const result = await planAware(call("bash", '{"command":"rm -rf /"}'));

    assert.equal(result.allow, false);
    if (!result.allow) {
      assert.ok(result.reason.includes("计划模式"), result.reason);
      assert.ok(!result.reason.includes("危险命令"), result.reason);
    }
  });
});
