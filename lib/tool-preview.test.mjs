import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
const { getToolPreview } = await createJiti(import.meta.url).import("./tool-preview.ts");

const preview = (input) => getToolPreview({ input });
test("tool preview truncation never leaves half of an emoji", () => {
  for (const text of ["x".repeat(119) + "💡tail", "💡".repeat(61)]) {
    for (const input of [{ command: text }, { other: text }, { nested: { value: text } }, { nested: [{ value: text }, { value: "tail" }] }]) {
      const result = preview(input).text;
      assert.equal(result.isWellFormed(), true);
      assert.ok(result.length > 0 && result.length <= 120);
    }
  }
});

test("tool headers prefer the search, preserve path metadata, and read nested arguments", () => {
  assert.deepEqual(preview({ pattern: "TODO", path: "src" }), { text: "TODO" });
  assert.deepEqual(preview({ query: "find me", path: "src" }), { text: "find me" });
  assert.deepEqual(preview({ path: "/long/path/a.ts" }), { text: "/long/path/a.ts", path: "/long/path/a.ts" });
  assert.deepEqual(preview({ command: ["bash", "-lc", "ls"] }), { text: "bash -lc ls" });
  assert.deepEqual(preview({ questions: [{ question: "Which?" }, { question: "Why?" }] }), { text: "Which?, Why?" });
  assert.deepEqual(preview({ nested: [{ task: "work" }], description: "Audit" }), { text: "Audit" });
  assert.deepEqual(preview({ empty: {}, ids: [1, 2, 3] }), { text: "1, 2, 3" });
  assert.deepEqual(preview({ command: {}, path: "file" }), { text: "file", path: "file" });
  assert.deepEqual(preview({ empty: [] }), { text: "" });
  const cycle = {}; cycle.self = cycle;
  assert.deepEqual(preview(cycle), { text: "" });
  assert.equal(preview({ x: "x".repeat(300) }).text.length, 120);
});

test("command previews drop only a leading cd into the session cwd", () => {
  const cmd = (command, cwd = "/root/app") => getToolPreview({ input: { command } }, cwd).text;
  assert.equal(cmd("cd /root/app && git status"), "git status");
  assert.equal(cmd("cd /root/app/ ; ls"), "ls");
  assert.equal(cmd(`cd "/root/app" && ls`), "ls");
  assert.equal(cmd("cd /root/app && ls", "/root/app/"), "ls");
  assert.equal(cmd("cd /root/app-wt && ls"), "cd /root/app-wt && ls");
  assert.equal(cmd("cd /root/app/sub && ls"), "cd /root/app/sub && ls");
  assert.equal(cmd("cd /root/app && "), "cd /root/app && ");
  assert.equal(getToolPreview({ input: { command: "cd /root/app && ls" } }).text, "cd /root/app && ls");
  assert.equal(getToolPreview({ input: { pattern: "cd /root/app && x" } }, "/root/app").text, "cd /root/app && x");
});

test("a catch-all's preview skips what its title and icon already show", () => {
  const agy = (input) => getToolPreview({ toolName: "agy_tool", input });
  assert.deepEqual(agy({ description: "review a.ts", model: "claude/opus", title: "pi agent: review a.ts", kind: "other" }), { text: "claude/opus" });
  assert.deepEqual(agy({ title: "Run something", kind: "other" }), { text: "" });
  assert.deepEqual(agy({ query: "pi", title: "Search pi", kind: "search" }), { text: "" });
  assert.deepEqual(
    agy({ query: '"market timing" OR "CPPI"', title: '"\\"market timing\\" OR \\"CPPI\\"" on Web', kind: "search" }),
    { text: '"market timing" OR "CPPI"' },
  );
  assert.deepEqual(
    agy({ title: '"\\"alpha\\" beta" on Web', kind: "search" }),
    { text: '"alpha" beta' },
  );
  assert.deepEqual(
    agy({ path: "/repo/old.ts", destination: "/repo/new.ts", title: "move", kind: "move" }),
    { text: "/repo/new.ts", path: "/repo/new.ts" },
  );
  assert.deepEqual(
    agy({ Path: "/repo/old.ts", DestinationPath: "/repo/legacy-new.ts", title: "Move file", kind: "move" }),
    { text: "/repo/legacy-new.ts", path: "/repo/legacy-new.ts" },
  );
  // Even when the title repeats the destination or another preview key is present, keep `path` pointing at the destination.
  assert.deepEqual(
    agy({ path: "/repo/old.ts", destination: "/repo/new.ts", title: "Move to /repo/new.ts", kind: "move" }),
    { text: "", path: "/repo/new.ts" },
  );
  assert.deepEqual(
    agy({ pattern: "*.ts", destination: "/repo/new.ts", title: "move", kind: "move" }),
    { text: "/repo/new.ts", path: "/repo/new.ts" },
  );
  assert.deepEqual(getToolPreview({ toolName: "mcp__x", input: { title: "Doc", kind: "k" } }), { text: "Doc" });
});
