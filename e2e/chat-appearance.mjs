import assert from "node:assert/strict";

const cells = Array(4).fill("A wide table cell takes several lines to read when fitted to the chat column. ".repeat(2).trim());
const wideTable = ["| One | Two | Three | Four |", "| --- | --- | --- | --- |",
  ...Array(3).fill(`| ${cells.join(" | ")} |`)].join("\n");
const wideCode = `\`\`\`text\n${(`const value = ${"long_identifier + ".repeat(40)}0;\n`).repeat(2)}\`\`\``;
export const markdownLayoutFixture = [
  wideTable, wideCode, "Earlier reading material.\n\n".repeat(32).trim(),
  "| Later table | Value |\n| --- | --- |\n| Short | Cell |",
  "```text\nLater code block\n```", wideTable, wideCode,
].join("\n\n");

export async function checkMarkdownLayoutAnchor(browser, url) {
  const shifts = [];
  for (const [name, block] of [["Fit table to width", ".markdown-table-block"], ["Word wrap", ".markdown-code-block"]]) {
    for (const [position, gap] of [["tail", 0], ["history", 128]]) {
      const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, locale: "en-US" });
      try {
        await page.goto(url);
        const scroll = page.locator(".chat-scroll-fade");
        const button = scroll.getByRole("button", { name, exact: true }).nth(1);
        await button.waitFor({ state: "attached" });
        const settle = () => page.evaluate(() => new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }));
        const measure = () => button.evaluate((element, selector) => {
          const scroll = element.closest(".chat-scroll-fade");
          const [above, , below] = scroll.querySelectorAll(selector);
          const { x, y, width, height } = element.getBoundingClientRect();
          const point = [x + width / 2, y + height / 2];
          return {
            point, hit: element.contains(document.elementFromPoint(...point)),
            pressed: element.getAttribute("aria-pressed"),
            above: above.getBoundingClientRect().height, below: below.getBoundingClientRect().height,
            gap: scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop,
          };
        }, block);
        await scroll.evaluate(async (element, distance) => {
          await document.fonts.ready;
          element.scrollTop = element.scrollHeight - element.clientHeight - distance;
        }, gap);
        // Table chips appear only on hover, so point at the control first, like a reader would.
        const rect = await button.evaluate((element) => element.getBoundingClientRect().toJSON());
        await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
        await settle();
        const before = await measure();
        const label = `${name} (${position})`;
        assert.ok(Math.abs(before.gap - gap) <= 1, `${label}: expected tail gap ${gap}, got ${before.gap}`);
        assert.ok(before.hit && before.pressed === "false", `${label}: the second control must be visible and off`);
        // A locator click can scroll the chat itself, hiding a broken reading anchor.
        await page.mouse.click(...before.point);
        await settle();
        const after = await measure();
        assert.equal(after.pressed, "true", label);
        assert.ok(after.above - before.above > 32, `${label}: the preceding block must grow`);
        // Growth below the click makes pinning to the tail move the clicked button up.
        assert.ok(after.below - before.below > 32, `${label}: the following block must grow`);
        const dy = after.point[1] - before.point[1];
        if (Math.abs(dy) > 2) shifts.push(`${label}: y shifted ${dy.toFixed(1)}px (tail gap ${before.gap} → ${after.gap}px)`);
      } finally {
        await page.close();
      }
    }
  }
  assert.deepEqual(shifts, [], "Markdown layout changes must keep the clicked control at the same viewport y");
  console.log("PASS: Markdown table fit and code wrap keep the clicked y at the tail and in history");
}

export async function checkChatAppearanceReset(page) {
  const width = page.getByRole("slider", { name: "Chat content width", exact: true });
  const fontSize = page.getByRole("slider", { name: "Content font size", exact: true });
  const resetWidth = page.getByRole("button", { name: "Reset chat content width", exact: true });
  const resetFontSize = page.getByRole("button", { name: "Reset content font size", exact: true });
  await width.press("End");
  await fontSize.press("End");
  await resetWidth.click();
  assert.equal(await width.inputValue(), "820");
  assert.equal(await fontSize.inputValue(), "18", "Resetting width must preserve font size");
  await width.press("End");
  await resetFontSize.click();
  assert.equal(await fontSize.inputValue(), "14");
  assert.equal(await width.inputValue(), "1200", "Resetting font size must preserve width");
  await resetWidth.click();
  assert.deepEqual(await page.evaluate(() => ({
    width: localStorage.getItem("pi-chat-content-width"),
    fontSize: localStorage.getItem("pi-chat-content-font-size"),
    appliedWidth: document.documentElement.style.getPropertyValue("--chat-content-max-width"),
    appliedFontSize: document.documentElement.style.getPropertyValue("--chat-content-font-size"),
  })), { width: "820", fontSize: "14", appliedWidth: "820px", appliedFontSize: "14px" });
  await page.reload({ waitUntil: "domcontentloaded" });
  const showSidebar = page.getByRole("button", { name: "Show sidebar", exact: true });
  if (await showSidebar.isVisible()) await showSidebar.click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  assert.equal(await width.inputValue(), "820");
  assert.equal(await fontSize.inputValue(), "14");
  assert.equal(await resetWidth.isDisabled(), true);
  assert.equal(await resetFontSize.isDisabled(), true);
}

export async function checkChatAppearance(page) {
  await page.setViewportSize({ width: 2560, height: 1100 });
  const textarea = page.locator(".chat-input-textarea");
  const openSettings = () => page.getByRole("button", { name: "Settings", exact: true }).click();
  const closeSettings = () => page.keyboard.press("Escape");
  const width = page.getByRole("slider", { name: "Chat content width", exact: true });
  const fontSize = page.getByRole("slider", { name: "Content font size", exact: true });
  const font = (locator) => locator.evaluate((el) => getComputedStyle(el).fontSize);
  const fittedHeight = async () => {
    await page.waitForFunction(() => {
      const input = document.querySelector(".chat-input-textarea");
      return input && (input.scrollHeight <= input.clientHeight + 1 || input.clientHeight >= 199);
    });
    return textarea.evaluate((el) => el.clientHeight);
  };

  await openSettings();
  assert.equal(await width.inputValue(), "820");
  assert.equal(await fontSize.inputValue(), "14");
  await width.press("End");
  await closeSettings();
  const draft = "Existing drafts resize when the available width or the reading font changes. ".repeat(6);
  await textarea.fill(draft);
  const wideHeight = await fittedHeight();
  await openSettings();
  await width.press("Home");
  await closeSettings();
  const narrowHeight = await fittedHeight();
  assert.ok(narrowHeight > wideHeight, "Narrowing must grow the draft without another keystroke");

  await openSettings();
  await fontSize.press("End");
  await closeSettings();
  const grownHeight = await fittedHeight();
  assert.ok(grownHeight > narrowHeight, "Increasing the font must grow the draft");
  await openSettings();
  await width.press("End");
  await fontSize.press("Home");
  for (let i = 13; i < 18; i++) await fontSize.press("ArrowRight");
  await closeSettings();
  assert.equal(await textarea.inputValue(), draft);
  // Compare at the same font: the width range (680–1200) is too narrow to beat a 4px larger font.
  assert.ok(await fittedHeight() < grownHeight, "Widening must shrink the existing draft");
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator(".markdown-code-block pre").waitFor();
  assert.equal(await font(textarea), "18px");
  assert.equal(await font(page.locator(".markdown-user-message")), "18px");
  assert.equal(await font(page.locator(".markdown-code-block pre")), "17px", "Code keeps its 13px base plus the same offset");

  await openSettings();
  assert.equal(await width.inputValue(), "1200");
  assert.equal(await fontSize.inputValue(), "18");
  await checkChatAppearanceReset(page);
  for (const viewport of [{ width: 1280, height: 600 }, { width: 320, height: 568 }]) {
    await page.setViewportSize(viewport);
    // A phone shows the section list first.
    const general = page.getByRole("button", { name: "General", exact: true });
    if (await general.isVisible()) await general.click();
    const lastLanguage = page.getByRole("radiogroup", { name: "Language", exact: true }).getByRole("radio").last();
    await lastLanguage.scrollIntoViewIfNeeded();
    assert.equal(await lastLanguage.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    }), true, "Every language option must remain reachable in a short settings panel");
  }
  await fontSize.press("Home");
  await closeSettings();
  // No 16px focus-zoom floor: inputs keep their designed size (maximum-scale stops iOS zoom).
  assert.equal(await font(textarea), "13px");
  await textarea.fill("A mobile draft wraps and resizes within the available space.");
  await fittedHeight();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  console.log("PASS: chat appearance persistence, typography, draft resizing, and short settings panels");
}
