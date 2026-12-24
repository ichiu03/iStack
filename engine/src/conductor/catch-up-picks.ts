// What iStack would do about each thing that waits for the user (api.ts, CatchUpPick): plain rules
// over what the engine already knows, no model. Each rule names the fact it goes by. Where nothing
// known speaks for one answer, there is no pick, and it says so. See docs/architecture.md, "Catch-up
// report".
import type { BoardTicket, CatchUpPick, CatchUpWaiting, GithubStatus } from "../api.ts";
import { settlesItself } from "./clashes.ts";
import type { Readiness } from "./merges.ts";
import { TRIAGE_LABEL } from "./sync.ts";

/** What the rules go by. */
export interface Known {
  /** The ticket's risk label, as last seen. */
  risk: string | null;
  /** The issue isn't open work on GitHub any more: why, in words. */
  withdrawn: string | null;
  /** Its agent can't take work now: why, in words. */
  agentOff: string | null;
  /** The route's reason as the engine wrote it, not as it is shown. */
  reason: string;
  /** Why its last run ended, as the engine wrote it. */
  ended: string;
  /** That run left words of its own. */
  said: boolean;
  /** Failed runs before a ticket comes back to the user; null when the settings can't be read. */
  mostFailures: number | null;
}

const pick = (what: string, why: string): CatchUpPick => ({ pick: what, why });
const none = (why: string): CatchUpPick => ({ pick: null, why });

const NOT_YET = "Don't merge it yet.";
const TRY_FIRST = "Try it, then merge it.";
const CHANGE = "Change what its ticket asks for, then try again.";

const times = (n: number) => ["", "once", "twice"][n] ?? `${n} times`;
const sentence = (text: string) =>
  `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?…]$/.test(text) ? "" : "."}`;

/** What on GitHub makes a ticket open work again; null when nothing can. */
const REOPEN: Record<GithubStatus, string | null> = {
  ...{ open: null, gone: null, closed: "reopen its issue on GitHub" },
  unlabelled: `put its ${TRIAGE_LABEL} label back on GitHub`,
};

/**
 * Why a ticket that is no longer open work is left alone: a yes to it would be refused. Only one that
 * waits for a yes is put away by itself (route.ts, `settle`); one that is with the user stays there.
 */
function leave(why: string, { github }: BoardTicket, waitsForYes: boolean): CatchUpPick {
  const reopen = REOPEN[github];
  const next = waitsForYes
    ? "iStack puts it away at its next look at GitHub."
    : "iStack does nothing more with it, but it stays in this list.";
  const goOn = reopen && !waitsForYes ? ` To go on with it, ${reopen}, then try again.` : "";
  return pick("Leave it.", `${sentence(why)} ${next}${goOn}`);
}

/** A first yes: by what the ticket says of itself. */
function start({ brief }: BoardTicket, { risk }: Known): CatchUpPick {
  const checks = brief.done.length;
  if (!brief.goal && brief.text === null) {
    return none("iStack doesn't have the ticket's text, so it can't say whether it is ready.");
  }
  if (!checks) {
    return pick(
      "Send it back, to say what done means.",
      "It names no way to tell when it is done, so nothing could prove the work.",
    );
  }
  if (risk !== "low" && risk !== "medium") {
    return none(
      risk === "high"
        ? "It is high risk, so whether to start it is yours to weigh."
        : "It has no risk label iStack knows, so iStack can't weigh starting it.",
    );
  }
  const says = `says what done means, with ${checks} ${checks === 1 ? "check" : "checks"}`;
  return pick("Say yes.", `It ${says}, and it is ${risk} risk.`);
}

/** Another yes, after a run that opened no pull request: by how that one ended. */
function again({ last_try }: BoardTicket, { ended, said, mostFailures }: Known): CatchUpPick {
  const { outcome = "failed", failures = 0 } = last_try ?? {};
  if (outcome === "stopped") {
    return none("You stopped it yourself, so only you know whether it should go on.");
  }
  if (outcome === "killed") {
    const why = "It ran into its limit, and another try has the same one.";
    return pick("Send it back, and ask for a smaller piece.", why);
  }
  if (outcome === "orphaned" || outcome === "unstarted") {
    return pick("Try again.", "It was cut short: nothing was wrong with the work itself.");
  }
  if (said && /^it ended without asking for /.test(ended)) {
    const why = "The agent stopped by itself and said why; another try gets the same ticket.";
    return pick("Send it back, and say what to change.", why);
  }
  const most = mostFailures ? `, and a ticket gets ${mostFailures} tries` : "";
  return pick("Try again.", `It has failed ${times(failures)}${most}.`);
}

/** What iStack writes when it holds a PR only because not all of it is proven (review/port.ts). */
const UNPROVEN =
  /^the review of PR #\d+ was blocked: It waits for you, as not all of it is proven\./;

/** Whether that is why the ticket came to the user, and not what a reviewer said against it. */
export const isUnproven = (reason: string | null): boolean => UNPROVEN.test(reason ?? "");

/** What the engine writes on a ticket it gives to the user, and what helps; first match wins. */
const STOPPED: [RegExp, CatchUpPick][] = [
  [
    /^\d+ failed attempts, /,
    pick(CHANGE, "It keeps failing as it is, and one more try of the same rarely helps."),
  ],
  [
    /size [^;]+: too big: split it$/,
    pick("Split it into smaller tickets.", "No agent takes one this big."),
  ],
  [
    /no size: too big: split it$/,
    pick(
      "Give it a size label on GitHub, then try again.",
      "Without one iStack can't set its limits.",
    ),
  ],
  [
    /→ no agent available$/,
    pick(
      "Switch an agent on in the settings, then try again.",
      "None that may take it is on and working.",
    ),
  ],
  [
    UNPROVEN,
    pick(
      "Look at what isn't proven first.",
      "Its review found nothing that must be fixed, so whether that is enough is yours to weigh.",
    ),
  ],
  [
    /^the review of PR #\d+ was blocked: /,
    pick(CHANGE, "Its review says the work can't go in as it is."),
  ],
  [
    /^the review of PR #\d+ didn't complete: /,
    pick("Ask for another review.", "This one never reached a verdict on the work."),
  ],
  [/, after \d+ fix rounds, /, pick(CHANGE, "It still needed fixes after every round it gets.")],
  [
    /^PR #\d+ was closed without merging$/,
    none("Its pull request was closed by hand, so only you know whether it should go on."),
  ],
  [
    /^PR #\d+ holds what looks like a secret: /,
    pick(
      "Check the pull request for a password or a key first.",
      "If it is a real one, change it: anyone may have read it.",
    ),
  ],
  [
    /; correct that on its issue, then try again$/, // waits.ts, `judgeWaits`
    pick(
      "Correct what its issue says it waits for, then try again.",
      "As it is written, it can never start.",
    ),
  ],
  [
    /^its issue was filed by /,
    none("Somebody else wrote it, so read it before you let an agent work by it."),
  ],
];

const stopped = (known: Known): CatchUpPick =>
  STOPPED.find(([pattern]) => pattern.test(known.reason))?.[1] ??
  none("iStack has no rule for why this one stopped.");

/** Why automatic reviews are paused (review-words.ts), and what helps first. */
export function resumePick(paused: string): CatchUpPick {
  if (/isn't signed in/.test(paused)) {
    return pick(
      "Sign in to Claude Code, then resume them.",
      "Until then they would only pause again.",
    );
  }
  if (/plan's limit is reached/.test(paused)) {
    const why = "Until then they would only pause again.";
    return pick("Resume them once your Claude plan's limit has reset.", why);
  }
  return pick("Resume them.", "Until then nothing is reviewed, or merged by itself.");
}

const FOR_YOU = ", so it waits for you";

/** Whether all that holds a PR back is that its risk, or that it can't be undone, is the user's call. */
function onlyTheirs({ why, risk, one_way }: Readiness): boolean {
  const calls = [undone(one_way), risk.raised, HIGH, "its ticket has no risk label iStack knows"];
  return calls.some((call) => call && why === `${call}${FOR_YOU}`);
}

const HIGH = "it is high risk";
const undone = (one_way: string | null) => one_way && `it can't be undone (${one_way})`;

/** The pick for a PR that clashes with another while iStack doesn't merge, so won't sort it out. */
function clash({ why, recheck }: Readiness): CatchUpPick {
  const what = sentence((why ?? "").replace(/, so [^,]*$/, ""));
  const first = recheck
    ? "Update its branch on GitHub first, so that it is checked with them."
    : "Merge that one first.";
  return pick(NOT_YET, `${what} ${first}`);
}

/** The pick for a finished PR that something besides its risk holds back, as GitHub shows it; or null. */
function heldBack(now: Readiness, merges: boolean): CatchUpPick | null {
  const { page, why } = now;
  if (page.ci.state === "failure") return pick(NOT_YET, "CI failed.");
  if (!page.verdict?.current) {
    return none("Nobody has reviewed it, so nothing iStack knows speaks for merging it.");
  }
  if (!page.done) return pick(NOT_YET, sentence(page.reasons.join("; ")));
  if (!why || onlyTheirs(now)) return null;
  // The user's to decide, by what no rule here knows how to weigh.
  if (why.endsWith(FOR_YOU)) return none(sentence(why));
  return !merges && settlesItself(why) ? clash(now) : pick(NOT_YET, sentence(why));
}

/** What a finished PR is weighed by. */
export interface Finished {
  /** What GitHub shows of it; undefined when it couldn't be read. */
  now: Readiness | undefined;
  /** How it was checked, in a sentence. */
  passed: string;
  /** Why it can't be undone, as GitHub shows it now or as was found before; else null. */
  one_way: string | null;
  /** iStack merges by itself now. */
  merges: boolean;
}

/** A finished PR nothing holds back, and that can be undone: by its risk. */
function weighed({ risk: { level, raised } }: Readiness, passed: string): CatchUpPick {
  const risky = raised ?? (level === "high" ? HIGH : null);
  const all = risky ? `${passed} ${sentence(risky)}` : passed;
  if (level === "low" || level === "medium") return pick("Merge it.", all);
  const why = sentence(`${risky ?? "it is of unknown risk"}, so see it work first`);
  return pick(TRY_FIRST, `${passed} ${why}`);
}

/** A finished PR: by what GitHub shows of it now. */
export function checkPick({ now, passed, one_way, merges }: Finished): CatchUpPick {
  const final = undone(one_way);
  if (!now) {
    const unread = "GitHub couldn't be read, so iStack can't say whether it still passes.";
    return none(final ? `${unread} ${sentence(final)}` : unread);
  }
  const held = heldBack(now, merges);
  if (held) return held;
  if (final) return none(`${passed} But ${final}, so whether to merge it is yours to weigh.`);
  return weighed(now, passed);
}

/** A finished PR that changes tests. */
export function labelPick(one_way: string | null): CatchUpPick {
  const judge = "Whether the changed tests still check the right thing is yours to judge";
  const final = undone(one_way);
  return none(final ? `${judge}, and ${final}.` : `${judge}: iStack can't.`);
}

/** The pick for a ticket with no pull request to check; `fix` says what its review asked for. */
export function ticketPick(
  what: "yes" | "stopped" | "sent_back",
  ticket: BoardTicket,
  known: Known,
  fix: string | null,
): CatchUpPick {
  if (known.withdrawn) return leave(known.withdrawn, ticket, what === "yes");
  if (what === "sent_back") return none("You sent it back, so only you know what should change.");
  if (what === "stopped") return stopped(known);
  if (known.agentOff) return pick("Give it another model, then say yes.", sentence(known.agentOff));
  if (ticket.last_try) return again(ticket, known);
  return fix ? pick("Say yes to the fix.", fix) : start(ticket, known);
}

/** What the user can do about each thing that waits. */
const TODO: Record<CatchUpWaiting["for"] | "again" | "unproven", string> = {
  yes: "Say yes to it, or send it back.",
  again: "Try again, or send it back.",
  stopped: "Try again, or change its ticket first.",
  unproven: "Look at its pull request on GitHub and merge it there, or ask for another review.",
  check: "Try it, then merge its pull request on GitHub.",
  label: "Look at the test changes, then add the tests-approved label on GitHub.",
  resume: "Resume the automatic reviews.",
  sent_back: "Say what to change, or put it back in line.",
};

/** The same for a ticket of that status on GitHub: one that isn't open work can't be gone on with. */
export function todoFor(what: keyof typeof TODO, github: GithubStatus): string {
  if (github === "open" || what === "check" || what === "label") return TODO[what];
  const reopen = REOPEN[github];
  return reopen ? `Leave it, or ${reopen} to go on with it.` : "Leave it.";
}

/** What each thing that waits is, in a sentence. */
export const WHAT: Record<CatchUpWaiting["for"] | "again" | "fix", string> = {
  yes: "It is ready to start and needs your yes.",
  again: "Its last try ended with nothing to show, so it needs your yes to try again.",
  fix: "Its pull request was sent back for fixes, and making them needs your yes.",
  stopped: "Work on it stopped, and it came back to you.",
  check: "It is finished, and waits for you to try and merge it.",
  label: "It is finished, but it changes existing tests, which only you may approve.",
  resume: "It is built, but its review waits until you resume automatic reviews.",
  sent_back: "You sent it back, and it waits for you to say what to change.",
};

/**
 * How urgent each is, most urgent first: what holds up everything else; finished work, which goes out
 * of date as other work merges; work that stopped part-way; then what hasn't begun, and what the user
 * put aside.
 */
const URGENT: Record<CatchUpWaiting["for"], number> = {
  ...{ resume: 0, check: 1, label: 1, stopped: 2, yes: 4, sent_back: 5 },
};
const RISK = ["high", "medium", "low"];
/** No label ranks as the riskiest: nobody has weighed it. */
const riskRank = ({ risk }: CatchUpWaiting) => RISK.indexOf(risk ?? "high");

const rank = (one: CatchUpWaiting) =>
  one.for === "yes" && (one.again || one.pr !== null) ? 3 : URGENT[one.for];

/** Most urgent first; of two as urgent, the riskier, then the one that has waited longest. */
export const byUrgency = (all: CatchUpWaiting[]): CatchUpWaiting[] =>
  all.toSorted(
    (a, b) =>
      rank(a) - rank(b) ||
      riskRank(a) - riskRank(b) ||
      (a.at ?? "").localeCompare(b.at ?? "") ||
      a.number - b.number,
  );
