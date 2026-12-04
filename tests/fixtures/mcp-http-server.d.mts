// `mcp-http-server.mjs` 的类型声明：fixture 用纯 JS（要被 node 直接执行），
// 测试用 tsx/tsc 检查，靠这份声明拿到类型。字段与 fixture 的返回值保持一致。
export interface FakeMcpServerOptions {
  host?: string;
  port?: number;
  fault?: "none" | "401" | "slow" | "abort" | "badjson";
  slowMs?: number;
  quiet?: boolean;
  sseResponse?: boolean;
}

export interface FakeMcpServer {
  host: string;
  port: number;
  /** Streamable HTTP 端点（POST /mcp）。 */
  url: string;
  /** 旧式 SSE 端点（GET /sse）。 */
  sseUrl: string;
  close(): Promise<void>;
}

export function startFakeMcpServer(options?: FakeMcpServerOptions): Promise<FakeMcpServer>;
