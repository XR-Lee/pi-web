import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Script } from "node:vm";
import { createJiti } from "jiti";
import ts from "typescript";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const tabState = await jiti.import("../lib/chat-tab-state.ts");
const source = ts.createSourceFile("AppShell.tsx", await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function find(node, predicate) {
  if (predicate(node)) return node;
  return ts.forEachChild(node, (child) => find(child, predicate));
}
function execute(node, scope) {
  return new Script(ts.transpileModule(`(${node.getText(source)})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText).runInNewContext(scope);
}
function callback(name, scope) {
  const declaration = find(source, (node) => ts.isVariableDeclaration(node) && node.name.getText(source) === name);
  assert.ok(declaration, name);
  return execute(declaration.initializer.arguments[0], scope);
}
function boundAction(component, prop, scope) {
  const element = find(source, (node) => (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(source) === component);
  const attribute = element.attributes.properties.find((attr) => ts.isJsxAttribute(attr) && attr.name.getText(source) === prop);
  return execute(attribute.initializer.expression, scope);
}

for (const [component, prop, split] of [
  ["SessionSidebar", "onOpenSessionInNewTab"],
  ["AgentSessionPanel", "onOpenInNewTab"],
].flatMap(([component, prop]) => [false, true].map((split) => [component, prop, split]))) {
  test(`${component}.${prop} pins through full selection cleanup (${split ? "desktop split" : "mobile"})`, () => {
    const session = { id: "target", name: "Target", cwd: "/new-project", projectKey: "/new-project" };
    const primary = { id: "primary", cwd: "/old-project", projectKey: "/old-project" };
    let tabs = tabState.openSessionInNewTab([], primary).tabs;
    tabs = tabState.openSessionPreview(tabs, session, split ? "secondary" : "primary").tabs;
    const result = {};
    const scope = {
      ...tabState,
      selectedSession: primary, activeCwd: "/old-project", newSessionCwd: null,
      activeFileTabId: "file:/old-project/code.ts", isMobile: !split,
      activeNewSessionDraftKeyRef: { current: null }, activeProjectKeyRef: { current: "/old-project" },
      chatTabsRef: { current: tabs }, isSplitActiveRef: { current: split }, activeChatPaneRef: { current: "primary" },
      branchLeafChangeFnRef: { current: null }, suppressCwdBumpRef: { current: false },
      workspaceKeyOf: (session) => session.cwd,
      setChatTabs(update) { scope.chatTabsRef.current = update(scope.chatTabsRef.current); },
      router: { replace(url) { result.url = url; } },
      syncSessionMetadata(id) { result.metadata = id; },
      rekeyDraft() { assert.fail("historical session selection must not rekey a draft"); },
    };
    for (const setter of ["SearchTarget", "FileTabs", "ActiveFileTabId", "RightPanelOpen", "ActiveTopPanel", "NewSessionCwd", "SelectedSession", "ActiveChatTabId", "SplitChatTabId", "ActiveChatPane", "SessionKey", "BranchTree", "BranchActiveLeafId", "SystemPrompt", "SystemTools", "SystemInfoLoading", "SidebarOpen", "MainView"]) {
      scope[`set${setter}`] = (value) => { result[setter] = value; };
    }
    scope.handleSelectSession = callback("handleSelectSession", scope);
    scope.handlePinSession = callback("handlePinSession", scope);
    boundAction(component, prop, scope)(session);

    assert.deepEqual(scope.chatTabsRef.current.map((tab) => tab.id), ["primary", "target"]);
    assert.equal(scope.chatTabsRef.current[1].preview, false);
    assert.equal(scope.chatTabsRef.current[1].pane, split ? "secondary" : "primary");
    assert.equal(result.ActiveChatTabId, split ? undefined : "target", "do not change the other group's selection");
    assert.equal(result.SplitChatTabId, split ? "target" : undefined);
    assert.equal(result.ActiveChatPane, split ? "secondary" : "primary");
    assert.equal(result.SelectedSession, session);
    assert.equal(result.SearchTarget, null);
    assert.equal(result.FileTabs, undefined);
    assert.equal(result.ActiveFileTabId, undefined);
    assert.equal(result.RightPanelOpen, undefined);
    assert.equal(result.SidebarOpen, split ? undefined : false);
    assert.equal(result.metadata, "target");
    assert.equal(result.url, "?session=target");
    assert.equal(result.MainView, "chat", "opening a session leaves the Routines view");
  });
}

function catalogEffect(deps, scope) {
  const effect = find(source, (node) => ts.isCallExpression(node) && node.expression.getText(source) === "useEffect"
    && node.arguments[1]?.getText(source) === deps);
  assert.ok(effect, `missing catalog effect: ${deps}`);
  return execute(effect.arguments[0], scope);
}

test("switching tabs uses the existing catalog for the selected row only", () => {
  const row = { id: "fork", name: "Fork title", projectKey: "/repo" };
  let selected = { id: row.id, transient: true };
  const select = catalogEffect("[selectedSessionId, sessionCatalog]", {
    ...tabState, sessionCatalog: [row], selectedSessionId: row.id, Map: undefined,
    setSelectedSession(update) { selected = update(selected); },
    // No setChatTabs: switching focus must not synchronize background tabs.
  });
  select();
  assert.deepEqual(selected, { ...row, transient: false });
  const other = { id: "other" };
  selected = other;
  select();
  assert.equal(selected, other, "a pending merge must not change the new selection");
});

test("a sidebar catalog change hydrates open tabs without moving focus", () => {
  const created = { id: "created", cwd: "/repo/worktree", transient: true };
  const fork = { ...created, id: "fork", name: "Source title", projectKey: "/known-root" };
  const missing = { ...created, id: "not-listed" };
  let tabs = tabState.openSessionInNewTab([], created).tabs;
  tabs = tabState.openSessionInNewTab(tabs, fork, "secondary").tabs;
  tabs = tabState.openSessionInNewTab(tabs, missing).tabs;
  tabs = tabState.openSessionInNewTab(tabs, { ...created, id: "cwd-only" }).tabs;
  const missingTab = tabs[2];
  const sessionCatalog = [
    { id: created.id, cwd: created.cwd, firstMessage: "First prompt", projectKey: "/repo" },
    { id: fork.id, cwd: fork.cwd, name: "Fork title", relation: { kind: "side", parentSessionId: created.id } },
    { id: "cwd-only", cwd: "/new-cwd" },
  ];
  const refresh = catalogEffect("[sessionCatalog]", {
    ...tabState, sessionCatalog,
    setChatTabs(update) { tabs = update(tabs); },
  });
  refresh();
  assert.deepEqual(tabs.slice(0, 2).map((t) => [t.title, t.session.projectKey, t.session.transient]), [
    ["First prompt", "/repo", false], ["Fork title", "/known-root", false],
  ]);
  assert.deepEqual(tabs.map((t) => t.projectKey), ["/repo", "/known-root", missing.cwd, "/new-cwd"]);
  assert.equal(tabs[1].pane, "secondary");
  assert.equal(tabs[1].session.relation, sessionCatalog[1].relation);
  assert.equal(tabs[2], missingTab);
  const hydrated = tabs;
  refresh();
  assert.equal(tabs, hydrated);
});

function familySwitchScope(tabs, primary, result) {
  const scope = {
    ...tabState,
    selectedSession: primary, activeCwd: "/repo", newSessionCwd: null,
    activeFileTabId: null, isMobile: false,
    activeNewSessionDraftKeyRef: { current: null }, activeProjectKeyRef: { current: "/repo" },
    chatTabsRef: { current: tabs }, isSplitActiveRef: { current: false }, activeChatPaneRef: { current: "primary" },
    activeChatTabIdRef: { current: "primary" }, splitChatTabIdRef: { current: null },
    branchLeafChangeFnRef: { current: null }, suppressCwdBumpRef: { current: false },
    activeSessionIdRef: { current: primary.id },
    handleSessionForked(...args) { result.besideArgs = args; },
    closeTopPanel(restoreFocus) { result.closedTopPanel = restoreFocus; },
    workspaceKeyOf: (item) => item.projectKey ?? item.cwd,
    setChatTabs(update) { scope.chatTabsRef.current = update(scope.chatTabsRef.current); },
    router: { replace(url) { result.url = url; } },
    syncSessionMetadata(id) { result.metadata = id; },
    rekeyDraft() { assert.fail("family switch must not rekey a draft"); },
  };
  for (const setter of ["SearchTarget", "FileTabs", "ActiveFileTabId", "RightPanelOpen", "ActiveTopPanel", "NewSessionCwd", "SelectedSession", "ActiveChatTabId", "SplitChatTabId", "ActiveChatPane", "SessionKey", "BranchTree", "BranchActiveLeafId", "SystemPrompt", "SystemTools", "SystemInfoLoading", "SidebarOpen", "MainView"]) {
    scope[`set${setter}`] = (value) => { result[setter] = value; };
  }
  scope.handleSelectSession = callback("handleSelectSession", scope);
  scope.handleSwitchFamilySession = callback("handleSwitchFamilySession", scope);
  scope.handleSelectFamilySession = callback("handleSelectFamilySession", scope);
  return scope;
}

test("AgentSessionPanel.onSelectSession opens a side chat beside the current chat, or focuses its open tab", () => {
  const side = { id: "side", name: "Side: why", cwd: "/repo", projectKey: "/repo", relation: { kind: "side", parentSessionId: "primary" } };
  const primary = { id: "primary", name: "Main", cwd: "/repo", projectKey: "/repo" };
  const result = {};
  const scope = familySwitchScope(tabState.openSessionInNewTab([], primary).tabs, primary, result);
  boundAction("AgentSessionPanel", "onSelectSession", scope)(side);
  assert.deepEqual(result.besideArgs, ["side", "primary", side, "primary", true]);
  assert.equal(result.closedTopPanel, true, "a pick closes the panel and returns focus to its trigger");
  assert.deepEqual(scope.chatTabsRef.current.map((tab) => tab.id), ["primary"], "the main chat keeps its tab");

  const open = {};
  const openScope = familySwitchScope(tabState.openSessionInNewTab(tabState.openSessionInNewTab([], primary).tabs, side).tabs, primary, open);
  boundAction("AgentSessionPanel", "onSelectSession", openScope)(side);
  assert.equal(open.besideArgs, undefined);
  assert.equal(open.ActiveChatTabId, "side");
});

test("AgentSessionPanel.onSelectSession replaces the current tab in place", () => {
  const session = { id: "child", name: "Child", cwd: "/repo", projectKey: "/repo" };
  const primary = { id: "primary", name: "Main", cwd: "/repo", projectKey: "/repo" };
  const tabs = tabState.openSessionInNewTab([], primary).tabs;
  const result = {};
  const scope = familySwitchScope(tabs, primary, result);
  boundAction("AgentSessionPanel", "onSelectSession", scope)(session);

  assert.deepEqual(scope.chatTabsRef.current.map((tab) => tab.id), ["child"]);
  assert.equal(scope.chatTabsRef.current[0].title, "Child");
  assert.equal(result.closedTopPanel, true);
  assert.equal(scope.chatTabsRef.current[0].preview, undefined);
  assert.equal(result.ActiveChatTabId, "child");
  assert.equal(result.SelectedSession, session);
  assert.equal(result.FileTabs, undefined);
  assert.equal(result.metadata, "child");
  assert.equal(result.url, "?session=child");
});

test("AgentSessionPanel.onSelectSession focuses an already-open tab without pinning it", () => {
  const session = { id: "child", name: "Child", cwd: "/repo", projectKey: "/repo" };
  const primary = { id: "primary", name: "Main", cwd: "/repo", projectKey: "/repo" };
  let tabs = tabState.openSessionInNewTab([], primary).tabs;
  tabs = tabState.openSessionPreview(tabs, session).tabs;
  const result = {};
  const scope = familySwitchScope(tabs, primary, result);
  boundAction("AgentSessionPanel", "onSelectSession", scope)(session);

  assert.deepEqual(scope.chatTabsRef.current.map((tab) => tab.id), ["primary", "child"]);
  assert.equal(scope.chatTabsRef.current[1].preview, true);
  assert.equal(result.ActiveChatTabId, "child");
  assert.equal(result.SelectedSession, session);
});

test("does not close the file reader while a session identity is still unresolved", () => {
  const session = { id: "target", name: "Target", cwd: "/repo/subdir", projectKey: "/repo" };
  const primary = { id: "primary", cwd: "/repo/subdir", transient: true };
  const result = {};
  const tabs = tabState.openSessionInNewTab([], primary).tabs;
  const scope = {
    ...tabState,
    selectedSession: primary,
    activeCwd: "/repo/subdir",
    newSessionCwd: null,
    activeFileTabId: "file:/repo/README.md",
    isMobile: false,
    activeNewSessionDraftKeyRef: { current: null },
    activeProjectKeyRef: { current: null },
    chatTabsRef: { current: tabs },
    isSplitActiveRef: { current: false },
    activeChatPaneRef: { current: "primary" },
    branchLeafChangeFnRef: { current: null },
    suppressCwdBumpRef: { current: false },
    workspaceKeyOf: (item) => item.projectKey ?? item.projectRoot ?? item.cwd,
    setChatTabs(update) { scope.chatTabsRef.current = update(scope.chatTabsRef.current); },
    router: { replace(url) { result.url = url; } },
    syncSessionMetadata() {},
    rekeyDraft() { assert.fail("historical session selection must not rekey a draft"); },
  };
  for (const setter of ["SearchTarget", "FileTabs", "ActiveFileTabId", "RightPanelOpen", "ActiveTopPanel", "NewSessionCwd", "SelectedSession", "ActiveChatTabId", "SplitChatTabId", "ActiveChatPane", "SessionKey", "BranchTree", "BranchActiveLeafId", "SystemPrompt", "SystemTools", "SystemInfoLoading", "SidebarOpen", "MainView"]) {
    scope[`set${setter}`] = (value) => { result[setter] = value; };
  }
  scope.handleSelectSession = callback("handleSelectSession", scope);
  scope.handlePinSession = callback("handlePinSession", scope);
  scope.handlePinSession(session);

  assert.equal(result.FileTabs, undefined);
  assert.equal(result.ActiveFileTabId, undefined);
  assert.equal(result.RightPanelOpen, undefined);
  assert.equal(scope.activeProjectKeyRef.current, "/repo");
});

test("uses the focused session project instead of the sidebar project in split view", () => {
  const session = { id: "target", name: "Target", cwd: "/repo/secondary", projectKey: "/repo/secondary" };
  const primary = { id: "primary", cwd: "/repo/secondary", projectKey: "/repo/secondary" };
  const result = {};
  const tabs = tabState.openSessionInNewTab([], primary).tabs;
  const scope = {
    ...tabState,
    selectedSession: primary,
    activeCwd: "/repo/primary",
    newSessionCwd: null,
    activeFileTabId: "file:/repo/secondary/README.md",
    isMobile: false,
    activeNewSessionDraftKeyRef: { current: null },
    activeProjectKeyRef: { current: "/repo/primary" },
    chatTabsRef: { current: tabs },
    isSplitActiveRef: { current: true },
    activeChatPaneRef: { current: "secondary" },
    branchLeafChangeFnRef: { current: null },
    suppressCwdBumpRef: { current: false },
    workspaceKeyOf: (item) => item.projectKey ?? item.projectRoot ?? item.cwd,
    setChatTabs(update) { scope.chatTabsRef.current = update(scope.chatTabsRef.current); },
    router: { replace(url) { result.url = url; } },
    syncSessionMetadata() {},
    rekeyDraft() { assert.fail("historical session selection must not rekey a draft"); },
  };
  for (const setter of ["SearchTarget", "FileTabs", "ActiveFileTabId", "RightPanelOpen", "ActiveTopPanel", "NewSessionCwd", "SelectedSession", "ActiveChatTabId", "SplitChatTabId", "ActiveChatPane", "SessionKey", "BranchTree", "BranchActiveLeafId", "SystemPrompt", "SystemTools", "SystemInfoLoading", "SidebarOpen", "MainView"]) {
    scope[`set${setter}`] = (value) => { result[setter] = value; };
  }
  scope.handleSelectSession = callback("handleSelectSession", scope);
  scope.handlePinSession = callback("handlePinSession", scope);
  scope.handlePinSession(session);

  assert.equal(result.FileTabs, undefined);
  assert.equal(result.RightPanelOpen, undefined);
  assert.equal(scope.activeProjectKeyRef.current, "/repo/secondary");
});
