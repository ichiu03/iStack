// A call with Alfred on screen, in every look: what it saves shows by itself, and an answer typed here
// reaches it. The call is the skill's own files and script in a temp copy of the repo.
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { callIn, draftText } from "../test-support/call-fake.ts";
import { HEAD } from "../test-support/pr-fake.ts";
import { seedPassed, seedReady, seedShipped } from "../test-support/window-seed.ts";
import { FITS, legible, misfits, onlyCounted } from "./checks.ts";
import { expect, IDS, LOOKS, REPO, type Setup, type Shown, TICKETS, test } from "./window.ts";

const THEME = "2026-12-24-theme";
const FOLLOW = "Should it follow the Mac's setting? I'd say yes: the other apps do.";
const OPEN = `## Dark theme\n- ${FOLLOW}\n- Which screens first?\n\n## Faster search\n- What feels slow?\n`;

const TITLE =
  "Let the weekly summary email leave out projects nobody has touched since the last one";
const twelve = (from: number) => Array.from({ length: 12 }, (_, i) => from + i);
/** Twelve tickets that need a yes, twelve to check, twelve that passed and twelve shipped. */
const CROWD: Pick<Setup, "issues" | "seed" | "before"> = {
  before: (s) => appendFile(s.file("settings"), "auto_merge=on\n"),
  issues: [100, 300, 500]
    .flatMap(twelve)
    .flatMap((number) => TICKETS.slice(0, 1).map((one) => ({ ...one, number, title: TITLE }))),
  seed(store, dir) {
    for (const n of twelve(300)) seedReady(REPO, n, HEAD, TITLE)(store, dir);
    for (const n of twelve(400)) seedShipped(REPO, n, TITLE)(store, dir);
    for (const n of twelve(500)) seedPassed(REPO, n, TITLE)(store, dir);
  },
};

const focused = (page: Page) =>
  page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid ?? "none");

for (const look of LOOKS) {
  test.describe(look, () => {
    /** A window on some tickets, and a call that hasn't saved anything yet. */
    async function during(
      open: (setup: { look: typeof look; issues: typeof TICKETS }) => Promise<Shown>,
    ) {
      const s = await open({ look, issues: TICKETS });
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      const call = await callIn(REPO, s.file("settings"));
      await call.typedAnswers();
      await s.select(21);
      return { s, call, field: s.by(IDS.callInput).first() };
    }

    test("a call shows by itself as it saves, and leaves the user where they are", async ({
      open,
    }) => {
      const { s, call } = await during(open);
      await expect(s.by(IDS.call)).toHaveCount(0);
      await s.by(IDS.input).fill("Half a sen");
      await call.save(THEME, { "open.md": OPEN });
      await expect(s.by(IDS.callQuestion)).toHaveCount(3, { timeout: 5_000 });
      await expect(s.by(IDS.callJob).first()).toContainText("Dark theme");
      await call.save(THEME, {
        "open.md": OPEN.replace("- Which screens first?\n", ""),
        "01-dark.md": draftText(
          "Add a <b>dark</b> theme [now](https://evil.example)",
          "Every screen.",
        ),
        "02-words.md": "Not a draft\n",
      });
      await expect(s.by(IDS.callQuestion)).toHaveCount(2, { timeout: 5_000 });
      await expect(s.by(IDS.callDraft)).toHaveText("Add a <b>dark</b> theme nowEvery screen.");
      await expect(s.by(IDS.callYes)).toContainText("say yes to each on the call");
      await expect(s.by(IDS.callPassed)).toContainText("02-words.md");
      expect(await s.by(IDS.call).locator("a, b b").count()).toBe(0);
      expect(await focused(s.page)).toBe(IDS.input);
      await s.page.keyboard.type("tence");
      await expect(s.by(IDS.input)).toHaveValue("Half a sentence");
      await expect(s.action("approve")).toBeInViewport({ ratio: 0.99 });
      await s.action("approve").click({ trial: true });
      expect(await misfits(s.page)).toEqual(FITS);
      await legible(s.page, "a call");
      await s.shoot("call");
    });

    test("an answer typed here reaches the call, once, and its question goes", async ({ open }) => {
      const { s, call, field } = await during(open);
      await call.save(THEME, { "open.md": OPEN });
      await field.fill("Yes, follow it");
      await field.press("Enter");
      await expect(s.by(IDS.callAnswer)).toContainText("You: Yes, follow it");
      expect(await focused(s.page)).toBe(IDS.call);
      await s.page.keyboard.type("as"); // the rest of a sentence says yes to nothing
      await expect(s.action("approve")).toBeEnabled();
      await legible(s.page, "answered");
      await s.shoot("call-answered");

      const printed = await call.typedAnswers();
      expect(printed).toContain(`Question: ${FOLLOW}\n> Yes, follow it\n`);
      const id = /^## (\w+)/m.exec(printed)?.[1] ?? "";
      await call.save(THEME, { "open.md": OPEN.replace(`- ${FOLLOW}\n`, "") });
      await call.typedAnswers("--taken", id);
      await expect(s.by(IDS.callQuestion)).toHaveCount(2);
      await expect(s.by(IDS.callAnswer)).toHaveCount(0);
      expect(await call.typedAnswers()).toBe("no typed answers waiting\n");
    });

    test("what is being typed stays when the call moves on, and can still be sent", async ({
      open,
    }) => {
      const { s, call, field } = await during(open);
      await call.save(THEME, { "open.md": OPEN });
      await field.fill("Only at ni");
      await call.save(THEME, { "open.md": "## Faster search\n- What feels slow?\n" });
      await expect(s.by(IDS.callProblem)).toContainText("no longer asks this");
      const mine = s.by(IDS.callInput).last();
      await expect(mine).toHaveValue("Only at ni");
      await expect(mine).toBeFocused();
      await s.page.keyboard.type("ght");
      await s.page.keyboard.press("Enter");
      await expect(s.by(IDS.callAnswer)).toContainText("Only at night");
      const answers = await readFile(join(call.drafts, THEME, "answers.md"), "utf8");
      expect(answers).toContain(`Question: ${FOLLOW}\n> Only at night\n`);
    });

    test("the field stays on show when its folder is done with, and where it is when another is saved", async ({
      open,
    }) => {
      const { s, call, field } = await during(open);
      await call.save(THEME, { "open.md": "## Dark theme\n- Which screens first?\n" });
      await field.click();
      await s.page.keyboard.type("Only the bo");
      const mine = s.page.locator("textarea:focus"); // not the first one, which another's could be
      await expect(mine).toHaveValue("Only the bo");
      const before = await mine.boundingBox();
      await call.save("2026-12-25-search", { "open.md": "## Faster search\n- What is slow?\n" });
      await expect(s.by(IDS.callJob)).toHaveCount(2, { timeout: 5_000 });
      expect(await mine.boundingBox()).toEqual(before);
      await s.page.keyboard.type("ard");

      await call.save("2026-12-25-search", { "open.md": "" });
      await call.save(THEME, { "open.md": "" });
      await expect(s.by(IDS.callProblem)).toContainText("is done with this");
      await expect(s.by(IDS.callQuestion)).toHaveCount(1);
      await s.page.keyboard.type(" first");
      await expect(mine).toHaveValue("Only the board first");
    });

    test("it folds away, stays so through later saves, and comes back for a new call", async ({
      open,
    }) => {
      const { s, call } = await during(open);
      await call.save(THEME, { "open.md": OPEN });
      await expect(s.by(IDS.callFold)).toContainText("3 open questions");
      await s.by(IDS.callFold).click();
      await expect(s.by(IDS.callQuestion)).toHaveCount(0);
      await call.save(THEME, { "open.md": "## Dark theme\n- Which screens first?\n" });
      await expect(s.by(IDS.callFold)).toContainText("1 open question");
      await expect(s.by(IDS.callQuestion)).toHaveCount(0);
      expect(await misfits(s.page)).toEqual(FITS);
      await legible(s.page, "folded");
      await s.shoot("call-folded");
      await call.save("2026-12-25-search", { "open.md": "## Faster search\n" });
      await expect(s.by(IDS.callJob)).toHaveCount(2);
    });

    test("a full board stays within reach beside it", async ({ open }) => {
      const s = await open({ look, ...CROWD });
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      await s.select(100);
      const call = await callIn(REPO, s.file("settings"));
      await call.typedAnswers();
      await call.save(THEME, { "open.md": OPEN });
      await expect(s.by(IDS.callQuestion)).toHaveCount(3);
      await expect(s.action("approve")).toBeInViewport({ ratio: 0.99 });
      expect(await misfits(s.page)).toEqual(FITS);
      expect(await onlyCounted(s.page), "parts that show no ticket").toEqual([]);
      await legible(s.page, "a full board");
      await s.shoot("call-full-board");
      for (const n of [111, 311, 511, 411]) await s.card(n).click({ timeout: 5_000 });
      await s.page.keyboard.press("k");
      await expect(s.card(411)).not.toHaveAttribute("aria-current", "true");
      const inSight = await s.by(IDS.card, '[aria-current="true"]').evaluate((card) => {
        const { x, y, width, height } = card.getBoundingClientRect();
        return card.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      });
      expect(inSight, "the card a key moves to").toBe(true);
    });

    test("a long call fits, scrolls, and covers no panel", async ({ open }) => {
      const { s, call } = await during(open);
      const long = "a very long word: ".repeat(30) + "x".repeat(300);
      const questions = Array.from({ length: 20 }, (_, i) => `- ${i}: ${long}?\n`).join("");
      await call.save(THEME, {
        "open.md": `## ${long}\n${questions}`,
        "01-a.md": draftText(long, long),
      });
      await expect(s.by(IDS.callQuestion)).toHaveCount(20);
      expect(await misfits(s.page)).toEqual(FITS);
      await s.by(IDS.callInput).last().fill("line\n".repeat(20));
      expect(await misfits(s.page), "typed").toEqual(FITS);
      await expect(s.by(IDS.callSend).last()).toBeInViewport();
      for (const [button, panel] of [
        [IDS.openSettings, "settings"],
        [IDS.openResults, "results"],
        [IDS.openReport, "report"],
      ] as const) {
        await s.by(button).click();
        await expect(s.panel(panel)).toBeVisible();
        expect(await misfits(s.page), panel).toEqual(FITS);
        await s.by(IDS.panelClose).click({ trial: true });
        await s.shoot(`call-${panel}`);
        await s.page.keyboard.press("Escape");
      }
    });
  });
}

/** How far, at most, Midnight's notches and its light are from the rows they point at, in pixels. */
const astray = (page: Page) =>
  page.evaluate(() => {
    const vh = innerHeight / 100;
    const dial = { y: 47.5 * vh, radius: 95 * vh };
    const list = document.querySelector(".list")?.getBoundingClientRect();
    const middle = (one: Element) => {
      const { y, height } = one.getBoundingClientRect();
      return y + height / 2;
    };
    const rows = [...document.querySelectorAll(".row")].filter((row) => {
      const y = middle(row);
      return list && y > list.top && y < list.bottom;
    });
    const turned = (one: Element | null) => {
      const { a, b } = new DOMMatrix(one ? getComputedStyle(one).transform : "");
      return dial.y - Math.sin(Math.atan2(b, a)) * dial.radius;
    };
    const off = rows.map((row) => Math.abs(turned(row.querySelector(".notch")) - middle(row)));
    const lit = rows.filter((row) => row.matches(".lit"));
    const light = lit.map((row) =>
      Math.abs(turned(document.querySelector(".light")) - middle(row)),
    );
    return Math.round(Math.max(...off, ...light));
  });

test("midnight's notches and light stay beside their tickets during a call, however it scrolls", async ({
  open,
}) => {
  const s = await open({ look: "midnight", ...CROWD });
  const call = await callIn(REPO, s.file("settings"));
  await call.typedAnswers();
  await call.save(THEME, { "open.md": "## Dark theme\n- Which screens first?\n" });
  await expect(s.by(IDS.callQuestion)).toHaveCount(1);
  for (const n of [100, 500, 311, 411]) {
    await s.select(n);
    await expect(s.card(n)).toBeInViewport({ ratio: 0.9 });
    await expect.poll(() => astray(s.page), `with #${n} selected`).toBeLessThan(3);
  }
  // The call has the room its words need, and the tickets the rest.
  await s.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900),
  );
  const spare = () =>
    s.page.locator(".call-body").evaluate((body) => {
      const end = body.lastElementChild?.getBoundingClientRect().bottom ?? 0;
      return Math.round(body.getBoundingClientRect().bottom - end);
    });
  await expect.poll(spare).toBeLessThan(16);
  expect(await spare()).toBeGreaterThanOrEqual(0);
  for (const top of [0, 200, 1_100, 9_999]) {
    await s.page.locator(".list").evaluate((list, to) => list.scrollTo(0, to), top);
    await expect.poll(() => astray(s.page), `scrolled to ${top}`).toBeLessThan(3);
  }
  // Where nothing may move, the light rests level.
  await s.page.emulateMedia({ reducedMotion: "reduce" });
  await expect(s.page.locator(".light")).toHaveCSS("transform", "none");
});

test("an answer that can't be saved stays in its field, with why", async ({ open }) => {
  const s = await open({ look: "midnight", issues: TICKETS });
  const call = await callIn(REPO, s.file("settings"));
  await call.typedAnswers();
  await call.save(THEME, { "open.md": OPEN });
  const field = s.by(IDS.callInput).first();
  await field.fill("Yes");
  await writeFile(join(call.drafts, THEME, "answers.md"), "x".repeat(262_100));
  await field.press("Enter");
  await expect(s.by(IDS.callProblem)).toContainText("Not saved: its answers.md is full");
  await expect(field).toHaveValue("Yes");
});
