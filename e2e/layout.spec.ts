// One page, readable, at the smallest size (docs/plans/app-looks-v1.md: C1, and C6's contrast), in
// every look.
import type { Page } from "@playwright/test";
import { issue } from "../test-support/github-fake.ts";
import { HEAD } from "../test-support/pr-fake.ts";
import { seedInReview } from "../test-support/review-seed.ts";
import { seedReady, seedShipped } from "../test-support/window-seed.ts";
import { DOCS_TICKET } from "../test-support/worker-fake.ts";
import { contrasts } from "./contrast.ts";
import { BODY, expect, IDS, LOOKS, REPO, type Setup, type Shown, TICKETS, test } from "./window.ts";

const LONG =
  "Let the weekly summary email leave out projects nobody has touched since the previous summary went out, and say how many it left out";

/** `count` tickets with long titles in each of the four categories. */
function crowd(count: number): Pick<Setup, "issues" | "seed"> {
  const numbers = (from: number) => Array.from({ length: count }, (_, i) => from + i);
  const all = [...numbers(100), ...numbers(200), ...numbers(300)];
  return {
    issues: all.map((n) => ({ ...issue(n, DOCS_TICKET, { title: LONG }), body: BODY })),
    seed(store, dir) {
      for (const n of numbers(200)) seedInReview(store, REPO, dir, n, LONG);
      for (const n of numbers(300)) seedReady(REPO, n, HEAD, LONG)(store, dir);
      for (const n of numbers(400)) seedShipped(REPO, n, LONG)(store, dir);
    },
  };
}

/**
 * What doesn't fit: the page or the look's root scrolling, or an element with text or a control
 * reaching outside the window without an area of its own that scrolls to it.
 */
const misfits = (page: Page) =>
  page.evaluate(() => {
    const scrolls = (element: Element | null): boolean => {
      if (!element) return false;
      const { overflowX, overflowY } = getComputedStyle(element);
      return /auto|scroll/.test(overflowX + overflowY) || scrolls(element.parentElement);
    };
    const roots = [document.documentElement, document.body, document.querySelector("#app > *")];
    // A picture may be cut off at the edge; what may not is the page moving to show the rest.
    const wide = roots.filter((root) => {
      root?.scrollTo({ left: 9_999, top: 9_999, behavior: "instant" });
      const moved = !!root && root.scrollLeft + root.scrollTop > 0;
      root?.scrollTo({ left: 0, top: 0, behavior: "instant" });
      return moved;
    });
    const outside = [...document.querySelectorAll("#app *")].filter((element) => {
      const text = [...element.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim());
      const { left, top, right, bottom, width } = element.getBoundingClientRect();
      const out = left < -1 || top < -1 || right > innerWidth + 1 || bottom > innerHeight + 1;
      return width > 1 && out && (text || element.matches("button, input")) && !scrolls(element);
    });
    const name = (element: Element | null) =>
      `${element?.tagName} ${element?.getAttribute("data-testid")} ${element?.textContent?.slice(0, 40)}`;
    return { page: [innerWidth, innerHeight], wide: wide.map(name), outside: outside.map(name) };
  });

const FITS = { page: [1100, 720], wide: [], outside: [] };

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
        for (const category of ["needs_yes", "working", "ready", "shipped"]) {
          const group = s.group(category);
          await expect(group.locator(s.by(IDS.card))).toHaveCount(count);
          const total = group.locator(s.by(IDS.groupCount));
          await expect(total).toContainText(String(count));
          await expect(total).toBeInViewport({ ratio: 0.99 });
        }
        await expect(s.by(IDS.bar)).toBeInViewport({ ratio: 0.99 });
        await expect(s.by(IDS.ticket)).toHaveCount(count ? 1 : 0);
        await expectFits(s);
        if (count) {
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
        ledger: [],
      });
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      const legible = async (where: string) => {
        const all = await contrasts(s.page);
        expect(all.length, `${where}: text checked`).toBeGreaterThan(5);
        const poor = all.filter((one) => one.ratio < 4.5);
        expect(poor, where).toEqual([]);
      };
      for (const n of [21, 23, 200, 300, 400]) {
        await s.select(n);
        // Its proof can't be read here: wait until the window says so, or it moves meanwhile.
        if (n === 300) await expect(s.by(IDS.notice)).toContainText("the proof of #300");
        await legible(`#${n}`);
      }
      await s.select(21);
      await s.by(IDS.why).click();
      await legible("why");
      for (const id of [IDS.openSettings, IDS.openResults]) {
        await s.by(id).click();
        await expect(s.by(IDS.panel)).toBeVisible();
        await legible(id);
        await s.page.keyboard.press("Escape");
      }
      await s.action("approve").click();
      await expect(s.action("undo")).toBeEnabled();
      await legible("approved");
    });
  });
}
