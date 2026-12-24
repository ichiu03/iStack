// When something iStack merged breaks main, the window says so in plain words, in every look:
// which pull request, its undo and the one thing to do. While merging by itself is off it promises nothing.
import { LABEL } from "../engine/src/conductor/undo-words.ts";
import { issue } from "../test-support/github-fake.ts";
import { seedInReview } from "../test-support/review-seed.ts";
import { DOCS_TICKET } from "../test-support/worker-fake.ts";
import * as checks from "./checks.ts";
import { BODY, expect, IDS, LOOKS, REPO, type Setup, test } from "./window.ts";

const SAYS =
  "Pull request #133 broke main: add the tests-approved label to pull request #140 to undo it. iStack merges nothing else by itself until main passes again.";

const OFF =
  "Pull request #133 broke main. Merging by itself is off, so merge its undo, pull request #140, yourself.";

/** A merge that broke main, its undo open, and not due another look while the test runs. */
const seed: Setup["seed"] = (store, dir) => {
  const now = new Date();
  seedInReview(store, REPO, dir, 33, "Shorten the first page");
  store.watchMerge({ repo: REPO, number: 33, pr: 133 }, now);
  store.setState(REPO, 33, "merged", now);
  const row = store.mainWatch(REPO, 133);
  if (!row) throw new Error("no row");
  store.putWatch({
    ...{ ...row, state: "broke", red: true, why: LABEL, broke: "", undo_pr: 140 },
    ...{ next_at: new Date(now.getTime() + 3_600_000).toISOString() },
  });
};

for (const look of LOOKS) {
  test(`${look}: the window says that main is broken, and what its undo waits for`, async ({
    open,
  }) => {
    const s = await open({ look, issues: [{ ...issue(21, DOCS_TICKET), body: BODY }], seed });
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    // The merged ticket it is about needs the user, so it is first, with its undo to open.
    await expect(s.cardIn("needs_yes", 33)).toContainText("Main needs you");
    await expect(s.by(IDS.ticket)).toContainText(OFF);
    await expect(s.action("openPr")).toBeVisible();
    await s.select(21);
    await expect(s.by(IDS.notice)).toContainText(OFF);
    await s.by(IDS.openSettings).click();
    await s.option(IDS.toggle, "auto_merge").click();
    await s.page.keyboard.press("Escape");
    await expect(s.by(IDS.notice)).toContainText(SAYS);
    await expect(s.by(IDS.notice)).toBeInViewport({ ratio: 0.99 });
    expect(await checks.misfits(s.page)).toEqual(checks.FITS);
    await checks.legible(s.page, "main-broken");
    await s.shoot("main-broken");
  });
}
