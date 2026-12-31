import { spawn } from "node:child_process";
import { once } from "node:events";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { McpStdioServerConfig } from "./config.js";

/**
 * SDK 默认 stdio 合入宿主的 HOME 等变量，Windows 路径查找还会临时 chdir。
 * 项目端只替换子进程启动与管道，协议、分帧、校验和请求生命周期仍由 SDK 负责。
 */
export function projectStdio(
  server: McpStdioServerConfig,
  project: { cwd: string; env: NodeJS.ProcessEnv; isCurrent: () => boolean },
): Transport {
  const buffer = new ReadBuffer();
  function launch() {
    if (!project.isCurrent()) throw new Error("项目目录已改变，请重新打开项目。");
    return spawn(server.command, server.args, {
      cwd: project.cwd, windowsHide: true, shell: false, stdio: ["pipe", "pipe", "ignore"],
      env: { ...project.env, ...server.env },
    });
  }
  let child: ReturnType<typeof launch> | undefined;
  let closed: Promise<void> | undefined;
  const transport: Transport = {
    async start() {
      if (closed) throw new Error("MCP 子进程已启动。");
      const proc = child = launch();
      closed = new Promise<void>(resolve => proc.once("close", () => {
        child = undefined;
        buffer.clear();
        resolve();
        transport.onclose?.();
      }));
      const report = (error: Error) => transport.onerror?.(error);
      proc.on("error", report);
      proc.stdin.on("error", report);
      proc.stdout.on("error", report);
      proc.stdout.on("data", (chunk: Buffer) => {
        try {
          buffer.append(chunk);
          for (let message = buffer.readMessage(); message; message = buffer.readMessage()) {
            transport.onmessage?.(message);
          }
        } catch {
          report(new Error("MCP 服务返回了无效消息，请检查服务输出。"));
          proc.kill();
        }
      });
      await once(proc, "spawn");
    },
    async send(message) {
      const proc = child;
      if (!proc || !proc.stdin.writable) throw new Error("MCP 连接已关闭。");
      const line = serializeMessage(message);
      await new Promise<void>((resolve, reject) => proc.stdin.write(line, error => error ? reject(error) : resolve()));
    },
    async close() {
      const proc = child;
      if (!proc || !closed) return;
      proc.stdin.end();
      const terminate = setTimeout(() => proc.kill("SIGKILL"), 2_000);
      let deadline: NodeJS.Timeout | undefined;
      try {
        await Promise.race([closed, new Promise<never>((_, reject) => {
          deadline = setTimeout(() => reject(new Error("无法确认 MCP 子进程退出。")), 4_000);
        })]);
      } finally {
        clearTimeout(terminate);
        clearTimeout(deadline);
      }
    },
  };
  return transport;
}
