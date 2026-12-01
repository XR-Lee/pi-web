import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const source = fs.readFileSync(new URL("./AppShell.tsx", import.meta.url), "utf8");

test("未命名会话在首轮结束后会静默生成标题", () => {
  const completionSource = source.slice(
    source.indexOf("  const handleAgentEnd = useCallback"),
    source.indexOf("  const handleAttentionNeeded = useCallback"),
  );
  assert.match(completionSource, /isAutoSessionTitleEnabled\(\)/);
  assert.match(completionSource, /!targetSession\.name/);
  assert.match(completionSource, /targetSession\.relation\?\.kind !== "subagent"/);
  assert.match(completionSource, /handleAutoNameRef\.current\?\.\(\{ sessionId: targetId \}\)/);
  assert.doesNotMatch(source, /title\.generate/);
  assert.doesNotMatch(source, /data-mobile-toolbar-action=\{mobile \? "name" : undefined\}/);
});

test("创建、fork 和轮次结束都刷新侧栏，不另取会话列表", () => {
  for (const name of ["handleSessionCreated", "handleSessionForked", "handleAgentEnd"]) {
    const start = source.indexOf(`const ${name} = useCallback`);
    assert.match(source.slice(start, source.indexOf("\n  }, [", start)), /setRefreshKey\(\(k\) => k \+ 1\)/);
  }
  // The shell can PATCH markers; the sidebar owns list reads, including after creation and forks.
  assert.doesNotMatch(source, /fetch\("\/api\/sessions"(?!,\s*\{\s*method: "PATCH")/);
});

test("独立完成的任务不会被固定时间窗口吞掉通知", () => {
  assert.doesNotMatch(source, /lastNotifiedSessionCompletionAtRef|now - lastNotifiedAt < 2500/);
});
