import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { createJiti } from "jiti";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const display = await jiti.import("../lib/message-display.ts");
const lazy = await jiti.import("../lib/chat-lazy-load.ts");
const outline = await jiti.import("../lib/chat-outline-jump.ts");
const modelTiming = await jiti.import("../lib/model-timing.ts");
const agyTodo = await jiti.import("../lib/agy-todo.ts");
const { agyDelegationLabel, toolPresentation } = await jiti.import("../lib/tool-names.ts");
const { imageToolDisplayKind } = await jiti.import("../lib/image-generation.ts");
const { enLocale } = await jiti.import("../lib/i18n/messages/en.ts");
const { translateMessage } = await jiti.import("../lib/i18n/format.ts");
const file = ts.createSourceFile("ChatWindow.tsx", readFileSync(new URL("./ChatWindow.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function find(node, predicate) {
  if (predicate(node)) return node;
  return ts.forEachChild(node, (child) => find(child, predicate));
}
// Execute the complete production grouping + mounted-window JSX, not a copied filter.
const renderBody = find(file, (node) => ts.isArrowFunction(node) && ts.isBlock(node.body)
  && node.body.statements.some((statement) => ts.isVariableStatement(statement)
    && statement.declarationList.declarations.some((declaration) => declaration.name.getText(file) === "renderGroup")));
assert.ok(renderBody);
const helpers = ["hasFinalAssistantAnswer", "findFinalAssistantIndex", "elapsedProcessSeconds", "isLiveProcessActivity", "lastStreamingBlock", "latchedLiveProcessSummary", "imageStepLabel", "liveProcessSummary", "formatTurnActivity"]
  .map((name) => find(file, (node) => ts.isFunctionDeclaration(node) && node.name?.text === name).getText(file)).join("\n");
const groupPlan = file.text.slice(file.text.indexOf("  const streamingPlan ="), file.text.indexOf("  const wasFocusedPaneRef"));
const code = ts.transpileModule(`${helpers}\n${groupPlan}\nreturn (${renderBody.getText(file)})();`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
}).outputText;

function render(messages, locate = null, overrides = {}) {
  const entryIds = messages.map((_, index) => `entry-${index}`);
  const mountedRangeRef = { current: null };
  const scope = {
    React, useMemo: (build) => build(), searchBlock: null, ...display, ...lazy, ...outline, ...modelTiming, ...agyTodo, messages, entryIds, messageKeys: entryIds, mountedRangeRef,
    // Leaf presentation is intentionally simple; grouping and slicing are real.
    groupBoundaries: display.getMessageGroupBoundaries(messages, { openTail: Boolean(overrides.agentRunning || overrides.streamState?.isStreaming) }),
    MessageView: ({ message, turnDurationSeconds }) => React.createElement("p", { "data-duration": turnDurationSeconds }, message.role === "bashExecution" ? `SHELL:${message.command}` : typeof message.content === "string" ? message.content : (message.content ?? []).map((block) => block.text ?? (block.toolName === "ask_user" ? block.input?.question : "") ?? "").join("")),
    ProcessDetailsGroup: ({ children }) => React.createElement("section", null, children),
    getImageGenerationResult: () => null, IMAGE_RESULT_TYPE: "image-result",
    agyDelegationLabel, toolPresentation, imageToolDisplayKind,
    getModelDisplayName: () => "model", modelNames: new Map(),
    messageCwd: "/project", imageConfig: null, sideChatStartIdx: -1,
    sessionBusy: false, sessionEnded: false, bashRunning: false, directImageRunning: false, liveUserEntryIds: new Map(),
    session: { id: "s1" }, sessionIdRef: { current: "s1" },
    streamState: { isStreaming: false }, streamingParts: {}, streamingAssistant: null,
    completedAssistantParts: messages.map((message) => message.role === "assistant" ? display.partitionAssistantMessage(message) : null),
    writtenFilesByAssistantIndex: new Map(), routinesByAssistantIndex: new Map(), turnActivityByAssistantIndex: new Map(), processTurnMetaByBoundary: new Map(), getLiveProcessTurnMeta: () => undefined,
    activeToolResults: new Map(), liveToolResultsMap: new Map(), persistedToolResultsMap: new Map(), toolClocks: new Map(), agentPhase: null,
    questionState: { answers: new Map(), activeQuestionId: null, cardAnswerIndexes: new Set() }, handleChatSend() {},
    liveProcessSummaryRef: { current: null }, isCompacting: false, isMobile: false,
    pendingOutlineJump: locate ? { entryId: locate, signal: { aborted: false } } : null,
    pendingSearchScroll: null, pendingScrollRestore: null, searchTarget: null,
    editEntryId: null, isNew: false, forkingEntryId: null, continuePrompt: null,
    recoverTruncation: false, compactError: null, openFileFromSession() {}, onOpenSession() {},
    handleChatFork() {}, handleEditContent() {}, cancelEdit() {}, handleContinue() {}, handleCompact() {},
    mountLimit: lazy.MOUNTED_GROUP_LIMIT, unmountedNewerCount: 0, hasEarlierMessages: false,
    sentinelRef: { current: null }, newerSentinelRef: { current: null }, triggerLoadEarlier() {},
    t: (key) => key, formatDuration: () => "", displayToolName: (name) => name,
    ...overrides,
  };
  const element = new Function(...Object.keys(scope), code)(...Object.values(scope));
  return { html: renderToStaticMarkup(element), range: mountedRangeRef.current, entryIds };
}
const hidden = () => ({ role: "custom", customType: "internal", display: false, content: "HIDDEN" });
const user = { role: "user", content: "QUESTION" };
const answer = { role: "assistant", content: [{ type: "text", text: "ANSWER" }], stopReason: "stop" };

test("creates JSX only for mounted slots, and routes partial output to the persisted active call", () => {
  const activeToolResults = new Map([["running", { content: "partial" }]]);
  const persistedToolResultsMap = new Map();
  const created = [];
  const messages = [...Array.from({ length: 60 }, () => [user, answer]).flat(), user,
    { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", toolCallId: "running", toolName: "bash", input: {} }] }];
  const { range } = render(messages, null, { sessionBusy: true, activeToolResults, liveToolResultsMap: activeToolResults, persistedToolResultsMap,
    React: { ...React, createElement(type, props, ...children) {
      if (props?.message) created.push(props);
      return React.createElement(type, props, ...children);
    } },
  });
  assert.equal(range.totalCount, messages.length);
  assert.equal(created.length, lazy.MOUNTED_GROUP_LIMIT);
  assert.ok(created.slice(0, -1).every((props) => props.toolResults === persistedToolResultsMap));
  assert.equal(created.at(-1).toolResults, activeToolResults);
});

test("finishing an outline jump during a running turn preserves the mounted window", () => {
  const messages = [
    ...Array.from({ length: 60 }, () => [user, answer]).flat(),
    user, ...Array.from({ length: 80 }, hidden),
  ];
  const running = { sessionBusy: true };
  const located = render(messages, "entry-60", running);
  const settled = render(messages, null, {
    ...running,
    unmountedNewerCount: located.range.totalCount - located.range.endIndex,
  });
  assert.deepEqual(settled.range, located.range);
  assert.equal(settled.html, located.html);
  assert.equal(settled.range.endIndex - settled.range.startIndex, lazy.MOUNTED_GROUP_LIMIT);
});

test("Q/A plus 60 hidden tail messages keeps the real answer in final mounted output", () => {
  const messages = [user, answer, ...Array.from({ length: 60 }, hidden)];
  const { html, range, entryIds } = render(messages);
  assert.match(html, /QUESTION/);
  assert.match(html, /ANSWER/);
  assert.match(html, /data-entry-id="entry-1"/);
  assert.doesNotMatch(html, /HIDDEN|chat.loadEarlier/);
  assert.deepEqual(range, { startIndex: 0, endIndex: 2, totalCount: 2 });
  assert.equal(messages.length, 62);
  assert.equal(entryIds.length, 62);
});

test("ask_user and preceding text stay outside the collapsed process group", () => {
  const message = { role: "assistant", content: [
    { type: "toolCall", toolCallId: "bash", toolName: "bash", input: { command: "pwd" } },
    { type: "text", text: "CLARIFICATION" },
    { type: "toolCall", toolCallId: "question", toolName: "ask_user", input: { question: "WHICH OPTION?" } },
  ] };
  const { html } = render([user, message, { role: "toolResult", toolCallId: "question", content: [] }]);
  assert.match(html, /CLARIFICATIONWHICH OPTION\?/);
  assert.doesNotMatch(html.match(/<section>[\s\S]*?<\/section>/)?.[0] ?? "", /CLARIFICATION|WHICH OPTION/);
  assert.match(html, /<\/section>[\s\S]*CLARIFICATIONWHICH OPTION\?/);
});

test("extension completion and shell cards stay between the old answer and the new process fold", () => {
  const oldAnswer = { ...answer, timestamp: 1000, completedAt: 2000 };
  const completion = { role: "custom", customType: "completion", display: true, content: "COMPLETION", timestamp: 3000 };
  const wakeup = { ...hidden(), timestamp: 3_603_000 };
  const shell = { role: "bashExecution", command: "pwd", output: "/tmp", timestamp: 4000 };
  const newAnswer = { ...answer, content: [{ type: "thinking", thinking: "work" }, { type: "text", text: "NEW ANSWER" }], timestamp: 3_604_000, completedAt: 3_605_000 };
  for (const stretch of [[completion, shell, wakeup], [shell, completion, wakeup], [completion, wakeup, shell]]) {
    const { html } = render([user, oldAnswer, ...stretch, newAnswer]);
    assert.match(html, /ANSWER[\s\S]*COMPLETION[\s\S]*<section>/);
    assert.match(html, /ANSWER[\s\S]*SHELL:pwd[\s\S]*<section>/);
    assert.match(html, /<\/section>[\s\S]*data-duration="2"[^>]*>NEW ANSWER/);
    assert.doesNotMatch(html.match(/<section>[\s\S]*?<\/section>/)?.[0] ?? "", /COMPLETION|SHELL|NEW ANSWER/);
    assert.doesNotMatch(html, /HIDDEN/);
  }
});

test("hidden-only wakeups have no visible row or ref and open their own streaming process", () => {
  const messages = [user, answer, hidden()];
  const liveMessage = { role: "assistant", content: [{ type: "thinking", thinking: "work" }], timestamp: 5000 };
  const { html, range } = render(messages, null, {
    agentRunning: true, sessionBusy: true, streamState: { isStreaming: true }, streamingAssistant: liveMessage,
    streamingParts: display.partitionAssistantMessage(liveMessage, { isStreaming: true }),
  });
  assert.match(html, /ANSWER[\s\S]*<section>/);
  assert.doesNotMatch(html, /HIDDEN|data-entry-id="entry-2"/);
  assert.deepEqual(range, { startIndex: 0, endIndex: 3, totalCount: 3 });
});

test("keeps in-run subagent reports in Steps before, during, and after the next assistant", () => {
  const saved = { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", toolCallId: "SAVED_CALL", toolName: "bash", input: {} }] };
  const notice = { role: "custom", customType: "pi-web:subagent-notification", display: true, details: { delivery: "steer" }, content: "IN_RUN_REPORT" };
  const other = { role: "custom", customType: "extension", display: true, content: "OTHER_CUSTOM" };
  const messages = [user, saved, { role: "toolResult", toolCallId: "SAVED_CALL", content: [] }, notice, other];
  const next = { role: "assistant", content: [{ type: "thinking", thinking: "NEXT_THOUGHT" }] };
  const running = {
    agentRunning: true, sessionBusy: true,
    MessageView: ({ message }) => React.createElement("p", null, Array.isArray(message.content)
      ? message.content.map((block) => block.toolCallId ?? block.thinking ?? block.text).join("") : message.content),
  };
  const waiting = render(messages, null, running).html;
  const streaming = render(messages, null, {
    ...running, streamState: { isStreaming: true }, streamingAssistant: next,
    streamingParts: display.partitionAssistantMessage(next, { isStreaming: true }),
  }).html;
  const history = render([...messages, { ...answer, content: [...next.content, ...answer.content] }], null, {
    MessageView: running.MessageView,
  }).html;
  for (const [html, steps] of [
    [waiting, /SAVED_CALL[\s\S]*IN_RUN_REPORT/],
    [streaming, /SAVED_CALL[\s\S]*IN_RUN_REPORT[\s\S]*NEXT_THOUGHT/],
    [history, /SAVED_CALL[\s\S]*IN_RUN_REPORT[\s\S]*NEXT_THOUGHT/],
  ]) {
    const folds = [...html.matchAll(/<section>([\s\S]*?)<\/section>/g)];
    assert.equal(folds.length, 1);
    assert.match(folds[0][1], steps);
    assert.equal((html.match(/IN_RUN_REPORT/g) ?? []).length, 1);
  }
  assert.match(waiting, /<\/section>[\s\S]*OTHER_CUSTOM/);
  assert.match(streaming, /<\/section>[\s\S]*OTHER_CUSTOM/);
  assert.match(history, /<\/section>[\s\S]*ANSWER/);

  // A pre-report reply must not send subsequent, already persisted tool calls outside Steps.
  const resumedTools = render([user, answer, notice, saved], null, running).html;
  assert.match(resumedTools, /<section>[\s\S]*IN_RUN_REPORT[\s\S]*SAVED_CALL[\s\S]*<\/section>/);
});

test("live turns pin their own latest plan; settled turns keep only the last update in place", () => {
  const toolBatch = (...content) => ({ role: "assistant", stopReason: "toolUse", content });
  const todo = (id, content) => ({ type: "toolCall", toolCallId: id, toolName: "agy_todo", input: { entries: [{ content, status: "in_progress" }] } });
  const command = (id) => ({ type: "toolCall", toolCallId: id, toolName: "agy_bash", input: { command: id } });
  const liveMessage = toolBatch(todo("snapshot-4", "Live step"));
  const plans = [];
  const { html } = render([
    user, toolBatch(todo("snapshot-1", "Old step"), command("command-1")),
    toolBatch(command("command-2"), todo("snapshot-2", "Settled step")), answer,
    user, toolBatch(todo("snapshot-3", "Previous live step")),
  ], "entry-5", {
    sessionBusy: true, streamState: { isStreaming: true }, streamingAssistant: liveMessage,
    streamingParts: display.partitionAssistantMessage(liveMessage, { isStreaming: true }),
    MessageView: ({ message }) => React.createElement("p", null, Array.isArray(message.content)
      ? message.content.map((block) => block.toolCallId ?? block.text).join(" ") : message.content),
    ProcessDetailsGroup: ({ plan, children, toolCallCount }) => {
      plans.push({ step: plan?.current.content, toolCallCount });
      return React.createElement("section", null, children);
    },
  });
  assert.deepEqual(plans, [{ step: undefined, toolCallCount: 2 }, { step: "Live step", toolCallCount: 0 }]);
  assert.match(html, /<section>[\s\S]*<p>command-1<\/p>[\s\S]*<p>command-2 snapshot-2<\/p>[\s\S]*<\/section>[\s\S]*ANSWER/);
  assert.doesNotMatch(html, /snapshot-[134]/);
});

test("live Steps confirm agy dispatch only after the matching result is acknowledged", () => {
  const call = (id, title) => ({ type: "toolCall", toolCallId: id, toolName: "agy_tool", input: { title } });
  const delegate = call("delegate", "agy subagent: Researcher");
  const other = call("other", "Ordinary tool");
  const batch = { role: "assistant", stopReason: "toolUse", content: [other, delegate] };
  const ack = { role: "toolResult", toolCallId: "delegate", content: [], details: { agy: { name: "invoke_subagent", status: "completed" } } };
  const running = (id, label) => ({ kind: "running_tools", tools: [{ id, name: "agy_tool", label }] });
  const waiting = { kind: "waiting_model" };
  const liveProcessSummaryRef = { current: null };
  const summary = (messages, agentPhase, streamingAssistant = null) => {
    const results = new Map(messages.filter((message) => message.role === "toolResult").map((result) => [result.toolCallId, result]));
    const { html } = render([user, ...messages], null, {
      agentRunning: true, sessionBusy: true, agentPhase, liveProcessSummaryRef,
      streamState: { isStreaming: Boolean(streamingAssistant) }, streamingAssistant,
      streamingParts: streamingAssistant ? display.partitionAssistantMessage(streamingAssistant, { isStreaming: true }) : {},
      liveToolResultsMap: results, persistedToolResultsMap: results,
      ProcessDetailsGroup: ({ activeStepSummary }) => React.createElement("section", null, activeStepSummary),
      t: (key, params) => translateMessage("en", key, { en: enLocale.messages }, params),
    });
    return html.match(/<section>(.*?)<\/section>/)?.[1];
  };
  assert.equal(summary([], null, batch), "agy subagent: Researcher");
  assert.equal(summary([batch], running("delegate")), "agy subagent: Researcher");
  assert.equal(summary([batch, { ...ack, toolCallId: "other" }], waiting), "agy subagent: Researcher");
  assert.equal(summary([batch, ack], waiting), "Delegated to Researcher");
  assert.equal(summary([batch, ack], running("other", "Ordinary tool")), "Ordinary tool");
  assert.equal(summary([batch, { ...ack, isError: true }], waiting), "agy subagent: Researcher");
  const webBatch = {
    role: "assistant",
    stopReason: "toolUse",
    content: [{ type: "toolCall", toolCallId: "ws", toolName: "agy_tool", input: { title: '"foo" on Web', kind: "search", query: "foo" } }],
  };
  assert.equal(summary([webBatch], running("ws", "agy tool")), "web_search");
});

test("ordinary no-answer turns skip hidden slots and preserve ids and locate-window bookkeeping", () => {
  const messages = [...Array.from({ length: 60 }, hidden), user, ...Array.from({ length: 60 }, hidden)];
  const { html, range } = render(messages, "entry-60");
  assert.match(html, /QUESTION/);
  assert.match(html, /data-entry-id="entry-60"/);
  assert.doesNotMatch(html, /HIDDEN|chat.loadEarlier/);
  assert.deepEqual(range, { startIndex: 0, endIndex: 1, totalCount: 1 });
});
