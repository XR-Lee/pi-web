import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import { chromium } from "playwright";

// DOM behavior (matches, line jump, highlights) was checked in a real browser; these pin the guards.
const findBar = await readFile(new URL("./FileFindBar.tsx", import.meta.url), "utf8");
const viewer = await readFile(new URL("./FileViewer.tsx", import.meta.url), "utf8");

test("queries reuse the DOM index until mutation, root change or close", async (t) => {
  const browser = await chromium.launch().catch(() => null);
  if (!browser) return t.skip("no Playwright Chromium installed");
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent("<main><p>abc</p></main><aside>other</aside>");
  const helpers = findBar.slice(findBar.indexOf("const MAX_MATCHES"), findBar.indexOf("export function scrollIntoScroller"));
  await page.addScriptTag({ content: ts.transpile(helpers.replace("export function", "function"), { target: ts.ScriptTarget.ES2022 }) });
  const result = await page.evaluate(async () => {
    const root = document.querySelector("main");
    let walks = 0;
    const walk = document.createTreeWalker.bind(document);
    document.createTreeWalker = (...args) => { walks++; return walk(...args); };
    const cache = createFindCache();
    const search = (q, el = root) => [cache.find(el, q).map(String), walks];
    const results = [search("A"), search("bc")];
    root.firstChild.firstChild.data = "new";
    await Promise.resolve();
    results.push(search("new"));
    root.innerHTML = "<p>replaced</p>";
    results.push(search("placed"), search("other", document.querySelector("aside")));
    cache.clear();
    results.push(search("other", document.querySelector("aside")));
    return results;
  });
  assert.deepEqual(result, [[["a"], 1], [["bc"], 1], [["new"], 2], [["placed"], 3], [["other"], 4], [["other"], 5]]);
});

test("find skips gutters and never matches across lines or blocks", () => {
  assert.match(findBar, /\[aria-hidden='true'\], script, style, \.react-syntax-highlighter-line-number/);
  assert.match(findBar, /if \(decoration && root\.contains\(decoration\)\) return NodeFilter\.FILTER_REJECT;/);
  assert.match(findBar, /parent\.closest\("\.file-diff-line"\) && !parent\.closest\("\.file-diff-line-content"\)/);
  assert.match(findBar, /if \(block !== lastBlock\) text \+= "\\n";/);
});

test("find scrolls only its own scroller and caps matches", () => {
  assert.doesNotMatch(findBar, /scrollIntoView\(/);
  assert.match(findBar, /const MAX_MATCHES = 5000;/);
});

test("Cmd/Ctrl+F opens find only for the engaged, visible viewer", () => {
  assert.match(viewer, /if \(!shell \|\| shell\.closest\("\[inert\]"\)\) return;/);
  assert.match(viewer, /if \(!engaged && !shell\.contains\(document\.activeElement\)\) return;/);
});

test("crossing the diff layout threshold invalidates find ranges", () => {
  assert.match(viewer, /onSplitChange\(box\.offsetWidth >= DIFF_SPLIT_MIN_WIDTH\)/);
  assert.match(viewer, /<MemoizedDiffView[^>]+split=\{isSplitDiff\} onSplitChange=\{setDiffSplit\}/);
  assert.match(viewer, /const findContentKey = useMemo\(\(\) => \(\{\}\), \[[^\]]*\bisSplitDiff\b[^\]]*\]\)/);
  assert.match(viewer, /<FileFindBar\s+scrollerRef=\{contentRef\}\s+contentKey=\{findContentKey\}/);
  assert.match(findBar, /\[query, contentKey, scrollerRef, unsupportedMessage, cache\]/);
});

test("markdown images open the zoom viewer, linked images keep their link", () => {
  // SVG previews are buttons with their own viewer, so they are skipped too.
  assert.match(viewer, /if \(image && !image\.closest\("a, button"\)\) openZoom\(image\);/);
  assert.match(viewer, /if \(image\.closest\("a, button"\)\) continue;\s*image\.tabIndex = 0;/);
  assert.match(viewer, /<ImagePreview src=\{src\} alt=\{filePath\}/);
});
