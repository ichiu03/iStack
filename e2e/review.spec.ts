// The In review list says where each ticket's AI review stands. The store is seeded as the engine
// leaves it; its gh here can't show the PRs, so the engine's own polling changes nothing.
import { join, resolve } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import { openStore, type TicketStore } from "../engine/src/conductor/store.ts";
import { readRepo } from "../engine/src/registry.ts";
import type { ReviewResult } from "../engine/src/review/result.ts";
import { issue, writeWorld } from "../test-support/github-fake.ts";
import { engineHealth, freePort } from "../test-support/helpers.ts";
import {
  DOCS_TICKET,
  engineEnv,
  fakeRunGhBin,
  REGISTRY,
  runWorld,
} from "../test-support/worker-fake.ts";

const HEAD = "a1b2c3d".padEnd(40, "0");
const NOW = new Date("2026-12-18T12:00:00Z");
let cleanUp: (() => Promise<void>) | undefined;

/** Puts a ticket in review, its one run having opened PR `number + 100`. */
function seed(store: TicketStore, repo: string, dir: string, number: number, title: string) {
  const at = NOW.toISOString();
  const labels = { type: "docs", risk: "low", size: "S", complexity: "low" };
  store.upsert({ repo, number, title, ...labels, github: "open", filed_at: at }, NOW);
  const run = {
    agent: "claude-code",
    model: "claude-opus-5-5",
    effort: "low" as const,
    minutes: 30,
  };
  store.setRoute(repo, number, { ...run, usd: 2, reason: "type docs", routed_at: at });
  store.startAttempt({
    ...{
      ...run,
      repo,
      number,
      attempt: 1,
      usd_budget: 2,
      branch: `istack/${number}/claude-code/1`,
    },
    ...{ worktree: join(dir, "gone"), log: join(dir, "none.log"), session: `s-${number}` },
    ...{ started_at: at, owner_pid: 1, owner_started: "then" },
  });
  const end = { ended_at: at, outcome: "pr" as const, reason: null, pr: number + 100, usd: 1 };
  store.endAttempt({ repo, number, attempt: 1 }, end);
  for (const state of ["awaiting_approval", "approved", "running", "in_review"] as const) {
    store.setState(repo, number, state, NOW);
  }
}

/** Gives the ticket a posted `ship` on HEAD, and what the done check then said. */
function ship(store: TicketStore, repo: string, number: number, done: boolean, notes: string[]) {
  const at = NOW.toISOString();
  const review = {
    ...{ repo, number, head: HEAD, attempt: 1, pr: number + 100, adapter: "claude" },
    ...{ owner_pid: 1, owner_started: "then", started_at: at },
  };
  const result: ReviewResult = {
    ...{ verdict: "ship", findings: [], criteria: [], summary: "Fine.", reviewedHead: HEAD },
    ...{ adapter: "claude", model: "m", costUsd: 1, minutes: 1 },
  };
  store.startReview(review);
  store.endReview(review, { result, comment: "posted", ended_at: at });
  store.setReviewComment(review, 1);
  store.setReviewDone(review, done, notes, at);
}

test.afterEach(() => cleanUp?.());

test("In review shows each ticket's AI review: ready, ready with flags, not done yet with why, or waiting for CI", async () => {
  const w = await runWorld();
  const port = await freePort();
  const repo = await readRepo(REGISTRY);
  const world = join(w.dir, "world.json");
  await writeWorld(world, issue(21, DOCS_TICKET));
  await fakeRunGhBin(w.bin, world, w.prsFile, repo);
  const store = openStore(join(w.dir, "conductor.db"));
  seed(store, repo, w.dir, 21, "Fix a typo in the README");
  seed(store, repo, w.dir, 22, "Explain the budgets");
  seed(store, repo, w.dir, 23, "Link the proof folder");
  ship(store, repo, 21, true, []);
  ship(store, repo, 22, false, ["CI's proof comment isn't for this commit yet"]);
  seed(store, repo, w.dir, 24, "Rename a test");
  ship(store, repo, 24, true, ["needs your test approval"]);
  store.close();

  const env = { ...engineEnv(w, port), ISTACK_NO_FOCUS: "1" };
  const electronApp = await electron.launch({ args: [resolve("."), "--disable-gpu"], env });
  cleanUp = async () => {
    const health = await engineHealth(port);
    if (health) process.kill(health.pid, "SIGTERM"); // first: the app waits on the engine's pipes
    await electronApp.close();
  };
  const page = await electronApp.firstWindow();
  const item = (number: number) =>
    page.getByTestId("in-review").locator(`[data-number="${number}"]`);
  await expect(item(21)).toContainText(/Review: ship on a1b2c3d, ready for you$/, {
    timeout: 20_000,
  });
  await expect(item(22)).toContainText(
    "Review: ship on a1b2c3d. Not done yet: CI's proof comment isn't for this commit yet",
  );
  await expect(item(23)).toContainText("Review: waits for CI on the PR's latest commit");
  await expect(item(24)).toContainText("ready for you, but look at: needs your test approval");
  const view = page.getByRole("region", { name: "Approvals" });
  await view.screenshot({ path: test.info().outputPath("ai-review.png") });
});
