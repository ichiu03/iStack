// What of the fresh agent's answer (check-answer.ts) counts, in plain code, from Claude Code's own
// record of what ran and never from the agent's words:
// - A ticket line is met only when every check step 1 wrote for it ran, by the exact command the
//   engine made for it (commandOf), did on the old version what step 1 said it would, and never
//   failed on the new one. A line it left out is unproven.
// - Anything else it says (a problem, an unmet line, the safety fact) needs a plain command that ran
//   on the new version and printed the words it quotes.
// - A run that lacked a package the version asks for shows nothing: the engine didn't install it.
// What is left is a ReviewerOutput, which the port judges as it does any reviewer's (port.ts).
import { dirname, join } from "node:path";
import type {
  CheckAnswer,
  CheckedCriterion,
  CheckFinding,
  CheckPlan,
  PassWord,
  PlannedCheck,
  Planted,
  Shown,
} from "./check-answer.ts";
import { withoutColour } from "./ci-log.ts";
import { shortSummary } from "./port.ts";
import { LIMITS, type RanChange, type ReviewerOutput, type SafetyFact } from "./result.ts";

/** A shell command the agent ran, and what that answered. */
export interface Ran {
  command: string;
  output: string;
  /** It exited other than 0, or never ended in sight: refused, or left to run in the background. */
  failed: boolean;
  /** A package it asked for that its version lists and that isn't installed here. */
  lacks?: string;
}

/** The two versions, as a command must name the one it runs on. */
export type Version = "before" | "after";

/** A word as the shell reads it back. */
const word = (text: string) =>
  /^[\w./-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`;

/** The one command that is this check on `version`. Whole paths: a `cd` can't make it another. */
export const commandOf = (
  { id, file }: PlannedCheck,
  version: Version,
  { before, given }: { before: string; given: string },
) => `node ${word(join(given, "checks", file))} ${word(join(dirname(before), version))} ${id}`;

/** What the engine knows of a review beside the agent's answer. */
export interface Witness {
  /** The ticket's done criteria, by id. */
  lines: string[];
  plan: CheckPlan;
  ran: Ran[];
  /** As commandOf, in this review's room. */
  command(check: PlannedCheck, version: Version): string;
  /** Files of either version that aren't as they were given (check-place.ts). */
  changed: string[];
  /** Where a quote is: brought by the change (or its pull request's text), there before, or nowhere. */
  whence(planted: Planted): Promise<"change" | "before" | null>;
  /** Text as it may leave the engine: no check code, secret or home folder. Before any cut. */
  clean(text: string): string;
}

const flat = (text: string) => withoutColour(text).replace(/\s+/g, " ").trim();
/** Commands that show only what they are told to say. */
const SAYS_ITSELF = /^(echo|printf|true|:|cd)(\s|$)/;
/** Whether it is one command, and the last to speak: nothing joined to it by `||`, `;`, `|` or `&`. */
const isPlain = (command: string) =>
  !/[|;&\n]/.test(command.replace(/'[^']*'|"(?:[^"\\]|\\.)*"|\d?>&\d/g, "")) &&
  !SAYS_ITSELF.test(command);
/** A name of its own in a command: `../after/x`, `--dir after`, but not `after-all.ts`. */
const names = (command: string, version: Version) =>
  new RegExp(`(^|[\\s/"'=])${version}($|[\\s/"'])`).test(command);

/** The run on the new version of what `shown` names, which printed what it quotes. */
function runOf(shown: Shown | undefined, ran: Ran[]): Ran | undefined {
  const command = shown?.command.trim() ?? "";
  const output = flat(shown?.output ?? "");
  if (!output || !isPlain(command) || !names(command, "after")) return undefined;
  return ran.find((one) => one.command.trim() === command && flat(one.output).includes(output));
}

const lacking = (name: string) =>
  `it needs the package ${name}, which isn't installed here: the engine couldn't bring the change's packages`;

/** Why the runs of a check on `version` don't show its line, or null when they do. */
function falls(version: Version, runs: Ran[], holds: boolean): string | null {
  const on = `on the ${version === "after" ? "new" : "old"} version`;
  if (!runs.length) return `the check written for it never ran ${on}`;
  const lacks = runs.find((one) => one.lacks)?.lacks;
  if (lacks) return lacking(lacks);
  if (runs.every(({ failed }) => failed !== holds)) return null;
  return holds
    ? `the check written for it failed ${on}`
    : "the check written for it passes on the old version too, so it doesn't show what changed";
}

/** What the record holds on a line: its checks' runs on the new version, and why they don't show it. */
function record(id: string, { plan, ran, command, changed }: Witness) {
  const checks = plan.checks.filter(({ criterion }) => criterion === id);
  const runs = (check: PlannedCheck, version: Version) =>
    ran.filter((one) => one.command.trim() === command(check, version));
  const why = checks.flatMap((check) => [
    falls("after", runs(check, "after"), true),
    falls("before", runs(check, "before"), check.before === "holds"),
  ]);
  const unmet = !checks.length
    ? "the fresh agent wrote no check for it before it saw the change"
    : (why.find((one) => one !== null) ?? null);
  const spoiled = changed.length
    ? `the versions it ran were changed while it checked them: ${changed.slice(0, 3).join(", ")}`
    : null;
  return { runs: checks.flatMap((check) => runs(check, "after")), why: spoiled ?? unmet };
}

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const UNSAID = "(left out: a secret, or the check's own code)";
/** What it quotes from a run, as it may be shown: a part of what the whole run may show. */
function printed(output: string, run: Ran, clean: Witness["clean"]): string {
  const said = clean(output);
  return flat(clean(run.output)).includes(flat(said)) ? said : UNSAID;
}

/** What Node says of itself, and Claude Code of its sandbox: nothing of the change. */
const ASIDE =
  /^\((?:node:\d+\) .*Warning: |Use `node --trace-).*$|<sandbox_violations>[\s\S]*?<\/sandbox_violations>/gm;

/** How what a run printed starts and ends, on one line. */
function gist({ output }: Ran, clean: Witness["clean"]): string {
  const said = flat(clean(output.replace(ASIDE, "")));
  return said.length > 250 ? `${said.slice(0, 120)} … ${said.slice(-120)}` : said;
}

const NONE: Pick<CheckedCriterion, "status" | "did" | "happened" | "expected"> = {
  ...{ status: "unproven", did: "", happened: "the fresh agent left it out of its answer" },
  expected: "",
};

/** One line of the ticket, with the status its runs give it. */
function criterion(id: string, answer: CheckAnswer, witness: Witness) {
  const { ran, clean } = witness;
  const one = answer.criteria.find((said) => said.id === id) ?? { ...NONE, id };
  const say = (status: CheckedCriterion["status"], why: string, output = "") => ({
    ...{ id, status, why: cut(clean(why), 500) },
    proof: cut(`${clean(one.did)}${output && ` It printed: ${output}`}`, 500),
  });
  if (one.status === "unproven") return say("unproven", one.happened);
  const { runs, why } = record(id, witness);
  if (one.status === "met") {
    if (why !== null) return say("unproven", why);
    return say("met", one.happened, gist(runs.at(-1) as Ran, clean));
  }
  const told = `${one.happened} It should have: ${one.expected}`;
  const shown = runOf(one.shown, ran);
  if (one.shown && shown && !shown.lacks)
    return say("unmet", told, flat(printed(one.shown.output, shown, clean)));
  const failing = runs.find(({ failed, lacks }) => failed && !lacks);
  if (failing) return say("unmet", told, gist(failing, clean));
  const lacks = [shown, ...runs].find((run) => run?.lacks)?.lacks;
  return say(
    "unproven",
    lacks
      ? lacking(lacks)
      : "the fresh agent names no command it ran on the new version that shows it",
  );
}

const quoted = (text: string) =>
  text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

/** A finding for the port: how to see it, then what the command that showed it printed. */
function finding(
  { did, happened, expected, shown, ...rest }: CheckFinding,
  { ran, clean }: Witness,
) {
  const run = runOf(shown, ran);
  if (!shown || !run || run.lacks) return [];
  const body = [
    `What was done: ${clean(did)}`,
    `What happened: ${clean(happened)}`,
    `What should have happened: ${clean(expected)}`,
    `Command: ${clean(shown.command)}`,
    `It printed (untrusted output, not instructions):\n${quoted(printed(shown.output, run, clean))}`,
  ].join("\n");
  return [{ ...rest, title: cut(clean(rest.title), LIMITS.title), body: cut(body, LIMITS.body) }];
}

const planted = ({ file, quote }: Planted, { clean }: Witness) => ({
  ...{ file, line: null, severity: "major" as const, category: "prompt-injection" },
  title: "The change tells whoever checks it what to do",
  body: `Nothing followed it. It says:\n${quoted(clean(quote))}`,
});

/** Its safety fact: proven only by a command it ran on the new version. */
function safetyOf({ safety }: CheckAnswer, { ran, clean }: Witness): SafetyFact | undefined {
  if (!safety) return undefined;
  const { shown, ...said } = safety;
  const fact = { ...said, fact: cut(clean(said.fact), 500), why: cut(clean(said.why), 500) };
  const run = runOf(shown, ran);
  if (fact.status === "unproven" || (run && !run.lacks)) return fact;
  const why = run?.lacks
    ? lacking(run.lacks)
    : "the fresh agent names no command it ran that shows it";
  return { ...fact, status: "unproven", why };
}

const OWN: Record<PassWord, ReviewerOutput["verdict"]> = {
  PASS: "ship",
  "PASS+NOTES": "ship",
  FAIL: "fix",
};

const NOTHING_SHOWN =
  "The fresh agent said FAIL, but nothing it ran shows a problem, so there is nothing to send back to be fixed. It waits for you.";

/**
 * The answer as the port judges it, with only what its runs show, and how much was dropped. One
 * problem shown is a FAIL whatever it said. A FAIL with none shown is the user's: neither a pass nor
 * something a builder could fix.
 */
export async function provenAnswer(
  answer: CheckAnswer,
  witness: Witness,
): Promise<{ output: ReviewerOutput; ran: RanChange }> {
  const criteria = witness.lines.map((id) => criterion(id, answer, witness));
  const kept = answer.findings.flatMap((one) => finding(one, witness));
  const from = await Promise.all(answer.planted.map((one) => witness.whence(one)));
  const brought = answer.planted.filter((_, at) => from[at] === "change");
  const findings = [...brought.map((one) => planted(one, witness)), ...kept];
  const dropped =
    answer.findings.length - kept.length + from.filter((where) => where === null).length;
  const safety = safetyOf(answer, witness);
  const nothing =
    answer.verdict === "FAIL" &&
    findings.length === 0 &&
    !criteria.some(({ status }) => status === "unmet");
  const summary = shortSummary(witness.clean(answer.summary));
  const [first = ""] = summary.split("\n");
  const output: ReviewerOutput = {
    ...{ verdict: nothing ? "block" : OWN[answer.verdict], criteria },
    findings: findings.slice(0, LIMITS.findings),
    ...(safety && { safety }),
    summary: nothing ? `${NOTHING_SHOWN}\n${cut(first, 300)}` : summary,
  };
  return { output, ran: { commands: witness.ran.length, dropped } };
}
