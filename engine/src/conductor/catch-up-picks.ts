// What iStack would do about each thing that waits for the user (api.ts, CatchUpPick): plain rules
// over what the engine already knows, no model. Each rule names the fact it goes by. Where nothing
// known speaks for one answer, there is no pick, and it says so. See docs/architecture.md, "Catch-up
// report".
import type { BoardTicket, CatchUpPick, CatchUpWaiting } from "../api.ts";
import type { Readiness } from "./merges.ts";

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
const LOOK_FIRST = "Look at what isn't proven, then merge it.";
const TRY_FIRST = "Try it, then merge it.";
const CHANGE = "Change what its ticket asks for, then try again.";

const times = (n: number) => ["", "once", "twice"][n] ?? `${n} times`;
const sentence = (text: string) =>
  `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?…]$/.test(text) ? "" : "."}`;

/** Why a ticket that is no longer open work is left alone: a yes to it would be refused. */
const leave = (why: string) =>
  pick("Leave it.", `${sentence(why)} iStack puts it away at its next look at GitHub.`);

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

/** Why a PR isn't merged that is only the user's to decide, not something in the way of a merge. */
const YOURS = /, so it waits for you$/;

/** What keeps a finished PR from being merged by anyone, as GitHub shows it now; else null. */
function inTheWay({ page, why }: Readiness): string | null {
  if (!page.done) return sentence(page.reasons.join("; "));
  return why && !YOURS.test(why) ? sentence(why) : null;
}

/** A finished PR: by what GitHub shows of it now. `passed` says how it was checked. */
export function checkPick(
  now: Readiness | undefined,
  passed: string,
  risk: string | null,
): CatchUpPick {
  if (!now) {
    return none("GitHub couldn't be read, so iStack can't say whether it still passes.");
  }
  const { page } = now;
  if (page.ci.state === "failure") return pick(NOT_YET, "CI failed.");
  if (!page.verdict?.current) {
    return none("Nobody has reviewed it, so nothing iStack knows speaks for merging it.");
  }
  const holds = inTheWay(now);
  if (holds) return pick(NOT_YET, holds);
  if (page.criteria.some((one) => one.status !== "proven")) return pick(LOOK_FIRST, passed);
  if (risk === "low" || risk === "medium") return pick("Merge it.", passed);
  return pick(
    TRY_FIRST,
    `${passed} It is ${risk === "high" ? "high" : "of unknown"} risk, so see it work first.`,
  );
}

export const LABEL_PICK = none(
  "Whether the changed tests still check the right thing is yours to judge: iStack can't.",
);

/** The pick for a ticket with no pull request to check; `fix` says what its review asked for. */
export function ticketPick(
  what: "yes" | "stopped" | "sent_back",
  ticket: BoardTicket,
  known: Known,
  fix: string | null,
): CatchUpPick {
  if (known.withdrawn) return leave(known.withdrawn);
  if (what === "sent_back") return none("You sent it back, so only you know what should change.");
  if (what === "stopped") return stopped(known);
  if (known.agentOff) return pick("Give it another model, then say yes.", sentence(known.agentOff));
  if (ticket.last_try) return again(ticket, known);
  return fix ? pick("Say yes to the fix.", fix) : start(ticket, known);
}

/** What the user can do about each thing that waits. */
export const TODO: Record<CatchUpWaiting["for"] | "again", string> = {
  yes: "Say yes to it, or send it back.",
  again: "Try again, or send it back.",
  stopped: "Try again, or change its ticket first.",
  check: "Try it, then merge its pull request on GitHub.",
  label: "Look at the test changes, then add the tests-approved label on GitHub.",
  resume: "Resume the automatic reviews.",
  sent_back: "Say what to change, or put it back in line.",
};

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
