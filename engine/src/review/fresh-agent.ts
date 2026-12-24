// The final check: a fresh agent that runs the change (docs/plans/istack-plus-pstack.md, layer 5). It
// works in two steps, each a claude of its own, so their order is real: the first gets the ticket and
// the old version and writes its checks; only then does the second get the change, with both versions
// to run them on (check-place.ts). The engine then drops whatever no command it ran shows
// (check-proof.ts) and every trace of its check code (own-checks.ts). It takes over from the reader
// (claude.ts): the same port, budget and setting (`review.adapter: claude`).
import { lstat, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { AT_LIMIT, SIGNED_OUT } from "../claude-words.ts";
import { ALONE } from "./check-alone.ts";
import { answerProblem, type CheckAnswer, type CheckPlan, planProblem } from "./check-answer.ts";
import { type Checked, type CheckPlace, type OpenPlace, onThisMachine } from "./check-place.ts";
import { commandOf, provenAnswer, type Witness } from "./check-proof.ts";
import { checkBrief, checkSystem, planBrief, planSystem } from "./check-words.ts";
import { quotable } from "./ci-log.ts";
import { type ClaudeOptions, REVIEW_EFFORT, REVIEW_MODEL, ticketText } from "./claude.ts";
import { safePath } from "./comment.ts";
import { skippedTests } from "./dodges.ts";
import { hidden, isProgram, withoutEncoded, withoutTraces } from "./own-checks.ts";
import {
  type AdapterAnswer,
  type Reviewer,
  ReviewFailure,
  type ReviewInput,
  shortSummary,
} from "./port.ts";
import type { ReviewerOutput } from "./result.ts";
import { theirRuns } from "./their-runs.ts";

/** The most skipped tests a review names, so what else is wrong has room. */
const MOST_SKIPPED = 20;
/** The most of a review's dollars its first step may take. */
const PLAN_SHARE = 0.25;

const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const times = (text: string, words: string) => (words ? flat(text).split(words).length - 1 : 0);

/** A file of a version, by its path there; "" when there is none. */
const textIn = async (version: string | null | undefined, path: string) =>
  version && safePath(path) ? readFile(join(version, path), "utf8").catch(() => "") : "";

/** Where a quote is: in what the change (or its pull request's text) brought, or there before it. */
const whence =
  ({ pr }: ReviewInput): Witness["whence"] =>
  async ({ file, quote }) => {
    const words = flat(quote);
    if (file === null) return times(`${pr.title}\n${pr.body}`, words) ? "change" : null;
    const now = times(await textIn(pr.clone, file), words);
    if (!now) return null;
    const old = pr.changed?.find(({ now }) => now === file)?.was ?? file;
    return now > times(await textIn(pr.before, old), words) ? "change" : "before";
  };

/** Whether either version has such a file, or the change touches it. */
const isTheirs =
  ({ pr }: ReviewInput): Witness["isTheirs"] =>
  async (file) => {
    if (!safePath(file)) return false;
    if (pr.changed?.some(({ now, was }) => file === now || file === was)) return true;
    const has = [pr.clone, pr.before].map(async (version) => {
      const found = version ? await lstat(join(version, file)).catch(() => null) : null;
      return found?.isFile() ?? false;
    });
    return (await Promise.all(has)).includes(true);
  };

/** Where in a file of its own a run says it was: its lines are the check's, and so are their numbers. */
const PLACE = /^[\w./%-]*(?::\d+)*/;
/** What Node puts before a file in a stack trace, whose names are the check's too. */
const FRAME = /\bat (?:[^\n()]{1,200} \()?(?:file:\/\/)?$/;

/** `text` with `as` for each file named in `folder`. */
function withoutFiles(text: string, folder: string, as: string): string {
  const [start = "", ...rest] = text.split(folder);
  return rest.reduce((all, after) => {
    const said = after.replace(PLACE, "");
    if (!FRAME.test(all)) return all + as + said;
    return `${all.replace(FRAME, "at ")}${as}${said.replace(/^\)/, "")}`;
  }, start);
}

/** The check code of a review, and what whoever wrote the change has already seen or may. */
interface Secret {
  code: string[];
  files: string[];
  known: string;
}

/**
 * What anything it says goes through before it leaves here, for a pull request anyone may read: none
 * of its check code, also not encoded, nor its names or where it was, and no secret or home folder its runs printed. Given the
 * whole of a text, before it is cut or quoted: half a line of code, or a key without its last line,
 * may not be known for what it is.
 */
function outgoing(
  { before, given, scratch, wrote }: CheckPlace,
  { code, files: own, known }: Secret,
) {
  const all = [...code, ...wrote];
  const hide = hidden(all);
  const quiet = withoutTraces(all, own, known);
  const work = dirname(before);
  // Also as Node prints them in a stack trace, with a space as %20.
  const both = (folder: string) => [folder, pathToFileURL(folder).pathname];
  const files = [
    ...both(`${given}/checks/`).map((folder) => [folder, "(its own check)"]),
    ...both(`${scratch}/`).map((folder) => [folder, "(a script of its own)"]),
  ];
  // What runs a check alone is no part of what was run: the check is.
  const alone = both(join(given, ALONE)).flatMap((path) => [`'${path}' `, `${path} `]);
  const folders = [
    ...both(`${work}/`).map((folder) => [folder, ""]),
    ...both(dirname(work)).map((folder) => [folder, "(its folder)"]),
  ];
  return (text: string) => {
    const said = files.reduce(
      (all, [folder = "", as = ""]) => withoutFiles(all, folder, as),
      alone.reduce((all, path) => all.replaceAll(path, ""), hide(text)),
    );
    const placed = folders.reduce((all, [from = "", as = ""]) => all.replaceAll(from, as), said);
    return quotable(withoutEncoded(quiet(placed)));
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

/** Whether the ticket asks for a refactor, by its title or its label: as CI's own check of new tests. */
const saysRefactor = ({ ticket }: ReviewInput) =>
  /\brefactor/i.test(ticket?.title ?? "") || ticket?.type === "refactor";

/** The second step's answer, with only what its runs show; one that doesn't fit throws. */
async function judged(
  input: ReviewInput,
  { answer, ran, changed }: Checked,
  rest: Pick<Witness, "plan" | "command" | "clean" | "missing">,
  work: string,
) {
  const { raw, model, costUsd } = answer;
  const wanted = input.ticket?.wanted;
  const problem = answerProblem(raw, Boolean(wanted));
  if (problem !== null) {
    const why = `the fresh agent's answer can't be used: ${problem}`;
    throw new ReviewFailure(why, model, costUsd, true);
  }
  const lines = (input.ticket?.criteria ?? []).map(({ id }) => id);
  const { sure, asks } = await skippedTests(input);
  const skipped = { sure: sure.slice(0, MOST_SKIPPED), asks: asks.slice(0, MOST_SKIPPED) };
  const seen = { lines, wanted, ran, changed, skipped, refactor: saysRefactor(input) };
  const theirs = await theirRuns(ran, {
    work,
    before: input.pr.before,
    after: input.pr.clone,
    changed,
  });
  const isItsOwn = (command: string) => !theirs.has(command);
  const where = { isItsOwn, whence: whence(input), isTheirs: isTheirs(input) };
  return provenAnswer(raw as CheckAnswer, { ...rest, ...seen, ...where });
}

/**
 * The first step's own failure: how it ended, without what it said, which may be a check begun. Only the
 * words by which the user hears that claude is signed out, or at its limit, stay.
 */
function cutShort(error: unknown): Error {
  const { message } = error as Error;
  const [ended = "", ...said] = message.split(":");
  const known = [SIGNED_OUT, AT_LIMIT].flatMap((words) => words.exec(said.join(":"))?.[0] ?? []);
  const why = [ended, ...known.slice(0, 1)].join(": ");
  if (!(error instanceof ReviewFailure)) return new Error(why);
  return new ReviewFailure(why, error.model, error.costUsd, error.ofThisReview);
}

/** What whoever wrote the change may know: the ticket, their change, and what each check does in words. */
const knownOf = async (input: ReviewInput, { checks }: CheckPlan) =>
  [
    ...[ticketText(input), input.pr.title, input.pr.body, await readFile(input.pr.diff, "utf8")],
    ...checks.flatMap(({ what, expect }) => [what, expect]),
  ].join("\n");

async function bothSteps(input: ReviewInput, place: CheckPlace): Promise<AdapterAnswer> {
  const { usd } = input.budget;
  let secret: Secret = { code: [], files: [], known: "" };
  let spent: number | null = 0;
  const hide = (text: string) => outgoing(place, secret)(text);
  try {
    const planned = await place
      .plan({
        ...{ system: planSystem(input), brief: planBrief(place.before), usd: usd * PLAN_SHARE },
      })
      .catch((error: unknown) => {
        throw cutShort(error);
      });
    const plan = planOf(planned);
    const programs = plan.files.filter(({ name }) => isProgram(name));
    secret = {
      code: programs.map(({ text }) => text),
      files: programs.map(({ name }) => name),
      known: await knownOf(input, plan),
    };
    spent = planned.costUsd;
    const packages = await place.bring(plan);
    const { shown } = input.proof;
    const checked = await place.check({
      ...{
        system: checkSystem(input),
        brief: checkBrief(input, plan, { ...place, packages, shown }),
      },
      usd: usd - (spent ?? usd * PLAN_SHARE),
    });
    const command: Witness["command"] = (check, version) => commandOf(check, version, place);
    const clean = outgoing(place, secret);
    const rest = { plan, command, clean, missing: shown?.missing };
    const { output, ...found } = await judged(input, checked, rest, dirname(place.before));
    const { model, costUsd } = checked.answer;
    const { pictures } = checked;
    return { raw: output, model, costUsd: plus(spent, costUsd), pictures, ...found };
  } catch (error) {
    throw failed(error, spent, hide);
  }
}

/** The answer where nothing can be run: every line is unproven, and no step was paid for. */
function unchecked({ ticket }: ReviewInput, why: string): AdapterAnswer {
  const line = { status: "unproven" as const, proof: "", why };
  const safety = { status: "unproven" as const, fact: "none given", why };
  const raw: ReviewerOutput = {
    ...{ verdict: "block", findings: [] },
    criteria: (ticket?.criteria ?? []).map(({ id }) => ({ id, ...line })),
    ...(ticket?.risk !== "low" && { safety }),
    summary: shortSummary(
      `Nothing was run, and nothing was spent. ${why}\nIt waits for you: Review again tries once more.`,
    ),
  };
  return { raw, model: null, costUsd: 0, ran: { commands: 0, dropped: 0 } };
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
      // No model has run yet, so whatever stops it costs nothing; running out of time is this review's alone.
      const room = await open(input, started).catch((error: Error) => {
        throw new ReviewFailure(error.message, null, 0, input.signal.aborted);
      });
      try {
        return room.stuck === null ? await bothSteps(input, room) : unchecked(input, room.stuck);
      } finally {
        await room.close();
      }
    },
  };
}

/** The options that are set: one given as undefined, as by a command line, takes the default. */
const given = <T extends object>(options: T) =>
  Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));
