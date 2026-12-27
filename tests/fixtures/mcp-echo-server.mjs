#!/usr/bin/env node
// MCP stdio echo fixture（测试用，不联网、不依赖 npx；约定见 docs/v0.2/testing.md 附录 B）。
// 逐行 JSON-RPC：initialize / ping / tools/list / tools/call。
import { createInterface } from "node:readline";

const MODE = process.env.MCP_FIXTURE_MODE ?? "normal";
const SERVER_INFO = { name: "mcp-echo-fixture", version: "1.0.0" };

if (MODE === "crash") {
  process.stderr.write("[mcp-echo-fixture] crash mode：启动即退出\n");
  process.exit(1);
}

const TOOLS = [
  {
    name: "echo",
    description: "回显输入文本",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  },
  {
    name: "fail",
    description: "固定返回 isError 结果",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "slow",
    description: "延迟后返回，用于调用超时测试",
    inputSchema: { type: "object", properties: { ms: { type: "number" } } },
  },
  {
    name: "big",
    description: "返回约 40KB 文本，用于截断测试",
    inputSchema: { type: "object", properties: {} },
  },
];

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function reply(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function replyError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

async function handle(request) {
  const { id, method, params } = request;
  if (method === "initialize") {
    reply(id, {
      protocolVersion: params?.protocolVersion ?? "2025-11-25",
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    });
    return;
  }
  if (method === "ping") {
    reply(id, {});
    return;
  }
  if (method === "tools/list") {
    if (MODE.startsWith("pages")) {
      if (params?.cursor === undefined) {
        const tools = MODE === "pages-schema"
          ? [{ ...TOOLS[0], outputSchema: { type: "object" } },
             { ...TOOLS[2], execution: { taskSupport: "required" } }]
          : [TOOLS[0]];
        reply(id, { tools, nextCursor: "cursor-B" });
      } else if (params.cursor !== "cursor-B" || MODE === "pages-error") {
        replyError(id, -32602, "invalid second page");
      } else if (MODE === "pages-duplicate") {
        reply(id, { tools: [TOOLS[0]] });
      } else if (MODE === "pages-loop") {
        reply(id, { tools: [], nextCursor: "cursor-B" });
      } else if (MODE !== "pages-timeout") {
        reply(id, { tools: [TOOLS[3]] });
      }
      return;
    }
    reply(id, { tools: TOOLS });
    return;
  }
  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments ?? {};
    if (name === "echo") {
      reply(id, { content: [{ type: "text", text: String(args.text ?? "") }] });
      return;
    }
    if (name === "fail") {
      reply(id, { content: [{ type: "text", text: "fixture failure" }], isError: true });
      return;
    }
    if (name === "slow") {
      await new Promise((resolve) => setTimeout(resolve, Number(args.ms ?? 250)));
      reply(id, { content: [{ type: "text", text: "slow done" }] });
      return;
    }
    if (name === "big") {
      reply(id, { content: [{ type: "text", text: "x".repeat(40000) }] });
      return;
    }
    replyError(id, -32602, `未知工具：${String(name)}`);
    return;
  }
  if (typeof method === "string" && method.startsWith("notifications/")) return;
  replyError(id, -32601, `未实现方法：${String(method)}`);
}

const readline = createInterface({ input: process.stdin, terminal: false });
readline.on("line", (line) => {
  const trimmed = line.trim();
  if (trimmed === "") return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    process.stderr.write("[mcp-echo-fixture] 收到非法 JSON 行\n");
    return;
  }
  if (message.id === undefined) return; // notification（如 notifications/initialized）
  if (MODE === "hang") return; // 不响应请求，用于超时测试
  void handle(message);
});
readline.on("close", () => process.exit(0));
