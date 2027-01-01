import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

import type { ToolDefinition, ToolResult, ToolRunContext } from "../types.js";
import { observeExit, type ProcessExit } from "./process.js";
import { boundedOutput, boundedResult, markOutput } from "./output.js";


/** 默认超时（毫秒）。 */
export const DEFAULT_TIMEOUT_MS = 120_000;

/** 允许的最大超时（毫秒）。 */
export const MAX_TIMEOUT_MS = 600_000;

/** 每个流最多缓冲的字节数（防止命令无限输出吃内存）；只用于截断前的采集。 */
const MAX_CAPTURE_BYTES = 4 * 1024 * 1024;

export const GIT_BASH_PATH = "C:\\Program Files\\Git\\bin\\bash.exe";

/** 计划用哪个 shell、怎么把命令文本拼进 argv。 */
export interface ShellPlan {
  /** shell 可执行文件。 */
  readonly command: string;
  /** shell 自己的参数（命令文本由调用方追加到末尾）。 */
  readonly args: readonly string[];
  /** 给用户看的 shell 名称。 */
  readonly label: string;
  /** 是否需要先 `chcp 65001`（只有 cmd 类 shell 需要）。 */
  readonly prependChcp: boolean;
  /**
   * 是否让 Node 原样拼接参数（不按 Windows 规则加引号/转义）。
   * cmd.exe 必须为 true：否则 `"…;…"`/`(…)` 这类命令会被 cmd 拆坏；
   * bash / PowerShell 保持 false，让 Node 正常加引号。
   */
  readonly verbatim: boolean;
}

/** 参数不合法：消息直接面向模型，必须带"下一步"。 */
class ToolInputError extends Error {
  override readonly name = "ToolInputError";
}

function inputError(message: string): ToolInputError {
  return new ToolInputError(message);
}

/** 按 shell 可执行文件名推断参数风格。 */
function planForShell(shellPath: string, windows: boolean): ShellPlan {
  const base = path.basename(shellPath).toLowerCase();
  if (base.includes("bash") || base === "sh" || base === "sh.exe" || base.endsWith("sh.exe")) {
    return { command: shellPath, args: ["-lc"], label: "bash", prependChcp: false, verbatim: false };
  }
  if (base.includes("powershell") || base === "pwsh" || base === "pwsh.exe") {
    return { command: shellPath, args: ["-NoProfile", "-Command"], label: "PowerShell", prependChcp: false, verbatim: false };
  }
  if (windows) {
    return { command: shellPath, args: ["/d", "/s", "/c"], label: "cmd", prependChcp: true, verbatim: true };
  }
  return { command: shellPath, args: ["-c"], label: "shell", prependChcp: false, verbatim: false };
}

export function resolveShell(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  exists: (candidate: string) => boolean = existsSync,
): ShellPlan {
  const override = env["MEWCODE_SHELL"]?.trim();
  if (override !== undefined && override !== "") {
    return planForShell(override, platform === "win32");
  }
  if (platform !== "win32") {
    const shell = env["SHELL"]?.trim();
    return { command: shell !== undefined && shell !== "" ? shell : "/bin/sh", args: ["-c"], label: "shell", prependChcp: false, verbatim: false };
  }
  if (exists(GIT_BASH_PATH)) {
    return { command: GIT_BASH_PATH, args: ["-lc"], label: "Git Bash", prependChcp: false, verbatim: false };
  }
  const comspec = env["ComSpec"]?.trim();
  return {
    command: comspec !== undefined && comspec !== "" ? comspec : "cmd.exe",
    args: ["/d", "/s", "/c"],
    label: "cmd",
    prependChcp: true,
    verbatim: true,
  };
}

/** 先 UTF-8，出现替换字符再试 GBK（Node 带 ICU 时可用）；都失败则保留 UTF-8 结果。 */
export function decodeOutput(buffer: Buffer): string {
  const utf8 = new TextDecoder("utf-8").decode(buffer);
  if (!utf8.includes("\uFFFD")) {
    return utf8;
  }
  try {
    const gbk = new TextDecoder("gbk").decode(buffer);
    return gbk.includes("\uFFFD") ? utf8 : gbk;
  } catch {
    return utf8;
  }
}

export { truncateUtf8 } from "./output.js";

interface ProcessOutcome extends ProcessExit {
  readonly stdout: Buffer;
  readonly stderr: Buffer;
  readonly clipped: boolean;
}

async function runProcess(
  plan: ShellPlan, command: string, cwd: string, timeoutMs: number, env: NodeJS.ProcessEnv, signal?: AbortSignal,
): Promise<ProcessOutcome> {
  const child = spawn(plan.command, [...plan.args, command], {
    cwd, windowsHide: true, env, stdio: ["ignore", "pipe", "pipe"],
    windowsVerbatimArguments: plan.verbatim, detached: process.platform !== "win32",
  });
  let clipped = false;
  function capture(stream: NodeJS.ReadableStream) {
    const chunks: Buffer[] = [];
    let bytes = 0;
    stream.on("data", (chunk: Buffer) => {
      if (bytes >= MAX_CAPTURE_BYTES) {
        clipped = true;
        return;
      }
      chunks.push(chunk);
      bytes += chunk.length;
    });
    return () => Buffer.concat(chunks);
  }
  const stdout = capture(child.stdout), stderr = capture(child.stderr);
  const outcome = await observeExit(child, timeoutMs, signal, signal === undefined);
  return { ...outcome, stdout: stdout(), stderr: stderr(), clipped };
}

/** 拼接命令输出：头部（命令/cwd/退出码）+ stdout + stderr，超 30KB 截断。 */
function formatOutcome(command: string, cwd: string, outcome: ProcessOutcome) {
  const stdout = decodeOutput(outcome.stdout).trimEnd();
  const stderr = decodeOutput(outcome.stderr).trimEnd();
  const lines: string[] = [
    `$ ${command}`,
    `工作区：${cwd}`,
    outcome.signal !== null ? `退出码：被信号 ${outcome.signal} 终止` : `退出码：${outcome.exitCode ?? "未知"}`,
    "",
    "stdout:",
    stdout === "" ? "(无输出)" : stdout,
    "",
    "stderr:",
    stderr === "" ? "(无输出)" : stderr,
  ];
  return (ok: boolean, prefix = "", next = ""): ToolResult => {
    const body = prefix + lines.join("\n");
    const output = boundedOutput(body, next,
      "\n（输出已截断：单次最多 30720 字节；完整输出请把命令重定向到文件，再用 read_file 读取）");
    return markOutput({ ok, output }, {
      truncated: outcome.clipped || output !== body + next,
      unknown: outcome.stopped !== undefined && outcome.verified === undefined,
    });
  };
}

/** 单次执行 + 失败信息组装。 */
async function runBash(args: Record<string, unknown>, ctx: ToolRunContext): Promise<ToolResult> {
  const commandValue = args["command"];
  if (typeof commandValue !== "string") {
    throw inputError("参数 command 必须是字符串。\n下一步：传要执行的 shell 命令文本，例如 \"node --version\"。");
  }
  const command = commandValue.trim();
  if (command === "") {
    throw inputError("参数 command 不能为空。\n下一步：传要执行的 shell 命令文本，例如 \"node --version\"。");
  }

  const timeoutValue = args["timeout_ms"];
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (timeoutValue !== undefined) {
    if (typeof timeoutValue !== "number" || !Number.isInteger(timeoutValue) || timeoutValue < 1000 || timeoutValue > MAX_TIMEOUT_MS) {
      throw inputError(`参数 timeout_ms 必须是 1000~${MAX_TIMEOUT_MS} 之间的整数（毫秒）。\n下一步：例如 {"command":"npm test","timeout_ms":300000}；不传则默认 ${DEFAULT_TIMEOUT_MS}。`);
    }
    timeoutMs = timeoutValue;
  }

  const env = ctx.env ?? process.env;
  const plan = resolveShell(process.platform, env);
  const shellCommand = plan.prependChcp ? `chcp 65001 >nul && ${command}` : command;
  const outcome = await runProcess(plan, shellCommand, ctx.workspace, timeoutMs, env, ctx.signal);

  if (outcome.spawnError !== undefined) {
    return {
      ok: false,
      output:
        `Error: 无法启动 shell（${plan.command}）：${outcome.spawnError.message}\n` +
        `下一步：检查 MEWCODE_SHELL 是否指向存在的可执行文件；或删除该环境变量，使用默认 shell（Windows 优先 Git Bash，其次 cmd.exe）。`,
    };
  }

  const formatted = formatOutcome(command, ctx.workspace, outcome);

  if (outcome.stopped) {
    const reason = outcome.stopped === "cancel" ? "命令中断" : `命令超时（${timeoutMs} 毫秒）`;
    const status = outcome.verified
      ? `已被终止，已核实进程退出（PID ${outcome.verified.join(",")}）。`
      : outcome.shellExited
        ? "直接启动的 shell 已被终止并收到退出通知，子进程状态及操作结果未知。"
        : "无法确认所有进程退出，结果未知。";
    return formatted(false, `Error: ${reason}，${status}\n\n`,
      "\n下一步：请核对文件和进程状态，避免重复执行。");
  }
  if (outcome.exitCode !== 0) {
    return formatted(false, `Error: 命令退出码 ${outcome.exitCode ?? "未知"}。\n\n`,
      "\n下一步：看上面的 stdout/stderr 定位失败原因；修好后重试，不要重复执行同一条失败命令。");
  }
  return formatted(true);
}

/** `bash` 工具定义。 */
export const bashTool: ToolDefinition = {
  name: "bash",
  description:
    "在工作区目录执行一条前台 shell 命令并返回退出码、stdout、stderr；有超时（默认 120 秒，最大 600 秒）与 30KB 输出截断。" +
    "Windows 默认用 Git Bash（未安装则 cmd.exe），可用 MEWCODE_SHELL 覆盖。适合跑测试、构建、git 查询等；需要读写文件时优先用专用工具。",
  parameters: {
    type: "object",
    properties: {
      command: {
        type: "string",
        description: "要执行的 shell 命令文本，例如 \"npm test\" 或 \"git status --short\"。",
      },
      timeout_ms: {
        type: "integer",
        description: `超时毫秒数，默认 ${DEFAULT_TIMEOUT_MS}，范围 1000~${MAX_TIMEOUT_MS}。`,
      },
    },
    required: ["command"],
    additionalProperties: false,
  },
  readOnly: false,
  async run(args: Record<string, unknown>, ctx: ToolRunContext): Promise<ToolResult> {
    try {
      return boundedResult(await runBash(args, ctx));
    } catch (error) {
      if (error instanceof ToolInputError) {
        return { ok: false, output: `Error: ${error.message}` };
      }
      const message = error instanceof Error ? error.message : String(error);
      return boundedResult({
        ok: false,
        output:
          `Error: 执行命令失败：${message}\n` +
          `下一步：检查命令本身与工作区是否可访问；如果 shell 配置有问题，可先运行 "node --version" 这类简单命令验证。`,
      });
    }
  },
};

export const bashTools: readonly ToolDefinition[] = [bashTool];
