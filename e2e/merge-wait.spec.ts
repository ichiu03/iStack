// A finished ticket says in its own page why iStack left it unmerged, in every look, while merging by
// itself is on.
import { issue } from "../test-support/github-fake.ts";
import { HEAD } from "../test-support/pr-fake.ts";
import { seedReady } from "../test-support/window-seed.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { BODY, expect, IDS, LOOKS, REPO, type Setup, test } from "./window.ts";

const LABELS = ["status:triage", "type:docs", "risk:low", "complexity:low", "size:S"];
const WHY =
  "it changes .github/workflows/ci.yml, which is high risk though its ticket says low, so it waits for you";

/** Ready to check, and looked at to merge: not due another look while the test runs. */
const seed: Setup["seed"] = (store, dir) => {
  seedReady(REPO, 32, HEAD, "Run the checks on every push")(store, dir);
  const next_at = new Date(Date.now() + 3_600_000).toISOString();
  store.putMerge({
    ...{ repo: REPO, number: 32, pr: 132, head: HEAD, state: "waiting", why: WHY, tries: 0 },
    ...{ next_at, claimed_at: null, proof: null },
  });
};

for (const look of LOOKS) {
  test(`${look}: a finished ticket names the file that keeps it from merging by itself`, async ({
    open,
  }) => {
    const s = await open({ look, issues: [{ ...issue(32, LABELS), body: BODY }], seed });
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await s.select(32);
    await expect(s.by(IDS.finished)).toBeVisible();
    // Its proof can't be read here: wait until the window says so, or it moves meanwhile.
    await expect(s.by(IDS.notice)).toContainText("the proof of #32");
    await expect(s.by(IDS.because)).toHaveCount(0); // the user merges everything: nothing to say
    await s.by(IDS.openSettings).click();
    await s.option(IDS.toggle, "auto_merge").click();
    await s.page.keyboard.press("Escape");
    await expect(s.by(IDS.because)).toContainText(`Not merged: ${WHY}.`);
    await expect(s.by(IDS.because)).toBeInViewport({ ratio: 0.99 });
    expect(await misfits(s.page)).toEqual(FITS);
    await legible(s.page, "merge-wait");
    await s.shoot("merge-wait");
  });
}
