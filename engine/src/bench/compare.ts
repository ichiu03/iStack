// One arm (the treatment) against another (the reference), ticket by ticket, and the plan's
// decision rule (docs/plans/benchmark-v1.md, Procedure). The ticket is the unit: an arm's repeats of
// a case are pooled per case, and every interval resamples cases, never single runs.
import type { Arm, AttemptResult } from "./results.ts";
import {
  type BootstrapOptions,
  bootstrap,
  type Interval,
  type SignTest,
  signTest,
} from "./stats.ts";

/** One arm on one case, its repeats and retries pooled. */
export interface ArmCase {
  repeats: number;
  /** Repeats with a resolved attempt (the first try or the retry). */
  resolved: number;
  attempts: number;
  usd: number;
  tokens: number;
  wall_clock_s: number;
  /** Attempts the user timed in the blinded review, and their minutes. */
  timed: number;
  minutes: number;
}

export type CaseTable = Map<string, Partial<Record<Arm, ArmCase>>>;

const tokenTotal = ({ tokens }: AttemptResult) =>
  Object.values(tokens).reduce((total, value) => total + value, 0);

export function byCase(attempts: AttemptResult[]): CaseTable {
  const table: CaseTable = new Map();
  const groups = Map.groupBy(attempts, (a) => JSON.stringify([a.case, a.arm]));
  for (const group of [...groups.values()]) {
    const { case: id, arm } = group[0] as AttemptResult;
    const repeats = Map.groupBy(group, (a) => a.repeat);
    const timed = group.filter((a) => a.review_minutes !== null);
    const sum = (of: (a: AttemptResult) => number) => group.reduce((t, a) => t + of(a), 0);
    const arms = table.get(id) ?? {};
    arms[arm] = {
      repeats: repeats.size,
      resolved: [...repeats.values()].filter((tries) => tries.some((a) => a.resolved)).length,
      attempts: group.length,
      usd: sum((a) => a.usd),
      tokens: sum(tokenTotal),
      wall_clock_s: sum((a) => a.wall_clock_s),
      timed: timed.length,
      minutes: timed.reduce((t, a) => t + (a.review_minutes ?? 0), 0),
    };
    table.set(id, arms);
  }
  return table;
}

/** A case counts as resolved by an arm when a majority of its repeats are. */
export const majority = (arm: ArmCase) => arm.resolved * 2 > arm.repeats;

/** The cost of correctly shipped tickets in one metric: [what it cost, tickets shipped]. */
type Metric = (arm: ArmCase) => [cost: number, shipped: number];

const DOLLARS: Metric = (arm) => [arm.usd, arm.resolved];
const MINUTES: Metric = (arm) => [arm.minutes, arm.timed];

export interface Ratio {
  /** Cost per correctly shipped ticket, for each arm, over the cases compared. */
  treatment: number;
  reference: number;
  /** treatment ÷ reference */
  ratio: number;
  interval: Interval;
  cases: number;
}

type Pair = [treatment: ArmCase, reference: ArmCase];

/** Sums the picked entries (case indices, repeats allowed) of each column. */
function sums(columns: number[][], picks: number[]): number[] {
  return columns.map((column) => {
    let total = 0;
    for (const i of picks) total += column[i] as number;
    return total;
  });
}

/** Cost per correctly shipped ticket: infinite when nothing shipped. */
const per = (cost: number, shipped: number) =>
  shipped > 0 ? cost / shipped : Number.POSITIVE_INFINITY;

function ratioOf(pairs: Pair[], metric: Metric, options: BootstrapOptions): Ratio {
  // Columns per case: treatment cost, treatment shipped, reference cost, reference shipped.
  const rows = pairs.map(([t, r]) => [...metric(t), ...metric(r)]);
  const columns = [0, 1, 2, 3].map((column) => rows.map((row) => row[column] as number));
  const of = (picks: number[]) => {
    const [tCost = 0, tShipped = 0, rCost = 0, rShipped = 0] = sums(columns, picks);
    return [per(tCost, tShipped), per(rCost, rShipped)] as const;
  };
  const [treatment, reference] = of(pairs.map((_, i) => i));
  const interval = bootstrap(
    pairs.length,
    (picks) => {
      const [tPer, rPer] = of(picks);
      return tPer / rPer;
    },
    options,
  );
  return { treatment, reference, ratio: treatment / reference, interval, cases: pairs.length };
}

/** The adoption threshold X: the treatment must be at least this much cheaper (the user, 2026-12-17). */
export const SAVING = 0.2;

export interface DecisionInput {
  cases: number;
  /** Cases each arm resolved (a majority of repeats). */
  treatmentResolved: number;
  referenceResolved: number;
  hardRegressions: string[];
  ratio: Ratio;
}

export interface DecisionCheck {
  rule: string;
  pass: boolean;
  detail: string;
}

export interface Decision {
  adopt: boolean;
  checks: DecisionCheck[];
}

const fixed = (value: number) => (Number.isFinite(value) ? value.toFixed(2) : String(value));

/**
 * Non-inferiority, then savings. Adopt the treatment only when all four hold; otherwise keep the
 * simpler option (the control over iStack, the rules over the judge).
 */
export function decide(input: DecisionInput, saving = SAVING): Decision {
  const { cases, treatmentResolved: t, referenceResolved: r, hardRegressions, ratio } = input;
  const percent = Math.round(saving * 100);
  const level = Math.round(ratio.interval.level * 100);
  const checks: DecisionCheck[] = [
    {
      rule: "Resolved count at least the reference's minus 1",
      pass: t >= r - 1,
      detail: `${t} of ${cases} against ${r} of ${cases}`,
    },
    {
      rule: "No hard regression (always resolved by the reference, never by the treatment)",
      pass: hardRegressions.length === 0,
      detail: hardRegressions.length === 0 ? "none" : hardRegressions.join(", "),
    },
    {
      rule: `Point estimate at least ${percent}% cheaper (ratio ≤ ${fixed(1 - saving)})`,
      pass: ratio.ratio <= 1 - saving,
      detail: `ratio ${fixed(ratio.ratio)}`,
    },
    {
      rule: `${level}% upper bound below 1.0`,
      pass: ratio.interval.high < 1,
      detail: `${level}% interval ${fixed(ratio.interval.low)} to ${fixed(ratio.interval.high)}`,
    },
  ];
  return { adopt: checks.every((check) => check.pass), checks };
}

export interface Comparison {
  treatment: Arm;
  reference: Arm;
  /** Cases both arms ran, compared; and cases only one arm ran, left out. */
  cases: string[];
  unpaired: string[];
  treatmentResolved: number;
  referenceResolved: number;
  /** Mean paired difference in resolved rate per case (treatment − reference), with its interval. */
  quality: { difference: number; interval: Interval };
  signTest: SignTest;
  hardRegressions: string[];
  dollars: Ratio;
  /** Over the cases the user timed in both arms; null when none. */
  minutes: Ratio | null;
  /** The user's minutes are judged first when timed, dollars otherwise (and second). */
  decidedOn: "minutes" | "dollars";
  decision: Decision;
  secondary: { metric: "dollars"; decision: Decision } | null;
}

const rate = (arm: ArmCase) => arm.resolved / arm.repeats;

export function compare(
  attempts: AttemptResult[],
  treatment: Arm,
  reference: Arm,
  options: BootstrapOptions,
): Comparison {
  const table = byCase(attempts);
  const ids = [...table.keys()].sort();
  const cases = ids.filter((id) => table.get(id)?.[treatment] && table.get(id)?.[reference]);
  const unpaired = ids.filter((id) => !cases.includes(id));
  const pairs = cases.map((id) => {
    const arms = table.get(id) as Record<Arm, ArmCase>;
    return [arms[treatment], arms[reference]] as Pair;
  });
  const diffs = [pairs.map(([t, r]) => rate(t) - rate(r))];
  const meanDiff = (picks: number[]) => (sums(diffs, picks)[0] ?? 0) / picks.length;
  const quality = {
    difference: meanDiff(pairs.map((_, i) => i)),
    interval: bootstrap(pairs.length, meanDiff, options),
  };
  const wins = pairs.filter(([t, r]) => majority(t) && !majority(r)).length;
  const losses = pairs.filter(([t, r]) => !majority(t) && majority(r)).length;
  const hardRegressions = cases.filter((_, i) => {
    const [t, r] = pairs[i] as Pair;
    return r.resolved === r.repeats && t.resolved === 0;
  });
  const timedPairs = pairs.filter(([t, r]) => t.timed > 0 && r.timed > 0);
  const dollars = ratioOf(pairs, DOLLARS, options);
  const minutes = timedPairs.length > 0 ? ratioOf(timedPairs, MINUTES, options) : null;
  const base = {
    cases: cases.length,
    treatmentResolved: pairs.filter(([t]) => majority(t)).length,
    referenceResolved: pairs.filter(([, r]) => majority(r)).length,
    hardRegressions,
  };
  const onDollars = decide({ ...base, ratio: dollars });
  return {
    treatment,
    reference,
    cases,
    unpaired,
    treatmentResolved: base.treatmentResolved,
    referenceResolved: base.referenceResolved,
    quality,
    signTest: signTest(wins, losses),
    hardRegressions,
    dollars,
    minutes,
    decidedOn: minutes ? "minutes" : "dollars",
    decision: minutes ? decide({ ...base, ratio: minutes }) : onDollars,
    secondary: minutes ? { metric: "dollars", decision: onDollars } : null,
  };
}
