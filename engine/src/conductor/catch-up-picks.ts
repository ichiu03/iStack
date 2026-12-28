// What iStack would do about each thing that waits for the user (api.ts, CatchUpPick): plain rules
// over what the engine already knows, no model. Each rule names the fact it goes by. Where nothing
// known speaks for one answer, there is no pick, and it says so. See docs/architecture.md, "Catch-up
// report".

import type {
  BoardTicket,
  CatchUpPick,
  CatchUpWaiting,
  ChecksOff,
  GithubStatus,
  LastTry,
  Press,
  TasteView,
} from "../api.ts";
import { ciFailed } from "../review/done-check.ts";
import { LIFT } from "../settings.ts";
import { AGAIN as CHECK_AGAIN, type leftOpenBy, settlesItself } from "./clashes.ts";
import { NO_GROUP } from "./group.ts";
import type { Cause } from "./last-try.ts";
import type { Readiness } from "./merges.ts";
import { CHANGED, PUSHED } from "./pr-waits.ts";
import { heldByChecks } from "./switched-off.ts";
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
  /** What ended its last run; null when it had none. */
  cause: Cause | null;
  /** Its agent said what is wrong with the ticket, and Alfred's corrected one waits for a yes. */
  corrected?: boolean;
  /** Its agent was last asked to settle a clash of its PR, which is still there. */
  clashes?: boolean;
  /** That run left words of its own. */
  said: boolean;
  /** Failed runs before a ticket comes back to the user; null when the settings can't be read. */
  mostFailures: number | null;
  /** Why its PR can't be undone, when it has one and that was found; else null. */
  one_way: string | null;
}

const pick = (what: string, why: string): CatchUpPick => ({ pick: what, why });
const none = (why: string): CatchUpPick => ({ pick: null, why });

/** The pick for work that is only on this Mac. */
export const COPY = none("Only you know whether that work is still worth anything.");

/** The pick for a finished PR nothing speaks against. */
export const MERGE = "Merge it.";
const NOT_YET = "Don't merge it yet.";
/** While a check that iStack rests on is off: the user's to switch on, or to merge without. */
const SWITCH_ON = "Switch that check back on, and it merges by itself.";
const TRY_FIRST = "Try it, then merge it.";
const CHANGE = "Change what its ticket asks for, then try again.";

const times = (n: number) => ["", "once", "twice"][n] ?? `${n} times`;
/** Words as a sentence; one that begins with iStack's name keeps it as it is. */
export function sentence(text: string): string {
  const start = /^iStack\b/.test(text) ? "i" : text.charAt(0).toUpperCase();
  return `${start}${text.slice(1)}${/[.!?…]$/.test(text) ? "" : "."}`;
}

/** What on GitHub makes a ticket open work again; null when nothing can. */
const REOPEN: Record<GithubStatus, string | null> = {
  ...{ open: null, gone: null, closed: "reopen its issue on GitHub" },
  unlabelled: `put its ${TRIAGE_LABEL} label back on GitHub`,
};

/** A ticket that is no longer open work: a yes to it would be refused, and iStack puts it away (`withdraw`). */
const leave = (why: string): CatchUpPick =>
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

/** What another try has that the last one hadn't. */
const goesOn = ({ saved }: LastTry) =>
  saved ? " What it had done is saved, so another try can go on from it." : "";

/** One whose agent said what is wrong with the ticket. */
function answered({ changed }: LastTry, { corrected }: Known): CatchUpPick {
  if (changed)
    return pick(
      "Try again.",
      "Its ticket has changed since its agent said what was wrong with it.",
    );
  const cant = "Its agent can't do it as it is written, and";
  return corrected
    ? pick(
        "Read Alfred's corrected ticket, and say yes to it.",
        `${cant} he has rewritten it. His draft is on its page.`,
      )
    : pick(
        "Answer it on the ticket, then try again.",
        `${cant} another try would get the same ticket.`,
      );
}

/** A run that failed by itself: another try, by how many it gets. */
function failedPick(last: LastTry, { mostFailures }: Known): CatchUpPick {
  const most = mostFailures ? `, and a ticket gets ${mostFailures} tries` : "";
  const said = last.failures ? `It has failed ${times(last.failures)}${most}.` : "It failed.";
  return pick("Try again.", `${said}${goesOn(last)}`);
}

/** One whose PR on GitHub holds what looks like a secret: another try leaves it there. */
const SECRET = pick(
  "Check the pull request for a password or a key first.",
  "If it is a real one, change it: anyone may have read it.",
);

const YOU_STOPPED = none("You stopped it yourself, so only you know whether it should go on.");

/** Another yes, after a run that opened no pull request: by what ended it (last-try.ts). */
const AGAIN: Record<Cause, (last: LastTry, known: Known) => CatchUpPick> = {
  user: () => YOU_STOPPED,
  problem: answered,
  limit: (last) =>
    pick(
      "Try again once your Claude plan's limit has reset.",
      `Until then it would only be cut short again.${goesOn(last)}`,
    ),
  login: (last) =>
    pick(
      "Sign in to Claude Code, then try again.",
      `Until then it would only be cut short again.${goesOn(last)}`,
    ),
  cloud_login: (last) =>
    pick(
      "Renew Claude's login on GitHub, then try again.",
      `Until then it would only be cut short again.${goesOn(last)}`,
    ),
  cut: (last) =>
    pick("Try again.", `It was cut short: nothing was wrong with the work itself.${goesOn(last)}`),
  budget: (last) =>
    last.saved
      ? pick("Try again.", `It ran into its limit.${goesOn(last)}`)
      : pick(
          "Send it back, and ask for a smaller piece.",
          "It ran into its limit with nothing to go on from, and another try has the same one.",
        ),
  silent: (last, known) =>
    known.said
      ? pick(
          "Send it back, and say what to change.",
          "The agent stopped by itself and said why; another try gets the same ticket.",
        )
      : failedPick(last, known),
  secret: () => SECRET,
  own: failedPick,
};

/** What iStack writes when it holds a PR only because not all of it is proven (review/port.ts). */
const UNPROVEN =
  /^the review of PR #\d+ was blocked: It waits for you, as not all of it is proven\./;

/** Whether that is why the ticket came to the user, and not what a reviewer said against it. */
export const isUnproven = (reason: string | null): boolean => UNPROVEN.test(reason ?? "");

/** What it writes when the user stopped it with its PR open (run.ts, `stoppedLate`, and approval.ts, `keepFromMerging`). */
const STOPPED_LATE = /^you stopped it (?:as it handed in PR|on a call; its PR is) #\d+/;

/** Whether its open PR is what the user has to look at, by why the ticket came to them. */
export const isToLookAt = (reason: string): boolean =>
  isUnproven(reason) || STOPPED_LATE.test(reason);

/** What iStack writes on a ticket whose issue somebody else filed (dispatch.ts, `untrusted`): no try can work. */
const FOREIGN = /^its issue was filed by /;
export const isForeign = (reason: string | null): boolean => FOREIGN.test(reason ?? "");

/** A PR that waits for the user to end another, which nobody works on any more. */
export const closeFirst = ({ pr, number, what }: NonNullable<ReturnType<typeof leftOpenBy>>) =>
  pick(
    `Close or merge #${pr} first.`,
    `It changes ${what}, and nobody works on it any more: ticket #${number} isn't open.`,
  );

const UPDATE = "Update its branch on GitHub.";
/** The picks for work that is held up until the user does something. */
const HELD_UP: Record<"changed" | "clash" | "clash_late" | "limit", CatchUpPick> = {
  changed: pick(NOT_YET, sentence(CHANGED)),
  clash: pick(
    UPDATE,
    "It has conflicts with the branch it goes into, and until they are settled its checks and its review can't start.",
  ),
  clash_late: pick(
    UPDATE,
    "It has conflicts with the branch it goes into, and until they are settled it can't be merged.",
  ),
  limit: pick(
    sentence(LIFT),
    "In the cloud it may cost more than a whole day's limit, so waiting won't help.",
  ),
};
export const pickOf = (what: keyof typeof HELD_UP): CatchUpPick => HELD_UP[what];

/** One whose agent couldn't settle what clashes with it: another try has the same to settle. */
const STUCK = pick(
  UPDATE,
  "Its agent couldn't settle its conflicts with what has merged since. Once you have, ask for another review.",
);

/** One whose PR the outside reviewer never answered on (outside-review.ts). */
const UNANSWERED =
  /^\S+ hasn't reviewed the newest commit of PR #\d+ in \d+ hours, so you decide: /;
/** One whose PR it left words on, with neither an approval nor a change it asks for. */
const WORDS_ONLY =
  /^\S+ reviewed PR #\d+ without approving it or asking for a change, so you decide: /;
export function outsideOf(reason: string | null): "unanswered" | "words_only" | null {
  if (UNANSWERED.test(reason ?? "")) return "unanswered";
  return WORDS_ONLY.test(reason ?? "") ? "words_only" : null;
}

/** What the engine writes on a ticket it gives to the user, and what helps; first match wins. */
const STOPPED: [RegExp, CatchUpPick][] = [
  [
    UNANSWERED,
    pick(
      "Let it go on without that review.",
      "iStack's own check has passed it, and every other rule still holds before it is merged.",
    ),
  ],
  [
    WORDS_ONLY,
    pick(
      "Read that review on its pull request.",
      "It may name a problem: iStack goes only by an approval, or by a change it asks for.",
    ),
  ],
  [
    /^\d+ failed attempts, /,
    pick(CHANGE, "It keeps failing as it is, and one more try of the same rarely helps."),
  ],
  [
    /size[^;]*: too big: split it$/, // as an older iStack stored it (last-try.ts)
    pick("Try again.", "Its size stopped it, which no size does now."),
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
  [
    /^the check of PR #\d+ doesn't fit in a day: /,
    pick(
      sentence(`${LIFT}, then ask for another review`),
      "Its check costs more than a day has left for it, so waiting won't help.",
    ),
  ],
  [/, after \d+ fix rounds, /, pick(CHANGE, "It still needed fixes after every round it gets.")],
  [
    /^PR #\d+ was closed without merging$/,
    none("Its pull request was closed by hand, so only you know whether it should go on."),
  ],
  [STOPPED_LATE, YOU_STOPPED],
  [
    // review/ci-end.ts, as no-checks.ts writes it, or the done check after a review
    /^PR #\d+ (?:can't be checked|passed its review, but isn't all proven): (?:GitHub (?:didn't start|started no)|its CI was cancelled)/,
    pick(
      "Run its checks again on GitHub, then ask for another review.",
      "GitHub never said whether they pass, and iStack can't go on without that.",
    ),
  ],
  [
    /^small pull request #\d+ can't be checked: /, // piece-words.ts, `unstartedWords`: iStack has closed it
    pick(
      "Try again once GitHub starts checks.",
      "It didn't start any for a small part of the work, as when the account has no minutes left.",
    ),
  ],
  [
    /, an hour after its CI ended$/,
    pick(
      "Check the pull request for what is missing on GitHub.",
      "Its review found nothing that must be fixed, but nothing more comes by itself.",
    ),
  ],
  [/^PR #\d+ holds what looks like a secret: /, SECRET],
  [
    /; correct that on its issue, then try again$/, // waits.ts, `judgeWaits`
    pick(
      "Correct what its issue says it waits for, then try again.",
      "As it is written, it can never start.",
    ),
  ],
  [
    FOREIGN,
    pick(
      "File it again yourself.",
      "Somebody else wrote its issue, and iStack only works by yours.",
    ),
  ],
];

/** A PR whose review found nothing to fix, but not all of which is proven. */
export function unproven({ one_way }: Pick<Known, "one_way">): CatchUpPick {
  const final = undone(one_way);
  const but = final ? `, but ${final}` : "";
  const why = `Its review found nothing that must be fixed${but}, so whether that is enough is yours to weigh.`;
  return pick("Look at what isn't proven first.", why);
}

function stopped({ last_try }: BoardTicket, known: Known): CatchUpPick {
  if (last_try && known.cause === "problem") return answered(last_try, known);
  if (known.cause === "secret") return SECRET;
  if (known.clashes) return STUCK;
  if (isUnproven(known.reason)) return unproven(known);
  const found = STOPPED.find(([pattern]) => pattern.test(known.reason))?.[1];
  return found ?? none("iStack has no rule for why this one stopped.");
}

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

/** Whether all that holds a PR back is the user's call: its risk, that it can't be undone, or their own commit. */
function onlyTheirs({ why, risk, one_way }: Readiness): boolean {
  const high = risk.raised ?? HIGH;
  const calls = [undone(one_way), high, `${high}${NO_GROUP}`, NO_RISK];
  return why === PUSHED || calls.some((call) => call && why === `${call}${FOR_YOU}`);
}

const HIGH = "it is high risk";
const NO_RISK = "its ticket has no risk label iStack knows";
const undone = (one_way: string | null) => one_way && `it can't be undone (${one_way})`;

/** The pick for a PR that clashes with another while iStack doesn't merge, so won't sort it out. */
function clash(why: string, first: boolean): CatchUpPick {
  const what = sentence(why.replace(/, so [^,]*$/, ""));
  if (why.endsWith(CHECK_AGAIN))
    return pick(
      NOT_YET,
      `${what} Update its branch on GitHub first, so that it is checked on the newest code.`,
    );
  const other = /^PR (#\d+)/.exec(why)?.[1] ?? "That one";
  return pick(
    NOT_YET,
    `${what} ${first ? "Merge that one first." : `${other} goes first, once it is ready.`}`,
  );
}

/** The ticket whose PR a finished one waits for, by why it isn't merged; or null. */
export function waitsBehind(why: string | null): number | null {
  const number = /^PR #\d+ \(ticket #(\d+)\) was opened first /.exec(why ?? "")?.[1];
  return number ? Number(number) : null;
}

/** The pick for a finished PR that something besides its risk holds back, as GitHub shows it; or null. */
function heldBack(now: Readiness, { merges, first }: Finished): CatchUpPick | null {
  const { page } = now;
  const why = merges ? now.why : now.alone;
  if (page.ci.state === "failure") return pick(NOT_YET, sentence(ciFailed(page.ci)));
  if (!page.verdict?.current) {
    return none("Nobody has reviewed it, so nothing iStack knows speaks for merging it.");
  }
  if (!page.done) return pick(NOT_YET, sentence(page.reasons.join("; ")));
  if (!why || onlyTheirs(now)) return null;
  // The user's to decide, by what no rule here knows how to weigh.
  if (why.endsWith(FOR_YOU)) return none(sentence(why));
  return !merges && settlesItself(why) ? clash(why, first) : pick(NOT_YET, sentence(why));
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
  /** The PR it waits for, if it does, is itself one to merge. */
  first: boolean;
  /** The checks that are switched off or can't be read about, for which nothing merges by itself; or null. */
  off?: ChecksOff | null;
  /** GitHub hasn't been asked about it yet, so it isn't that it couldn't be read. */
  asking?: boolean;
}

const UNREAD = "GitHub couldn't be read, so iStack can't say whether it still passes.";
const ASKING = "iStack is checking on GitHub whether it still passes.";

/** A finished PR nothing holds back, and that can be undone: by its risk. One not shown to be safe at that risk
 * is the user's to weigh while iStack merges nothing: else it is checked again first. */
function weighed({ risk: { level, raised }, unsafe }: Readiness, passed: string): CatchUpPick {
  if (unsafe) return none(sentence(unsafe));
  const risky = raised ?? (level === "high" ? HIGH : null);
  const all = risky ? `${passed} ${sentence(risky)}` : passed;
  if (level === "low" || level === "medium") return pick(MERGE, all);
  const why = sentence(`${risky ?? "it is of unknown risk"}, so see it work first`);
  return pick(TRY_FIRST, `${passed} ${why}`);
}

/** A finished PR: by what GitHub shows of it now. */
export function checkPick(finished: Finished): CatchUpPick {
  const { now, passed, one_way, off } = finished;
  const final = undone(one_way);
  if (!now) {
    const unread = finished.asking ? ASKING : UNREAD;
    return none(final ? `${unread} ${sentence(final)}` : unread);
  }
  const held = heldBack(now, finished);
  if (held) return held;
  const own = final
    ? none(`${passed} But ${final}, so whether to merge it is yours to weigh.`)
    : weighed(now, passed);
  return withChecks(own, off ?? null);
}

/** That pick while iStack merges nothing for its checks. One the user merges anyway stays theirs to merge;
 * any other goes on once the check is back on, unless nobody can tell whether one is off. */
function withChecks({ pick: own, why }: CatchUpPick, off: ChecksOff | null): CatchUpPick {
  const held = heldByChecks(off);
  if (!held) return { pick: own, why };
  if (own !== MERGE || !off?.off.length) return { pick: own, why: `${why} ${sentence(held)}` };
  return pick(SWITCH_ON, `${sentence(held)} ${why} You can also merge it on GitHub yourself.`);
}

/** A finished PR that waits for the label; `tests` when it changes tests or checks themselves. */
export function labelPick(one_way: string | null, tests = false): CatchUpPick {
  const judge = tests
    ? "Whether the changed tests or checks still check the right thing is yours to judge"
    : "Whether what the test-change guard found is all right is yours to judge";
  const final = undone(one_way);
  return none(final ? `${judge}, and ${final}.` : `${judge}: iStack can't.`);
}

/** The pick for what is wrong with main and only the user can end. */
export const mainPick = (broken: boolean): CatchUpPick =>
  broken
    ? pick("Do this first.", "Whatever goes in meanwhile goes into a main that fails its checks.")
    : none("Only you can end that, and nothing else waits for it.");

/** Whether what a ticket waits for is the user's okay to its plan (plan.ts), of which nothing is built yet. */
export const planWaits = ({ last_try, plan }: BoardTicket) =>
  !last_try && plan?.step === "waits" && !plan.skips;

/** Whether an answer the user picked on finished work went so (TasteView). */
export const hasPick = ({ taste }: BoardTicket, how: TasteView["went"]): boolean =>
  taste?.some(({ went }) => went === how) ?? false;
export const YOUR_PICK = none("It is a question of taste, so only you know which answer you want.");

/** The pick for a ticket with no pull request to check; `fix` says what its review asked for. */
export function ticketPick(
  what: "yes" | "stopped" | "sent_back",
  ticket: BoardTicket,
  known: Known,
  fix: string | null,
): CatchUpPick {
  if (known.withdrawn) return leave(known.withdrawn);
  if (what === "sent_back") return none("You sent it back, so only you know what should change.");
  if (what === "stopped") return stopped(ticket, known);
  if (known.agentOff) return pick("Give it another model, then say yes.", sentence(known.agentOff));
  if (ticket.last_try) return AGAIN[known.cause ?? "own"](ticket.last_try, known);
  if (hasPick(ticket, "queued")) return YOUR_PICK;
  if (planWaits(ticket))
    return none("Its work is high risk, so whether that plan is right is yours to weigh.");
  return fix ? pick("Say yes to the fix.", fix) : start(ticket, known);
}

/** The picks that a ticket's first button isn't the way to, by how they start. */
const PRESS: [RegExp, Press][] = [
  [/^(?:Leave it|Don't merge it yet|File it again yourself)\./, "none"],
  [/^Switch that check back on,/, "none"],
  [/^(?:Send it back|Answer it on the ticket|Change what its ticket asks for),/, "change"],
  [/^Correct what its issue says/, "change"],
  [/^Ask for another review\./, "review_again"],
  [/^Let it go on without that review\./, "without_outside"],
  [
    /^(?:Look at what isn't proven|Run its checks again on|Read that review on|Check the pull request for|Update its branch on)/,
    "open_pr",
  ],
  [/^Close or merge #/, "open_first"],
  // The second as an older iStack wrote it, in a report that is still there.
  [/^(?:Raise today's limit|Switch off the daily limit)/, "settings"],
  [/^Try it, /, "try"],
  [/^Read Alfred's corrected ticket/, "draft"],
];

/** What to press on the page for what is recommended of one that waits. */
export function pressFor({
  for: wants,
  what,
  recommended: { pick },
}: CatchUpWaiting): Press | null {
  if (wants === "main")
    return / turn (?:that|merging by itself) on/.test(what) ? "settings" : "open_pr";
  if (wants === "resume") return "resume"; // whatever is to be done before it
  return PRESS.find(([start]) => start.test(pick ?? ""))?.[1] ?? null;
}

/** Some of them, told apart further. */
type Closer =
  | "clash_stuck"
  | ("again" | "problem" | "corrected" | "foreign" | "limit_undo" | "limit_again")
  | ("clash_late" | "clash_left" | "plan" | "pick" | "missed" | "unanswered" | "words_only");

/** A finished PR that isn't to be merged yet: whatever holds it, or its ticket having changed since the yes. */
type NotReady = "not_ready" | "changed";
const NOT_READY = "It isn't ready to merge.";

/** What the user can do about each thing that waits. */
const TODO: Record<CatchUpWaiting["for"] | Closer | NotReady, string> = {
  yes: "Say yes to it, or send it back.",
  plan: "Read its plan, then okay it or say what to change.",
  pick: "Say yes to the change, or keep it as it is.",
  missed: "Pick again on its page, or keep it as it is.",
  again: "Try again, or send it back.",
  stopped: "Try again, or change its ticket first.",
  problem: "Change its ticket, then try again.",
  corrected: "Say yes to Alfred's corrected ticket, or change it yourself, then try again.",
  unproven: "Look at its pull request on GitHub, or ask for another review.",
  unanswered: "Let it go on without that review, or ask for it again.",
  words_only: "Read that review. Then let it go on without an approval, or ask for another review.",
  check: "Try it, then merge its pull request on GitHub.",
  not_ready: "See why on its pull request.",
  changed: "Put its ticket's old text back, or merge its pull request on GitHub.",
  label: "Look at the test changes, then add the tests-approved label on GitHub.",
  foreign: "File it again yourself, if you want it done.",
  resume: "Resume the automatic reviews.",
  clash: "Open its pull request on GitHub, and settle its conflicts there.",
  clash_late: "Open its pull request on GitHub, and settle its conflicts there.",
  clash_left: "Close or merge the other pull request on GitHub.",
  clash_stuck: "Settle its conflicts on GitHub, then ask for another review.",
  limit: sentence(LIFT),
  limit_undo: sentence(`${LIFT}, or undo your yes`),
  limit_again: sentence(`${LIFT}, or stop it`),
  sent_back: "Say what to change, or put it back in line.",
  question: "Answer it on its page, or let its agent decide.",
  copy: "Keep that work, or delete it for good.",
  main: "Do what that asks for on GitHub.",
};

/** The same for a ticket of that status on GitHub: one that isn't open work can't be gone on with. */
export function todoFor(what: keyof typeof TODO, github: GithubStatus): string {
  if (github === "open" || ["check", "label", "main", "copy"].includes(what)) return TODO[what];
  const reopen = REOPEN[github];
  return reopen ? `Leave it, or ${reopen} to go on with it.` : "Leave it.";
}

/** What each thing that waits is, in a sentence. */
export const WHAT: Record<
  | CatchUpWaiting["for"]
  | ("again" | "saved" | "fix" | "problem" | "corrected")
  | ("clash_late" | "clash_left" | "plan" | "pick" | "missed" | "unanswered" | "words_only")
  | NotReady,
  string
> = {
  yes: "It is ready to start and needs your yes.",
  plan: "Its plan is ready, and nothing is built before you okay it.",
  again: "Its last try ended with nothing to show, so it needs your yes to try again.",
  saved: "Its last try ended before it was finished, so it needs your yes to go on.",
  problem: "Its agent couldn't do it, and left it for you to settle.",
  corrected: "Its agent couldn't do it, and Alfred has written it again for you to say yes to.",
  pick: "It is finished, and changing it to the answer you picked needs your yes.",
  missed: "It is finished, but the answer you picked couldn't be made.",
  fix: "Its pull request was sent back for fixes, and making them needs your yes.",
  stopped: "Work on it stopped, and it came back to you.",
  unanswered: "iStack's own check passed it, but the outside reviewer never answered.",
  words_only:
    "iStack's own check passed it, but the outside reviewer neither approved it nor asked for a change.",
  check: "It is finished, and waits for you to try and merge it.",
  not_ready: NOT_READY,
  changed: NOT_READY,
  label: "It is finished, but the test-change guard asks for your yes to what it changes.",
  resume: "It is built, but its review waits until you resume automatic reviews.",
  clash: "It is built, but it clashes with other work, so nothing checks it.",
  clash_late: "It is built, but it clashes with other work, so it can't be merged.",
  clash_left: "It is built, but another pull request that is still open changes the same files.",
  unproven: "Its review passed, but not all of it is proven, and nothing will prove it by itself.",
  limit: "You said yes to it, but it can never start under the daily limit.",
  sent_back: "You sent it back, and it waits for you to say what to change.",
  question:
    "Its agent asked you what the product should do, and some of the work waits for your answer.",
  copy: "Some of its work is only on this Mac, and waits for you to keep or delete it.",
  main: "Main waits for you since it was merged.",
};

/** What a finished PR is and what to do about it when it isn't to be merged yet, by why (`Readiness`); else nothing. */
export function notReady({ pick: said }: CatchUpPick, why: string | null | undefined) {
  if (said !== NOT_YET) return {};
  const held = why === CHANGED ? "changed" : "not_ready";
  return { what: WHAT[held], todo: TODO[held] };
}

/**
 * How urgent each is, most urgent first: what holds up everything else; finished work, which goes out
 * of date as other work merges; work that stopped part-way or is held up; then what hasn't begun, and what the user
 * put aside.
 */
const URGENT: Record<CatchUpWaiting["for"], number> = {
  ...{
    main: 0,
    resume: 1,
    check: 2,
    label: 2,
    unproven: 2,
    stopped: 3,
    question: 3,
    clash: 3,
    limit: 3,
    yes: 5,
    sent_back: 6,
    copy: 7,
  },
};
const RISK = ["high", "medium", "low"];
/** No label ranks as the riskiest: nobody has weighed it. */
const riskRank = ({ risk }: CatchUpWaiting) => RISK.indexOf(risk ?? "high");

const rank = (one: CatchUpWaiting) =>
  one.for === "yes" && (one.again || one.pr !== null) ? 4 : URGENT[one.for];

/** Most urgent first; of two as urgent, the riskier, then the one that has waited longest. */
export const byUrgency = (all: CatchUpWaiting[]): CatchUpWaiting[] =>
  all.toSorted(
    (a, b) =>
      rank(a) - rank(b) ||
      riskRank(a) - riskRank(b) ||
      (a.at ?? "").localeCompare(b.at ?? "") ||
      a.number - b.number,
  );
