// MewAgent 测试骨架（S0-1）：确保 npm test 链路可用，S0-2 起在此补充核心测试。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

interface PackageManifest {
  name: string;
  version: string;
  type: string;
  private?: boolean;
  license?: string;
  files?: string[];
  engines: { node: string };
  scripts: Record<string, string>;
}

const manifestPath = fileURLToPath(new URL("../package.json", import.meta.url));
const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown as PackageManifest;

test("工程清单：name/version/type 符合预期", () => {
  assert.equal(manifest.name, "mewagent");
  // 每次发版由 V4-6-1 之类的发布 task 同步更新；这里固定值是为了在发版时发现漏改。
  assert.equal(manifest.version, "0.4.0");
  assert.equal(manifest.type, "module");
});

test("发布配置：private/license/files/prepublishOnly 已就位（V2-5-1）", () => {
  assert.equal(manifest.private, false);
  assert.equal(manifest.license, "MIT");
  assert.ok(manifest.files?.includes("dist"));
  assert.ok(manifest.files?.includes("README.md"));
  assert.ok(manifest.files?.includes("mcp.example.json"));
  assert.ok(manifest.files?.includes(".env.example"));
  assert.ok(!manifest.files?.includes("docs"));
  assert.ok(!manifest.files?.includes("AGENTS.md"));
  assert.equal(manifest.scripts.prepublishOnly, "npm run typecheck && npm test && npm run build");
});

test("LICENSE 文件为 MIT 且署名正确", () => {
  const license = readFileSync(fileURLToPath(new URL("../LICENSE", import.meta.url)), "utf8");
  assert.match(license, /^MIT License\r?\n/);
  assert.match(license, /Copyright \(c\) 2026 zcslack17858645276-del/);
  assert.match(license, /THE SOFTWARE IS PROVIDED "AS IS"/);
});

test("工程清单：engines.node 要求 >=22", () => {
  assert.equal(manifest.engines.node, ">=22");
});

test("工程清单：typecheck / test / build 脚本已就位", () => {
  for (const script of ["dev", "build", "start", "typecheck", "test"]) {
    assert.ok(manifest.scripts[script], `缺少 npm script: ${script}`);
  }
});
