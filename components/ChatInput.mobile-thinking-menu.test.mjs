import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const selector = await readFile(new URL("./ModelSelector.tsx", import.meta.url), "utf8");
const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");

test("the model menu, effort included, stays inside a phone's viewport", () => {
  // The effort list drills into the same clamped surface on touch instead of opening beside it.
  assert.match(selector, /maxWidth: viewportWidth - left - 8/);
  assert.match(selector, /const drilled = effortOpen && !effort\?\.flyout;/);
  assert.match(css, /\.menu-surface \{[^}]*max-width: calc\(100vw - 24px\);/);
});
