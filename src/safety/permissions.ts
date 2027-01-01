import { randomUUID } from "node:crypto";
import { UnsafePathError, pinToolPath, resolveInside, resolveProjectTarget } from "../tools/paths.js";
import type { ToolRegistry } from "../tools/registry.js";
import type {
  ApprovalDecision, ApprovalHandler, ApprovalRequest, ApprovalResponder, BoundApprovalRequest, Gate, GateResult, TaskOptions, TaskRequest, ToolRunContext,
} from "../types.js";
import { checkDangerousCommand } from "./danger.js";
import { isToolCurrent, waitForApproval } from "./execution.js";

export type { ApprovalHandler, ApprovalRequest, ApprovalResponder } from "../types.js";
export type ApprovalChoice = "y" | "a" | "n";
export type ApprovalPrompt = (request: ApprovalRequest, signal?: AbortSignal) => Promise<ApprovalChoice>;

interface ApprovalScope {
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly currentTurn: () => Pick<BoundApprovalRequest, "turnId" | "instructionVersion"> | undefined;
  readonly onRequest?: ApprovalHandler;
  /** 仅观察已绑定的请求和实际交付结果，不能代替审批处理器。 */
  readonly observe?: (request: BoundApprovalRequest, decision?: ApprovalOutcome | "failed") => void;
}

export interface PermissionGateOptions {
  readonly tools: ToolRegistry;
  readonly workspace: string;
  readonly mode: "interactive" | "headless";
  /** 旧 CLI 的单项审批桥。 */
  readonly ask?: ApprovalPrompt;
  /** 一个实例只绑定一个会话。配置后不会回退到 ask。 */
  readonly approval?: ApprovalScope;
  /** 项目运行时还要固定真实根、排除保留区，并在等待后再次核对。 */
  readonly projectBoundary?: ToolRunContext["material"];
}

export interface PermissionGate {
  /** 传给 `runAgent({ gate })` 的闸门函数。 */
  readonly gate: Gate;
  /** 本会话已放行的工具名（测试/调试用）。 */
  whitelistedTools(): readonly string[];
  resetSession(): void;
}

/** 带 path 参数、需要做工作区边界预检的工具。 */
const PATH_TOOLS = new Set(["read_file", "write_file", "edit_file", "glob", "grep"]);

const SUMMARY_MAX_CHARS = 160;

function truncate(text: string, maxChars = SUMMARY_MAX_CHARS): string {
  if (text.length <= maxChars) return text;
  const last = text.charCodeAt(maxChars - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? maxChars - 1 : maxChars) + "…";
}

type ParsedArguments =
  | { readonly ok: true; readonly args: Record<string, unknown> }
  | { readonly ok: false; readonly error: string };

function parseArguments(raw: string): ParsedArguments {
  if (raw.trim() === "") {
    return { ok: true, args: {} };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "arguments 必须是 JSON 对象" };
  }
  return { ok: true, args: parsed as Record<string, unknown> };
}

/** 生成审批界面 / 错误回填用的一行参数摘要（最终整体截断到 SUMMARY_MAX_CHARS）。 */
export function summarizeToolCall(toolName: string, args: Record<string, unknown>): string {
  if (toolName === "bash") {
    const command = args["command"];
    if (typeof command === "string" && command.trim() !== "") {
      return truncate(`$ ${command}`);
    }
  }
  const path = args["path"];
  if (typeof path === "string" && path.trim() !== "") {
    const pattern = args["pattern"];
    const suffix =
      typeof pattern === "string" && pattern.trim() !== "" ? ` · pattern: ${truncate(pattern, 60)}` : "";
    return truncate(`${path}${suffix}`);
  }
  const keys = Object.keys(args);
  if (keys.length === 0) {
    return "（无参数）";
  }
  try {
    return truncate(JSON.stringify(args));
  } catch {
    return `（${keys.join("、")}）`;
  }
}

/** 路径越界预检：返回拒绝原因；通过返回 undefined。 */
function checkPathBounds(
  toolName: string,
  args: Record<string, unknown>,
  workspace: string,
): string | undefined {
  if (!PATH_TOOLS.has(toolName)) {
    return undefined;
  }
  const raw = args["path"];
  const input = typeof raw === "string" && raw.trim() !== "" ? raw : ".";
  try {
    resolveInside(workspace, input);
    return undefined;
  } catch (error) {
    if (error instanceof UnsafePathError) {
      return `路径越界（${toolName}）：${error.reason}（${error.input}）`;
    }
    return `路径校验失败（${toolName}）：${error instanceof Error ? error.message : String(error)}`;
  }
}

const deny = (reason: string): GateResult => ({ allow: false, reason });

/** 操作本身必须明确。不能让空请求先取得同名工具的会话授权。 */
export function validOperation(name: string, args: Record<string, unknown>): boolean {
  const nonempty = (v: unknown) => typeof v === "string" && v.trim() !== "";
  switch (name) {
    case "write_file": return nonempty(args.path) && typeof args.content === "string";
    case "edit_file": return nonempty(args.path) && typeof args.old_string === "string" && args.old_string !== ""
      && typeof args.new_string === "string" && (args.replace_all === undefined || typeof args.replace_all === "boolean");
    case "bash": return nonempty(args.command) && (args.timeout_ms === undefined ||
      (typeof args.timeout_ms === "number" && Number.isInteger(args.timeout_ms) && args.timeout_ms >= 1000 && args.timeout_ms <= 600_000));
    default: return true;
  }
}

// 宿主可能误把同一个待答 Promise 交给多次审批。只按对象身份绑定首次请求，
// 不持有请求内容，也不因取消而允许下一任务消费迟到的批准。
const claimedApprovals = new WeakSet<object>();

/** 任务不经过会话自动放行分支。策略和一次性审批只持有同一个固定请求的只读副本。 */
export async function taskPermission(
  request: TaskRequest, policy: Pick<TaskOptions, "authorize" | "approve">,
  boundary: ToolRunContext | undefined, current: () => boolean, grant: () => void,
  approval: (decision?: "once" | "deny" | "failed" | "expired") => void,
): Promise<GateResult> {
  const { authorize, approve } = policy;
  const { signal, toolName, args } = request;
  const denied = deny("本次工具请求未获授权。");
  if (!authorize || !current()) return denied;
  if (toolName === "bash" && (typeof args.command !== "string" || checkDangerousCommand(args.command).dangerous)) {
    return deny("命令已被安全规则拦截。");
  }
  let intact: () => boolean;
  try {
    intact = boundary ? pinToolPath(boundary, typeof args.path === "string" ? args.path : ".") : () => true;
  } catch {
    return deny("目录不可用，或目标路径不在许可范围内。");
  }
  const live = () => isToolCurrent({ signal, isCurrent: () => current() && intact() });
  try {
    const first = await waitForApproval(Promise.resolve(authorize(request)), signal);
    if (!live() || (first !== "ask" && first !== "allow")) return denied;
    const approved = first === "ask";
    if (approved) {
      approval();
      let answer: unknown;
      try {
        if (approve && live()) {
          const reply = approve(Object.freeze({ ...request, phase: "approval" }));
          if (typeof reply === "object" && reply !== null) {
            if (!claimedApprovals.has(reply)) {
              claimedApprovals.add(reply);
              answer = await waitForApproval(Promise.resolve(reply), signal);
            }
          } else if (typeof reply === "string") {
            answer = reply;
          }
        }
      } catch {
        answer = undefined;
      }
      const decision = !live() ? "expired" : answer === "once" || answer === "deny" ? answer : "failed";
      approval(decision);
      if (decision !== "once" || !live()) return denied;
    }
    const dispatch = Object.freeze({ ...request, phase: "dispatch" as const, approved });
    const final = await waitForApproval(Promise.resolve(authorize(dispatch)), signal);
    if (final !== "allow" && !(approved && final === "ask")) return denied;
    let spent = false;
    return { allow: true, grant() {
      if (spent || !live()) return false;
      spent = true;
      grant();
      return true;
    } };
  } catch {
    return denied;
  }
}

function sameRequest(expected: BoundApprovalRequest, reply: unknown): boolean {
  if (typeof reply !== "object" || reply === null || Array.isArray(reply)) return false;
  // 请求是纯数据快照，逐字段比对副本，不执行答复对象的 getter。
  return Object.entries(expected).every(([key, value]) =>
    Object.getOwnPropertyDescriptor(reply, key)?.value === value);
}

type ApprovalOutcome = ApprovalDecision | "expired" | "invalid";

async function requestDecision(
  request: BoundApprovalRequest, deliver: ApprovalHandler, isCurrent: () => boolean,
  signal?: AbortSignal,
): Promise<ApprovalOutcome> {
  // 每次询问单独等待。错配不消费请求，匹配后立即停止接收，避免重复提交。
  let finish!: (decision: ApprovalOutcome) => void;
  const answer = new Promise<ApprovalOutcome>(resolve => { finish = resolve; });
  let pending = true;
  const respond: ApprovalResponder = (target, decision) => {
    if (!pending || signal?.aborted) return "expired";
    if (!sameRequest(request, target)) return "mismatch";
    pending = false;
    if (!isCurrent()) {
      finish("expired");
      return "expired";
    }
    if (decision !== "once" && decision !== "session" && decision !== "deny") {
      finish("invalid");
      return "invalid";
    }
    finish(decision);
    return "accepted";
  };
  try {
    // 即使先同步答复，处理器交付失败也不能产生授权。
    const delivered = Promise.resolve(deliver(request, respond)).then(
      (result: unknown) => result === undefined ? answer : "invalid" as const,
    );
    return await waitForApproval(delivered, signal) ?? "expired";
  } finally {
    pending = false;
  }
}

function validId(id: unknown): id is string {
  return typeof id === "string" && id.trim() !== "";
}

export function createPermissionGate(options: PermissionGateOptions): PermissionGate {
  let allowed = new Set<string>();
  const { workspace, ask, mode, tools, projectBoundary } = options;
  const approval = options.approval === undefined ? undefined : { ...options.approval };

  const gate: Gate = async (call, control) => {
    const expired = () => deny("无法确认仍是原会话、轮次、指令和工具调用，旧审批已失效。请重新请求。");
    if (!isToolCurrent(control)) return expired();
    const parsed = parseArguments(call.arguments);
    if (!parsed.ok) {
      return deny(`参数不是合法的 JSON 对象（${parsed.error}）`);
    }
    const args = parsed.args;

    const tool = tools.get(call.name);
    if (tool === undefined) {
      const names = tools.names().join("、");
      return deny(
        `未知工具：${call.name}。可用工具：${names === "" ? "（无）" : names}`,
      );
    }

    if (projectBoundary && !validOperation(call.name, args)) {
      return deny(`${call.name} 操作参数不完整或无效，请按工具声明补齐后重新申请。`);
    }
    const projectPath = PATH_TOOLS.has(call.name) && typeof args.path === "string" ? args.path : ".";
    function inProject(): boolean {
      try {
        if (projectBoundary) resolveProjectTarget({ workspace, material: projectBoundary }, projectPath);
        return true;
      } catch {
        return false;
      }
    }
    if (!inProject()) return deny("项目路径越界、已改变或位于私有区。请改用项目内的普通文件。");
    const boundsReason = projectBoundary ? undefined : checkPathBounds(call.name, args, workspace);
    if (boundsReason !== undefined) {
      return deny(boundsReason);
    }

    if (!tool.readOnly && call.name === "bash") {
      const command = args["command"];
      if (typeof command === "string" && command.trim() !== "") {
        const danger = checkDangerousCommand(command);
        if (danger.dangerous) {
          return deny(`危险命令，已硬拦截：${danger.reason ?? "匹配危险模式"}`);
        }
      }
    }

    if (!tool.readOnly && mode === "headless") {
      return deny(
        `headless（--print）模式只允许只读工具；${call.name} 会修改文件或执行命令，已拒绝`,
      );
    }

    const { id, name, arguments: raw } = call;
    const session = allowed;
    // 摘要可能被截断，审批后还要对照原参数。
    let sameTurn = () => true;
    const isCurrent = () => sameTurn() && isToolCurrent(control) && session === allowed &&
      call.id === id && call.name === name && call.arguments === raw && inProject();
    const permit = (remember = false): GateResult => {
      if (!isCurrent()) return expired();
      // 单参闸门没有后续派发通知。循环传入控制上下文时延迟到真正调用前才记账。
      if (!control) {
        if (remember) session.add(name);
        return { allow: true };
      }
      if (!remember) return { allow: true, isCurrent };
      return {
        allow: true, isCurrent,
        grant() {
          if (!isCurrent()) return false;
          session.add(name);
          return true;
        },
      };
    };
    const summary = summarizeToolCall(name, args);
    let decision: ApprovalOutcome = "invalid";
    try {
      if (approval) {
        const { workspaceId, sessionId, currentTurn, onRequest } = approval;
        const turn = currentTurn();
        if (!turn || !validId(workspaceId) || !validId(sessionId) || !validId(turn.turnId) ||
            !validId(id) || !Number.isSafeInteger(turn.instructionVersion) || turn.instructionVersion < 0) {
          return deny("审批归属或指令版本无效，请在有效轮次内重新请求。");
        }
        const { turnId, instructionVersion } = turn;
        sameTurn = () => {
          // 延后答复可能已离开交付时的调用栈。不能确认归属时也须结束等待。
          try {
            const current = currentTurn();
            return current?.turnId === turnId && current.instructionVersion === instructionVersion;
          } catch {
            return false;
          }
        };
        if (tool.readOnly || session.has(name)) return permit();
        if (!onRequest) return deny(`没有可用的审批处理器，已拒绝 ${name}。`);
        if (!isCurrent()) return expired();
        const request = Object.freeze({
          requestId: randomUUID(), workspaceId, sessionId, turnId, instructionVersion,
          toolCallId: id, toolName: name, readOnly: tool.readOnly, summary,
        });
        approval.observe?.(request);
        try {
          decision = isCurrent() ? await requestDecision(request, onRequest, isCurrent, control?.signal) : "expired";
        } catch (error) {
          approval.observe?.(request, "failed");
          throw error;
        }
        approval.observe?.(request, isCurrent() ? decision : "expired");
        if (decision === "expired" || !isCurrent()) return expired();
      } else {
        if (tool.readOnly || session.has(name)) return permit();
        if (!ask) return deny(`没有可用的审批界面，已拒绝 ${name}（${summary}）。`);
        const signal = control?.signal;
        const choice = await waitForApproval(ask({ toolName: name, readOnly: tool.readOnly, summary }, signal), signal);
        if (!isCurrent()) return expired();
        if (choice === "y") decision = "once";
        if (choice === "a") decision = "session";
        if (choice === "n") decision = "deny";
      }
    } catch {
      return deny("审批过程失败，已拒绝操作。请检查审批处理器。");
    }

    if (decision === "invalid") return deny("审批决定非法，已拒绝操作。请检查审批处理器。");
    if (decision === "deny") return deny(`用户拒绝了 ${name}（${summary}）`);
    return permit(decision === "session");
  };

  return {
    gate,
    whitelistedTools: () => [...allowed],
    resetSession() {
      allowed = new Set<string>();
    },
  };
}
