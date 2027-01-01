import type { McpConfigFile } from "../mcp/config.js";

const sensitive = /secret|token|key|pass|cred|auth|cookie|session|signature|^sig$/i;

/** 仅跟随本工作区显式收到的配置，不扫描宿主环境。 */
export class Credentials {
  readonly #values = new Set<string>();

  constructor(apiKey?: string) {
    if (apiKey) this.#values.add(apiKey);
  }

  protect = (config: McpConfigFile) => {
    for (const server of Object.values(config.servers)) {
      if (server.kind === "stdio") {
        for (const [key, value] of Object.entries(server.env)) {
          if (value && sensitive.test(key)) this.#values.add(value);
        }
      } else {
        for (const value of Object.values(server.headers)) {
          if (value) this.#values.add(value);
          const token = /^(?:Bearer|Basic)\s+(.+)$/i.exec(value)?.[1];
          if (token) this.#values.add(token);
        }
        const url = URL.parse(server.url);
        if (url?.password) this.#values.add(url.password);
        url?.searchParams.forEach((value, name) => { if (value && sensitive.test(name)) this.#values.add(value); });
      }
    }
  };

  redact = (text: string): string => {
    for (const value of this.#values) text = text.replaceAll(value, "[REDACTED]");
    return text;
  };

  containsSensitiveJson(raw: string): boolean {
    if (this.redact(raw) !== raw) return true;
    if (!this.#values.size || !raw.includes("\\")) return false;
    // 先还原转义片段，覆盖重复键被 JSON.parse 覆盖、以及仅有部分 JSON 的情形。
    const decoded = raw.replace(/\\(?:u[\da-fA-F]{4}|["\\/bfnrt])/g, part => JSON.parse('"' + part + '"') as string);
    if (this.redact(decoded) !== decoded) return true;
    // 工具事件、审批和 Hook 看到解析后的字符串。转义过的键和值须在进入循环前检查。
    let found = false;
    try {
      JSON.parse(raw, (key, value: unknown) => {
        if (this.redact(key) !== key || (typeof value === "string" && this.redact(value) !== value)) found = true;
        return value;
      });
    } catch (error) {
      // 损坏的 JSON 沿用原有错误回填。若因嵌套过深等原因无法检查，则拒绝派发。
      return !(error instanceof SyntaxError);
    }
    return found;
  }

  // 流式增量可能刚好在凭据中间分开。只暂留可能组成凭据的尾部，正常文本仍逐片交付。
  stream(emit?: (text: string) => void) {
    let pending = "";
    const write = (delta: string) => {
      const text = this.redact(pending + delta);
      let keep = 0;
      for (const value of this.#values) {
        for (let size = Math.min(text.length, value.length - 1); size > keep; size--) {
          if (text.endsWith(value.slice(0, size))) {
            keep = size;
            break;
          }
        }
      }
      pending = text.slice(text.length - keep);
      if (text.length > keep) emit?.(text.slice(0, text.length - keep));
    };
    return { write, end() { if (pending) emit?.(pending); } };
  }
}
