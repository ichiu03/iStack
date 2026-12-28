// A high-risk ticket says in its own page, in every look, what each of the group of fresh agents came to:
// one line each, however long, with why several looked.
import { HEAD } from "../test-support/pr-fake.ts";
import { SEEDED_AT, seededReview, seedInReview } from "../test-support/review-seed.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { expect, IDS, LOOKS, REPO, type Setup, TICKETS, test } from "./window.ts";

const RAISED = "it changes engine/src/registry.ts, which is high risk though its ticket says low";
const LONG = `The saved limit is lost when the settings file is written ${"at_the_same_time_".repeat(6)}`;
const LINES = [
  "What the ticket asks: passed, with small notes.",
  `Trying to break it: found a problem: ${LONG}.`,
  "What else it touches: gave no answer, though it was asked twice: the review took over 40 min.",
];

const seed: Setup["seed"] = (store, dir) => {
  seedInReview(store, REPO, dir, 21, "Keep the daily limit when settings are saved");
  const review = { ...seededReview(REPO, 21, HEAD), base: "main" };
  store.startReview(review, 0);
  store.endReview(review, {
    result: {
      ...{ verdict: "fix", findings: [], criteria: [], summary: "Lost.", reviewedHead: HEAD },
      ...{ adapter: "fresh-agent", model: "m", costUsd: 1, minutes: 1 },
      group: {
        why: `it is high risk: ${RAISED}`,
        checkers: [
          { angle: "ticket", said: "notes", why: "" },
          { angle: "break", said: "fail", why: LONG },
          { angle: "around", said: "none", why: "the review took over 40 min" },
        ],
      },
    },
    ...{ comment: "posted", usd: 1, ended_at: SEEDED_AT.toISOString() },
  });
  store.setReviewComment(review, 1);
  store.setState(REPO, 21, "needs_user", SEEDED_AT);
};

for (const look of LOOKS) {
  test(`${look}: a high-risk ticket has a line for each fresh agent that checked it`, async ({
    open,
  }) => {
    const s = await open({ look, issues: TICKETS, seed });
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await s.select(21);
    await expect(s.by(IDS.checker)).toHaveText(LINES);
    const group = s.by(IDS.checkers);
    await expect(group).toContainText(`3 fresh agents checked it, each by itself, because`);
    await expect(group).toContainText(RAISED);
    // Its goal and done lines come after the first board, above these: they would push away what was scrolled to.
    await expect(s.by(IDS.ticket)).toContainText("The window shows it.");
    // The page of a ticket may be shorter than all of it: each line can be scrolled to and read whole.
    for (const line of [group.locator("p"), ...(await s.by(IDS.checker).all())]) {
      await line.evaluate((one) => one.scrollIntoView({ block: "center" }));
      await expect(line).toBeInViewport({ ratio: 0.99 });
    }
    expect(await misfits(s.page)).toEqual(FITS);
    await legible(s.page, "group");
    await s.shoot("group");
  });
}
