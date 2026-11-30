import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { createSubagentBridge, createSubagentBridgeV2, installSubagentBridge } = await jiti.import("./subagent-bridge.ts");
const { createSubagentController } = await jiti.import("./subagent-runtime.ts");

function host({ sessionId = "parent", tools = ["read", "Agent"], header = {}, entries = [] } = {}) {
  const sessionManager = { getHeader: () => header, getEntries: () => entries, getSessionId: () => sessionId };
  return {
    cwd: "/project",
    isAlive: () => true,
    inner: {
      sessionManager,
      getActiveToolNames: () => tools,
      scopedModels: [{ model: { provider: "claude", id: "opus" } }],
      modelRuntime: { getAvailableSnapshot: () => [{ provider: "claude", id: "opus" }, { provider: "x", id: "y" }] },
    },
  };
}

const profiles = [
  { name: "explore", description: "Read code", enabled: true, inheritContext: false, model: "x/y" },
  { name: "off", description: "Disabled", enabled: false, inheritContext: false },
];

const run = { sessionId: "child", parentToolCallId: "call", profile: "explore", description: "d", status: "queued", runInBackground: false, createdAt: "t" };

test("both bridge versions install independently and follow the same Agent eligibility", (t) => {
  const meta = { type: "custom", customType: "pi-web:subagent", data: { version: 1, parentSessionId: "p", parentSessionPath: "/p" } };
  for (const [version, createBridge] of [[1, createSubagentBridge], [2, createSubagentBridgeV2]]) {
    const bridgeFor = (session) => createBridge({}, () => session, () => profiles);
    const bridge = bridgeFor(host());
    const key = Symbol.for(`pi-web.subagent-bridge.v${version}`);
    const previous = globalThis[key];
    t.after(() => {
      if (previous === undefined) delete globalThis[key];
      else globalThis[key] = previous;
    });
    installSubagentBridge(bridge);
    assert.equal(globalThis[key], bridge);
    assert.equal(bridge.version, version);
    assert.deepEqual(bridge.available("parent"), {
      profiles: [{ name: "explore", description: "Read code", model: "x/y", inheritContext: false }],
      models: ["claude/opus"],
    });
    assert.equal(bridgeFor(host({ tools: ["read"] })).available("parent"), null);
    assert.equal(bridgeFor(host({ header: { piWebSide: { parentSessionId: "main" } } })).available("parent"), null);
    assert.equal(bridgeFor(host({ entries: [meta] })).available("parent"), null);
    assert.equal(bridgeFor(undefined).available("parent"), null);
  }
  assert.equal(globalThis[Symbol.for("pi-web.subagent-bridge.v1")].version, 1);
});

test("bridged runs are foreground without the parent's signal, and resume keeps the child's title", async () => {
  const calls = [];
  const execution = { run, completion: Promise.resolve({ ...run, status: "completed", result: "done" }) };
  const controller = {
    extensionRuntime: {
      start: async (request) => { calls.push(["start", request]); return execution; },
      resume: async (request) => { calls.push(["resume", request]); return execution; },
    },
    wait: async (id) => (id === "child" ? { ...run, status: "completed", result: "the report" } : null),
  };
  const parent = host();
  const bridge = createSubagentBridge(controller, () => parent, () => profiles);

  const started = await bridge.start({ parentSessionId: "parent", parentToolCallId: "call", profile: "explore", task: "look", description: "d", model: "claude/opus", inputFiles: ["notes.md"], isolation: "worktree" });
  assert.equal(started.details.kind, "pi-web-subagent");
  assert.equal(started.details.sessionId, "child");
  const [, startRequest] = calls[0];
  assert.equal(startRequest.runInBackground, false);
  assert.equal(startRequest.signal, undefined);
  assert.equal(startRequest.parentContext.sessionManager, parent.inner.sessionManager);
  assert.equal(startRequest.model, "claude/opus");
  assert.equal(startRequest.inputFiles, undefined);
  assert.equal(startRequest.isolation, undefined);

  await bridge.resume({ parentSessionId: "parent", parentToolCallId: "call2", sessionId: "child", task: "more", description: "Ignored by v1" });
  assert.equal(calls[1][1].description, "");
  assert.equal(calls[1][1].runInBackground, false);

  assert.equal((await bridge.wait("child")).text, "the report");
  await assert.rejects(bridge.wait("nope"), /Unknown subagent/);

  const denied = createSubagentBridge(controller, () => host({ tools: [] }), () => profiles);
  await assert.rejects(denied.start({ parentSessionId: "parent", parentToolCallId: "c", profile: "explore", task: "t", description: "" }), /cannot start/);
});

test("bridge v2 forwards native start and resume options", async (t) => {
  const execution = { run: { ...run, runInBackground: true }, completion: Promise.resolve(run) };
  const start = t.mock.fn(async () => execution);
  const resume = t.mock.fn(async () => execution);
  const bridge = createSubagentBridgeV2({ extensionRuntime: { start, resume } }, () => host(), () => profiles);
  const inputFiles = ["notes.md", "docs/task.md"];
  await bridge.start({ parentSessionId: "parent", parentToolCallId: "call", profile: "explore", task: "look", description: "Review", inputFiles, isolation: "worktree" });
  const [startRequest] = start.mock.calls[0].arguments;
  assert.equal(startRequest.inputFiles, inputFiles);
  assert.equal(startRequest.isolation, "worktree");

  const request = { parentSessionId: "parent", parentToolCallId: "call2", sessionId: "child", task: "more" };
  await bridge.resume({ ...request, description: "New title" });
  await bridge.resume(request);
  await bridge.resume({ ...request, description: "" });
  assert.deepEqual(resume.mock.calls.map(({ arguments: [params] }) => params.description), ["New title", "", ""]);

  // Agent's own rules, shared rather than copied by callers
  await assert.rejects(bridge.start({ parentSessionId: "parent", parentToolCallId: "c", task: "t", description: "d" }), /subagent_type is required: general-purpose is disabled\. Available types: explore\./);
  const withDefault = createSubagentBridgeV2({ extensionRuntime: { start, resume } }, () => host(), () => [...profiles, { name: "General-Purpose", description: "All", enabled: true, inheritContext: false }]);
  await withDefault.start({ parentSessionId: "parent", parentToolCallId: "c", task: "t", description: "d" });
  assert.equal(start.mock.calls.at(-1).arguments[0].profile, "General-Purpose");
  await assert.rejects(bridge.resume({ ...request, model: "claude/opus" }), /resume keeps the subagent's model/);
  await assert.rejects(bridge.resume({ ...request, inputFiles: ["a.md"], isolation: "worktree" }), /create-only options: input_files, isolation/);
  assert.equal(resume.mock.callCount(), 3);
});

test("bridge v2 steers only a running child owned by an eligible parent", async (t) => {
  const previousRuns = globalThis.__piSubagentRuns;
  const child = { run: { ...run, parentSessionId: "parent", status: "running" } };
  globalThis.__piSubagentRuns = new Map([["child", child]]);
  t.after(() => { globalThis.__piSubagentRuns = previousRuns; });
  const steer = t.mock.fn(async () => {});
  const sessions = new Map([
    ["parent", host()],
    ["other", host({ sessionId: "other" })],
    ["ineligible", host({ sessionId: "ineligible", tools: ["read"] })],
    ["child", { isAlive: () => true, isRunning: () => true, inner: { steer } }],
  ]);
  const getSession = (id) => sessions.get(id);
  const controller = createSubagentController({ getSession });
  const runtimeSteer = t.mock.method(controller.extensionRuntime, "steer");
  const bridge = createSubagentBridgeV2(controller, getSession, () => profiles);
  const request = { parentSessionId: "parent", sessionId: "child", message: "  Focus on the tests.  " };

  await assert.rejects(bridge.steer({ ...request, parentSessionId: "ineligible" }), /cannot start/);
  assert.equal(runtimeSteer.mock.callCount(), 0);
  await assert.rejects(bridge.steer({ ...request, parentSessionId: "other" }), /does not belong to this parent/);
  assert.equal(steer.mock.callCount(), 0);
  assert.deepEqual(await bridge.steer(request), { text: "Steering message sent to child." });
  assert.deepEqual(runtimeSteer.mock.calls.at(-1).arguments, ["parent", "child", request.message]);
  assert.deepEqual(steer.mock.calls[0].arguments, ["Focus on the tests."]);

  child.run = { ...child.run, status: "completed" };
  await assert.rejects(bridge.steer(request), {
    message: "Subagent child already finished (completed), so the message was not delivered. Read its result with get_subagent_result, or continue it with Agent resume.",
  });
  assert.equal(steer.mock.callCount(), 1);
});

test("bridge v2 result names the parent's known subagents for a mistyped ID", async () => {
  const card = { type: "message", message: { role: "toolResult", details: { kind: "pi-web-subagent", sessionId: "child-123", description: "Review", profile: "explore" } } };
  const parent = host({ entries: [card] });
  const controller = createSubagentController({ getSession: (id) => (id === "parent" ? parent : undefined), resolveSessionPath: async () => null });
  const bridge = createSubagentBridgeV2(controller, (id) => (id === "parent" ? parent : undefined), () => profiles);
  await assert.rejects(bridge.result({ parentSessionId: "parent", sessionId: "child-12" }), /child-123/);
});

test("bridge v2 enforces ownership and does not consume a child that is still stopping", async (t) => {
  const previousRuns = globalThis.__piSubagentRuns;
  const child = { run: { ...run, parentSessionId: "parent", status: "running", runInBackground: true } };
  globalThis.__piSubagentRuns = new Map([["child", child]]);
  t.after(() => { globalThis.__piSubagentRuns = previousRuns; });
  const stop = Promise.withResolvers();
  t.after(stop.resolve);
  let aborts = 0;
  const sessions = new Map([
    ["parent", host()],
    ["other", host({ sessionId: "other" })],
    ["child", { isAlive: () => true, isRunning: () => true, inner: { abort() { aborts++; return stop.promise; } } }],
  ]);
  const getSession = (id) => sessions.get(id);
  const controller = createSubagentController({ getSession, resolveSessionPath: async () => null, abortSettleWaitMs: 5 });
  const consume = t.mock.method(controller.extensionRuntime, "consume");
  const bridge = createSubagentBridgeV2(controller, getSession, () => profiles);
  for (const method of ["result", "abort"]) {
    await assert.rejects(bridge[method]({ parentSessionId: "other", sessionId: "child" }), /does not belong to this parent/);
    await assert.rejects(bridge[method]({ parentSessionId: "parent", sessionId: "missing" }), /Subagent not found: missing/);
  }
  assert.equal(aborts, 0);
  // Parent Stop ends a result wait without consuming, so the report still reaches the next turn.
  const turn = new AbortController();
  setTimeout(() => turn.abort(), 20);
  await assert.rejects(bridge.result({ parentSessionId: "parent", sessionId: "child", waitMs: 5_000, signal: turn.signal }), /Result wait aborted/);
  assert.equal(consume.mock.callCount(), 0);
  const result = await bridge.abort({ parentSessionId: "parent", sessionId: "child" });
  assert.equal(result.text, "Stop requested for subagent child; it is still running. Its result will be delivered after it settles.");
  assert.equal(result.details.status, "running");
  assert.equal(aborts, 1);
  assert.equal(consume.mock.callCount(), 0);
});
