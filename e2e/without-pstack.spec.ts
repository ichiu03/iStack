// Finished work that went without pstack, as its agent called the change trivial and iStack agreed, says so
// on its ticket's page, high up on the one read before a yes, in every look; so does the report.
import { issue } from "../test-support/github-fake.ts";
import { HEAD } from "../test-support/pr-fake.ts";
import { seedReady, seedShipped } from "../test-support/window-seed.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { BODY, expect, IDS, LOOKS, REPO, type Setup, test } from "./window.ts";

const REASON = `One word in the readme, in ${"a_very_long_name_".repeat(6)}`;
const SAID = `It went without pstack: its agent found the change trivial. Its checks are the same as any other's. The agent's reason: “${REASON}”`;

const LABELS = ["type:docs", "risk:low", "complexity:low", "size:S"];
const issues = [33, 34, 35].map((number) => ({ ...issue(number, LABELS), body: BODY }));
const seed: Setup["seed"] = (store, dir) => {
  seedReady(REPO, 33, HEAD, "Say Settings, not Setings")(store, dir);
  seedReady(REPO, 34, HEAD, "Show the date on each item")(store, dir);
  seedShipped(REPO, 35, "Fix a typo in the readme")(store, dir);
  for (const number of [33, 35]) {
    store.keepTrivial({ repo: REPO, number }, { attempt: 1, why: REASON, refused: null });
  }
};

for (const look of LOOKS) {
  test(`${look}: a ticket that went without pstack says so, with its agent's reason, and so does the report`, async ({
    open,
  }) => {
    const s = await open({ look, issues, seed });
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await s.select(34);
    await expect(s.by(IDS.withoutPstack)).toHaveCount(0);
    for (const number of [35, 33]) {
      await s.select(number);
      // What GitHub has of it comes after the first board, and its proof can't be read here: with both said, nothing moves.
      await expect(s.by(IDS.ticketTitle)).toHaveText(`Issue ${number}`);
      await expect(s.by(IDS.notice)).toContainText(`the proof of #${number}`);
      const said = s.by(IDS.withoutPstack);
      await expect(said).toHaveText(SAID);
      await said.evaluate((one) => one.scrollIntoView({ block: "center" }));
      await expect(said).toBeInViewport({ ratio: 0.99 });
      expect(await said.evaluate((one) => one.scrollWidth - one.clientWidth)).toBe(0); // no word cut off
      expect(await misfits(s.page)).toEqual(FITS);
      await legible(s.page, `#${number}`);
      await s.shoot(`without-pstack-${number}`);
    }
    await s.by(IDS.openReport).click();
    const shipped = s.option(IDS.reportGroup, "shipped").locator(s.by(IDS.reportEntry));
    await expect(shipped).toContainText(SAID, { timeout: 15_000 });
    await s.shoot("without-pstack-report");
  });
}
