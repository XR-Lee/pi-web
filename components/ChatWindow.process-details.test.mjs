import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import { createJiti } from "jiti";

const source = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");

test("expands process details when a completed turn has no final answer", () => {
  assert.match(source, /const \[expanded, setExpanded\] = useState\(defaultExpanded\)/);
  assert.match(
    source,
    /<ProcessDetailsGroup[\s\S]*?defaultExpanded=\{!finalAnswerMessage && endIdx === messages.length\}/,
  );
  assert.match(source, /if \(userToggledRef\.current\) return;\s*setExpanded\(defaultExpanded\)/);
});

test("marks only the separated final answer as the end of a turn", () => {
  assert.match(source, /idx: finalAssistantIdx, options: \{\s*isTurnEnd: true,\s*messageOverride: finalAnswerMessage/);
  // The second is a steered turn's answerless footer.
  assert.equal((source.match(/isTurnEnd: true/g) ?? []).length, 2);
  assert.match(source, /isTurnEnd=\{options\.isTurnEnd\}/);
  assert.doesNotMatch(source, /let isTurnEnd/);
});

test("folds a leading process prefix that has no user anchor", () => {
  assert.match(source, /const hasBoundary = boundary !== undefined/);
  assert.match(source, /const hasAnchor = boundary\?\.anchor === true/);
  assert.match(source, /const boundaryIdx = hasBoundary \? idx : -1/);
  assert.match(source, /if \(hasAnchor\) \{\s*markOutlineTarget\(\[entryIds\[boundaryIdx\]\]\);\s*groups\.push\(\{ idx: boundaryIdx \}\);\s*\}/);
  assert.doesNotMatch(
    source,
    /if \(!isMessageGroupAnchor\(msg\)\) \{\s*rendered\.push\(renderMessage\(idx\)\)/,
  );
});

test("skips custom messages without display in the chat and in process details (#1043)", () => {
  assert.match(source, /const msg = options\.messageOverride \?\? messages\[idx\];\s*if \(isHiddenCustomMessage\(msg\)\) return null;/);
  assert.match(
    source,
    /if \(processMessage\.role === "custom"\) \{[^}]*?if \(isHiddenCustomMessage\(processMessage\)\) continue;/,
  );
});

test("starts a stable process group at each subagent notification boundary", () => {
  assert.match(source, /const boundary = groupBoundaries\.get\(idx\)/);
  assert.match(source, /const notificationStartsProcess = boundaryIdx >= 0 && isSubagentNotificationMessage\(messages\[boundaryIdx\]\)/);
  assert.match(source, /finalAssistantIdx === -1 && !notificationStartsProcess/);
});

test("shares inferred boundaries across grouping, activity, live tails and scroll refs", () => {
  assert.match(source, /getMessageGroupBoundaries\(messages, \{ openTail: openGroupTail \}\)/);
  assert.match(source, /const openGroupTail = agentRunning \|\| streamState\.isStreaming/);
  assert.doesNotMatch(source, /isMessageGroupBoundary\(/);
  assert.match(source, /if \(!options\.messageOverride && questionState\.cardAnswerIndexes\.has\(idx\)\) return null/);
  assert.match(source, /if \(groupBoundaries\.has\(index\)\)/);
  assert.match(source, /while \(endIdx < messages\.length && !groupBoundaries\.has\(endIdx\)\)/);
  assert.match(source, /startedAt: boundary\?\.startedAt/);
});

test("renders shell cards between extension anchor and answer outside process details", () => {
  assert.match(source, /if \(processMessage\.role === "bashExecution"\) \{[\s\S]*?markOutlineTarget\(\[entryIds\[processIdx\]\]\);\s*groups\.push\(\{ idx: processIdx \}\);\s*continue;/);
});

test("passes activeStepSummary and renders telemetry indicator when streaming", () => {
  assert.match(source, /activeStepSummary=\{activeStepSummary\}/);
  assert.match(source, /isStreaming=\{liveProcessActive\}/);
  assert.match(source, /<LivePulseBeacon/);
  assert.doesNotMatch(source, /chat\.thinkingProgress/);
});

test("live process summary is coarse, latched, and omits tool details", () => {
  assert.doesNotMatch(source, /function formatToolCallSummary/);
  assert.match(source, /if \(lastBlock\?\.type === "thinking"\) return t\("chat\.thinking"\)/);
  assert.match(source, /if \(lastBlock\?\.type === "toolCall"\) \{/);
  assert.match(source, /imageStepLabel\(lastBlock\.toolName, lastBlock\.input, t\)/);
  assert.match(source, /function latchedLiveProcessSummary/);
  assert.match(source, /return latched\.current \?\? fallback/);
  assert.doesNotMatch(source, /chat\.generatingToolInput/);
});

test("uses a visual placeholder instead of textual agent phase rows", () => {
  assert.match(source, /function ActivityPulse/);
  assert.match(source, /agentRunning && !hasStreamingContent && !currentTurnHasVisibleOutput/);
  assert.doesNotMatch(source, /function phaseLabel/);
  assert.doesNotMatch(source, /chat\.waitingModel/);
  assert.doesNotMatch(source, /chat\.runningCommand/);
});

test("streams process blocks inside steps and answer blocks outside", () => {
  assert.match(source, /partitionAssistantMessage\(/);
  assert.match(source, /streamingParts\.processMessage \? splitAgyTodo\(streamingParts\.processMessage, liveToolResultsMap\)/);
  assert.match(source, /renderStreamingProcess\(streamingPlan\.timeline, "streaming-process-view"\)/);
  assert.match(source, /\{streamingTimeline\}/);
  assert.match(source, /message=\{streamingParts\.answerMessage\}/);
  assert.doesNotMatch(source, /isStreamingProcess && streamState\.streamingMessage/);
});

test("pins the latest plan only while a turn is live", () => {
  assert.match(source, /splitAgyTodo\(message, persistedToolResultsMap\)/);
  assert.match(source, /plan=\{\(isLiveTail \? streamingPlan\?\.plan : undefined\) \?\? group\.plan\}/);
  assert.match(source, /const planLabel = isStreaming && !isCompacting && plan/);
  assert.match(source, /planLabel \|\| activeStepSummary/);
  assert.match(source, /\{stepsLabel\}/);
  assert.match(source, /plan: isLiveTail \? plan : undefined/);
  assert.match(source, /splitAgyTodo\(lastPlan\.message, persistedToolResultsMap, true\)/);
  assert.match(source, /\{plan && <AgyTodoChecklist plan=\{plan\} \/>\}/);
  assert.doesNotMatch(source, /snapshots|planSnapshots|revealSnapshot/);
});

test("keeps completed turn projections stable while only the streaming tail changes", () => {
  assert.match(source, /const completedAssistantParts = useMemo\(\(\) => messages\.map/);
  assert.match(source, /const \{\s*writtenFilesByAssistantIndex,\s*routinesByAssistantIndex,\s*turnActivityByAssistantIndex,\s*processTurnMetaByBoundary,\s*lastTurnFiles,\s*\} = useMemo/);
  assert.match(source, /durationSeconds=\{finalAnswerMessage \|\| answeringLive \|\| steered \? undefined : processDurationSeconds\}/);
  assert.match(source, /const finalParts = completedAssistantParts\[finalAssistantIdx\]/);
  assert.match(source, /writtenFiles: writtenFilesByAssistantIndex\.get\(finalAssistantIdx\)/);
});

test("partitions every assistant in a turn so promoted process text can render outside steps", () => {
  assert.match(source, /const parts = completedAssistantParts\[processIdx\]/);
  assert.match(source, /promotedAnswers\.push\(\{ idx: processIdx, message: parts\.answerMessage \}\)/);
  assert.match(source, /keyPrefix: "promoted"/);
  assert.doesNotMatch(source, /processIdx === finalAssistantIdx\s*\?[\s\S]*?: processMessage/);
});

test("does not treat promoted process text as the turn's final answer", () => {
  assert.match(source, /function hasFinalAssistantAnswer[\s\S]*?return hasTrailingFinalAnswer/);
  assert.doesNotMatch(
    source,
    /function hasFinalAssistantAnswer[\s\S]*?splitFinalAssistantBlocks\([\s\S]*?\)\.answerBlocks/,
  );
});

test("renders completed image tool results outside process details", () => {
  assert.match(source, /imageMessage\.role !== "toolResult"[\s\S]*?getImageGenerationResult\(imageMessage\.details\)/);
  assert.match(source, /groups\.push\(\{ idx: imageIdx \}\)/);
  assert.match(source, /const view = imageResult \? \([\s\S]*?<GeneratedImageResult/);
});

test("mounts the minimap for every visible chat pane", () => {
  assert.match(source, /!isVisiblePane \|\| isMobile \|\| pendingScrollRestore \? null/);
  assert.doesNotMatch(source, /!isFocusedPane \|\| isMobile \|\| pendingScrollRestore/);
});

test("keeps process indicator active before answer and drops trailing pulse under streaming answer", () => {
  assert.match(
    source,
    /function isLiveProcessActivity\([\s\S]*?hasAnswer = false[\s\S]*?return !hasAnswer;/,
  );
  assert.match(
    source,
    /\{streamState\.isStreaming && streamingParts\.answerMessage && \(\s*<MessageView message=\{streamingParts\.answerMessage\}[^>]*\/>\s*\)\}/,
  );
});

test("resets unmounted window and jumps to latest turn when sending a prompt", () => {
  assert.match(
    source,
    /const handleChatSend = useCallback\(async[\s\S]*?setUnmountedNewerCount\(0\);[\s\S]*?setMountLimit\(MOUNTED_GROUP_LIMIT\);[\s\S]*?await handleSend\(message, images\);[\s\S]*?\}, \[handleSend, keepTabOpen\]\)/,
  );
  assert.match(source, /<ChatInput[\s\S]*?onSend=\{handleChatSend\}/);
});

test("removes the bottom extension status shelf from the chat window", () => {
  assert.doesNotMatch(source, /<ExtensionStatusBar/);
  assert.doesNotMatch(source, /import\s*\{\s*ExtensionStatusBar\s*\}\s*from/);
});

test("expanded step bodies stay flat inside the process list", async () => {
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /\[data-step-card\]:hover:not\(:has\(\[aria-expanded="true"\]\)\)/);
  assert.match(css, /\[aria-expanded="true"\]\) > :first-child::before[\s\S]*?inset: 0 -8px;/);
  assert.match(css, /:is\(\.process-details-list, \.step-flat\) \.step-body \{\s*border-top: none;\s*background: transparent;/);
});

test("step rows are styled by CSS, so the process list needs no !important", async () => {
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  const steps = css.slice(css.indexOf("/* Step cards:"), css.indexOf(".answer-copy-button {"));
  assert.ok(steps.length > 1000);
  assert.doesNotMatch(steps, /!important/);
  const view = await readFile(new URL("./MessageView.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(view, /data-step-card=""\s+style=/);
});

test("matches process detail text paragraph font size to 11px to align with step items", async () => {
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(
    css,
    /\.process-details-list \[data-message-text\] \.markdown-body \{\s*font-size: 11px;/,
  );
  assert.doesNotMatch(
    css,
    /\.process-details-list \[data-message-text\] \.markdown-body \{\s*font-size: calc\(11\.5px/,
  );
});

test("keeps one process group identity from streaming into the persisted assistant", async () => {
  assert.doesNotMatch(source, /key="streaming-process-group"/);
  const expressions = [...source.matchAll(/key=\{(`process-group-[^`]+`)\}/g)].map((match) => match[1]);
  assert.equal(expressions.length, 2);
  const [streamingKey, persistedKey] = expressions.map((expression) => (
    new Function("messageKeys", "firstIdx", `return ${expression};`)
  ));
  const { carryMessageKeys, messageRenderKeys } = await createJiti(import.meta.url).import("../lib/message-keys.ts");
  for (const entryIds of [[], ["anchor"]]) {
    const firstIdx = entryIds.length;
    const prompt = { role: "user", content: "question", timestamp: 1 };
    const previous = { messages: [...entryIds.map(() => prompt), prompt], entryIds, aliases: new Map() };
    const next = {
      messages: [...previous.messages, { role: "assistant", content: [{ type: "thinking", thinking: "plan" }], timestamp: 2 }],
      entryIds: [...entryIds, "prompt", "assistant"],
    };
    const liveKeys = messageRenderKeys(entryIds, previous.messages.length, previous.aliases);
    const savedKeys = messageRenderKeys(next.entryIds, next.messages.length, carryMessageKeys(previous, next));
    assert.notEqual(liveKeys[firstIdx], next.entryIds[firstIdx], "the prompt acquires a different entry id");
    assert.equal(streamingKey(liveKeys, firstIdx), persistedKey(savedKeys, firstIdx));
  }
});

test("only auto-scrolls process details when the list overflows", () => {
  assert.match(
    source,
    /if \(!box \|\| userScrolledUpRef\.current\) return;\s*if \(box\.scrollHeight <= box\.clientHeight \+ 1\) return;/,
  );
});

test("manual disclosure clicks detach tail follow before content grows", () => {
  assert.match(source, /ref=\{scrollContainerRef\}\s*onClickCapture=\{\(event\) => \{[\s\S]*?closest\('button\[aria-expanded\], summary'\)[\s\S]*?isNearBottomRef\.current = false;/);
  assert.match(source, /userToggledRef\.current = true;\s*userScrolledUpRef\.current = true;\s*setExpanded\(\(v\) => !v\)/);
});

test("compaction file metadata uses UI typography without changing summary prose", async () => {
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /\.compaction-file-details \{[^}]*font-family: var\(--font-ui\);[^}]*font-size: 11px;/);
  assert.match(css, /\.compaction-file-list \{[^}]*font-family: var\(--font-ui\);[^}]*font-size: 11px;/);
});

test("disables scroll anchoring on chat container and steps list to prevent jitter", () => {
  assert.match(source, /ref=\{scrollContainerRef\}[\s\S]*?overflowAnchor:\s*"none"/);
  assert.match(source, /ref=\{scrollBoxRef\}[\s\S]*?overflowAnchor:\s*"none"/);
});

test("keeps an unanswered turn's duration beside what it did", () => {
  assert.match(source, /if \(label\) return turnSeconds \? `\$\{label\} · \$\{formatDuration\(turnSeconds, t\)\}` : label;/);
  assert.match(source, /answeringLive \|\| steered \? undefined : processDurationSeconds,/);
});

test("gives a steered turn the stopped turn's footer instead of a header duration", () => {
  assert.match(source, /stopReason === "toolUse"\s*&& messages\[endIdx\]\?\.role === "user"/);
  assert.match(source, /steered: true,\s*messageOverride: \{ \.\.\.steeredMessage, content: \[\] \}/);
});

test("labels a turn that only reasoned as one timed thought", () => {
  assert.match(source, /const thoughtSeconds = activity\.thoughtSeconds \|\| turnSeconds;/);
  assert.match(source, /t\("chat\.activity\.thoughtFor", \{ duration: formatDuration\(thoughtSeconds, t\) \}\)/);
});

test("live process turn meta cache reuses stable process blocks, invalidates on timing or block changes, and clears when turn ends", async () => {
  const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
  const { extractTurnWrittenFiles } = await jiti.import("../lib/turn-written-files.ts");
  const { summarizeTurnActivity } = await jiti.import("../lib/turn-activity.ts");

  const start = source.indexOf("  const liveProcessSummaryCacheRef = useRef<");
  const end = source.indexOf("  const streamingPlan =");
  assert.ok(start > 0 && end > start);
  const snippet = ts.transpileModule(
    `${source.slice(start, end)}\nreturn { getLiveProcessTurnMeta, cacheRef: liveProcessSummaryCacheRef };`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
  ).outputText;

  const ref = { current: null };
  const toolResults = new Map();
  let summarizeCalls = 0;
  const runRender = ({ messages, streamingParts, persistedToolResultsMap = toolResults, messageCwd = "/proj" }) => new Function(
    "useRef", "streamingParts", "messages", "persistedToolResultsMap", "messageCwd", "extractTurnWrittenFiles", "summarizeTurnActivity",
    snippet,
  )(
    () => ref,
    streamingParts,
    messages,
    persistedToolResultsMap,
    messageCwd,
    extractTurnWrittenFiles,
    (...args) => { summarizeCalls += 1; return summarizeTurnActivity(...args); },
  );

  const thinkingBlock = { type: "thinking", thinking: "plan" };
  const messages = [{ role: "user", content: "hi" }];
  const proc1 = { role: "assistant", content: [thinkingBlock], timestamp: 1_000, completedAt: 5_000 };
  const first = runRender({ messages, streamingParts: { processMessage: proc1 } }).getLiveProcessTurnMeta(0, proc1);
  assert.equal(summarizeCalls, 1);
  assert.equal(first.activity.thoughtSeconds, 4);

  // New processMessage wrapper & array with the exact same block references (typical during text streaming) hits cache.
  const procSame = { role: "assistant", content: [thinkingBlock], timestamp: 1_000, completedAt: 5_000 };
  const second = runRender({ messages, streamingParts: { processMessage: procSame } }).getLiveProcessTurnMeta(0, procSame);
  assert.equal(second, first);
  assert.equal(summarizeCalls, 1);

  // Updating completedAt or timestamp invalidates cache so fallback thinking duration refreshes.
  const procLater = { role: "assistant", content: [thinkingBlock], timestamp: 1_000, completedAt: 9_000 };
  const third = runRender({ messages, streamingParts: { processMessage: procLater } }).getLiveProcessTurnMeta(0, procLater);
  assert.notEqual(third, first);
  assert.equal(third.activity.thoughtSeconds, 8);
  assert.equal(summarizeCalls, 2);

  // Replacing a block invalidates cache.
  const procNewBlock = { role: "assistant", content: [{ ...thinkingBlock, thinking: "more" }], timestamp: 1_000, completedAt: 9_000 };
  const fourth = runRender({ messages, streamingParts: { processMessage: procNewBlock } }).getLiveProcessTurnMeta(0, procNewBlock);
  assert.notEqual(fourth, third);
  assert.equal(summarizeCalls, 3);

  // Clearing streamingParts.processMessage drops the cached entry.
  runRender({ messages, streamingParts: { processMessage: null } });
  assert.equal(ref.current, null);
});
