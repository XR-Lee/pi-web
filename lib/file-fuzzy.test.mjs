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
