// One page, readable, at the smallest size (docs/plans/app-looks-v1.md: C1, and C6's contrast), in
// every look.
import { appendFile } from "node:fs/promises";
import { issue } from "../test-support/github-fake.ts";
import { HEAD } from "../test-support/pr-fake.ts";
import { seedInReview } from "../test-support/review-seed.ts";
import { seedPassed, seedReady, seedShipped } from "../test-support/window-seed.ts";
import { DOCS_TICKET } from "../test-support/worker-fake.ts";
import { FITS, legible, misfits, onlyCounted } from "./checks.ts";
import { startWork } from "./start-work.ts";
import { BODY, expect, IDS, LOOKS, REPO, type Setup, type Shown, TICKETS, test } from "./window.ts";

const LONG =
  "Let the weekly summary email leave out projects nobody has touched since the previous summary went out, and say how many it left out";

/**
 * `count` tickets with long titles in each of the four categories, with merging by itself on: what
 * passed is ready, and as many finished ones wait for the user besides those that need a yes.
 */
function crowd(count: number): Pick<Setup, "issues" | "seed" | "before"> {
  const numbers = (from: number) => Array.from({ length: count }, (_, i) => from + i);
  const all = [...numbers(100), ...numbers(200), ...numbers(300), ...numbers(500)];
  return {
    before: (s) => appendFile(s.file("settings"), "auto_merge=on\n"),
    issues: all.map((n) => ({ ...issue(n, DOCS_TICKET, { title: LONG }), body: BODY })),
    seed(store, dir) {
      for (const n of numbers(200)) seedInReview(store, REPO, dir, n, LONG);
      for (const n of numbers(300)) seedReady(REPO, n, HEAD, LONG)(store, dir);
      for (const n of numbers(400)) seedShipped(REPO, n, LONG)(store, dir);
      for (const n of numbers(500)) seedPassed(REPO, n, LONG)(store, dir);
    },
  };
}

/** Checks the page and its panels, each open in turn. */
async function expectFits(s: Shown) {
  expect(await misfits(s.page)).toEqual(FITS);
  for (const [id, panel] of [
    [IDS.openSettings, "settings"],
    [IDS.openResults, "results"],
  ] as const) {
    await s.by(id).click();
    await expect(s.panel(panel)).toBeVisible();
    expect(await misfits(s.page), panel).toEqual(FITS);
    await s.page.keyboard.press("Escape");
  }
}

for (const look of LOOKS) {
  test.describe(look, () => {
    for (const count of [0, 1, 12]) {
      test(`all on one page at 1100×720 with ${count} in each category and long titles`, async ({
        open,
      }) => {
        const s = await open({ look, ...crowd(count) });
        for (const [category, cards] of [
          ["needs_yes", count * 2],
          ["working", count],
          ["ready", count],
          ["shipped", count],
        ] as const) {
          const group = s.group(category);
          // The ones GitHub is asked for come later than the seeded ones, on a slow machine by seconds.
          await expect(group.locator(s.by(IDS.card))).toHaveCount(cards, { timeout: 20_000 });
          const total = group.locator(s.by(IDS.groupCount));
          await expect(total).toContainText(String(cards));
          await expect(total).toBeInViewport({ ratio: 0.99 });
        }
        await expect(s.by(IDS.bar)).toBeInViewport({ ratio: 0.99 });
        await expect(s.by(IDS.ticket)).toHaveCount(count ? 1 : 0);
        expect(await onlyCounted(s.page), "parts that show no ticket").toEqual([]);
        await expectFits(s);
        if (count) {
          await s.select(100);
          await expect(s.action("approve")).toBeInViewport({ ratio: 0.99 });
          await s.by(IDS.why).click();
          await expect(s.by(IDS.whyText)).toBeAttached();
          expect(await misfits(s.page), "why open").toEqual(FITS);
        }
        await s.shoot(`fits-${count}`);
      });
    }

    test("text is at least 4.5:1 on what is behind it, in every state shown", async ({ open }) => {
      const s = await open({
        look,
        issues: [...TICKETS, ...(crowd(1).issues ?? [])],
        seed: crowd(1).seed,
        before: crowd(1).before,
        ledger: [],
      });
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      for (const n of [21, 23, 200, 300, 400, 500]) {
        await s.select(n);
        // Its proof can't be read here: wait until the window says so, or it moves meanwhile.
        if (n >= 300) await expect(s.by(IDS.notice)).toContainText(`the proof of #${n}`);
        await legible(s.page, `#${n}`);
      }
      await s.select(21);
      await s.by(IDS.why).click();
      await legible(s.page, "why");
      for (const [id, answer] of [
        [IDS.openSettings, "Merges what passed every check"],
        [IDS.openResults, "Nothing recorded"],
      ] as const) {
        await s.openPanel(id, answer);
        await legible(s.page, id);
        await s.page.keyboard.press("Escape");
      }
      await s.by(IDS.openSettings).click();
      await s.by(IDS.nameInput).scrollIntoViewIfNeeded();
      await expect(s.by(IDS.nameInput)).toBeInViewport({ ratio: 0.99 });
      await legible(s.page, "the settings' end");
      await s.page.keyboard.press("Escape");
      await s.action("approve").click();
      await expect(s.action("undo")).toBeEnabled();
      await legible(s.page, "approved");
      await s.by(IDS.input).fill("Make the search faster");
      await legible(s.page, "typed");
    });

    test("an empty Ready to try says where the finished work is, and that fits and reads", async ({
      open,
    }) => {
      const { issues, seed } = crowd(1);
      const [one] = TICKETS;
      const s = await open({ look, issues: [...(one ? [one] : []), ...(issues ?? [])], seed });
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      const words = s.group("ready").getByText(/^2 finished, waiting for you .*under Needs you/);
      await expect(words).toBeInViewport({ ratio: 0.99 });
      const whole = await words.evaluate((sign) => {
        const { x, width, bottom } = sign.getBoundingClientRect();
        return sign.contains(document.elementFromPoint(x + width / 2, bottom - 2));
      });
      expect(whole, "nothing lies over its last line").toBe(true);
      expect(await misfits(s.page)).toEqual(FITS);
      await s.select(21);
      await legible(s.page, "nothing ready");
      await s.action("approve").click();
      const note = s.by(IDS.note);
      await expect(note).toContainText(/Work starts in \d seconds?/);
      const heard = s.by(IDS.ticket).getByRole("status");
      await expect(heard).toHaveText("Approved. Work starts in a few seconds.");
      await legible(s.page, "approved");
      await s.shoot("none-ready");
    });

    test("the open log fits and reads", async ({ open }) => {
      const s = await open({ look, issues: TICKETS });
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      await startWork(s, 21);
      await s.by(IDS.openLog).click();
      await expect(s.panel("log").locator(s.by(IDS.logText))).toContainText("working on #21");
      expect(await misfits(s.page)).toEqual(FITS);
      await legible(s.page, "log");
    });
  });
}
