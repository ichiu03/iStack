// Tickets further along than a fake GitHub alone can bring them, put straight in the store for the
// window's e2e tests: ready to check, and shipped.
import type { TicketStore } from "../engine/src/conductor/store.ts";
import type { ReviewResult } from "../engine/src/review/result.ts";
import { SEEDED_AT, seededReview, seedInReview } from "./review-seed.ts";

type Seed = (store: TicketStore, dir: string) => void;

/** A ticket ready to check: in review as PR `number + 100`, with a posted `ship` on `head`. */
export function seedReady(repo: string, number: number, head: string, title: string): Seed {
  return (store, dir) => {
    const at = SEEDED_AT.toISOString();
    seedInReview(store, repo, dir, number, title);
    const review = { ...seededReview(repo, number, head), base: "main" };
    const result: ReviewResult = {
      ...{ verdict: "ship", findings: [], criteria: [], summary: "Fine.", reviewedHead: head },
      ...{ adapter: "fresh-agent", model: "m", costUsd: 1, minutes: 1 },
    };
    store.startReview(review, 0);
    store.endReview(review, { result, comment: "posted", usd: 1, ended_at: at });
    store.setReviewComment(review, 1);
    store.setReviewDone(review, true, [], at);
  };
}

/** A shipped ticket. */
export function seedShipped(repo: string, number: number, title: string): Seed {
  return (store, dir) => {
    seedInReview(store, repo, dir, number, title);
    store.setState(repo, number, "merged", SEEDED_AT);
  };
}
