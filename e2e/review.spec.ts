// The In review list says where each ticket's AI review stands. The store is seeded as the engine
// leaves it; its gh here can't show the PRs, so the engine's own polling changes nothing.
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import { toUser } from "../engine/src/conductor/route.ts";
import { openStore, type TicketStore } from "../engine/src/conductor/store.ts";
import { readRepo } from "../engine/src/registry.ts";
import type { ReviewResult } from "../engine/src/review/result.ts";
import { issue, writeWorld } from "../test-support/github-fake.ts";
import { engineHealth, freePort } from "../test-support/helpers.ts";
import { SEEDED_AT, seededReview, seedInReview } from "../test-support/review-seed.ts";
import { switchReviews } from "../test-support/review-world.ts";
import {
  DOCS_TICKET,
  engineEnv,
  fakeRunGhBin,
  REGISTRY,
  runWorld,
} from "../test-support/worker-fake.ts";

let cleanUp: (() => Promise<void>) | undefined;
const HEAD = "a1b2c3d".padEnd(40, "0");
/** Gives the ticket a posted `ship` on HEAD, and what the done check then said. */
function ship(store: TicketStore, repo: string, number: number, done: boolean, notes: string[]) {
  const at = SEEDED_AT.toISOString();
  const review = seededReview(repo, number, HEAD);
  const result: ReviewResult = {
    ...{ verdict: "ship", findings: [], criteria: [], summary: "Fine.", reviewedHead: HEAD },
    ...{ adapter: "claude", model: "m", costUsd: 1, minutes: 1 },
  };
  store.startReview(review, 0);
  store.endReview(review, { result, comment: "posted", usd: 1, ended_at: at });
  store.setReviewComment(review, 1);
  store.setReviewDone(review, done, notes, at);
}

test.afterEach(() => cleanUp?.());

/** The app over a store `fill` seeds, with automatic reviews on or off in its agents.yaml. */
async function open(fill: (store: TicketStore, repo: string, dir: string) => void, on: boolean) {
  const w = await runWorld();
  const port = await freePort();
  const repo = await readRepo(REGISTRY);
  const world = join(w.dir, "world.json");
  await writeWorld(world, issue(21, DOCS_TICKET));
  await fakeRunGhBin(w.bin, world, w.prsFile, repo);
  const store = openStore(join(w.dir, "conductor.db"));
  fill(store, repo, w.dir);
  store.close();
  const registry = join(w.dir, "agents.yaml");
  const text = await readFile(REGISTRY, "utf8");
  await writeFile(registry, switchReviews(text, on));
  await copyFile(join(dirname(REGISTRY), "prices.yaml"), join(w.dir, "prices.yaml"));

  const env = { ...engineEnv(w, port), ISTACK_NO_FOCUS: "1", ISTACK_REGISTRY: registry };
  const electronApp = await electron.launch({ args: [resolve("."), "--disable-gpu"], env });
  cleanUp = async () => {
    const health = await engineHealth(port);
    if (health) process.kill(health.pid, "SIGTERM"); // first: the app waits on the engine's pipes
    await electronApp.close();
  };
  const page = await electronApp.firstWindow();
  await expect(page.getByTestId("approvals")).toHaveAttribute("data-state", "ready", {
    timeout: 20_000,
  });
  const item = (list: string, number: number) =>
    page.getByTestId(list).locator(`[data-number="${number}"]`);
  const shoot = (name: string) =>
    page
      .getByRole("region", { name: "Approvals" })
      .screenshot({ path: test.info().outputPath(`${name}.png`) });
  const state = (number: number) => {
    const now = openStore(join(w.dir, "conductor.db"));
    const found = now.ticket(repo, number)?.state;
    now.close();
    return found;
  };
  return { page, item, shoot, state };
}

test("In review shows each ticket's AI review: ready, ready with flags, not done yet with why, or waiting for CI", async () => {
  const { item, page, shoot } = await open((store, repo, dir) => {
    for (const number of [21, 22, 23, 24]) seedInReview(store, repo, dir, number, "A ticket");
    ship(store, repo, 21, true, []);
    ship(store, repo, 22, false, ["CI's proof comment isn't for this commit yet"]);
    ship(store, repo, 24, true, ["needs your test approval"]);
  }, true);
  const review = (number: number) => item("in-review", number);
  await expect(review(21)).toContainText(/Review: ship on a1b2c3d, ready for you$/);
  await expect(review(22)).toContainText(
    "Review: ship on a1b2c3d. Not done yet: CI's proof comment isn't for this commit yet",
  );
  await expect(review(23)).toContainText("Review: waits");
  await expect(review(24)).toContainText("ready for you, but look at: needs your test approval");
  await expect(page.getByTestId("reviews")).toBeHidden();
  await shoot("ai-review");
});

test("says automatic reviews are off and how to turn them on, and offers no Review again", async () => {
  const { item, page, shoot } = await open((store, repo, dir) => {
    for (const number of [21, 22]) seedInReview(store, repo, dir, number, "Fix a typo");
    toUser(store, { repo, number: 22 }, "the review of PR #122 was blocked: wrong page", SEEDED_AT);
  }, false);
  await expect(page.getByTestId("reviews")).toContainText(
    "Automatic reviews are off. To turn them on, set enabled: true under review: in .istack/agents.yaml.",
  );
  await expect(page.getByRole("button", { name: "Resume reviews" })).toBeHidden();
  await expect(item("in-review", 21)).toContainText("Review: automatic reviews are off");
  await expect(item("needs-user", 22).getByRole("button", { name: /Requeue/ })).toBeVisible();
  await expect(item("needs-user", 22).getByRole("button", { name: /Review again/ })).toHaveCount(0);
  await shoot("reviews-off");
});

test("a pause says why, Resume reviews ends it, and Review again is there only with a PR", async () => {
  const { item, page, shoot, state } = await open((store, repo, dir) => {
    for (const number of [21, 22, 23]) seedInReview(store, repo, dir, number, "A ticket");
    toUser(store, { repo, number: 22 }, "the review of PR #122 was blocked: wrong page", SEEDED_AT);
    const facts = { title: "Too big", type: "docs", risk: "low", size: "L", complexity: "low" };
    const filed_at = SEEDED_AT.toISOString();
    store.upsert({ repo, number: 25, ...facts, github: "open", filed_at }, SEEDED_AT);
    toUser(store, { repo, number: 25 }, "size L: too big: split it", SEEDED_AT);
    store.pauseReviews(repo, "claude ended: Please run /login", filed_at);
    store.setReviewWait({ repo, number: 23 }, "the PR has conflicts");
  }, true);
  const notice = page.getByTestId("reviews");
  await expect(notice).toContainText(
    "Automatic reviews are paused: claude ended: Please run /login",
  );
  await expect(item("in-review", 21)).toContainText("Review: automatic reviews are paused");
  await expect(item("needs-user", 25).getByRole("button", { name: /Review again/ })).toHaveCount(0);
  await expect(
    item("needs-user", 22).getByRole("button", { name: "Review again #22" }),
  ).toBeVisible();
  await shoot("reviews-paused");

  // gh here can't show the PR, so this only proves the button asks the engine and says what it said.
  await page.getByRole("button", { name: "Review again #22" }).click();
  await expect(page.locator("#approvals-hint")).toContainText("Couldn't send #22 back to review");
  expect(state(22)).toBe("needs_user");

  await page.getByRole("button", { name: "Resume reviews" }).click();
  await expect(notice).toBeHidden();
});
