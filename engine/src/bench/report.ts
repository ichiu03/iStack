// The benchmark report, in markdown, from a results file (docs/plans/benchmark-v1.md, Metrics and
// Procedure): the decision with its numbers, the comparison with its intervals, tables per arm and
// per case, the reviewer against the user, and the cost totals.
import {
  type ArmCase,
  byCase,
  type CaseTable,
  type Comparison,
  compare,
  type Decision,
  majority,
  type Ratio,
} from "./compare.ts";
import { ARMS, type Arm, type AttemptResult } from "./results.ts";
import { type BootstrapOptions, type Interval, RESAMPLES, SIGN_TEST_ALPHA } from "./stats.ts";

export interface ReportOptions extends BootstrapOptions {
  treatment: Arm;
  reference: Arm;
  /** Why the results can't compare the arms (comparisonGaps); none or left out when they can. */
  gaps?: string[];
}

const money = (usd: number) => (Number.isFinite(usd) ? `$${usd.toFixed(2)}` : "n/a");
const two = (value: number) => (Number.isFinite(value) ? value.toFixed(2) : "n/a");
const signed = (value: number) => `${value >= 0 ? "+" : ""}${value.toFixed(2)}`;
const share = (part: number, whole: number) =>
  whole > 0 ? `${Math.round((part / whole) * 100)}%` : "n/a";
const range = ({ low, high, level }: Interval, show = two) =>
  `${Math.round(level * 100)}% interval ${show(low)} to ${show(high)}`;

function table(head: string[], rows: string[][]): string {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [line(head), line(head.map(() => "---")), ...rows.map(line)].join("\n");
}

function decisionTable({ checks }: Decision): string {
  return table(
    ["Rule", "Holds", "Numbers"],
    checks.map(({ rule, pass, detail }) => [rule, pass ? "yes" : "no", detail]),
  );
}

function ratioLine(name: string, ratio: Ratio | null, unit: (n: number) => string): string {
  if (!ratio) return `- ${name}: not timed yet, so the decision falls to dollars.`;
  const { treatment, reference, interval, cases } = ratio;
  const dropped = interval.dropped ? `; ${interval.dropped} resamples had nothing shipped` : "";
  return `- ${name}: ${unit(treatment)} against ${unit(reference)}, ratio ${two(ratio.ratio)} (${range(interval)}, over ${cases} cases${dropped}).`;
}

function inconclusiveSection({ treatment, reference }: ReportOptions, gaps: string[]): string[] {
  return [
    "## Decision",
    "",
    `**Inconclusive.** This run can't compare ${treatment} with ${reference}, so it changes nothing. Fix the cause and run it again; the numbers below are only what was measured.`,
    "",
    ...gaps.map((gap) => `- ${gap}`),
  ];
}

function decisionSection(c: Comparison): string[] {
  const winner = c.decision.adopt ? c.treatment : c.reference;
  const verb = c.decision.adopt ? "Adopt" : "Keep";
  const lines = [
    "## Decision",
    "",
    `**${verb} ${winner}.** Decided on ${c.decidedOn} per correctly shipped ticket: ${c.treatment} (treatment) against ${c.reference} (reference). Adopt only when every rule holds; otherwise keep the simpler option.`,
    "",
    decisionTable(c.decision),
  ];
  if (c.secondary) {
    const outcome = c.secondary.decision.adopt ? "would adopt" : "would keep";
    lines.push(
      "",
      `Dollars, judged second by the same rule, ${outcome}:`,
      "",
      decisionTable(c.secondary.decision),
    );
  }
  const noWorse = c.referenceResolved >= c.treatmentResolved && c.hardRegressions.length === 0;
  if (!c.decision.adopt && noWorse && (c.minutes ?? c.dollars).ratio > 1) {
    lines.push(
      "",
      `${c.reference} is no worse and cheaper: say which ${c.treatment} piece to cut.`,
    );
  }
  return lines;
}

function signTestLine({ signTest: s, treatment, reference }: Comparison): string {
  const base = `- Discordant tickets (a majority of repeats resolved by one arm only): ${s.n}, ${s.wins} for ${treatment} and ${s.losses} for ${reference}. Exact sign test p = ${s.p.toFixed(3)}`;
  if (!s.canBeSignificant) {
    return `${base}. With fewer than 6 discordant tickets no split can reach p < ${SIGN_TEST_ALPHA}, so this is not evidence of no difference.`;
  }
  return `${base}: ${s.significant ? "significant" : "not significant"} at ${SIGN_TEST_ALPHA}.`;
}

function comparisonSection(c: Comparison): string[] {
  const minutes = (n: number) => (Number.isFinite(n) ? `${n.toFixed(2)} min` : "n/a");
  const lines = [
    "## Comparison",
    "",
    `- Quality: mean paired difference in resolved rate per case ${signed(c.quality.difference)} (${range(c.quality.interval, signed)}, over ${c.cases.length} cases).`,
    signTestLine(c),
    ratioLine("The user's review minutes per correctly shipped ticket", c.minutes, minutes),
    ratioLine("Dollars per correctly shipped ticket", c.dollars, money),
    `- Hard regressions (always resolved by ${c.reference}, never by ${c.treatment}; read their transcripts): ${c.hardRegressions.join(", ") || "none"}.`,
  ];
  if (c.unpaired.length) lines.push(`- Left out, not run by both arms: ${c.unpaired.join(", ")}.`);
  return lines;
}

interface ArmTotals {
  cases: number;
  units: number;
  allRepeats: number;
  majorities: number;
  rate: number;
  sum: ArmCase;
}

function totalsOf(arms: ArmCase[]): ArmTotals {
  const sum: ArmCase = {
    repeats: 0,
    resolved: 0,
    attempts: 0,
    usd: 0,
    tokens: 0,
    wall_clock_s: 0,
    timed: 0,
    minutes: 0,
  };
  for (const arm of arms) {
    for (const key of Object.keys(sum) as (keyof ArmCase)[]) sum[key] += arm[key];
  }
  return {
    cases: arms.length,
    units: sum.repeats,
    allRepeats: arms.filter((arm) => arm.resolved === arm.repeats).length,
    majorities: arms.filter(majority).length,
    rate: arms.reduce((total, arm) => total + arm.resolved / arm.repeats, 0) / arms.length,
    sum,
  };
}

function armsIn(table: CaseTable): Arm[] {
  const present = new Set([...table.values()].flatMap((arms) => Object.keys(arms)));
  return ARMS.filter((arm) => present.has(arm));
}

function totalsByArm(cases: CaseTable): [Arm, ArmTotals][] {
  return armsIn(cases).map((arm) => {
    const arms = [...cases.values()].flatMap((byArm) => byArm[arm] ?? []);
    return [arm, totalsOf(arms)];
  });
}

function perArmSection(totals: [Arm, ArmTotals][]): string[] {
  const rows = totals.map(([arm, t]) => [
    arm,
    String(t.cases),
    String(t.sum.attempts),
    `${t.sum.resolved} of ${t.units}`,
    share(t.rate, 1),
    share(t.allRepeats, t.cases),
    `${t.majorities} of ${t.cases}`,
    money(t.sum.resolved ? t.sum.usd / t.sum.resolved : Number.NaN),
    `${(t.sum.wall_clock_s / t.units / 60).toFixed(1)} min`,
    t.sum.timed
      ? `${(t.sum.minutes / t.sum.timed).toFixed(2)} (${t.sum.timed} timed)`
      : "not timed",
  ]);
  const head = [
    "Arm",
    "Cases",
    "Attempts",
    "Repeats resolved",
    "pass@1",
    "pass^k (every repeat)",
    "Cases resolved (majority)",
    "Dollars per shipped",
    "Wall clock per ticket",
    "Review min per shipped",
  ];
  return ["## Per arm", "", table(head, rows)];
}

function caseFlags(arms: Partial<Record<Arm, ArmCase>>, { treatment, reference }: ReportOptions) {
  const t = arms[treatment];
  const r = arms[reference];
  if (!t || !r) return "not paired";
  if (r.resolved === r.repeats && t.resolved === 0) return "hard regression";
  if (majority(t) !== majority(r)) return `discordant: ${majority(t) ? treatment : reference}`;
  return "";
}

function perCaseSection(cases: CaseTable, options: ReportOptions): string[] {
  const arms = armsIn(cases);
  const head = ["Case", ...arms.flatMap((arm) => [`${arm} resolved`, `${arm} dollars`]), "Flags"];
  const rows = [...cases.keys()].sort().map((id) => {
    const byArm = cases.get(id) ?? {};
    const cells = arms.flatMap((arm) => {
      const a = byArm[arm];
      return a ? [`${a.resolved}/${a.repeats}`, money(a.usd)] : ["-", "-"];
    });
    return [id, ...cells, caseFlags(byArm, options)];
  });
  return ["## Per case", "", table(head, rows)];
}

function agreementSection(attempts: AttemptResult[]): string[] {
  const judged = attempts.filter((a) => a.user_verdict !== null);
  const heading = ["## The reviewer against the user", ""];
  if (judged.length === 0) return [...heading, "No blinded reviews recorded yet."];
  const agreed = judged.filter(
    (a) => (a.verdict === "ship") === (a.user_verdict === "ship"),
  ).length;
  const counts = ["ship", "fix", "reject"].map(
    (v) => `${judged.filter((a) => a.user_verdict === v).length} ${v}`,
  );
  return [
    ...heading,
    `On ${judged.length} timed reviews the user said ${counts.join(", ")}. The reviewer agreed on ship or not ship in ${agreed} (${share(agreed, judged.length)}).`,
  ];
}

/** What the reviews cost: the cost of measuring, so in no arm's dollars. Nothing when none ran. */
function reviewLine(attempts: AttemptResult[], arms: number): string[] {
  const reviewed = attempts.filter((a) => a.review_usd !== undefined);
  if (reviewed.length === 0) return [];
  const usd = reviewed.reduce((sum, a) => sum + (a.review_usd ?? 0), 0);
  const unknown = reviewed.filter((a) => a.review_usd_unknown).length;
  const counted = unknown ? `, ${unknown} of unknown cost counted at their maximum` : "";
  return [
    "",
    `Reviews: ${money(usd)} over ${reviewed.length} reviews${counted}. They are the cost of measuring, not of shipping, so they are in none of the arms' dollars above; with them the attempts and reviews cost ${money(arms + usd)}.`,
  ];
}

function costSection(totals: [Arm, ArmTotals][], attempts: AttemptResult[]): string[] {
  const row = (name: string, s: ArmCase) => [
    name,
    String(s.attempts),
    money(s.usd),
    s.tokens.toLocaleString("en-US"),
    `${(s.wall_clock_s / 3600).toFixed(1)} h`,
  ];
  const all = totalsOf(totals.map(([, t]) => t.sum)).sum;
  return [
    "## Cost totals",
    "",
    "List-price equivalents from the transcripts, through the ledger's reader and price table; on the subscription these are plan usage, not charges.",
    "",
    table(
      ["Arm", "Attempts", "Dollars", "Tokens", "Wall clock"],
      [...totals.map(([arm, t]) => row(arm, t.sum)), row("total", all)],
    ),
    ...reviewLine(attempts, all.usd),
  ];
}

export function renderBenchReport(attempts: AttemptResult[], options: ReportOptions): string {
  const gaps = options.gaps ?? [];
  const title = `# Benchmark report: ${options.treatment} against ${options.reference}`;
  if (attempts.length === 0 && gaps.length > 0) {
    return [title, "", "No attempt ran.", "", ...inconclusiveSection(options, gaps), ""].join("\n");
  }
  const c = compare(attempts, options.treatment, options.reference, options);
  const cases = byCase(attempts);
  const totals = totalsByArm(cases);
  const runs = [...new Set(attempts.map((a) => a.run))].sort().join(", ");
  return [
    title,
    "",
    `Run ${runs}: ${cases.size} cases, ${attempts.length} attempts. Intervals: bootstrap over cases, ${options.resamples ?? RESAMPLES} resamples, seed ${options.seed}.`,
    "",
    ...(gaps.length > 0 ? inconclusiveSection(options, gaps) : decisionSection(c)),
    "",
    ...comparisonSection(c),
    "",
    ...perArmSection(totals),
    "",
    ...perCaseSection(cases, options),
    "",
    ...agreementSection(attempts),
    "",
    ...costSection(totals, attempts),
    "",
  ].join("\n");
}
