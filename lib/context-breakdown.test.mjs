import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { computeContextBreakdown, computeFileContextBreakdown } = await jiti.import("./context-breakdown.ts");
const { openSessionForRead } = await jiti.import("./session-reader.ts");
const { SessionManager } = await jiti.import("@earendil-works/pi-coding-agent");

const tool = (name) => ({ name, description: "d", parameters: { type: "object", properties: {} } });

test("counts the replayed system prompt and tools once", () => {
  const messages = [
    {
      role: "system",
      content: "",
      sections: { preamble: "a".repeat(40), project_context: "b".repeat(80), skills: "c".repeat(40), cwd: "d".repeat(8) },
      toolsAdded: [tool("read"), tool("bash")],
      timestamp: 1,
    },
    { role: "user", content: "u".repeat(40), timestamp: 2 },
    // A later patch replaces a section and drops a tool; it must not count twice.
    { role: "system", content: "", sections: { project_context: "e".repeat(20), cwd: null }, toolsRemoved: [{ name: "bash" }], timestamp: 3 },
  ];
  const result = computeContextBreakdown(messages);
  // preamble 40 + project_context 20 + skills 40; cwd was removed.
  assert.equal(result.systemPrompt, 25);
  assert.equal(result.tools, Math.ceil(JSON.stringify([tool("read")]).length / 4));
  assert.equal(result.conversation, 10);
  assert.equal(result.toolResults, 0);
});

test("counts tool results separately from the conversation", () => {
  const result = computeContextBreakdown([
    { role: "user", content: [{ type: "text", text: "x".repeat(8) }], timestamp: 1 },
    {
      role: "assistant",
      content: [{ type: "thinking", thinking: "t".repeat(8) }, { type: "toolCall", id: "c", name: "read", arguments: {} }],
      timestamp: 2,
    },
    { role: "toolResult", toolCallId: "c", toolName: "read", content: [{ type: "text", text: "r".repeat(400) }], timestamp: 3 },
    { role: "compactionSummary", summary: "s".repeat(40), tokensBefore: 1, timestamp: 4 },
    { role: "bashExecution", command: "ls", output: "o".repeat(400), exitCode: 0, cancelled: false, truncated: false, excludeFromContext: true, timestamp: 5 },
  ]);
  assert.deepEqual(result, { systemPrompt: 0, tools: 0, conversation: 2 + 4 + 10, toolResults: 100 });
});

test("file breakdown reuses the read-only parse and refreshes after an append", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-breakdown-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "s.jsonl");
  const timestamp = "2026-01-01T00:00:00Z";
  const message = (id, parentId, content) => JSON.stringify({
    type: "message", id, parentId, timestamp, message: { role: "user", content },
  }) + "\n";
  writeFileSync(path, JSON.stringify({ type: "session", version: 3, id: "s", cwd: dir, timestamp }) + "\n" + message("m1", null, "1234"));

  openSessionForRead(path);
  const open = t.mock.method(SessionManager, "open");
  const first = computeFileContextBreakdown(path);
  assert.equal(first.conversation, 1);
  assert.equal(open.mock.callCount(), 0, "already parsed by another reader");
  assert.equal(computeFileContextBreakdown(path), first, "unchanged file reuses the breakdown");

  appendFileSync(path, message("m2", "m1", "abcdefgh"));
  assert.equal(computeFileContextBreakdown(path).conversation, 3);
  assert.equal(open.mock.callCount(), 1);
});
