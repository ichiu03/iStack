// Tickets put in review straight in a store, as the conductor leaves them, for tests that start there.
import { join } from "node:path";
import type { TicketStore } from "../engine/src/conductor/store.ts";
import type { ReviewResult } from "../engine/src/review/result.ts";

export const SEEDED_AT = new Date("2026-12-18T12:00:00Z");

/** Puts a ticket in review, its one run having opened PR `number + 100`. */
export function seedInReview(
  store: TicketStore,
  repo: string,
  dir: string,
  number: number,
  title: string,
) {
  const at = SEEDED_AT.toISOString();
  const labels = { type: "docs", risk: "low", size: "S", complexity: "low" };
  store.upsert({ repo, number, title, ...labels, github: "open", filed_at: at }, SEEDED_AT);
  const run = {
    ...{ agent: "claude-code", model: "claude-opus-5-5", effort: "low" as const, minutes: 30 },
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
    store.setState(repo, number, state, SEEDED_AT);
  }
}

/** The row a review of a seeded ticket is claimed with. */
export const seededReview = (repo: string, number: number, head: string) => ({
  ...{ repo, number, head, attempt: 1, pr: number + 100, adapter: "fresh-agent" },
  ...{ owner_pid: 1, owner_started: "then", started_at: SEEDED_AT.toISOString() },
});

/** Ends one more run of a seeded ticket, at `at` and without a PR; `log` is its log's file. */
export function seedFailedRun(
  store: TicketStore,
  { repo, number, at }: { repo: string; number: number; at: Date },
  { reason, log, usd = 0 }: { reason: string; log: string; usd?: number },
) {
  const runs = store.attempts(repo, number);
  const [first] = runs;
  if (!first) throw new Error("no run to copy");
  const next = { ...first, attempt: runs.length + 1, log, started_at: at.toISOString() };
  store.startAttempt(next);
  const end = { ended_at: at.toISOString(), outcome: "failed" as const, reason, pr: null, usd };
  store.endAttempt(next, end);
}

/** A review of a seeded ticket's PR that sent it back at `at`, having found one major problem. */
export function seedSentBack(
  store: TicketStore,
  { repo, number, at }: { repo: string; number: number; at: Date },
  over: Partial<ReviewResult> = {},
) {
  const claim = seededReview(repo, number, "a".repeat(40));
  const result: ReviewResult = {
    ...{ verdict: "fix", criteria: [], summary: "The date is a day off.", adapter: "claude" },
    ...{ reviewedHead: claim.head, model: "m", costUsd: 1, minutes: 1 },
    findings: [
      {
        ...{ file: "a.ts", line: 1, severity: "major", category: "bug" },
        ...{ title: "Wrong day", body: "It is a day off." },
      },
    ],
    ...over,
  };
  store.startReview(claim, 0);
  store.endReview(claim, { result, comment: "posted", usd: 1, ended_at: at.toISOString() });
}
