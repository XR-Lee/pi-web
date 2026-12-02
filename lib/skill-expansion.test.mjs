import assert from "node:assert/strict";
import test from "node:test";
import { stripFrontmatter } from "@earendil-works/pi-coding-agent";

const { expandMultiSkillCommand } = await import("./skill-expansion.ts");
const {
  buildSkillPrompt,
  parseSkillExpansion,
  skillExpansionToCommand,
  splitSkillPrefix,
} = await import("./slash-display.ts");

const SKILLS = [
  { name: "tushare", filePath: "/skills/tushare/SKILL.md", baseDir: "/skills/tushare" },
  { name: "officecli", filePath: "/skills/officecli/SKILL.md", baseDir: "/skills/officecli" },
];

const FILES = {
  "/skills/tushare/SKILL.md": "---\nname: tushare\ndescription: Finance data\n---\n\nUse tushare CLI.",
  "/skills/officecli/SKILL.md": "---\nname: officecli\n---\n\nBuild workbooks.",
};

const readFile = (path) => {
  if (!(path in FILES)) throw new Error(`ENOENT: ${path}`);
  return FILES[path];
};

test("leaves plain prompts and single-skill prompts to pi SDK", () => {
  assert.equal(expandMultiSkillCommand("hello world", SKILLS, readFile), "hello world");
  assert.equal(
    expandMultiSkillCommand("/skill:tushare fetch CSI300", SKILLS, readFile),
    "/skill:tushare fetch CSI300",
  );
});

test("expands two or more leading skills into SDK-compatible blocks that round-trip cleanly", () => {
  const expanded = expandMultiSkillCommand(
    "/skill:tushare /skill:officecli 生成估值表",
    SKILLS,
    readFile,
  );

  assert.match(expanded, /<skill name="tushare" location="\/skills\/tushare\/SKILL\.md">/);
  assert.match(expanded, /References are relative to \/skills\/tushare\./);
  assert.match(expanded, /Use tushare CLI\./);
  assert.doesNotMatch(expanded, /description: Finance data/);
  assert.match(expanded, /<skill name="officecli" location="\/skills\/officecli\/SKILL\.md">/);
  assert.match(expanded, /Build workbooks\./);

  const parsed = parseSkillExpansion(expanded);
  assert.ok(parsed);
  assert.deepEqual(parsed.skills.map((s) => s.name), ["tushare", "officecli"]);
  assert.equal(parsed.args, "生成估值表");
  assert.equal(skillExpansionToCommand(expanded), "/skill:tushare /skill:officecli 生成估值表");
});

test("handles bare multi-skill prompts without trailing args and deduplicates repeats", () => {
  const expanded = expandMultiSkillCommand(
    "/skill:tushare /skill:officecli /skill:tushare",
    SKILLS,
    readFile,
  );
  const parsed = parseSkillExpansion(expanded);
  assert.ok(parsed);
  assert.deepEqual(parsed.skills.map((s) => s.name), ["tushare", "officecli"]);
  assert.equal(parsed.args, "");
});

test("leaves text unchanged when fewer than two leading tokens are known skills, and throws if a matched skill file fails to read", () => {
  assert.equal(
    expandMultiSkillCommand("/skill:tushare /skill:missing task", SKILLS, readFile),
    "/skill:tushare /skill:missing task",
  );
  const brokenSkills = [
    ...SKILLS,
    { name: "broken", filePath: "/skills/broken/SKILL.md", baseDir: "/skills/broken" },
  ];
  assert.throws(
    () => expandMultiSkillCommand("/skill:tushare /skill:broken task", brokenSkills, readFile),
    /Failed to load skill "broken"/,
  );
});

test("strips UTF-8 BOM and CRLF frontmatter identically to pi SDK", () => {
  const bomCrlf = "\uFEFF---\r\nname: officecli\r\ndescription: Excel helper\r\n---\r\n\r\nLine 1.\r\nLine 2.";
  const customReadFile = (path) => (path === "/skills/officecli/SKILL.md" ? bomCrlf : readFile(path));
  const expanded = expandMultiSkillCommand(
    "/skill:tushare /skill:officecli 生成图表",
    SKILLS,
    customReadFile,
  );
  const parsed = parseSkillExpansion(expanded);
  assert.ok(parsed);
  assert.equal(
    parsed.skills[1].body,
    `References are relative to /skills/officecli.\n\n${stripFrontmatter(bomCrlf).trim()}`,
  );
  assert.doesNotMatch(parsed.skills[1].body, /\uFEFF|\r|description: Excel helper/);
});

test("round-trips expand -> restore -> edit chips -> rebuild -> single-skill resend", () => {
  const expanded = expandMultiSkillCommand(
    "/skill:tushare /skill:officecli 拉取沪深300",
    SKILLS,
    readFile,
  );
  const restored = skillExpansionToCommand(expanded);
  assert.equal(restored, "/skill:tushare /skill:officecli 拉取沪深300");

  const { skills, rest } = splitSkillPrefix(restored, { allowBareFinal: true });
  assert.deepEqual(skills, ["tushare", "officecli"]);
  assert.equal(rest, "拉取沪深300");

  // Remove the second chip and rebuild for resend: single skill is left for pi SDK.
  const resent = buildSkillPrompt(skills.slice(0, 1), rest);
  assert.equal(resent, "/skill:tushare 拉取沪深300");
  assert.equal(expandMultiSkillCommand(resent, SKILLS, readFile), "/skill:tushare 拉取沪深300");
});
