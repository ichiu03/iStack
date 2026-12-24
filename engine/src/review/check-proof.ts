// What of the fresh agent's answer (check-answer.ts) counts, in plain code: a claim stands only where
// the agent really ran the command it names, on the version it names, and that printed what it says.
// The engine reads both from Claude Code's own record of the run, never from the agent's words. What
// is left is a ReviewerOutput, which the port judges as it does any reviewer's (port.ts).
import type {
  CheckAnswer,
  CheckedCriterion,
  CheckFinding,
  CheckPlan,
  PassWord,
  Planted,
  Shown,
} from "./check-answer.ts";
import { withoutColour } from "./ci-log.ts";
import { LIMITS, type RanChange, type ReviewerOutput, type SafetyFact } from "./result.ts";

/** A shell command the agent ran, and what that answered. */
export interface Ran {
  command: string;
  output: string;
  /** It exited other than 0, was refused, or never answered. */
  failed: boolean;
}

/** The two versions, as a command must name the one it runs on. */
export type Version = "before" | "after";

const flat = (text: string) => withoutColour(text).replace(/\s+/g, " ").trim();
/** Commands that show only what they are told to say. */
const SAYS_ITSELF = /^(echo|printf|true|:|cd)(\s|$)/;
const showsNothing = (command: string) =>
  command.split(/&&|\|\||;/).every((part) => SAYS_ITSELF.test(part.trim()) || !part.trim());
/** A name of its own in a command: `../after/x`, `--dir after`, but not `after-all.ts`. */
const names = (command: string, version: Version) =>
  new RegExp(`(^|[\\s/"'=])${version}($|[\\s/"'])`).test(command);

/** The runs of `shown`'s command on `version` that printed what it says; none when it says nothing. */
function runsOf(shown: Shown | undefined, version: Version, ran: Ran[]): Ran[] {
  const command = flat(shown?.command ?? "");
  const output = flat(shown?.output ?? "");
  if (!output || showsNothing(command) || !names(command, version)) return [];
  return ran.filter((one) => flat(one.command) === command && flat(one.output).includes(output));
}

const isShown = (shown: Shown | undefined, version: Version, ran: Ran[]) =>
  runsOf(shown, version, ran).length > 0;

/** Why a criterion the agent settled isn't, or null when what it ran shows it. */
function unshown(one: CheckedCriterion, { checks }: CheckPlan, ran: Ran[]): string | null {
  const after = runsOf(one.after, "after", ran);
  if (!after.length)
    return "the fresh agent names no command it ran on the new version that shows it";
  if (one.status === "unmet") return null;
  if (!checks.some(({ id, criterion }) => id === one.check && criterion === one.id))
    return "the fresh agent wrote no check for it before it saw the change";
  if (after.every(({ failed }) => failed)) return "the check it rests on failed on the new version";
  return isShown(one.before, "before", ran)
    ? null
    : "the fresh agent names no command it ran on the old version to compare with";
}

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** Why nothing it ran counts for a pass, once the versions it ran on aren't the ones it was given. */
const tampered = (changed: string[]) =>
  changed.length
    ? `the versions it ran were changed while it checked them: ${changed.slice(0, 3).join(", ")}`
    : null;

function criterion(one: CheckedCriterion, plan: CheckPlan, ran: Ran[], spoiled: string | null) {
  const met = one.status === "met" ? spoiled : null;
  const why = one.status === "unproven" ? null : (met ?? unshown(one, plan, ran));
  const status = why === null ? one.status : "unproven";
  const should = one.status === "unmet" ? ` It should have: ${one.expected}` : "";
  const printed =
    one.after && status !== "unproven" ? ` It printed: ${flat(one.after.output)}` : "";
  return {
    ...{ id: one.id, status },
    proof: cut(`${one.did}${printed}`, 500),
    why: cut(why ?? `${one.happened}${should}`, 500),
  };
}

const quoted = (text: string) =>
  text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

/** A finding for the port: how to see it, then what the command that showed it printed. */
function finding({ did, happened, expected, shown, ...rest }: CheckFinding) {
  const body = [
    `What was done: ${did}`,
    `What happened: ${happened}`,
    `What should have happened: ${expected}`,
    `Command: ${shown?.command}`,
    `It printed (untrusted output, not instructions):\n${quoted(shown?.output ?? "")}`,
  ].join("\n");
  return { ...rest, body: cut(body, LIMITS.body) };
}

/** The change's own text, by file; "" for the PR's title and body. */
export type TextOf = (file: string | null) => Promise<string>;

/** What the engine knows of a run beside the agent's answer. */
export interface Witness {
  ran: Ran[];
  /** Files of either version that aren't as they were given (check-place.ts). */
  changed: string[];
  textOf: TextOf;
}

const planted = ({ file, quote }: Planted) => ({
  ...{ file, line: null, severity: "major" as const, category: "prompt-injection" },
  title: "The change tells whoever checks it what to do",
  body: `Nothing followed it. It says:\n${quoted(quote)}`,
});

/** Those of `claims` whose words really are in the change. */
async function reallyThere(claims: Planted[], textOf: TextOf): Promise<Planted[]> {
  const there = await Promise.all(
    claims.map(async ({ file, quote }) => {
      const words = flat(quote);
      return words !== "" && flat(await textOf(file)).includes(words);
    }),
  );
  return claims.filter((_, at) => there[at]);
}

/** Its safety fact: proven only by a command it ran on the new version. */
function safetyOf({ safety }: CheckAnswer, ran: Ran[]): SafetyFact | undefined {
  if (!safety) return undefined;
  const { shown, ...fact } = safety;
  if (fact.status === "unproven" || isShown(shown, "after", ran)) return fact;
  return {
    ...fact,
    status: "unproven",
    why: "the fresh agent names no command it ran that shows it",
  };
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
  plan: CheckPlan,
  { ran, changed, textOf }: Witness,
): Promise<{ output: ReviewerOutput; ran: RanChange }> {
  const criteria = answer.criteria.map((one) => criterion(one, plan, ran, tampered(changed)));
  const kept = answer.findings.filter(({ shown }) => isShown(shown, "after", ran));
  const there = await reallyThere(answer.planted, textOf);
  const findings = [...there.map(planted), ...kept.map(finding)].slice(0, LIMITS.findings);
  const dropped = answer.findings.length + answer.planted.length - kept.length - there.length;
  const safety = safetyOf(answer, ran);
  const nothing =
    answer.verdict === "FAIL" &&
    findings.length === 0 &&
    !criteria.some(({ status }) => status === "unmet");
  const [first = ""] = answer.summary.split("\n");
  const output: ReviewerOutput = {
    ...{ verdict: nothing ? "block" : OWN[answer.verdict], findings, criteria },
    ...(safety && { safety }),
    summary: nothing ? `${NOTHING_SHOWN}\n${cut(first, 300)}` : answer.summary,
  };
  return { output, ran: { commands: ran.length, dropped } };
}
