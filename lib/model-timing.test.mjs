import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { TimingRecorder, foldModelTiming, MODEL_TIMING_TYPE } = await jiti.import("./model-timing.ts");
const { SessionManager } = await jiti.import("@earendil-works/pi-coding-agent");

function assistant(timestamp, output, stopReason = "stop") {
  return {
    role: "assistant",
    content: [{ type: "text", text: "ok" }],
    api: "openai-completions",
    provider: "test",
    model: "m",
    usage: { input: 1, output, cacheRead: 0, cacheWrite: 0, totalTokens: 1 + output, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason,
    timestamp,
  };
}

/** Replays one call: request at `at`, events at the given clock times, ending at `end`. */
function call(recorder, clock, message, updates, end) {
  recorder.observe({ type: "message_start", message });
  for (const [time, update] of updates) {
    clock.now = time;
    recorder.observe({ type: "message_update", message, assistantMessageEvent: update });
  }
  clock.now = end;
  recorder.observe({ type: "message_end", message });
}

test("records TTFT from the first non-empty delta, thinking included, and skips failed calls", () => {
  const clock = { now: 0 };
  const recorder = new TimingRecorder(() => clock.now);
  const entries = [];
  const sm = { appendCustomEntry: (customType, data) => { entries.push({ customType, data }); return "x"; } };

  call(recorder, clock, assistant(1_000, 60), [
    [1_100, { type: "text_start" }],
    [1_200, { type: "thinking_delta", delta: "" }],
    [1_800, { type: "thinking_delta", delta: "hm" }],
    [2_000, { type: "text_delta", delta: "ok" }],
  ], 4_800);
  call(recorder, clock, assistant(5_000, 3), [[5_300, { type: "toolcall_start" }]], 5_400);
  call(recorder, clock, assistant(6_000, 0, "aborted"), [[6_100, { type: "text_delta", delta: "x" }]], 6_200);
  call(recorder, clock, assistant(7_000, 0, "error"), [], 7_100);

  recorder.flush(sm);
  recorder.flush(sm); // nothing pending: no second entry
  assert.deepEqual(entries, [{
    customType: MODEL_TIMING_TYPE,
    data: { v: 1, calls: [{ at: 1_000, ttft: 800, gen: 3_000 }, { at: 5_000, ttft: 300, gen: 100 }] },
  }]);
});

test("persisted timing stays out of model context and folds with ratio-of-sums speed", () => {
  const sm = SessionManager.inMemory("/tmp");
  sm.appendMessage({ role: "user", content: "hi", timestamp: 900 });
  sm.appendMessage(assistant(1_000, 60));
  sm.appendMessage(assistant(5_000, 3));
  const recorder = new TimingRecorder();
  recorder.pending = [{ at: 1_000, ttft: 800, gen: 3_000 }, { at: 5_000, ttft: 300, gen: 100 }, { at: 9_999, ttft: 100, gen: 50 }];
  recorder.flush(sm);
  sm.appendMessage({ role: "user", content: "next", timestamp: 10_000 });

  assert.equal(sm.buildSessionContext().messages.length, 4);
  assert.deepEqual(foldModelTiming(sm.getEntries()), {
    calls: 3,
    ttftMs: 1_200,
    // Excluded from speed: the 100 ms burst (below MIN_DECODE_MS) and the call without output tokens.
    genMs: 3_000,
    genTokens: 60,
  });
});

test("ignores malformed timing entries", () => {
  const entries = [
    { type: "custom", customType: MODEL_TIMING_TYPE, data: { v: 2, calls: [{ at: 1, ttft: 1, gen: 1 }] } },
    { type: "custom", customType: MODEL_TIMING_TYPE, data: { v: 1, calls: [{ at: 1, ttft: -1, gen: 1 }, null, { at: 1, ttft: "1", gen: 1 }] } },
  ];
  assert.equal(foldModelTiming(entries).calls, 0);
});

test("reply group: average TTFT and summed speed over its recorded calls", async () => {
  const { turnModelTiming, formatModelTiming } = await jiti.import("./model-timing.ts");
  assert.equal(turnModelTiming([{ usage: { output: 5 } }]), null);
  const timing = turnModelTiming([
    { modelTiming: { at: 1, ttft: 2_000, gen: 500 }, usage: { output: 50 } },
    { modelTiming: { at: 4, ttft: 1_000, gen: 4_000 }, usage: { output: 0 } },
    { usage: { output: 9 } }, // no record (e.g. aborted): ignored
    { modelTiming: { at: 2, ttft: 900, gen: 1_500 }, usage: { output: 150 } },
    { modelTiming: { at: 3, ttft: 100, gen: 5 }, usage: { output: 140 } }, // burst: TTFT only
  ]);
  assert.deepEqual(timing, { calls: 4, ttftMs: 4_000, genMs: 2_000, genTokens: 200 });
  assert.deepEqual(formatModelTiming(timing), { ttft: "1.0s", tps: "100 tok/s", text: "1.0s · 100 tok/s" });
});

test("session reader attaches each call's record, even when the timing entry is past the page", async () => {
  const { buildSessionContext } = await jiti.import("./session-reader.ts");
  const sm = SessionManager.inMemory("/tmp");
  sm.appendMessage({ role: "user", content: "hi", timestamp: 900 });
  const assistantId = sm.appendMessage(assistant(1_000, 60));
  const recorder = new TimingRecorder();
  recorder.pending = [{ at: 1_000, ttft: 800, gen: 3_000 }];
  recorder.flush(sm);
  const entries = sm.getEntries();

  const full = buildSessionContext(entries);
  assert.deepEqual(full.messages.at(-1).modelTiming, { at: 1_000, ttft: 800, gen: 3_000 });
  // An older page ending at the assistant: the timing entry lies outside the slice.
  const page = buildSessionContext(entries, assistantId, { tail: 2 });
  assert.deepEqual(page.messages.at(-1).modelTiming, { at: 1_000, ttft: 800, gen: 3_000 });
});

test("deferred zero-usage toolUse steps roll their decode time into the turn's closing output", async () => {
  const { turnModelTiming } = await jiti.import("./model-timing.ts");
  const zeroUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const sm = SessionManager.inMemory("/tmp");
  sm.appendMessage({ role: "user", content: "go", timestamp: 900 });
  sm.appendMessage({ ...assistant(1_000, 0, "toolUse"), provider: "antigravity", model: "gemini-4-neon", usage: zeroUsage });
  sm.appendMessage({ ...assistant(2_000, 0, "toolUse"), provider: "antigravity", model: "gemini-4-neon", usage: zeroUsage });
  sm.appendMessage({ ...assistant(3_000, 1_500, "stop"), provider: "antigravity", model: "gemini-4-neon" });
  const recorder = new TimingRecorder();
  recorder.pending = [
    { at: 1_000, ttft: 300, gen: 4_000 },
    { at: 2_000, ttft: 400, gen: 5_990 },
    { at: 3_000, ttft: 200, gen: 10 },
  ];
  recorder.flush(sm);
  assert.deepEqual(foldModelTiming(sm.getEntries()), { calls: 3, ttftMs: 900, genMs: 10_000, genTokens: 1_500 });

  const turn = turnModelTiming([
    { provider: "antigravity", model: "gemini-4-neon", stopReason: "toolUse", usage: zeroUsage, modelTiming: { at: 1_000, ttft: 300, gen: 4_000 } },
    { provider: "antigravity", model: "gemini-4-neon", stopReason: "toolUse", usage: zeroUsage, modelTiming: { at: 2_000, ttft: 400, gen: 5_990 } },
    { provider: "antigravity", model: "gemini-4-neon", stopReason: "stop", usage: { input: 100, output: 1_500 }, modelTiming: { at: 3_000, ttft: 200, gen: 10 } },
  ]);
  assert.deepEqual(turn, { calls: 3, ttftMs: 900, genMs: 10_000, genTokens: 1_500 });
});

test("non-antigravity zero toolUse, sibling branches, and carried steer turns do not skew TPS", async () => {
  const { turnModelTiming } = await jiti.import("./model-timing.ts");
  const zeroUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  // 1. Non-antigravity zero-usage toolUse must not transfer decode time to the next call.
  const otherTurn = turnModelTiming([
    { provider: "openai-compat", model: "local", stopReason: "toolUse", usage: zeroUsage, modelTiming: { at: 1, ttft: 200, gen: 4_000 } },
    { provider: "openai-compat", model: "local", stopReason: "stop", usage: { input: 10, output: 100 }, modelTiming: { at: 2, ttft: 100, gen: 1_000 } },
  ]);
  assert.deepEqual(otherTurn, { calls: 2, ttftMs: 300, genMs: 1_000, genTokens: 100 });

  // 2. Sibling branches under the same user node must not leak deferred gen across branches.
  const entries = [
    { type: "message", id: "u1", parentId: null, timestamp: "2026-01-01T00:00:00Z", message: { role: "user", content: "hi", timestamp: 900 } },
    // Branch A: unfinished deferred toolUse (4s)
    { type: "message", id: "a1", parentId: "u1", timestamp: "2026-01-01T00:00:01Z", message: { ...assistant(1_000, 0, "toolUse"), provider: "antigravity", model: "gemini-4-neon", usage: zeroUsage } },
    // Branch B: sibling directly under u1, settles in 1s for 100 tokens
    { type: "message", id: "b1", parentId: "u1", timestamp: "2026-01-01T00:00:02Z", message: { ...assistant(2_000, 100, "stop"), provider: "antigravity", model: "gemini-4-neon" } },
    // Steer-carried turn: keeps TTFT, excluded from TPS
    { type: "message", id: "c1", parentId: "b1", timestamp: "2026-01-01T00:00:03Z", message: { ...assistant(3_000, 500, "stop"), provider: "antigravity", model: "gemini-4-neon", usage: { input: 10, output: 500, cacheRead: 0, cacheWrite: 0, carried: true } } },
    { type: "custom", id: "t1", parentId: "c1", timestamp: "2026-01-01T00:00:04Z", customType: MODEL_TIMING_TYPE, data: { v: 1, calls: [
      { at: 1_000, ttft: 200, gen: 4_000 },
      { at: 2_000, ttft: 300, gen: 1_000 },
      { at: 3_000, ttft: 400, gen: 1_000 },
    ] } },
  ];
  assert.deepEqual(foldModelTiming(entries), { calls: 3, ttftMs: 900, genMs: 1_000, genTokens: 100 });
});
