import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: false });
const sessionReader = await jiti.import("./session-reader.ts");
const { computeSessionStats } = await jiti.import("./session-stats.ts");
const { getSubagentUsage } = await jiti.import("./subagent-usage.ts");

function assistant(output, cost) {
  return JSON.stringify({
    type: "message",
    message: { role: "assistant", content: [], usage: { input: 0, output, cacheRead: 0, cacheWrite: 0, cost: { total: cost } } },
  });
}

test("sums only this parent's subagents and reparses a file only after it changes", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-subagent-usage-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const mine = join(dir, "mine.jsonl");
  const other = join(dir, "other.jsonl");
  writeFileSync(mine, `${assistant(100, 0.5)}\n`);
  writeFileSync(other, `${assistant(999, 9)}\n`);
  const relation = (parentSessionId) => ({ kind: "subagent", parentSessionId, profile: "explore", description: "d", status: "completed" });
  const original = sessionReader.listAllSessions;
  t.after(() => { sessionReader.listAllSessions = original; });
  // jiti exposes the module namespace object shared with subagent-usage.ts.
  sessionReader.listAllSessions = async () => [
    { id: "a", path: mine, relation: relation("parent") },
    { id: "b", path: other, relation: relation("someone-else") },
    { id: "c", path: join(dir, "missing.jsonl"), relation: relation("parent") },
    { id: "parent", path: join(dir, "parent.jsonl") },
  ];

  const read = t.mock.method(fs, "readFile");
  syncBuiltinESMExports();
  t.after(() => { read.mock.restore(); syncBuiltinESMExports(); });
  const expected = { count: 2, tokens: 100, cost: 0.5 };
  assert.deepEqual(await getSubagentUsage("parent"), expected);
  assert.deepEqual(await getSubagentUsage("parent"), expected);
  assert.equal(read.mock.callCount(), 1);

  appendFileSync(mine, `${assistant(50, 0.25)}\n`);
  assert.deepEqual(await getSubagentUsage("parent"), { count: 2, tokens: 150, cost: 0.75 });
  assert.equal(read.mock.callCount(), 2);
});

test("bounded reads skip non-usage lines and match session stats", async (t) => {
  const usage = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, totalTokens: 999, cost: { total: 0.25 } };
  const entries = [
    ...["assistant", "toolResult", "user", "custom"].map(role => ({ type: "message", message: { role, usage } })),
    ...["usage", "compaction", "branch_summary", "custom"].map(type => ({ type, usage })),
    { type: "usage", usage: { output: 3, cost: { output: 0.5 } } },
    { type: "message", message: { role: "user", content: "x".repeat(65536) } },
  ];
  const stats = computeSessionStats(entries);
  const lines = entries.map(e => JSON.stringify(e));
  const raw = [...lines, '{"usage":'].join("\n");
  const children = Array.from({ length: 9 }, (_, i) => ({ path: `mock:${i}`, relation: { kind: "subagent", parentSessionId: "p" } }));
  const original = sessionReader.listAllSessions;
  sessionReader.listAllSessions = async () => children;
  t.after(() => { sessionReader.listAllSessions = original; });
  t.mock.method(fs, "stat", async () => ({ size: raw.length, mtimeMs: 1 }));
  let active = 0, peak = 0;
  t.mock.method(fs, "readFile", async () => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return raw;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const parse = t.mock.method(JSON, "parse");
  assert.deepEqual(await getSubagentUsage("p"), { count: 9, tokens: 9 * stats.tokens.total, cost: 9 * stats.cost });
  assert.equal(peak, 4);
  assert.equal(parse.mock.calls.some(c => c.arguments[0] === lines.at(-1)), false);
});
