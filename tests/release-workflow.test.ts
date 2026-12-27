import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const workflow = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8")
  .replaceAll("\r\n", "\n");
const bash = process.platform === "win32"
  ? path.resolve(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(), "../../../bin/bash.exe")
  : "/bin/bash"; // 版本检查的 PATH 仅含当前 Node，不能依赖它查找 Bash。

function step(name: string): string {
  const block = workflow.split("\n      - name: ").find((part) => part.startsWith(name + "\n"));
  assert.ok(block, name);
  return block;
}

// 只提取判定脚本。发布、诊断步骤只读取条件，绝不执行。
function script(name: "Check tag shape" | "Check version matches tag"): string {
  const body = step(name).split("        run: |\n")[1];
  assert.ok(body);
  return body.split("\n").filter((line) => line.startsWith("          "))
    .map((line) => line.slice(10)).join("\n");
}

function guard(ref: string, publish = false, diagnose = false, event = "workflow_dispatch") {
  const cwd = mkdtempSync(path.join(tmpdir(), "mewagent-release-"));
  try {
    const output = path.join(cwd, "guard.txt");
    const run = spawnSync(bash, ["--noprofile", "--norc", "-c", script("Check tag shape")], {
      cwd, encoding: "utf8", windowsHide: true, timeout: 5000,
      env: {
        SystemRoot: process.env.SystemRoot, GITHUB_OUTPUT: output.replaceAll("\\", "/"),
        REF_TYPE: ref === "main" ? "branch" : "tag", REF_NAME: ref, EVENT: event,
        MANUAL_PUBLISH: String(publish), MANUAL_DIAGNOSE: String(diagnose),
      },
    });
    assert.ifError(run.error);
    const fields = existsSync(output) ? readFileSync(output, "utf8") : "";
    return { status: run.status, fields, log: run.stdout + run.stderr };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("手动同时诊断和发布在 guard 失败，诊断与两个发布步骤均不运行", () => {
  const result = guard("v0.4.1", true, true);
  assert.equal(result.status, 1, result.log);
  assert.match(result.log, /冲突|互斥/);
  assert.doesNotMatch(result.fields, /release=true/);
  assert.match(workflow, /publish:\n    name: .*\n    needs: guard\n/);
});

test("诊断和两个发布步骤只消费互斥的 guard 输出", () => {
  const check = step("Check tag shape");
  assert.ok(check.includes("MANUAL_DIAGNOSE: ${{ inputs.diagnose }}"));
  assert.ok(check.includes("MANUAL_PUBLISH: ${{ inputs.publish }}"));
  for (const [name, flag] of [
    ["Publish to npm (provenance)", "release"], ["Create GitHub Release", "release"],
    ["Diagnose trusted publishing (OIDC exchange)", "diagnose"],
  ] as const) {
    assert.ok(workflow.includes(flag + ": ${{ steps.check.outputs." + flag + " }}"));
    assert.equal(step(name).match(/^        if: (.*)$/m)?.[1], "needs.guard.outputs." + flag + " == 'true'");
  }
});

for (const [ref, publish, diagnose, allowed, expected] of [
  ["main", false, false, true, false],
  ["v0.4.1", false, false, true, false],
  ["v0.4.1", false, true, true, false],
  ["main", false, true, true, false],
  ["main", true, false, false, false],
  ["v0.4-s1", true, false, false, false],
  ["v0.4.1", true, false, true, true],
] as const) {
  test(`手动 ${ref} publish=${publish} diagnose=${diagnose}`, () => {
    const result = guard(ref, publish, diagnose);
    assert.equal(result.status, allowed ? 0 : 1, result.log);
    if (allowed) {
      assert.match(result.fields, new RegExp("^release=" + expected + "$", "m"));
      assert.match(result.fields, new RegExp("^diagnose=" + diagnose + "$", "m"));
    } else assert.doesNotMatch(result.fields, /release=true/);
  });
}

for (const [ref, version, checkVersion, expectedPublishes] of [
  ["v0.4-s1", "0.4.1", false, 0],
  ["v0.4.1", "0.4.1", true, 2],
  ["v0.4.1", "0.4.0", true, 0],
] as const) {
  test("推送 " + ref + " 对照包版本 " + version, (t) => {
    const result = guard(ref, false, false, "push");
    assert.equal(result.status, 0, result.log);
    assert.equal(step("Check version matches tag").match(/^        if: (.*)$/m)?.[1],
      "needs.guard.outputs.formal == 'true'");
    assert.ok(workflow.includes("formal: ${{ steps.check.outputs.formal }}"));
    const formal = /^formal=true$/m.test(result.fields);
    assert.equal(formal, checkVersion);
    let valid = true;
    if (formal) {
      const cwd = mkdtempSync(path.join(tmpdir(), "mewagent-version-"));
      t.after(() => rmSync(cwd, { recursive: true, force: true }));
      writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ version }));
      const run = spawnSync(bash, ["--noprofile", "--norc", "-c", script("Check version matches tag")], {
        cwd, encoding: "utf8", windowsHide: true, timeout: 5000,
        env: { SystemRoot: process.env.SystemRoot, REF_NAME: ref, PATH: path.dirname(process.execPath) },
      });
      assert.ifError(run.error);
      assert.equal(run.status, version === ref.slice(1) ? 0 : 1, run.stdout + run.stderr);
      valid = run.status === 0;
    }
    const publishSteps = ["Publish to npm (provenance)", "Create GitHub Release"];
    const count = publishSteps.filter((name) => valid && /^release=true$/m.test(result.fields)
      && step(name).includes("if: needs.guard.outputs.release == 'true'")).length;
    assert.equal(count, expectedPublishes);
    for (const name of ["Typecheck", "Test", "Build", "Verify package contents"]) {
      assert.doesNotMatch(step(name), /^        if:/m);
    }
  });
}
