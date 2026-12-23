// Finished work is easy to find among many tickets, in every look, at 1100×720.
import { issue } from "../test-support/github-fake.ts";
import { HEAD } from "../test-support/pr-fake.ts";
import { seedReady } from "../test-support/window-seed.ts";
import { DOCS_TICKET } from "../test-support/worker-fake.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { BODY, expect, IDS, LOOKS, REPO, type Setup, test } from "./window.ts";

/** Twelve that wait for a yes, and two that are ready to check. */
const MANY: Pick<Setup, "issues" | "seed"> = {
  issues: Array.from({ length: 12 }, (_, i) => ({
    ...issue(100 + i, DOCS_TICKET, { title: `Small fix ${i + 1}` }),
    body: BODY,
  })),
  seed(store, dir) {
    for (const n of [300, 301]) seedReady(REPO, n, HEAD, `Finished work ${n}`)(store, dir);
  },
};

for (const look of LOOKS) {
  test(`${look}: finished work is in sight among many, and its heading goes to it`, async ({
    open,
  }) => {
    const s = await open({ look, ...MANY });
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await expect(s.group("needs_yes").locator(s.by(IDS.card))).toHaveCount(12);
    await expect(s.cardIn("ready", 300)).toBeInViewport({ ratio: 0.99 });
    await s.shoot("many");

    const jump = s.group("ready").locator(s.by(IDS.groupJump));
    await jump.focus();
    await s.page.keyboard.press("Enter");
    await expect(s.by(IDS.ticket)).toHaveAttribute("data-ticket", `${REPO}#300`);
    await expect(s.card(300)).toBeFocused();
    await s.group("needs_yes").locator(s.by(IDS.groupJump)).click();
    await expect(s.card(100)).toBeFocused();
    await expect(s.card(100)).toBeInViewport({ ratio: 0.99 });
    await expect(s.group("working").locator(s.by(IDS.groupJump))).toHaveCount(0); // it is empty
    expect(await misfits(s.page)).toEqual(FITS);
    await legible(s.page, "many");
  });
}
