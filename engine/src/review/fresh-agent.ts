// The final check: a fresh agent that runs the change (docs/plans/istack-plus-pstack.md, layer 5). It
// works in two steps, each a claude of its own, so their order is real: the first gets the ticket and
// the old version and writes its checks; only then does the second get the change, with both versions
// to run them on (check-place.ts). The engine then drops whatever no command it ran shows
// (check-proof.ts) and every trace of its check code (own-checks.ts). It takes over from the reader
// (claude.ts): the same port, budget and setting (`review.adapter: claude`).
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { answerProblem, type CheckAnswer, type CheckPlan, planProblem } from "./check-answer.ts";
import { type Checked, type CheckPlace, type OpenPlace, onThisMachine } from "./check-place.ts";
import { provenAnswer, type TextOf } from "./check-proof.ts";
import { checkBrief, checkSystem, planBrief, planSystem } from "./check-words.ts";
import { quotable } from "./ci-log.ts";
import { type ClaudeOptions, REVIEW_EFFORT, REVIEW_MODEL } from "./claude.ts";
import { safePath } from "./comment.ts";
import { hidden } from "./own-checks.ts";
import {
  type AdapterAnswer,
  type Reviewer,
  ReviewFailure,
  type ReviewInput,
  shortSummary,
} from "./port.ts";
import { LIMITS, type ReviewerOutput } from "./result.ts";

/** The most of a review's dollars its first step may take. */
const PLAN_SHARE = 0.25;

/** The change's own text: a file of the new version, or the pull request's title and body. */
const textOf =
  ({ pr }: ReviewInput): TextOf =>
  async (file) => {
    if (file === null) return `${pr.title}\n${pr.body}`;
    if (!pr.clone || !safePath(file)) return "";
    return readFile(join(pr.clone, file), "utf8").catch(() => "");
  };

/** `text` with `as` for each file named in `folder`. */
function withoutFiles(text: string, folder: string, as: string): string {
  const [start = "", ...rest] = text.split(folder);
  return start + rest.map((after) => as + after.replace(/^[\w./-]+/, "")).join("");
}

/**
 * What anything it says goes through before it leaves here, for a pull request anyone may read: none
 * of its check code, nor where that was, and no secret or home folder its runs printed.
 */
function outgoing({ before, given, scratch, wrote }: CheckPlace, code: string[]) {
  const hide = hidden([...code, ...wrote]);
  const work = dirname(before);
  return (text: string) => {
    const named = [
      [`${given}/checks/`, "(its own check)"],
      [`${scratch}/`, "(a script of its own)"],
    ].reduce((all, [folder = "", as = ""]) => withoutFiles(all, folder, as), hide(text));
    return quotable(named.replaceAll(`${work}/`, "").replaceAll(dirname(work), "(its folder)"));
  };
}

/** `output` with `hide` made to all it says; what it answers in fixed words stays. */
function hiding(output: ReviewerOutput, hide: (text: string) => string): ReviewerOutput {
  const { findings, criteria, safety, summary } = output;
  return {
    ...output,
    findings: findings.map((one) => ({
      ...{ ...one, title: hide(one.title), body: hide(one.body).slice(0, LIMITS.body) },
    })),
    criteria: criteria.map((one) => ({
      ...{ ...one, proof: hide(one.proof).slice(0, 500), why: hide(one.why).slice(0, 500) },
    })),
    ...(safety && { safety: { ...safety, fact: hide(safety.fact), why: hide(safety.why) } }),
    summary: shortSummary(hide(summary)),
  };
}

/**
 * A step's own failure as the whole review's: with what both steps cost, null once one didn't say, and
 * with none of the check code in its words.
 */
function failed(error: unknown, spent: number | null, hide: (text: string) => string): Error {
  const why = hide((error as Error).message);
  if (!(error instanceof ReviewFailure)) return new Error(why, { cause: error });
  const { model, costUsd, ofThisReview } = error;
  return new ReviewFailure(why, model, plus(spent, costUsd), ofThisReview);
}

const plus = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);

/** What the first step wrote; one that can't be used ends the review, never as a pass. */
function planOf({ raw, model, costUsd }: AdapterAnswer): CheckPlan {
  const problem = planProblem(raw);
  if (problem === null) return raw as CheckPlan;
  throw new ReviewFailure(
    `the fresh agent's checks can't be used: ${problem}`,
    model,
    costUsd,
    true,
  );
}

/** The second step's answer, with only what its runs show; one that doesn't fit throws. */
async function judged(input: ReviewInput, plan: CheckPlan, { answer, ran, changed }: Checked) {
  const { raw, model, costUsd } = answer;
  const problem = answerProblem(raw);
  if (problem !== null) {
    const why = `the fresh agent's answer can't be used: ${problem}`;
    throw new ReviewFailure(why, model, costUsd, true);
  }
  return provenAnswer(raw as CheckAnswer, plan, { ran, changed, textOf: textOf(input) });
}

async function bothSteps(input: ReviewInput, place: CheckPlace): Promise<AdapterAnswer> {
  const { usd } = input.budget;
  let code: string[] = [];
  let spent: number | null = 0;
  const hide = (text: string) => outgoing(place, code)(text);
  try {
    const planned = await place.plan({
      ...{ system: planSystem(input), brief: planBrief(place.before), usd: usd * PLAN_SHARE },
    });
    const plan = planOf(planned);
    code = plan.files.map(({ text }) => text);
    spent = planned.costUsd;
    const packages = await place.bring(plan.files);
    const checked = await place.check({
      ...{ system: checkSystem(input), brief: checkBrief(input, plan, { ...place, packages }) },
      usd: usd - (spent ?? usd * PLAN_SHARE),
    });
    const { output, ran } = await judged(input, plan, checked);
    const { model, costUsd } = checked.answer;
    return { raw: hiding(output, hide), model, costUsd: plus(spent, costUsd), ran };
  } catch (error) {
    throw failed(error, spent, hide);
  }
}

export interface FreshAgentOptions extends Pick<ClaudeOptions, "model" | "effort" | "command"> {
  env?: NodeJS.ProcessEnv;
  engineFiles?: string[];
  /** Where its rooms are made (check-place.ts): the engine's own home. */
  checksDir: string;
  /** Where it works; this machine by default. */
  place?: OpenPlace;
}

export function freshAgent({ place, ...options }: FreshAgentOptions): Reviewer {
  const open =
    place ??
    onThisMachine({
      ...{ model: REVIEW_MODEL, effort: REVIEW_EFFORT, command: "claude", env: process.env },
      ...{ engineFiles: [], ...given(options), checksDir: options.checksDir },
    });
  return {
    name: "fresh-agent",
    replaces: "claude",
    review: async (input, started) => {
      const room = await open(input, started);
      try {
        return await bothSteps(input, room);
      } finally {
        await room.close();
      }
    },
  };
}

/** The options that are set: one given as undefined, as by a command line, takes the default. */
const given = <T extends object>(options: T) =>
  Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));
