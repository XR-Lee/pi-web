import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./file-fuzzy.ts");
}

test("bounded ranking matches the stable full sort at every cutoff", async () => {
  const { filterFileEntries } = await loadSubject();
  const entries = ["z/a/x", "z/x", "X", "xray", "box", "x/a", "a/x", "x", "x", "none", "x-y"]
    .flatMap((path) => [true, false].map((isDir) => ({ path, isDir })));
  for (const query of ["x", "x/", "xy", "absent"]) {
    const full = filterFileEntries(entries, query, Infinity);
    for (const limit of [-1, NaN, 0.5, ...entries.map((_, i) => i + 1)]) {
      const result = filterFileEntries(entries, query, limit);
      const expected = full.slice(0, limit);
      assert.equal(result.length, expected.length);
      result.forEach((entry, i) => assert.equal(entry, expected[i]));
    }
  }
});

test("builds closed file mentions and quotes paths containing spaces", async () => {
  const { buildAtMentionText, buildFileAtMentionsText } = await loadSubject();

  assert.equal(buildAtMentionText("notes/todo.md", false), "@notes/todo.md ");
  assert.equal(buildAtMentionText("project files/design brief.md", false), "@\"project files/design brief.md\" ");
  assert.equal(
    buildFileAtMentionsText(["notes/todo.md", "project files/design brief.md"]),
    "@notes/todo.md @\"project files/design brief.md\" ",
  );
});

test("ranks extensions and word-start abbreviations while rejecting scattered path letters", async () => {
  const { filterFileEntries, buildEntriesFromFiles } = await loadSubject();
  const entries = buildEntriesFromFiles(
    [
      "components/AppShell.terminal.test.mjs",
      "components/ChatInput.mobile-thinking-menu.test.mjs",
      "components/ChatMinimap.module.css",
      "components/ChatInput.tsx",
      "lib/export-html-skin.ts",
      "public/offline.html",
      "docs/html-preview.md",
      "data/green/绿色资产统计-20261202.html",
    ],
    ["data/empty-folder"],
    new Set(["data/green/绿色资产统计-20261202.html", "data/empty-folder"]),
  );

  const htmlHits = filterFileEntries(entries, "html", 20).map((e) => e.path);
  assert.ok(!htmlHits.includes("components/AppShell.terminal.test.mjs"));
  assert.ok(!htmlHits.includes("components/ChatInput.mobile-thinking-menu.test.mjs"));
  assert.ok(!htmlHits.includes("components/ChatMinimap.module.css"));
  assert.ok(htmlHits.includes("public/offline.html"));
  assert.ok(htmlHits.includes("data/green/绿色资产统计-20261202.html"));
  // Extension match (.html) beats mid-word substring (export-html-skin.ts).
  assert.ok(htmlHits.indexOf("public/offline.html") < htmlHits.indexOf("lib/export-html-skin.ts"));

  // Word-start abbreviation still finds ChatInput.tsx.
  assert.equal(filterFileEntries(entries, "chinp", 5)[0]?.path, "components/ChatInput.tsx");
  // Multi-word queries narrow across path and filename/extension.
  assert.deepEqual(
    filterFileEntries(entries, "green html", 5).map((e) => e.path),
    ["data/green/绿色资产统计-20261202.html"],
  );
  // Standalone empty directories can be matched too.
  assert.ok(filterFileEntries(entries, "empty-folder", 5).some((e) => e.path === "data/empty-folder" && e.isDir));
});
