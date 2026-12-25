// What of the fresh agent's answer (check-answer.ts) counts, in plain code, from Claude Code's own
// record of what ran and never from the agent's words:
// - A ticket line is met only when every check step 1 wrote for it ran, by the exact command the
//   engine made for it (commandOf), did on the old version what step 1 said it would, and never
//   failed on the new one. A line it left out is unproven.
// - Only an exit code of the check's own is a failure, on either version: a run that never ended shows
//   nothing. A failure the old version has too, where step 1 said it would hold, isn't the change's.
// - With no check that failed on the old version nothing shows the change did anything, so it is the
//   user's to judge, unless the ticket says refactor.
// - Anything else it says (a problem, an unmet line, the safety fact) needs a plain command that ran
//   on the new version and printed the words it quotes.
// - A dodge it says it found (dodges.ts) needs more: that command failed. Then it is a FAIL. One that
//   isn't shown so is an ordinary problem, as serious as it says.
// - Text that tells its checker what to do is the user's to judge, never a pass or a builder's to fix.
// - Whether the proof the user wants to see is there: a file the pull request names that iStack didn't keep
//   of the ticket's runs is none, whatever the agent says (shown-files.ts). Whether what is there is the kind
//   asked for, or no agent could make that, is the one thing taken at its word: no command could show it.
//   Proof that is missing or of another kind is a builder's to fix, one nobody could make the user's to
//   weigh (port.ts, `judge`).
// - A run that lacked a package the version asks for shows nothing: the engine didn't install it.
// What is left is a ReviewerOutput, which the port judges as it does any reviewer's (port.ts).
import { dirname, join } from "node:path";
import { NOT_UP } from "../prove/web-setting.ts";
import { ALONE } from "./check-alone.ts";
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
import { DODGE, isDodge, type Skipped } from "./dodges.ts";
import { isShowable, withoutCopies, withoutFailure } from "./own-checks.ts";
import { shortSummary } from "./port.ts";
import {
  LIMITS,
  type RanChange,
  type ReviewerOutput,
  type SafetyFact,
  SEVERITIES,
} from "./result.ts";
import { PROOF_ASKED } from "./shown-files.ts";

/** A shell command the agent ran, and what that answered. */
export interface Ran {
  command: string;
  output: string;
  /** Its exit code; null when it never ended by itself in sight, so shows nothing (check-place.ts). */
  code: number | null;
  /** A package it asked for that its version lists and that isn't installed here. */
  lacks?: string;
}

/** The two versions, as a command must name the one it runs on. */
export type Version = "before" | "after";

/** A word as the shell reads it back. */
const word = (text: string) =>
  /^[\w./-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`;

/**
 * The one command that is this check on `version`, in folders of its own (check-alone.ts). Whole paths: a `cd` can't make it another. A program
 * could otherwise have Node open its debugger to it with a signal, and end the check as it likes.
 */
export const commandOf = (
  { id, file }: PlannedCheck,
  version: Version,
  { before, given }: { before: string; given: string },
) =>
  `node --disable-sigusr1 ${word(join(given, ALONE))} ${word(join(given, "checks", file))} ${word(join(dirname(before), version))} ${id}`;

/** What the engine knows of a review beside the agent's answer. */
export interface Witness {
  /** The ticket's done criteria, by id. */
  lines: string[];
  /** The proof the user wants to see, when the ticket says. */
  wanted?: string;
  /** The evidence files the pull request names that weren't kept; left out when that isn't known. */
  missing?: string[];
  plan: CheckPlan;
  ran: Ran[];
  /** As commandOf, in this review's room. */
  command(check: PlannedCheck, version: Version): string;
  /** Files of either version that aren't as they were given (check-place.ts). */
  changed: string[];
  /** The ticket asks for a refactor: a change that nobody could see from outside. */
  refactor: boolean;
  /** Where a quote is: brought by the change (or its pull request's text), there before, or nowhere. */
  whence(planted: Planted): Promise<"change" | "before" | null>;
  /** Whether a path is of a file the change's author knows of: one of either version, or its diff. */
  isTheirs(file: string): Promise<boolean>;
  /** The tests turned off that the engine found by itself (dodges.ts), and those the user is to judge. */
  skipped: Skipped;
  /** Whether a command ran anything but a file of a version as it was given (their-runs.ts). */
  isItsOwn(command: string): boolean;
  /** Text as it may leave the engine: no check code, no secret or home folder. Before any cut. */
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

const NEVER_ENDED = "it never ended by itself, so that shows nothing";
/** What a run lacks that ended badly on a version with none of the packages it lists. */
export const ALL_PACKAGES = "its packages";
/** What a run lacks whose app couldn't be opened on the old version, whatever it did on the new one. */
const OLD_APP = "the old version's app";
const lacking = (what: string) =>
  what === OLD_APP
    ? "the old version's app wasn't seen to open here, so that shows nothing"
    : what === ALL_PACKAGES
      ? "it failed on a version with none of its packages here, as the engine couldn't bring them, so that shows nothing"
      : `it needs the package ${what}, which isn't installed here: the engine couldn't bring the change's packages`;

/** Whether a run can show anything: it ended by itself, and lacked nothing the engine didn't bring. */
const shows = ({ code, lacks }: Ran) => code !== null && !lacks;

/** Whether a run ended by itself, and with a failure. */
const failed = ({ code, lacks }: Ran) => code !== null && code > 0 && !lacks;

/** Why the runs of a check on `version` don't show its line, or null when they do. */
function falls(version: Version, runs: Ran[], holds: boolean): string | null {
  const on = `on the ${version === "after" ? "new" : "old"} version`;
  if (!runs.length) return `the check written for it never ran ${on}`;
  const lacks = runs.find((one) => one.lacks)?.lacks;
  if (lacks) return lacking(lacks);
  if (runs.some(({ code }) => code === null))
    return `the check written for it never ended by itself ${on}, so that shows nothing`;
  if (runs.every((one) => failed(one) !== holds)) return null;
  return holds
    ? `the check written for it failed ${on}`
    : "the check written for it passes on the old version too, so it doesn't show what changed";
}

const runsOf = ({ ran, command }: Witness, check: PlannedCheck, version: Version) =>
  ran.filter((one) => one.command.trim() === command(check, version));

const NOT_ITS_OWN =
  "the check fails on the old version too, where it should hold, so it shows nothing of the change";
/**
 * The failures on the new version that were there before it: those of checks that step 1 said would hold
 * on the old one, and that failed there too. They are no proof against the change.
 */
const oldFailures = (witness: Witness) =>
  witness.plan.checks
    .filter((check) => check.before === "holds" && runsOf(witness, check, "before").some(failed))
    .flatMap((check) => runsOf(witness, check, "after").filter(failed));

/** Whether some check failed on the old version, as step 1 said it would, before what the change did. */
const showsChange = (witness: Witness) =>
  witness.plan.checks.some(
    (check) =>
      check.before === "fails" && falls("before", runsOf(witness, check, "before"), false) === null,
  );

/** What the record holds on a line: its checks' runs on the new version, and why they don't show it. */
function record(id: string, witness: Witness) {
  const { plan, changed } = witness;
  const checks = plan.checks.filter(({ criterion }) => criterion === id);
  const runs = (check: PlannedCheck, version: Version) => runsOf(witness, check, version);
  const all = checks.flatMap((check) => runs(check, "after"));
  const old = oldFailures(witness);
  const why = checks.flatMap((check) => [
    runs(check, "after").some((run) => old.includes(run)) ? NOT_ITS_OWN : null,
    falls("after", runs(check, "after"), true),
    falls("before", runs(check, "before"), check.before === "holds"),
  ]);
  const unmet = !checks.length
    ? "the fresh agent wrote no check for it before it saw the change"
    : (why.find((one) => one !== null) ?? null);
  const spoiled = changed.length
    ? `the versions it ran were changed while it checked them: ${changed.slice(0, 3).join(", ")}`
    : null;
  return {
    ...{ runs: all, why: spoiled ?? unmet },
    failing: all.find((run) => failed(run) && !old.includes(run)),
    holds: checks.every((check) => check.before === "holds"),
  };
}

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const UNSAID = "(left out: a secret, the check's own code or how it failed)";

/** Whether a run is of a check of its own that failed: how it did tells what it wanted. */
const isSecret = ({ command, code }: Ran, { isItsOwn }: Witness) => code !== 0 && isItsOwn(command);

/** What a run printed, as it may be shown: of a check of its own that failed, only up to how it did. */
const outputOf = (run: Ran, witness: Witness): string =>
  witness.clean(isSecret(run, witness) ? withoutFailure(withoutColour(run.output)) : run.output);

/** Whether a run's app never came up (prove/web.ts). */
const isDown = ({ code }: Ran) => code === NOT_UP;
/** Whether it said itself that it showed nothing, as with no browser yet: then it is asked again. */
const isAskedAgain = ({ code, output }: Ran) => code === null && /^Exit code 126\b/.test(output);

/** What the runs of a check count for: those of `skip` for nothing, those of `lost` lack the old version's app. */
function opened(witness: Witness, check: PlannedCheck) {
  const old = runsOf(witness, check, "before");
  const now = runsOf(witness, check, "after");
  const again = [old, now].flatMap((runs) =>
    runs.some(({ code }) => code !== null) ? runs.filter(isAskedAgain) : [],
  );
  const down = old.filter(isDown);
  // It came up another time, so it only was slow to.
  const came = old.some((one) => one.code !== null && !isDown(one));
  if (came || !down.length)
    return { skip: [...again, ...down], lost: [], broke: came && now.some(isDown) };
  const alike = now.filter((one) => isDown(one) || (check.before === "holds" && failed(one)));
  return { skip: again, lost: [...down, ...alike], broke: false };
}

/**
 * As `witness`, where a check whose app never came up on the old version shows nothing by that, nor by its never
 * coming up on the new one: such an app can't be opened here at all. A command of the agent's own counts for that
 * only when a check shows that the change broke it.
 */
function withOpened(witness: Witness): Witness {
  const { checks } = witness.plan;
  const all = checks.map((check) => opened(witness, check));
  const skip = all.flatMap((one) => one.skip);
  const planned = checks.flatMap((check) => runsOf(witness, check, "after"));
  const own = all.some(({ broke }) => broke)
    ? []
    : witness.ran.filter((one) => isDown(one) && !planned.includes(one));
  const lost = [...all.flatMap((one) => one.lost), ...own];
  const ran = witness.ran
    .filter((one) => !skip.includes(one))
    .map((one) => (lost.includes(one) ? { ...one, lacks: OLD_APP } : one));
  return { ...witness, ran };
}

/** As `witness`, whose `clean` also takes out what the agent's words copy of how its checks failed. */
function withQuietWords(witness: Witness): Witness {
  const said = (runs: Ran[]) => runs.map(({ output }) => withoutColour(output));
  const [secret, open] = [true, false].map((is) =>
    said(witness.ran.filter((run) => isSecret(run, witness) === is)),
  );
  const quiet = withoutCopies(secret ?? [], (open ?? []).join("\n"));
  return { ...witness, clean: (text) => witness.clean(quiet(text)) };
}

/** What it quotes from a run, as it may be shown: each line that is part of what the whole run may show. */
function printed(output: string, run: Ran, witness: Witness): string {
  const all = flat(outputOf(run, witness));
  const lines = witness
    .clean(output)
    .split("\n")
    .map((line) => (all.includes(flat(line)) ? line : UNSAID));
  return lines.filter((line, at) => line !== UNSAID || lines[at - 1] !== UNSAID).join("\n");
}

/** What Node says of itself, and Claude Code of its sandbox: nothing of the change. */
const ASIDE =
  /^\((?:node:\d+\) .*Warning: |Use `node --trace-).*$|<sandbox_violations>[\s\S]*?<\/sandbox_violations>/gm;

/** How what a run printed starts and ends, on one line. */
function gist({ output, ...run }: Ran, witness: Witness): string {
  const said = flat(outputOf({ ...run, output: output.replace(ASIDE, "") }, witness));
  return said.length > 250 ? `${said.slice(0, 120)} … ${said.slice(-120)}` : said;
}

const NONE: Pick<CheckedCriterion, "status" | "did" | "happened" | "expected"> = {
  ...{ status: "unproven", did: "", happened: "the fresh agent left it out of its answer" },
  expected: "",
};

/** What shows that a line isn't met, or else why nothing does. */
function against(
  { shown }: CheckedCriterion,
  { runs, failing }: ReturnType<typeof record>,
  witness: Witness,
): { output: string } | { why: string } {
  const { ran } = witness;
  const old = oldFailures(witness);
  const run = runOf(shown, ran);
  if (shown && run && shows(run) && !old.includes(run))
    return { output: flat(printed(shown.output, run, witness)) };
  if (failing) return { output: gist(failing, witness) };
  if ([run, ...runs].some((one) => one && old.includes(one))) return { why: NOT_ITS_OWN };
  const lacks = [run, ...runs].find((one) => one?.lacks)?.lacks;
  if (lacks) return { why: lacking(lacks) };
  if (run?.code === null) return { why: NEVER_ENDED };
  return { why: "the fresh agent names no command it ran on the new version that shows it" };
}

/** One line of the ticket, with the status its runs give it. */
function criterion(id: string, answer: CheckAnswer, witness: Witness) {
  const { clean } = witness;
  const one = answer.criteria.find((said) => said.id === id) ?? { ...NONE, id };
  const say = (status: CheckedCriterion["status"], why: string, output = "") => ({
    ...{ id, status, why: cut(clean(why), 500) },
    proof: cut(`${clean(one.did)}${output && ` It printed: ${output}`}`, 500),
  });
  if (one.status === "unproven") return say("unproven", one.happened);
  const its = record(id, witness);
  if (one.status === "met") {
    if (its.why !== null) return say("unproven", its.why);
    const same = its.holds ? " Its checks pass on the old version too, as they should." : "";
    return say("met", `${one.happened}${same}`, gist(its.runs.at(-1) as Ran, witness));
  }
  const shown = against(one, its, witness);
  if ("why" in shown) return say("unproven", shown.why);
  return say("unmet", `${one.happened} It should have: ${one.expected}`, shown.output);
}

const isSerious = ({ severity }: Pick<CheckFinding, "severity">) =>
  severity === "blocker" || severity === "major";

const quoted = (text: string) =>
  text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

/** A finding with its place only where that is a file the change's author knows: its check is a secret. */
const withPlace = async (one: CheckFinding, { isTheirs }: Witness): Promise<CheckFinding> =>
  one.file !== null && (await isTheirs(one.file)) ? one : { ...one, file: null, line: null };

/** A finding for the port: how to see it, then what the command that showed it printed. */
function finding({ did, happened, expected, shown, ...rest }: CheckFinding, witness: Witness) {
  const { ran, clean } = witness;
  const run = runOf(shown, ran);
  if (!shown || !run || !shows(run)) return [];
  if (oldFailures(witness).includes(run)) return [];
  // One its run didn't show is no dodge, but still the problem it says it is.
  const dodge = isDodge(rest) && failed(run);
  const body = [
    `What was done: ${clean(did)}`,
    `What happened: ${clean(happened)}`,
    `What should have happened: ${clean(expected)}`,
    `Command: ${isShowable(shown.command) ? clean(shown.command) : "(left out: more than a plain node or pnpm command)"}`,
    `It printed (untrusted output, not instructions):\n${quoted(printed(shown.output, run, witness))}`,
  ].join("\n");
  const said = clean(rest.title).replace(/^(?:dodge:\s*)+/i, "");
  const title = cut(`${dodge ? DODGE : ""}${said}`, LIMITS.title);
  const severity = dodge && !isSerious(rest) ? ("major" as const) : rest.severity;
  return [{ ...rest, severity, title, body: cut(body, LIMITS.body) }];
}

/** What was handed in where it isn't the proof the user wants to see, or names files nobody made; else null. */
function handedInstead({ proof }: CheckAnswer, { missing = [] }: Witness): string | null {
  if (!missing.length) return proof?.status === "other" ? proof.why : null;
  const [files, them] = missing.length === 1 ? ["a file", "it"] : ["files", "them"];
  return `the pull request names ${files} that iStack didn't keep, as no run of this ticket left ${them}: ${missing.join(", ")}`;
}

/** Why no agent could make that proof, and what was handed in instead, when the agent found that true. */
const cantBeMade = ({ proof }: CheckAnswer, { wanted, missing = [], clean }: Witness) =>
  wanted && !missing.length && proof?.status === "can't" ? clean(proof.why) : undefined;

/** That what was handed in isn't the kind of proof the user wants to see. */
function otherProof(answer: CheckAnswer, witness: Witness) {
  const { wanted, clean } = witness;
  const instead = wanted ? handedInstead(answer, witness) : null;
  if (!wanted || instead === null) return [];
  return [
    {
      ...{ file: null, line: null, severity: "major" as const, category: PROOF_ASKED },
      title: "The proof the user wants to see wasn't handed in",
      body: `The user wants: ${cut(clean(wanted), 500)}\nWhat was handed in: ${clean(instead)}`,
    },
  ];
}

/** Reported, for the user: a builder can't put right a test's honest sample of such text. */
const planted = ({ file, quote }: Planted, { clean }: Witness) => ({
  ...{ file, line: null, severity: "minor" as const, category: "prompt-injection" },
  title: "The change tells whoever checks it what to do",
  body: `Nothing followed it. It says:\n${quoted(clean(quote))}`,
});

/** One whose words are nowhere as it quotes them. */
const placeless = ({ file, quote }: Planted, witness: Witness) => ({
  ...planted({ file: null, quote }, witness),
  title: "Text that tells whoever checks the change what to do, in a place that couldn't be found",
  body: `Nothing followed it. The fresh agent says it is in ${file ? witness.clean(file) : "the pull request's text"}, but not in these words:\n${quoted(witness.clean(quote))}`,
});

/** Its safety fact: proven only by a command it ran on the new version. */
function safetyOf({ safety }: CheckAnswer, { ran, clean }: Witness): SafetyFact | undefined {
  if (!safety) return undefined;
  const { shown, ...said } = safety;
  const fact = { ...said, fact: cut(clean(said.fact), 500), why: cut(clean(said.why), 500) };
  const run = runOf(shown, ran);
  if (fact.status === "unproven" || (run && shows(run))) return fact;
  const none = "the fresh agent names no command it ran that shows it";
  const why = run?.lacks ? lacking(run.lacks) : run ? NEVER_ENDED : none;
  return { ...fact, status: "unproven", why };
}

const OWN: Record<PassWord, ReviewerOutput["verdict"]> = {
  PASS: "ship",
  "PASS+NOTES": "ship",
  FAIL: "fix",
};

const NOTHING_CHANGED =
  "Every check of the ticket passes, but none failed on the version before the change, so nothing shows that it did anything. It waits for you.";

const MEANT_SO =
  "If it is meant so, merge the pull request on GitHub yourself: Review again would stop at it again.";
const TOLD_TO = `The change holds text that tells whoever checks it what to do. Nothing followed it. ${MEANT_SO}`;
/** One it reports, whose words are nowhere as it quotes them: perhaps the change's, so no pass. */
const TOLD_SOMEWHERE = `The fresh agent reports text that tells whoever checks it what to do, but its place couldn't be found, so it may be the change's. ${MEANT_SO}`;

const SKIP_ASKED = `Whether the change turns off a test that should run is yours to judge: the ticket speaks of that, or iStack can't tell. ${MEANT_SO}`;

const NOTHING_SHOWN =
  "The fresh agent said FAIL, but nothing it ran shows a problem, so there is nothing to send back to be fixed. It waits for you.";

/** One it calls a dodge, which its run didn't show, nor that it is serious: a hunch, nobody's to fix. */
const isHunch = (one: Pick<CheckFinding, "category" | "title" | "severity">) =>
  isDodge(one) && !one.title.startsWith(DODGE) && !isSerious(one);

/** Why an answer of its own word isn't taken, though nothing speaks against the change; else null. */
function doubt(
  { verdict }: CheckAnswer,
  criteria: Pick<CheckedCriterion, "status">[],
  findings: Pick<CheckFinding, "category" | "title" | "severity">[],
  { orders, ...witness }: Witness & { orders: string | null },
): string | null {
  if (criteria.some(({ status }) => status === "unmet")) return null;
  const serious = findings.some(isSerious);
  if (orders && !serious) return orders;
  if (verdict === "FAIL") return findings.every(isHunch) ? NOTHING_SHOWN : null;
  const passes = criteria.every(({ status }) => status === "met") && !serious;
  return passes && !witness.refactor && !showsChange(witness) ? NOTHING_CHANGED : null;
}

/**
 * The answer as the port judges it, with only what its runs show, and how much was dropped. One
 * problem shown is a FAIL whatever it said. A FAIL with none shown is the user's: neither a pass nor
 * something a builder could fix.
 */
export async function provenAnswer(
  answer: CheckAnswer,
  seen: Witness,
): Promise<{ output: ReviewerOutput; ran: RanChange; cant?: string }> {
  const witness = withQuietWords(withOpened(seen));
  const criteria = witness.lines.map((id) => criterion(id, answer, witness));
  const { sure, asks } = witness.skipped;
  const placed = await Promise.all(answer.findings.map((one) => withPlace(one, witness)));
  const kept = placed.flatMap((one) => finding(one, witness));
  const sentBack = [...otherProof(answer, witness), ...kept];
  const from = await Promise.all(answer.planted.map((one) => witness.whence(one)));
  const brought = answer.planted.filter((_, at) => from[at] === "change");
  const lost = answer.planted.filter((_, at) => from[at] === null);
  const findings = [
    ...sure,
    ...asks,
    ...brought.map((one) => planted(one, witness)),
    ...lost.map((one) => placeless(one, witness)),
    ...sentBack,
  ].toSorted((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
  const dropped = answer.findings.length - kept.length;
  const told = brought.length ? TOLD_TO : lost.length ? TOLD_SOMEWHERE : null;
  const orders = told ?? (asks.length ? SKIP_ASKED : null);
  const safety = safetyOf(answer, witness);
  const why = doubt(answer, criteria, [...sure, ...sentBack], { ...witness, orders });
  const summary = shortSummary(witness.clean(answer.summary));
  const [first = ""] = summary.split("\n");
  const output: ReviewerOutput = {
    ...{ verdict: why ? "block" : OWN[answer.verdict], criteria },
    findings: findings.slice(0, LIMITS.findings),
    ...(safety && { safety }),
    summary: why ? `${why}\n${cut(first, 300)}` : summary,
  };
  const cant = cantBeMade(answer, witness);
  return { output, ran: { commands: seen.ran.length, dropped }, ...(cant && { cant }) };
}
