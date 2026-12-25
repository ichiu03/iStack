// The benchmark's results file (`results.jsonl` beside a run's own ledger; docs/plans/benchmark-v1.md):
// the bench-only facts about each attempt, so the ledger's v1 schema doesn't change. The harness
// appends an `attempt` line per attempt; the blinded review page appends a `review` line for each
// item the user times. Like the ledger, reading fails on any line it can't trust, naming it.
import type { TranscriptQuery, TranscriptReader } from "../ledger/claude-code.ts";
import {
  amount,
  type Check,
  checkedLine,
  count,
  nullable,
  oneOf,
  type Tokens,
  text,
  texts,
  time,
  tokens,
} from "../ledger/ledger.ts";
import { type PricedUsage, type PriceTable, priceUsage } from "../ledger/prices.ts";
import { readLines } from "../lines.ts";
import { grade } from "./grade.ts";

export const RESULTS_VERSION = 1;

/** (a) iStack's pipeline, (b) plain Claude Code, (c) iStack with the routing judge's pick. */
export const ARMS = ["istack", "control", "shadow"] as const;
export type Arm = (typeof ARMS)[number];

export const CHECK_RESULTS = ["pass", "fail"] as const;
export type CheckResult = (typeof CHECK_RESULTS)[number];

/** The isolated reviewer's answer; "unknown" counts as not resolved. */
export const VERDICTS = ["ship", "fix", "unknown"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** The user's own verdict in the blinded review. */
export const USER_VERDICTS = ["ship", "fix", "reject"] as const;
export type UserVerdict = (typeof USER_VERDICTS)[number];

/** Names one attempt: a golden case, an arm, a repeat (from 1) and the try within it (1, or 2 for the retry). */
export interface AttemptKey {
  case: string;
  arm: Arm;
  repeat: number;
  attempt: number;
}

/** One attempt, as the harness writes it. Numbers, labels, ids and paths only: never transcript text. */
export interface AttemptResult extends AttemptKey {
  v: typeof RESULTS_VERSION;
  kind: "attempt";
  recorded_at: string;
  run: string;
  /** The golden case's hidden tests (FAIL_TO_PASS) on the attempt's final commit, fresh checkout. */
  hidden_tests: CheckResult;
  /**
   * A big ticket's parts, each by its own hidden tests; `hidden_tests` passes only when all do. Left
   * out for any other ticket, so it also tells the two kinds apart.
   */
  parts?: Record<string, CheckResult>;
  /** The base commit's existing suite (PASS_TO_PASS), flaky tests listed in meta.yaml left out. */
  suite: CheckResult;
  /** The test guard: "pass" when it found no edit or deletion of an existing test the ticket didn't ask for. */
  guard: CheckResult;
  /** The transcript named the source PR, the fix commit or the repo's URL: the attempt is void. */
  leak: boolean;
  verdict: Verdict;
  /** grade() of the fields above; reading refuses a line where it disagrees. */
  resolved: boolean;
  /** List-price dollars, from the transcript through the ledger's reader and price table. */
  usd: number;
  /**
   * What its review cost the run, in none of the arm's dollars; left out when it had none. The
   * judge's maximum for the case when the review couldn't say (`review_usd_unknown`).
   */
  review_usd?: number;
  review_usd_unknown?: true;
  tokens: Tokens;
  wall_clock_s: number;
  sessions: string[];
  /** The attempt's final diff, a file path relative to the results file; null if it made none. */
  diff: string | null;
  /** Set by a later `review` line; the harness writes null. */
  review_minutes: number | null;
  user_verdict: UserVerdict | null;
  /** Grading's output (install, suite, hidden tests), a path relative to the results file. */
  grading?: string;
  /**
   * Set when the harness, not the attempt, failed (its packages or sandbox, a stopped run, a review
   * that failed or never started): the checks above say nothing about the arm, and the report calls
   * the comparison inconclusive.
   */
  harness_error?: string;
}

/** The user's timed, blinded review of one attempt. The latest one per attempt wins. */
export interface ReviewResult extends AttemptKey {
  v: typeof RESULTS_VERSION;
  kind: "review";
  recorded_at: string;
  minutes: number;
  verdict: UserVerdict;
}

/**
 * An attempt the harness couldn't run (its clone or claude couldn't start): nothing ran and nothing
 * was spent, so it is no data point. Folding leaves it out; it is there so a gap shows.
 */
export interface ErrorResult extends AttemptKey {
  v: typeof RESULTS_VERSION;
  kind: "error";
  recorded_at: string;
  run: string;
  /** Set for a big ticket, whose results are reported apart. */
  big?: true;
  reason: string;
}

/**
 * Why a retry didn't start. `run-cap`: the whole run's cap couldn't cover it, so the arm lost its
 * second try to the harness's budget. `ticket-caps`: the arm had spent the ticket's own minutes or
 * dollars, the same limit for both arms. `stopped`: the run was stopped.
 */
export const SKIP_CAUSES = ["run-cap", "ticket-caps", "stopped"] as const;
export type SkipCause = (typeof SKIP_CAUSES)[number];

/** A retry that was due and never ran; its key names the attempt it would have been. */
export interface SkipResult extends AttemptKey {
  v: typeof RESULTS_VERSION;
  kind: "skip";
  recorded_at: string;
  run: string;
  big?: true;
  cause: SkipCause;
  reason: string;
}

export type ResultLine = AttemptResult | ReviewResult | ErrorResult | SkipResult;

const positive: Check = (v) => count(v) && (v as number) >= 1;

const KEY_FIELDS: Record<keyof AttemptKey, Check> = {
  case: text,
  arm: oneOf(ARMS),
  repeat: positive,
  attempt: positive,
};

const check = oneOf(CHECK_RESULTS);
const isTrue: Check = (v) => v === true;
const partChecks: Check = (v) =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  Object.keys(v).length > 0 &&
  Object.values(v).every(check);
const userVerdict = oneOf(USER_VERDICTS);

/** The fields of a line about an attempt that didn't run. */
const NOT_RUN: Record<string, Check> = {
  v: count,
  kind: text,
  recorded_at: time,
  run: text,
  ...KEY_FIELDS,
  reason: text,
};

/** Fields a line may leave out: lines written before they existed have none. */
const OPTIONAL: Partial<Record<ResultLine["kind"], Record<string, Check>>> = {
  attempt: {
    grading: text,
    harness_error: text,
    review_usd: amount,
    review_usd_unknown: isTrue,
    parts: partChecks,
  },
  error: { big: isTrue },
  skip: { big: isTrue },
};

const FIELDS: Record<ResultLine["kind"], Record<string, Check>> = {
  attempt: {
    v: count,
    kind: text,
    recorded_at: time,
    run: text,
    ...KEY_FIELDS,
    hidden_tests: check,
    suite: check,
    guard: check,
    leak: (v) => typeof v === "boolean",
    verdict: oneOf(VERDICTS),
    resolved: (v) => typeof v === "boolean",
    usd: amount,
    tokens,
    wall_clock_s: amount,
    sessions: texts,
    diff: nullable(text),
    review_minutes: nullable(amount),
    user_verdict: nullable(userVerdict),
  },
  error: NOT_RUN,
  skip: { ...NOT_RUN, cause: oneOf(SKIP_CAUSES) },
  review: {
    v: count,
    kind: text,
    recorded_at: time,
    ...KEY_FIELDS,
    minutes: amount,
    verdict: userVerdict,
  },
};

export function keyOf({ case: id, arm, repeat, attempt }: AttemptKey): string {
  return JSON.stringify([id, arm, repeat, attempt]);
}

function parseResult(line: string, number: number): ResultLine {
  const kinds = [FIELDS, line, number, OPTIONAL] as const;
  const result = checkedLine<ResultLine>("Results", RESULTS_VERSION, ...kinds);
  if (result.kind !== "attempt") return result;
  const agree = (field: string, is: unknown, by: string, says: unknown) => {
    if (is === says) return;
    throw new Error(
      `Results line ${number}: "${field}" is ${is} but the ${by} say ${says}. Fix or remove it by hand; nothing was changed.`,
    );
  };
  agree("resolved", result.resolved, "checks", grade(result));
  if (result.parts) agree("hidden_tests", result.hidden_tests, "parts", allParts(result.parts));
  return result;
}

/** What a big ticket's hidden tests come to: a pass only when every part is one. */
export const allParts = (parts: Record<string, CheckResult>): CheckResult =>
  Object.values(parts).every((part) => part === "pass") ? "pass" : "fail";

/** The big tickets among the cases these lines are about: any line on one says so. */
export function bigCases(lines: ResultLine[]): Set<string> {
  const big = lines.filter(
    (line) => (line.kind === "attempt" && line.parts) || ("big" in line && line.big),
  );
  return new Set(big.map((line) => line.case));
}

export async function readResults(path: string): Promise<ResultLine[]> {
  return (await readLines(path)).map((line, index) => parseResult(line, index + 1));
}

/** Each attempt (the latest line per key), with the latest review of it folded in. */
export function foldResults(lines: ResultLine[]): AttemptResult[] {
  const attempts = new Map<string, AttemptResult>();
  for (const line of lines) {
    const key = keyOf(line);
    if (line.kind === "attempt") {
      attempts.set(key, { ...line });
      continue;
    }
    if (line.kind !== "review") continue; // an error or skip line: no attempt ran
    const attempt = attempts.get(key);
    if (!attempt) continue;
    attempt.review_minutes = line.minutes;
    attempt.user_verdict = line.verdict;
  }
  return [...attempts.values()];
}

/** An attempt's tokens, dollars, wall clock and sessions, read the ledger's way (subagents included). */
export async function measureAttempt(
  reader: TranscriptReader,
  prices: PriceTable,
  query: TranscriptQuery,
): Promise<PricedUsage> {
  return priceUsage(prices, await reader.read(query));
}
