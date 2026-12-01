import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { ToolCallBlock } = await jiti.import("./MessageView.tsx");
const { I18nProvider, useI18n } = await jiti.import("../hooks/useI18n.tsx");
const { readAgyTodoPlan } = await jiti.import("../lib/agy-todo.ts");

// Render the real process panel without loading the chat/session stack.
const source = ts.createSourceFile("ChatWindow.tsx", await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
const panel = source.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "ProcessDetailsGroup");
const panelCode = ts.transpileModule(panel.getText(source), { compilerOptions: { jsx: ts.JsxEmit.React } }).outputText;
const ProcessDetailsGroup = new Function("React", "useState", "useLayoutEffect", "useRef", `${panelCode}\nreturn ProcessDetailsGroup;`)(React, React.useState, React.useLayoutEffect, React.useRef);

const todo = (...entries) => ({ type: "toolCall", toolCallId: "plan", toolName: "agy_todo", input: { entries } });
const old = { content: "Check scope", status: "done" };
const pending = { content: "Write notes", status: "pending" };
const current = { content: "Run tests", status: "in_progress" };
const mixed = todo(old, pending, current);
const done = todo(old, { ...current, status: "completed" });
const render = (element) => renderToStaticMarkup(React.createElement(I18nProvider, null, element));
const snapshot = (block, props) => render(React.createElement(ToolCallBlock, { block, ...props }));
function Checklist({ block }) {
  const { t } = useI18n();
  return React.createElement(ProcessDetailsGroup, { plan: readAgyTodoPlan(block), defaultExpanded: true, t });
}
const checklist = (block) => render(React.createElement(Checklist, { block }));

test("expanded plan shows progress, mutes completed rows, and names one current step", () => {
  const html = checklist(mixed);
  assert.match(html, /Plan · 1\/3 completed/);
  assert.match(html, /<li[^>]*text-text-muted[^>]*>Check scope[^<]*<span[^>]*> · Completed<\/span>/);
  assert.match(html, /<li aria-current="step"[^>]*>Run tests[^<]*<span[^>]*> · In progress<\/span><\/li>/);
  assert.equal((html.match(/aria-current=/g) ?? []).length, 1);
  assert.match(checklist(todo(pending)), /aria-current="step"[^>]*>Write notes[\s\S]*?Pending<\/span> · Current step/);
});

test("snapshot header shows the plan name, completion count, and only its current item", () => {
  const html = snapshot(mixed);
  assert.match(html, /class="step-label">Plan<\/span>/);
  assert.match(html, /class="step-preview">1\/3 completed · Current: Run tests<\/span>/);
  assert.doesNotMatch(html, /agy_todo|Check scope|Write notes/);
});

test("empty and all-done plans have counts but no current item", () => {
  const emptyChecklist = checklist(todo());
  const doneChecklist = checklist(done);
  assert.match(emptyChecklist, /Plan · 0\/0 completed[\s\S]*No steps in the latest plan/);
  assert.match(doneChecklist, /Plan · 2\/2 completed/);
  assert.doesNotMatch(emptyChecklist + doneChecklist, /aria-current=|Current step/);
  assert.match(snapshot(todo()), /0\/0 completed · No steps<\/span>/);
  const doneSnapshot = snapshot(done);
  assert.match(doneSnapshot, /2\/2 completed<\/span>/);
  assert.doesNotMatch(doneSnapshot, /Current:|Run tests/);
});

test("failed, unrun, or unsupported tool calls do not get a plan summary", () => {
  const result = { role: "toolResult", toolCallId: mixed.toolCallId, isError: true, content: [{ type: "text", text: "Update failed" }] };
  const failed = snapshot(mixed, { result, defaultExpanded: true });
  assert.match(failed, /class="is-error"[\s\S]*Update failed/);
  assert.match(failed, />agy_todo<\/span>/);
  for (const html of [failed, snapshot(mixed, { notRun: true }), snapshot(todo(null)), snapshot({ ...mixed, rawInput: '{"entries":[' }), snapshot({ ...mixed, toolName: "other" })]) {
    assert.doesNotMatch(html, /class="step-label">Plan<\/span>|\d+\/\d+ completed/);
  }
});
