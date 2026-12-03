import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

const compiled = ts.transpileModule(readFileSync(new URL("./ModelSelector.tsx", import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const compiledFlyout = ts.transpileModule(readFileSync(new URL("../lib/menu-flyout.ts", import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

// Small hook host: run the real component and its event handlers without a DOM dependency.
function picker(props, { fine = false } = {}) {
  const slots = [];
  let cursor = 0;
  const slot = (init) => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = init();
    return index;
  };
  const hooks = {
    ...React,
    useRef: (value) => slots[slot(() => ({ current: value }))],
    useState: (value) => {
      const index = slot(() => typeof value === "function" ? value() : value);
      return [slots[index], (next) => { slots[index] = typeof next === "function" ? next(slots[index]) : next; }];
    },
    useId: () => "picker",
    useEffect() {}, useLayoutEffect() {}, useMemo: (fn) => fn(), useCallback: (fn) => fn,
  };
  const loaded = { exports: {} };
  const listeners = new Map();
  const fakeWindow = {
    innerHeight: 800,
    innerWidth: 1200,
    matchMedia: () => ({ matches: fine }),
    addEventListener: (name, fn) => {
      const list = listeners.get(name) ?? [];
      list.push(fn);
      listeners.set(name, list);
    },
    removeEventListener: (name, fn) => {
      const list = listeners.get(name);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
  };
  let effectCleanups = [];
  let queuedEffects = [];
  hooks.useEffect = (effect) => { queuedEffects.push(effect); };
  const flushEffects = () => {
    const pending = queuedEffects;
    queuedEffects = [];
    for (const cleanup of effectCleanups) cleanup?.();
    effectCleanups = pending.map((effect) => effect()).filter((fn) => typeof fn === "function");
  };
  const flyoutModule = { exports: {} };
  new Function("module", "exports", "window", compiledFlyout)(flyoutModule, flyoutModule.exports, fakeWindow);
  const rect = (top) => ({
    getBoundingClientRect: () => ({ top, bottom: top + 26, left: 10, right: 210, width: 200 }),
    scrollIntoView() {},
  });
  const rafQueue = new Map();
  let nextFrameId = 1;
  const flushFrames = () => {
    const callbacks = [...rafQueue.values()];
    rafQueue.clear();
    for (const cb of callbacks) cb();
  };
  new Function("require", "module", "exports", "window", "document", "requestAnimationFrame", "cancelAnimationFrame", compiled)(
    (name) => name === "react" ? hooks
      : name === "./MenuCheck" ? { MenuCheck: ({ checked }) => checked ? React.createElement("check") : null }
      : name === "@/lib/menu-flyout" ? flyoutModule.exports
      : name === "@/lib/thinking-levels" ? { THINKING_LEVEL_LABELS: { low: "Low", medium: "Medium", high: "High", xhigh: "Extra" } }
      : name === "@/hooks/useI18n" ? { useI18n: () => ({ t: (key) => key }) }
      : jsxRuntime, loaded, loaded.exports,
    fakeWindow,
    {
      getElementById: () => rect(300),
      addEventListener() {},
      removeEventListener() {},
    },
    (fn) => { const id = nextFrameId++; rafQueue.set(id, fn); return id; },
    (id) => { rafQueue.delete(id); },
  );
  let tree;
  let focused = "trigger";
  function visit(node, predicate, output = []) {
    if (Array.isArray(node)) { node.forEach((child) => visit(child, predicate, output)); return output; }
    if (!React.isValidElement(node)) return output;
    if (typeof node.type === "function") return visit(node.type(node.props), predicate, output);
    if (predicate(node)) output.push(node);
    visit(node.props.children, predicate, output);
    return output;
  }
  const render = () => {
    cursor = 0;
    const component = typeof loaded.exports.ModelSelector === "function"
      ? loaded.exports.ModelSelector
      : loaded.exports.ModelSelector.type;
    tree = component(props);
    button().props.ref.current = { focus: () => { focused = "trigger"; }, getBoundingClientRect: () => ({ top: 600, bottom: 634, left: 10, right: 210, width: 200 }) };
    const panel = visit(tree, (node) => node.props.className === "menu-surface is-scrolling")[0];
    if (panel) panel.props.ref.current = rect(200);
  };
  const button = () => visit(tree, (node) => node.props.role === "combobox")[0];
  render();
  return {
    click: () => { button().props.onClick(); render(); },
    focused: () => focused,
    key: (key) => { button().props.onKeyDown({ key, preventDefault() {}, stopPropagation() {} }); render(); },
    find: (predicate) => visit(tree, predicate),
    act: (fn) => { fn(); render(); },
    options: () => visit(tree, (node) => node.props.role === "option"),
    groups: () => visit(tree, (node) => node.props.className === "menu-surface-group"),
    label: () => button().props.children[1].props.children,
    level: () => button().props.children[2]?.props.children,
    render,
    flushEffects,
    resizeViewport: (width, height) => {
      fakeWindow.innerWidth = width;
      fakeWindow.innerHeight = height;
      for (const fn of [...(listeners.get("resize") ?? [])]) fn();
      flushFrames();
      render();
    },
    active: () => {
      const id = button().props["aria-activedescendant"];
      return visit(tree, (node) => node.props.id === id && node.props.role === "option")[0];
    },
    html: () => renderToStaticMarkup(tree),
  };
}

test("custom definitions follow file order even in a scope; built-in models keep name order", () => {
  const options = [
    { provider: "custom", modelId: "second", name: "A", modelOrder: 1 },
    { provider: "built-in", modelId: "z", name: "Z" },
    { provider: "custom", modelId: "first", name: "Z", modelOrder: 0 },
    { provider: "built-in", modelId: "a", name: "A" },
  ];
  const state = picker({ options, value: options[0], onChange() {} });
  state.key("ArrowDown");
  assert.deepEqual(state.options().map(option => option.props.children[0].props.children), ["A", "Z", "Z", "A"]);
  assert.equal(state.groups().length, 2, "file order must never split a provider");
});

test("provider display names label groups without changing provider ids", () => {
  const chosen = [];
  const state = picker({
    options: [{ provider: "acme", modelId: "one", name: "One" }, { provider: "other", modelId: "two", name: "Two" }],
    providerNames: { acme: "Acme Gateway" },
    onChange: (...args) => chosen.push(args),
  });
  state.key("ArrowDown");
  assert.match(state.html(), /title="acme">Acme Gateway/);
  assert.doesNotMatch(state.html(), /<input/, "the list is the enabledModels scope: no search, no All");
  state.key("Home");
  state.key("Enter");
  assert.deepEqual(chosen, [["acme", "one"]]);
});

for (const clear of [false, true]) {
  test(`interleaved providers sort by provider then name; display and keyboard order agree with ArrowDown, Home and End (clear=${clear})`, () => {
    const options = [
      { provider: "b", modelId: "b1", name: "B1" },
      { provider: "a", modelId: "a3", name: "A3" },
      { provider: "a", modelId: "a1", name: "A1" },
      { provider: "a", modelId: "a2", name: "A2" },
    ];
    const chosen = [];
    const state = picker({ options, value: options[2], onChange: (...args) => chosen.push(args), ...(clear ? { onClear() {}, emptyLabel: "Default" } : {}) });
    state.key("ArrowDown"); // Open at A1.
    const labels = state.options().map((option) => option.props.children[0].props.children);
    assert.deepEqual(labels, [...(clear ? ["Default"] : []), "A1", "A2", "A3", "B1"]);
    assert.equal(state.active().props.children[0].props.children, "A1");
    const keys = state.groups().map((group) => group.key);
    assert.equal(new Set(keys).size, keys.length);
    assert.equal(state.groups().length, 2); // One header per provider.
    const html = state.html();
    assert.ok(html.indexOf('title="A1"') < html.indexOf('title="A2"'));
    assert.ok(html.indexOf('title="A3"') < html.indexOf('title="B1"'));
    state.key("ArrowDown");
    assert.equal(state.active().props.children[0].props.children, "A2");
    state.key("End");
    assert.equal(state.active().props.children[0].props.children, "B1");
    state.key("Home");
    assert.equal(state.active().props.children[0].props.children, clear ? "Default" : "A1");
    if (clear) state.key("ArrowDown");
    state.key("ArrowDown");
    state.key("Enter");
    assert.deepEqual(chosen, [["a", "a2"]]);
    assert.deepEqual(options.map((option) => option.modelId), ["b1", "a3", "a1", "a2"]); // Input not mutated.
  });
}


const effortModels = [
  { provider: "a", modelId: "think", name: "Alpha" },
  { provider: "a", modelId: "other", name: "Beta" },
  { provider: "a", modelId: "plain", name: "Gamma" },
];
function effortPicker(extra = {}, options) {
  const calls = { model: [], level: [] };
  const remembered = { "a:think": "high", "a:other": "low" };
  const state = picker({
    options: effortModels,
    value: effortModels[0],
    onChange: (...args) => calls.model.push(args),
    thinking: {
      levels: (option) => option.modelId === "plain" ? ["off"] : ["low", "medium", "high"],
      levelFor: (option) => remembered[`${option.provider}:${option.modelId}`] ?? null,
      onChange: (...args) => calls.level.push(args),
    },
    ...extra,
  }, options);
  return { state, calls };
}
const text = (node) => typeof node === "string" ? node : Array.isArray(node) ? node.map(text).join("") : node?.props ? text(node.props.children) : "";

test("one trigger names the model and its effort; each row shows the level a pick applies", () => {
  const { state } = effortPicker();
  assert.equal(state.level(), "High", "the toolbar uses the same display label as the menu");
  const { state: extraState } = effortPicker({
    thinking: {
      levels: () => ["low", "xhigh"],
      levelFor: () => "xhigh",
      onChange() {},
    },
  });
  assert.equal(extraState.level(), "Extra", "mapped effort ids like xhigh show their display label");
  state.click();
  const rows = state.options().map(text);
  assert.deepEqual(rows, ["AlphaHigh", "BetaLow", "Gamma"], "menu rows use the labels; a model without levels shows none");
  assert.equal(state.find((node) => node.props.className === "model-selector-effort" && node.props.onClick).length, 2);
});

test("touch: the level side drills into the effort list; a pick switches model and effort in one step", () => {
  const { state, calls } = effortPicker();
  state.click();
  const effortSide = state.find((node) => node.props.className === "model-selector-effort" && node.props.onClick);
  state.act(() => effortSide[1].props.onClick({ stopPropagation() {}, nativeEvent: { pointerType: "touch" } }));
  assert.match(text(state.find((node) => node.props.className?.includes("chat-input-menu-back"))), /Beta/);
  assert.deepEqual(state.options().map(text), ["Low", "Medium", "High"]);
  state.act(() => state.options()[2].props.onClick());
  assert.deepEqual(calls.level, [["a", "other", "high"]]);
  assert.deepEqual(calls.model, [], "the model switch carries the effort; no separate model call");
});

test("re-picking the current model's current level does nothing; another level changes it", () => {
  const { state, calls } = effortPicker();
  state.click();
  const first = () => state.find((node) => node.props.className === "model-selector-effort" && node.props.onClick)[0];
  state.act(() => first().props.onClick({ stopPropagation() {}, nativeEvent: { pointerType: "touch" } }));
  state.act(() => state.options()[2].props.onClick());
  assert.deepEqual(calls.level, []);
  const again = effortPicker();
  again.state.click();
  again.state.act(() => again.state.find((node) => node.props.className === "model-selector-effort" && node.props.onClick)[0].props.onClick({ stopPropagation() {}, nativeEvent: { pointerType: "touch" } }));
  again.state.act(() => again.state.options()[0].props.onClick());
  assert.deepEqual(again.calls.level, [["a", "think", "low"]]);
});

test("keyboard: → opens the effort list on the row's level, ↑↓ move, Enter picks, ← returns", () => {
  const { state, calls } = effortPicker();
  state.key("ArrowDown"); // Opens on Alpha.
  state.key("ArrowDown"); // Beta.
  state.key("ArrowRight");
  assert.equal(text(state.active()), "Low", "starts on the row's level");
  state.key("ArrowLeft");
  assert.equal(text(state.active()), "BetaLow");
  state.key("ArrowRight");
  state.key("ArrowDown");
  state.key("Enter");
  assert.deepEqual(calls.level, [["a", "other", "medium"]]);
});

test("fine pointer: hovering a row opens its effort list beside the menu, level with the row", () => {
  const { state, calls } = effortPicker({}, { fine: true });
  state.click();
  state.act(() => state.options()[1].props.onPointerEnter({ nativeEvent: { pointerType: "mouse" } }));
  const flyout = state.find((node) => node.props["aria-label"] === "modelSelector.thinking")[0];
  assert.ok(flyout, "flyout shown");
  assert.equal(flyout.props.style.left, 214);
  assert.equal(flyout.props.style.top, 278, "its first level is level with the row");
  assert.equal(state.options().length, 6, "the model list stays while the flyout shows its levels");
  state.act(() => state.options()[2].props.onPointerEnter({ nativeEvent: { pointerType: "mouse" } }));
  assert.equal(state.find((node) => node.props["aria-label"] === "modelSelector.thinking").length, 0, "a row without levels closes it");
  state.act(() => state.options()[1].props.onClick());
  assert.deepEqual(calls.model, [["a", "other"]], "clicking the row picks the model with its own level");
});

test("a hover-opened flyout leaves the arrow keys on the models until → enters it", () => {
  const { state } = effortPicker({}, { fine: true });
  state.click();
  state.act(() => state.options()[0].props.onPointerEnter({ nativeEvent: { pointerType: "mouse" } }));
  state.key("ArrowDown");
  assert.equal(text(state.active()), "BetaLow");
  state.key("ArrowRight");
  assert.equal(text(state.active()), "Low");
});

test("touchscreen laptops: a tap drills in even where a mouse is the primary pointer", () => {
  const { state, calls } = effortPicker({}, { fine: true });
  state.click();
  state.act(() => state.options()[1].props.onPointerEnter({ nativeEvent: { pointerType: "touch" } }));
  assert.equal(state.find((node) => node.props["aria-label"] === "modelSelector.thinking").length, 0, "a tap opens no flyout");
  const effortSide = state.find((node) => node.props.className === "model-selector-effort" && node.props.onClick)[1];
  let passedThrough = true;
  state.act(() => effortSide.props.onClick({ stopPropagation() { passedThrough = false; }, nativeEvent: { pointerType: "touch" } }));
  assert.equal(passedThrough, false);
  assert.ok(state.find((node) => node.props.className?.includes("chat-input-menu-back")).length, "drilled in");
  const mouseClick = effortPicker({}, { fine: false });
  mouseClick.state.click();
  let stopped = false;
  mouseClick.state.find((node) => node.props.className === "model-selector-effort" && node.props.onClick)[1]
    .props.onClick({ stopPropagation() { stopped = true; }, nativeEvent: { pointerType: "mouse" } });
  assert.equal(stopped, false, "a mouse click passes through to pick the model");
  assert.deepEqual(calls.model, []);
});

test("viewport resize updates open menu placement even when trigger rect stays unchanged", () => {
  const { state } = effortPicker({}, { fine: true });
  state.click();
  state.flushEffects();
  state.render();
  const before = state.find((node) => node.props.className === "menu-surface is-scrolling")[0].props.style;
  assert.equal(before.maxHeight, 480);
  state.resizeViewport(1200, 500);
  const after = state.find((node) => node.props.className === "menu-surface is-scrolling")[0].props.style;
  assert.equal(after.maxHeight, 300);
  state.resizeViewport(1200, 360);
  const shrunkAgain = state.find((node) => node.props.className === "menu-surface is-scrolling")[0].props.style;
  assert.equal(shrunkAgain.maxHeight, 216);
});
