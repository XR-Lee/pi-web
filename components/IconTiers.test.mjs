import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// docs/ui.md (Typography, icons): icon-only buttons rest at --text-dim; only their own hover lifts them.
const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8")
  + readFileSync(new URL("../app/settings.css", import.meta.url), "utf8");

const restColor = (selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const body = css.match(new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`))?.[1];
  assert.ok(body, `no base rule for ${selector}`);
  return body.match(/(?:^|\n)\s*color:\s*([^;]+);/)?.[1];
};

test("icon buttons rest at --text-dim", () => {
  for (const selector of [
    ".ghost-icon-button", ".file-viewer-icon-button", ".file-row-action", ".session-copy-btn",
    ".config-close-button", ".chat-input-queue-recall", ".message-action-button", ".markdown-table-copy",
    ".markdown-code-action", "[data-step-action]", ".session-row-pin,\n.session-row-open",
  ]) assert.equal(restColor(selector), "var(--text-dim)", selector);
});

test("a row's hover never darkens its actions", () => {
  assert.doesNotMatch(css, /\.session-list-row:[^{]*(\.session-row-pin|\.session-row-open)[^{]*\{[^}]*color:/);
  assert.doesNotMatch(css, /\.step-head:[^{]*\[data-step-action\][^{]*\{[^}]*color:/);
});
