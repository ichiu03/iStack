// The store's `retests` table: each time a PR iStack would merge had to be checked again, since the default
// branch had moved, with what that gained. It says whose turn it is (turns.ts), keeps it from going on for
// ever, and tells the user afterwards. What asks for one is merges.ts. See docs/architecture.md, "Checked
// against the newest code".
import type { DatabaseSync } from "node:sqlite";
import type { TicketKey } from "../api.ts";

/** Made when missing as a store is opened, as `one_ways` is: an engine without it opens the store. */
export const RETESTS_TABLE = `CREATE TABLE IF NOT EXISTS retests (
    repo TEXT NOT NULL,
    pr INTEGER NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    head TEXT NOT NULL,
    tip TEXT NOT NULL,
    why TEXT NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (repo, pr, head)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS seen_tips (
    repo TEXT NOT NULL,
    pr INTEGER NOT NULL,
    base TEXT NOT NULL,
    head TEXT NOT NULL,
    tip TEXT NOT NULL,
    PRIMARY KEY (repo, pr, base, head, tip)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS risk_checks (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    head TEXT NOT NULL,
    risk TEXT NOT NULL,
    PRIMARY KEY (repo, number, head, risk)
  ) STRICT`;

/** A commit that is checked again because its change is riskier now than its check knew, and as what. */
export interface RiskCheck extends TicketKey {
  head: string;
  risk: string;
}

export interface Retest extends TicketKey {
  pr: number;
  /** The ticket's run whose work it is. */
  attempt: number;
  /** The commit that had passed, whose branch GitHub was asked to bring up to date. */
  head: string;
  /** The default branch's commit it was judged against. */
  tip: string;
  /** Why, in words that go on from "since it was checked, ". */
  why: string;
  /** When GitHub was asked (ISO). */
  at: string;
}

/** A commit `tip` that the branch a PR goes into was at. */
export interface SeenTip {
  /** The PR's commit that was checked then; null when only its branch was brought up to date with it. */
  head: string | null;
  tip: string;
}

export interface RetestStore {
  /** Keeps one, and answers whether it is new: asked again for the same commit, the first stands. */
  keepRetest(retest: Retest): boolean;
  /** Takes one back that GitHub surely didn't do. */
  dropRetest(repo: string, pr: number, head: string): void;
  /** Notes where the branch `base` was as a PR into it was checked at `head`. */
  seeTip(repo: string, pr: number, base: string, seen: { head: string; tip: string }): void;
  /** All of those of a PR into that branch. */
  seenTips(repo: string, pr: number, base: string): SeenTip[];
  /** Those of a PR, the first first. */
  retests(repo: string, pr: number): Retest[];
  /** Those of all the repo's PRs from `at` to `now`, the first first: one of later is from a clock since set back. */
  retestsSince(repo: string, at: string, now: string): Retest[];
  /** Keeps one, and answers whether it is new. The user's asking for another review forgets them (forgetReviews). */
  keepRiskCheck(check: RiskCheck): boolean;
  riskChecks(key: TicketKey): RiskCheck[];
}

/** The store's methods for it, on its connection. */
export function retestStore(db: DatabaseSync): RetestStore {
  const keep = db.prepare(
    `INSERT OR IGNORE INTO retests (repo, pr, number, attempt, head, tip, why, at)
      VALUES (:repo, :pr, :number, :attempt, :head, :tip, :why, :at)`,
  );
  const of = db.prepare("SELECT * FROM retests WHERE repo = :repo AND pr = :pr ORDER BY at, rowid");
  const since = db.prepare(
    "SELECT * FROM retests WHERE repo = :repo AND at BETWEEN :at AND :now ORDER BY at, rowid",
  );
  const drop = db.prepare("DELETE FROM retests WHERE repo = :repo AND pr = :pr AND head = :head");
  const see = db.prepare("INSERT OR IGNORE INTO seen_tips VALUES (:repo, :pr, :base, :head, :tip)");
  const seen = db.prepare(
    "SELECT head, tip FROM seen_tips WHERE repo = :repo AND pr = :pr AND base = :base",
  );
  const rate = db.prepare(
    "INSERT OR IGNORE INTO risk_checks VALUES (:repo, :number, :head, :risk)",
  );
  const rated = db.prepare("SELECT * FROM risk_checks WHERE repo = :repo AND number = :number");
  return {
    keepRiskCheck: ({ repo, number, head, risk }) =>
      rate.run({ repo, number, head, risk }).changes === 1,
    riskChecks: ({ repo, number }) => rated.all({ repo, number }) as unknown as RiskCheck[],
    keepRetest: (row) => keep.run({ ...row }).changes === 1,
    dropRetest: (repo, pr, head) => drop.run({ repo, pr, head }),
    seeTip: (repo, pr, base, { head, tip }) => see.run({ repo, pr, base, head, tip }),
    seenTips: (repo, pr, base) => seen.all({ repo, pr, base }) as unknown as SeenTip[],
    retests: (repo, pr) => of.all({ repo, pr }) as unknown as Retest[],
    retestsSince: (repo, at, now) => since.all({ repo, at, now }) as unknown as Retest[],
  };
}
