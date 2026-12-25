// Several fresh agents on one change, for a high-risk or disputed ticket, or code one failed (conductor/group.ts says
// which): the same final check (fresh-agent.ts), asked once from each angle, one after the other, and put
// together by one rule. The steps are pstack's (vendor/pstack/, MIT, Lauren Tan): `interrogate` and
// `swarm`, and `autopilot-full`'s "Swarm-verify once" and its single verifier after a minor fix.
import { reviewWords } from "../conductor/review-words.ts";
import { type LinePicture, onOnePage } from "./check-pictures.ts";
import {
  type Angle,
  type Reviewer,
  type ReviewInput,
  shortSummary,
  type Tried,
  tryReview,
} from "./port.ts";
import {
  type AngleId,
  type Checker,
  type CriterionResult,
  type Finding,
  type GroupResult,
  LIMITS,
  type RanChange,
  type ReviewResult,
  SEVERITIES,
  type Verdict,
} from "./result.ts";

/** The whole group. */
export const GROUP: readonly AngleId[] = ["ticket", "break", "around"];
/** How often each is asked before its answer counts as missing. */
export const ASKS = 2;

const NAMES: Record<AngleId, string> = {
  ticket: "What the ticket asks",
  break: "Trying to break it",
  around: "What else it touches",
  fix: "The fix",
};

/** What a group is asked for one commit. */
export interface Asked extends Pick<GroupResult, "why" | "after" | "files" | "ticket"> {
  angles: readonly AngleId[];
  /** What a check before this one found, quoted: for the angle `fix`, or with what the builder says against it. */
  earlier?: string;
}

/** One of them, and the result the engine made of its answer. */
export interface Answer {
  angle: AngleId;
  result: ReviewResult;
  pictures?: LinePicture[];
}

const APART = [
  "You are one of several fresh agents on this change, each with an angle of its own. You don't see",
  "what the others say, and each one's whole answer counts: do all of the above, then go further on",
  "yours.",
];

/** For the whole group, when it settles what a builder disputes. */
const SETTLE = [
  "A check before you found a problem here, and the builder says that it isn't one. Both are quoted with your",
  "job. Take neither's word: run what shows who is right, and answer by that.",
];

const TOLD: Record<AngleId, Pick<Angle, "checks" | "runs">> = {
  ticket: {
    checks: [
      "Your angle is what the ticket asks: prove the load-bearing behavior live, on the real thing.",
    ],
    runs: [
      "Your angle is what the ticket asks: prove the load-bearing behavior live, on the real surface,",
      "the way a user would, and trust no claim you haven't checked.",
    ],
  },
  break: {
    checks: [
      "Your angle is to break it: spend your extra checks on what the ticket asks under bad input, in",
      "the wrong order, stopped halfway and two at once.",
    ],
    runs: [
      "Your angle: Break this change. Prove each finding with a run against the real code that shows the",
      "wrong behavior. Leave out anything you did not run. That covers style, naming, structure, and",
      "risks that need a future change to matter. No findings is a valid result.",
    ],
  },
  around: {
    checks: [
      "Your angle is what else could break: spend your extra checks on what must stay as it is around",
      "what the ticket asks for, with `before` as `holds`.",
    ],
    runs: [
      "Your angle is what else it touches: audit the diff, find who else uses each thing it changes,",
      "data and settings saved before it included, and run those on both versions.",
    ],
  },
  fix: {
    checks: [],
    runs: [
      "A group of fresh agents looked at an earlier commit of this change, and what came since is small.",
      "Your angle is that: run what showed each problem they found again, see whether it is really",
      "gone, and look for what the fix broke. The rest of your job is the same.",
    ],
  },
};

function angleOf(id: AngleId, { earlier }: Asked): Angle {
  const { checks, runs } = TOLD[id];
  const told = earlier ? { earlier } : {};
  if (id === "fix") return { checks, runs, ...told };
  const settle = earlier ? SETTLE : [];
  return { checks: [...APART, ...checks], runs: [...APART, ...runs, ...settle], ...told };
}

const firstLine = (text: string, max: number = LIMITS.title) =>
  (text.split("\n")[0] ?? "").trim().slice(0, max);
const worstFirst = (findings: Finding[]) =>
  findings.toSorted((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));

/** The first problem it found, or what it couldn't prove, in a line. */
function problemOf({ verdict, findings, criteria, summary }: ReviewResult): string {
  const [found] = verdict === "fix" ? worstFirst(findings) : [];
  if (found) return found.title;
  const status = verdict === "fix" ? "unmet" : "unproven";
  const line = criteria.find((one) => one.status === status);
  return line ? `${line.id}: ${line.why}` : summary;
}

/** What one of them came to: by the verdict the engine gave its answer, never by its own word. */
function cameTo(result: ReviewResult): Pick<Checker, "said" | "why"> {
  const { verdict, findings, summary } = result;
  if (verdict === "ship") return { said: findings.length ? "notes" : "pass", why: "" };
  if (verdict === "error") {
    const why = reviewWords(summary).replace(/^the review failed: /, "");
    return { said: "none", why: firstLine(why) };
  }
  return { said: verdict === "fix" ? "fail" : "unproven", why: firstLine(problemOf(result)) };
}

const SAID: Record<Checker["said"], string> = {
  pass: "passed",
  notes: "passed, with small notes",
  fail: "found a problem",
  unproven: "not a pass",
  none: "gave no answer, though it was asked twice",
};

/** One checker in plain words. */
export function checkerLine({ angle, said, why }: Checker): string {
  const end = /[.!?…]$/.test(why) ? "" : ".";
  return `${NAMES[angle]}: ${SAID[said]}${why && `: ${why}`}${end}`;
}

/** Worst first. One proven problem fails the change; an answer that is missing is never a pass. */
const WORST: readonly Verdict[] = ["fix", "error", "block", "ship"];
const STATUSES: readonly CriterionResult["status"][] = ["unmet", "unproven", "not-judged", "met"];

/** Each line of the ticket as the one of them who thought worst of it has it. */
const worstLines = (given: ReviewResult[]): CriterionResult[] =>
  (given[0]?.criteria ?? []).map(({ id }) =>
    given
      .flatMap(({ criteria }) => criteria.filter((one) => one.id === id))
      .reduce((a, b) => (STATUSES.indexOf(b.status) < STATUSES.indexOf(a.status) ? b : a)),
  );

/** The findings of all, worst first, each once. */
function allFindings(given: ReviewResult[]): Finding[] {
  const found = new Map<string, Finding>();
  for (const finding of given.flatMap(({ findings }) => findings)) {
    const key = JSON.stringify([finding.file, finding.line, finding.title]);
    if (!found.has(key)) found.set(key, finding);
  }
  return worstFirst([...found.values()]).slice(0, LIMITS.findings);
}

/** Of each line, the pictures of the one of them whose words of it are told: they belong together. */
const picturesOf = (answers: Answer[], { criteria }: ReviewResult): LinePicture[] =>
  onOnePage(
    criteria.flatMap((line) => {
      const told = answers.find(({ result }) => result.criteria.includes(line));
      return (told?.pictures ?? []).filter(({ criterion }) => criterion === line.id);
    }),
  );

const total = (numbers: number[]) => numbers.reduce((sum, n) => sum + n, 0);

/** What all of them ran. */
const allRan = (ran: RanChange[]): RanChange => ({
  commands: total(ran.map(({ commands }) => commands)),
  dropped: total(ran.map(({ dropped }) => dropped)),
});

/** What they came to, then the words of the first whose answer that is. */
function summaryOf(verdict: Verdict, checkers: Checker[], given: ReviewResult[]): string {
  if (verdict === "error") {
    return checkers
      .filter(({ said }) => said === "none")
      .map((one) => checkerLine(one))
      .join(" ");
  }
  const own = given.find((one) => one.verdict === verdict)?.summary ?? "";
  if (verdict === "block") return own; // it starts with what isn't proven
  const n = checkers.length;
  const failed = checkers.filter(({ said }) => said === "fail").length;
  const of = `${verdict === "fix" ? failed : n} of ${n} fresh agent${n === 1 ? "" : "s"}`;
  return `${of} ${verdict === "fix" ? "found a problem" : "passed it"}.\n${own}`;
}

/** What each that was to be asked came to; one that wasn't asked gave no answer. */
const checkersOf = (answers: Answer[], angles: readonly AngleId[]): Checker[] =>
  angles.map((angle) => {
    const answer = answers.find((one) => one.angle === angle);
    return {
      angle,
      ...(answer ? cameTo(answer.result) : { said: "none", why: "it wasn't asked" }),
    };
  });

/** What makes it safe, as whoever couldn't prove it has it. */
function worstSafety(given: ReviewResult[]) {
  const all = given.flatMap(({ safety }) => safety ?? []);
  return all.find(({ status }) => status === "unproven") ?? all[0];
}

/**
 * The group's one answer from those of its checkers: the worst verdict of all, with every problem any of
 * them proved. One that was to be asked and has no answer counts as an error.
 */
export function together(
  answers: Answer[],
  { angles, why, after, files, ticket }: Asked,
): ReviewResult {
  const results = answers.map(({ result }) => result);
  const [first] = results;
  if (!first) throw new Error("no fresh agent was asked");
  const checkers = checkersOf(answers, angles);
  const missing = checkers.some(({ said }) => said === "none");
  const verdicts = [...results.map((one) => one.verdict), ...(missing ? ["error"] : [])];
  const verdict = WORST.find((one) => verdicts.includes(one)) ?? "error";
  const given = results.filter((one) => one.verdict !== "error");
  const safety = worstSafety(given);
  const ran = given.flatMap((one) => one.ran ?? []);
  return {
    ...{ verdict, findings: allFindings(given) },
    criteria: worstLines(given.length ? given : [first]),
    ...(safety && { safety }),
    ...(ran.length && { ran: allRan(ran) }),
    group: {
      ...{ why: firstLine(why, 500), checkers },
      ...{ ...(after && { after }), ...(files && { files }), ...(ticket && { ticket }) },
    },
    summary: shortSummary(summaryOf(verdict, checkers, given)),
    ...{ reviewedHead: first.reviewedHead, adapter: first.adapter },
    model: results.find(({ model }) => model !== null)?.model ?? null,
    ...{ costUsd: null, minutes: total(results.map(({ minutes }) => minutes ?? 0)) },
  };
}

/**
 * Asks each of the group in turn, one that gave no answer once more, and answers what they come to.
 * `usd` is what it cost, with what each that never said had cost when it was last heard. `broken` is that claude can't
 * review at all for now, asked twice: then nobody else is asked, and only a problem already proven counts.
 * `input.spent` hears what they have all cost so far.
 */
export async function askGroup(
  reviewer: Reviewer,
  input: ReviewInput,
  asked: Asked,
  { started }: { started?: (pid: number) => void } = {},
): Promise<Tried & { usd: number }> {
  const answers: Answer[] = [];
  const costs: { said: number | null; seen: number }[] = [];
  const spent = () => total(costs.map(({ said, seen }) => said ?? seen));
  const ask = async (angle: AngleId) => {
    const cost = { said: null as number | null, seen: 0 };
    costs.push(cost);
    const count = (usd: number) => {
      cost.seen = usd;
      input.spent?.(spent());
    };
    const told = { ...input, angle: angleOf(angle, asked), spent: count };
    const tried = await tryReview(reviewer, told, { started });
    cost.said = tried.result.costUsd;
    input.spent?.(spent());
    return tried;
  };
  const answerOf = async (angle: AngleId) => {
    let tried = await ask(angle);
    for (let n = 1; n < ASKS && tried.result.verdict === "error"; n += 1) {
      if (!input.signal.aborted) tried = await ask(angle);
    }
    return tried;
  };
  for (const angle of asked.angles) {
    const { result, broken, pictures } = await answerOf(angle);
    answers.push({ angle, result, pictures });
    const proven = answers.some((one) => one.result.verdict === "fix");
    if (broken && !proven) return { result, broken, usd: spent() };
    if (broken || input.signal.aborted) break;
  }
  const costUsd = costs.some(({ said }) => said === null) ? null : spent();
  const result = { ...together(answers, asked), costUsd };
  return { result, broken: false, usd: spent(), pictures: picturesOf(answers, result) };
}
