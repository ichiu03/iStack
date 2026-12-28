// A ticket that iStack merged by itself says so on its own page, with how risky it was and why that was
// enough, in every look; so does the report the user asks for.
import { issue } from "../test-support/github-fake.ts";
import { greenWorld, HEAD, type PrWorld } from "../test-support/pr-fake.ts";
import { SEEDED_AT } from "../test-support/review-seed.ts";
import { seedReady } from "../test-support/window-seed.ts";
import { DOCS_TICKET } from "../test-support/worker-fake.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { expect, IDS, LOOKS, REPO, type Setup, test } from "./window.ts";

const WHY =
  "iStack merged it by itself. It was medium risk, which needs no yes from you once it is proven: the final check passed it with notes, on the newest code, and every required check was green.";

const TITLE = "Show the date on each item";

const seed: Setup["seed"] = (store, dir) => {
  seedReady(REPO, 33, HEAD, TITLE)(store, dir);
  const at = SEEDED_AT.toISOString();
  store.putMerge({
    ...{ repo: REPO, number: 33, pr: 133, head: HEAD, state: "merged", why: null, tries: 0 },
    ...{ next_at: at, claimed_at: at },
    proof: {
      ...{ risk: "medium", notes: [] },
      done: [{ id: "C1", text: "The date shows", status: "proven", why: "", proof: [] }],
      review: {
        ...{ verdict: "ship", summary: "Small and clear." },
        findings: [{ severity: "minor", title: "A typo" }],
      },
    },
  });
  store.setState(REPO, 33, "merged", SEEDED_AT);
};

/** Its pull request on GitHub. Without it and the ticket, the page says it can't read the proof. */
function world(): PrWorld {
  const green = greenWorld(REPO);
  const merge = { files: [{ path: "README.md" }] }; // what it changes, for "See it for yourself"
  return {
    ...green,
    pr: { ...green.pr, number: 133, title: TITLE, closes: [`${REPO}#33`], merge },
  };
}

for (const look of LOOKS) {
  test(`${look}: a ticket iStack merged says why that was enough, and so does the report`, async ({
    open,
  }) => {
    const s = await open({
      ...{ look, seed, before: (shown) => shown.proof(world()) },
      issues: [issue(33, DOCS_TICKET, { title: TITLE })],
    });
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await s.select(33);
    await expect(s.by(IDS.see)).toBeVisible(); // the last that is read of it
    await expect(s.by(IDS.notice)).toBeHidden();
    await expect(s.by(IDS.because)).toHaveText(WHY);
    await expect(s.by(IDS.because)).toBeInViewport({ ratio: 0.99 });
    expect(await misfits(s.page)).toEqual(FITS);
    await legible(s.page, "why-merged");
    await s.shoot("why-merged");
    await s.by(IDS.openReport).click();
    const merged = s.option(IDS.reportGroup, "merged").locator(s.by(IDS.reportEntry));
    await expect(merged).toContainText("medium risk", { timeout: 15_000 });
    await expect(merged).toContainText(WHY);
    await s.shoot("why-merged-report");
  });
}
