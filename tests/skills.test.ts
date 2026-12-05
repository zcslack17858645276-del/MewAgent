// V4-2-1：Skill 加载器验收测试。
//
// 覆盖：frontmatter（name/description 缺省与回退）、项目级信任开关、总开关、
// 8KB 截断（超限截断 + 只提示一次）、坏文件/坏目录名跳过、项目级覆盖用户级。

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  SKILL_MAX_CHARS,
  isProjectSkillsEnabled,
  isSkillsEnabled,
  loadSkills,
  parseSkillFile,
} from "../src/context/skills.js";

function makeWorkspace(): { workspace: string; userConfigDir: string } {
  const root = mkdtempSync(path.join(tmpdir(), "mewcode-skills-"));
  const workspace = path.join(root, "workspace");
  const userConfigDir = path.join(root, "user-config");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(userConfigDir, { recursive: true });
  return { workspace, userConfigDir };
}

function writeSkill(baseDir: string, dirName: string, content: string): string {
  const dir = path.join(baseDir, "skills", dirName);
  mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, "SKILL.md");
  writeFileSync(filePath, content, "utf8");
  return filePath;
}

const releaseSkill = `---
name: release-notes
description: 按仓库约定写发布说明
---
# 发布说明
1. 先跑 npm test。
2. 按 feat/fix 分组。
`;

describe("Skill 加载器（V4-2-1）", () => {
  it("加载用户级技能：frontmatter name/description + 正文", () => {
    const { workspace, userConfigDir } = makeWorkspace();
    const filePath = writeSkill(userConfigDir, "release", releaseSkill);

    const catalog = loadSkills({ workspace, env: {}, userConfigDir });
    assert.equal(catalog.enabled, true);
    assert.equal(catalog.skills.length, 1);
    const skill = catalog.skills[0];
    assert.ok(skill !== undefined);
    assert.equal(skill.name, "release-notes");
    assert.equal(skill.description, "按仓库约定写发布说明");
    assert.equal(skill.source, "user");
    assert.equal(skill.path, filePath);
    assert.equal(skill.truncated, false);
    assert.ok(skill.body.includes("先跑 npm test"));
    assert.equal(catalog.notice, "技能：已加载 1 个");
  });

  it("缺省 name 回退目录名，缺省 description 取正文首个非空行", () => {
    const { workspace, userConfigDir } = makeWorkspace();
    writeSkill(userConfigDir, "deploy", "# 部署步骤\n先构建再发布。\n");

    const catalog = loadSkills({ workspace, env: {}, userConfigDir });
    const skill = catalog.skills[0];
    assert.ok(skill !== undefined);
    assert.equal(skill.name, "deploy");
    assert.equal(skill.description, "部署步骤");
  });

  it("frontmatter name 非法时回退目录名", () => {
    const { workspace, userConfigDir } = makeWorkspace();
    writeSkill(userConfigDir, "ok-name", "---\nname: Bad Name\n---\n正文\n");

    const catalog = loadSkills({ workspace, env: {}, userConfigDir });
    assert.equal(catalog.skills[0]?.name, "ok-name");
  });

  it("项目级技能默认不加载，目录存在时提示开关", () => {
    const { workspace, userConfigDir } = makeWorkspace();
    writeSkill(workspace + path.sep + ".mewcode", "proj", "# 项目技能\n正文\n");

    const catalog = loadSkills({ workspace, env: {}, userConfigDir });
    assert.equal(catalog.skills.length, 0);
    assert.ok(catalog.notice?.includes("项目级 skills/ 存在但未启用"), catalog.notice ?? "");
  });

  it("MEWCODE_PROJECT_SKILLS=1 时加载项目级技能，来源为 project", () => {
    const { workspace, userConfigDir } = makeWorkspace();
    writeSkill(workspace + path.sep + ".mewcode", "proj", "# 项目技能\n正文\n");

    const catalog = loadSkills({
      workspace,
      env: { MEWCODE_PROJECT_SKILLS: "1" },
      userConfigDir,
    });
    assert.equal(catalog.skills.length, 1);
    assert.equal(catalog.skills[0]?.source, "project");
  });

  it("项目级覆盖用户级同名技能并提示", () => {
    const { workspace, userConfigDir } = makeWorkspace();
    writeSkill(userConfigDir, "same", "---\nname: shared\ndescription: 用户版\n---\n用户正文\n");
    writeSkill(
      workspace + path.sep + ".mewcode",
      "same",
      "---\nname: shared\ndescription: 项目版\n---\n项目正文\n",
    );

    const catalog = loadSkills({
      workspace,
      env: { MEWCODE_PROJECT_SKILLS: "1" },
      userConfigDir,
    });
    assert.equal(catalog.skills.length, 1);
    assert.equal(catalog.skills[0]?.description, "项目版");
    assert.ok(catalog.notice?.includes("项目级覆盖用户级同名技能"), catalog.notice ?? "");
  });

  it("MEWCODE_SKILLS=0 时全部关闭", () => {
    const { workspace, userConfigDir } = makeWorkspace();
    writeSkill(userConfigDir, "release", releaseSkill);

    const catalog = loadSkills({ workspace, env: { MEWCODE_SKILLS: "0" }, userConfigDir });
    assert.equal(catalog.enabled, false);
    assert.equal(catalog.skills.length, 0);
    assert.equal(catalog.notice, undefined);
    assert.equal(isSkillsEnabled({ MEWCODE_SKILLS: "off" }), false);
    assert.equal(isSkillsEnabled({}), true);
    assert.equal(isProjectSkillsEnabled({ MEWCODE_PROJECT_SKILLS: "yes" }), true);
  });

  it("目录名不合规时跳过并提示", () => {
    const { workspace, userConfigDir } = makeWorkspace();
    writeSkill(userConfigDir, "Bad Dir", "# 正文\n");

    const catalog = loadSkills({ workspace, env: {}, userConfigDir });
    assert.equal(catalog.skills.length, 0);
    assert.ok(catalog.notice?.includes("目录名不合规"), catalog.notice ?? "");
  });

  it("子目录里没有 SKILL.md 时静默忽略（允许放资源文件）", () => {
    const { workspace, userConfigDir } = makeWorkspace();
    const dir = path.join(userConfigDir, "skills", "assets");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "README.md"), "没有 SKILL.md\n", "utf8");

    const catalog = loadSkills({ workspace, env: {}, userConfigDir });
    assert.equal(catalog.skills.length, 0);
    assert.equal(catalog.notice, undefined);
  });

  it("正文 5000 字符不截断", () => {
    const { workspace, userConfigDir } = makeWorkspace();
    writeSkill(userConfigDir, "long", `# 长技能\n${"a".repeat(5000)}`);

    const catalog = loadSkills({ workspace, env: {}, userConfigDir });
    const skill = catalog.skills[0];
    assert.ok(skill !== undefined);
    assert.equal(skill.truncated, false);
    assert.equal(skill.body.length, 5000 + "# 长技能\n".length);
  });

  it("正文超过 8KB 时截断到上限并带提示（只提示一次）", () => {
    const { workspace, userConfigDir } = makeWorkspace();
    writeSkill(userConfigDir, "huge", `# 巨长技能\n${"b".repeat(9000)}`);

    const catalog = loadSkills({ workspace, env: {}, userConfigDir });
    const skill = catalog.skills[0];
    assert.ok(skill !== undefined);
    assert.equal(skill.truncated, true);
    assert.ok(skill.body.length <= SKILL_MAX_CHARS, String(skill.body.length));
    assert.ok(skill.body.includes("技能正文超过 8KB，已截断"));
    assert.ok(catalog.notice?.includes("正文超过 8KB，已截断"), catalog.notice ?? "");
    assert.equal(catalog.notice?.match(/已截断/g)?.length, 1);
  });

  it("坏 frontmatter（缺结束的 ---）跳过并提示", () => {
    const { workspace, userConfigDir } = makeWorkspace();
    writeSkill(userConfigDir, "broken", "---\nname: broken\ndescription: 没结束\n正文\n");

    const catalog = loadSkills({ workspace, env: {}, userConfigDir });
    assert.equal(catalog.skills.length, 0);
    assert.ok(catalog.notice?.includes("frontmatter 缺少结束的 ---"), catalog.notice ?? "");
  });

  it("未知 frontmatter 键忽略，正文为空则跳过", () => {
    const { workspace, userConfigDir } = makeWorkspace();
    writeSkill(userConfigDir, "extra", "---\nname: extra\nfoo: bar\n---\n正文\n");
    writeSkill(userConfigDir, "empty", "---\nname: empty\n---\n   \n");

    const catalog = loadSkills({ workspace, env: {}, userConfigDir });
    assert.equal(catalog.skills.length, 1);
    assert.equal(catalog.skills[0]?.name, "extra");
    assert.ok(catalog.notice?.includes("正文为空"), catalog.notice ?? "");
  });

  it("读 SKILL.md 失败（非 ENOENT）时跳过该技能，其它技能仍加载", () => {
    const { workspace, userConfigDir } = makeWorkspace();
    writeSkill(userConfigDir, "good", "# 好技能\n正文\n");
    writeSkill(userConfigDir, "locked", "# 锁住\n正文\n");

    const catalog = loadSkills({
      workspace,
      env: {},
      userConfigDir,
      readFile: (filePath) => {
        if (filePath.includes(`${path.sep}locked${path.sep}`)) {
          throw new Error("EACCES: permission denied");
        }
        return "# 好技能\n正文\n";
      },
    });
    assert.deepEqual(
      catalog.skills.map((skill) => skill.name),
      ["good"],
    );
    assert.ok(catalog.notice?.includes("读取 SKILL.md 失败"), catalog.notice ?? "");
  });

  it("多个技能按名字升序", () => {
    const { workspace, userConfigDir } = makeWorkspace();
    writeSkill(userConfigDir, "zeta", "# z\n正文\n");
    writeSkill(userConfigDir, "alpha", "# a\n正文\n");

    const catalog = loadSkills({ workspace, env: {}, userConfigDir });
    assert.deepEqual(
      catalog.skills.map((skill) => skill.name),
      ["alpha", "zeta"],
    );
  });

  it("parseSkillFile 对 CRLF 与无 frontmatter 的处理", () => {
    const parsed = parseSkillFile("# 标题\r\n正文行\r\n", "fallback");
    assert.ok(!(typeof parsed === "string"));
    assert.equal(parsed.name, "fallback");
    assert.equal(parsed.description, "标题");
    assert.equal(parsed.body, "# 标题\n正文行");
  });
});
