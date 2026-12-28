// Finished work is easy to find among many tickets, in every look, at 1100×720.
import { issue } from "../test-support/github-fake.ts";
import { greenWorld, HEAD } from "../test-support/pr-fake.ts";
import { seedReady } from "../test-support/window-seed.ts";
import { DOCS_TICKET } from "../test-support/worker-fake.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { BODY, expect, IDS, LOOKS, REPO, type Setup, test } from "./window.ts";

/** Twelve that wait for a yes, and two that are finished: the user merges those, so they wait too. */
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
    await expect(s.group("needs_yes").locator(s.by(IDS.card))).toHaveCount(14);
    await expect(s.cardIn("needs_yes", 300)).toBeInViewport({ ratio: 0.99 });
    await s.shoot("many");

    await s.select(111);
    const jump = s.group("needs_yes").locator(s.by(IDS.groupJump));
    await jump.focus();
    await s.page.keyboard.press("Enter");
    await expect(s.by(IDS.ticket)).toHaveAttribute("data-ticket", `${REPO}#300`);
    await expect(s.card(300)).toBeFocused();
    await s.select(111);
    await jump.click();
    await expect(s.card(300)).toBeFocused();
    await expect(s.card(300)).toBeInViewport({ ratio: 0.99 });
    await expect(s.group("working").locator(s.by(IDS.groupJump))).toHaveCount(0); // it is empty
    expect(await misfits(s.page)).toEqual(FITS);
    await legible(s.page, "many");
  });

  test(`${look}: a finished ticket says what was done and how it was checked`, async ({ open }) => {
    const seed = seedReady(REPO, 32, HEAD, "Say what the app does");
    const s = await open({ look, issues: [{ ...issue(32, DOCS_TICKET), body: BODY }], seed });
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await s.select(32);
    const said = s.by(IDS.finished);
    await expect(s.by(IDS.notice)).toContainText("Couldn't read the proof of #32");
    await expect(said).toHaveText("Its checks and its review passed when iStack last looked.");

    const world = greenWorld(REPO);
    const title = "Open the README with what the app does";
    const why =
      "Closes #32.\n\n```text\nREADME\n```\n\nThe **README** opens with <b>what</b> the [app](https://example.test) does.";
    const body = world.pr.body.replace("Closes #7.", why);
    world.pr = { ...world.pr, number: 132, title, body, closes: [`${REPO}#32`] };
    world.issues = [{ number: 32, title: "Say what the app does", body: BODY }];
    await s.proof(world);
    await s.by(IDS.openSettings).click();
    await s.by(IDS.sync).click(); // GitHub is back: what couldn't be read is read again by itself
    await s.page.keyboard.press("Escape");
    const words = `${title}. The README opens with what the app does. Its `;
    await expect(said).toContainText(words, { timeout: 20_000 });
    await expect(said.locator("*")).toHaveCount(0); // text alone
    await expect(said).toBeInViewport({ ratio: 0.99 });
    await expect(s.action("openPr")).toBeInViewport({ ratio: 0.99 });
    expect(await misfits(s.page)).toEqual(FITS);
    await legible(s.page, "finished");
    await s.shoot("finished");
  });
}
