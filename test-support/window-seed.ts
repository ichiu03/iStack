// Tickets further along than a fake GitHub alone can bring them, put straight in the store for the
// window's e2e tests: ready to check, and shipped.
import type { TicketStore } from "../engine/src/conductor/store.ts";
import type { ReviewResult } from "../engine/src/review/result.ts";
import { HEAD } from "./pr-fake.ts";
import { SEEDED_AT, seededReview, seedInReview } from "./review-seed.ts";

export type Seed = (store: TicketStore, dir: string) => void;

/** A ticket ready to check: in review as PR `number + 100`, with a posted `ship` on `head`; `more` is in it. */
export function seedReady(
  repo: string,
  number: number,
  head: string,
  title: string,
  more: Partial<ReviewResult> = {},
): Seed {
  return (store, dir) => {
    const at = SEEDED_AT.toISOString();
    seedInReview(store, repo, dir, number, title);
    const review = { ...seededReview(repo, number, head), base: "main" };
    const result: ReviewResult = {
      ...{ verdict: "ship", findings: [], criteria: [], summary: "Fine.", reviewedHead: head },
      ...{ adapter: "fresh-agent", model: "m", costUsd: 1, minutes: 1 },
      ...more,
    };
    store.startReview(review, 0);
    store.endReview(review, { result, comment: "posted", usd: 1, ended_at: at });
    store.setReviewComment(review, 1);
    store.setReviewDone(review, true, [], at);
  };
}

/** One that passed, which iStack merges once a clash of its own is over: nothing waits for the user. */
export function seedPassed(repo: string, number: number, title: string): Seed {
  return (store, dir) => {
    seedReady(repo, number, HEAD, title)(store, dir);
    store.putMerge({
      ...{ repo, number, pr: number + 100, head: HEAD, state: "waiting", tries: 0, proof: null },
      why: "#130 changes README.md too, so it waits for that one to merge",
      // The longest anything waits (merges.ts): one further off is from a wrong clock, and due now.
      ...{ next_at: new Date(Date.now() + 60 * 60_000).toISOString(), claimed_at: null },
    });
  };
}

/** A shipped ticket. */
export function seedShipped(repo: string, number: number, title: string): Seed {
  return (store, dir) => {
    seedInReview(store, repo, dir, number, title);
    store.setState(repo, number, "merged", SEEDED_AT);
  };
}
