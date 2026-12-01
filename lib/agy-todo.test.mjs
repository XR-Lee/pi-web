import assert from "node:assert/strict";
import test from "node:test";
import { splitAgyTodo } from "./agy-todo.ts";

const assistant = (...content) => ({ role: "assistant", content, stopReason: "toolUse" });
const call = (toolName, toolCallId, input = {}) => ({ type: "toolCall", toolName, toolCallId, input });
const todo = (id, ...entries) => call("agy_todo", id, { entries });
const step = (content, status) => ({ content, status });

const results = new Map();

test("promotes the last snapshot in a mixed batch without reordering or losing its events", () => {
  const old = todo("one", step("Inspect code", "in_progress"));
  const latest = todo("two", step("Inspect code", "completed"), step("Publish", "pending"), step("Run tests", "in_progress"));
  const bash = call("agy_bash", "bash", { command: "npm test" });
  const note = { type: "text", text: "Run the focused tests." };
  const read = call("agy_read", "read");
  const original = assistant(old, bash, note, latest, read);
  const split = splitAgyTodo(original, results);

  assert.equal(split.plan.current.content, "Run tests");
  assert.deepEqual(split.timeline.content, [bash, note, read]);
  assert.deepEqual(split.history.content, [old, latest]);
  assert.equal(split.history.content[0], old);
  assert.equal(split.timeline.content[1], note);
  assert.deepEqual(original.content, [old, bash, note, latest, read]);
});

test("uses live inputs as soon as complete, and still shows the last step of a finished plan", () => {
  const pending = todo("live", step("Run tests", "pending"));
  const partial = { ...pending, rawInput: '{"entries":[' };
  const streaming = assistant(partial);
  assert.equal(splitAgyTodo(streaming, results).timeline, streaming);
  const live = splitAgyTodo(assistant(pending), results);
  assert.equal(live.plan.current.content, "Run tests");
  assert.equal(live.timeline, null);
  const finished = todo("done", step("Inspect code", "done"), step("Run tests", "completed"));
  assert.equal(splitAgyTodo(assistant(finished), results).plan.current.content, "Run tests");
  assert.deepEqual(splitAgyTodo(assistant(finished, todo("clear")), results).plan.steps, []);
});

test("keeps failed or unsupported plan calls in the regular timeline", () => {
  const previous = todo("old", step("Known step", "in_progress"));
  const failed = todo("failed", step("Failed update", "in_progress"));
  const malformed = todo("malformed", null);
  const failureResult = { role: "toolResult", toolCallId: "failed", isError: true, content: [{ type: "text", text: "Failed" }] };
  const withFailure = new Map([["failed", failureResult]]);
  const split = splitAgyTodo(assistant(previous, failed, malformed), withFailure);
  assert.equal(split.plan.current.content, "Known step");
  assert.deepEqual(split.timeline.content, [failed, malformed]);
  assert.equal(withFailure.get("failed"), failureResult);

  const stopped = { ...assistant(failed), stopReason: "aborted" };
  assert.equal(splitAgyTodo(stopped, results).timeline, stopped);
});
