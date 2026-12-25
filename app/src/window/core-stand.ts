// Where one ticket stands: the few words its card and its page say about it, and what the user may
// do with it now. One function per state of the conductor.
import type {
  AgainView,
  BoardRun,
  BoardTicket,
  BoardWaiting,
  CloudRunView,
  GithubStatus,
  LastLookView,
  LastTry,
  Press,
  ReviewsState,
  StartView,
  TicketState,
} from "../../../engine/src/api.ts";
import { onAutopilot } from "./core-autopilot.ts";
import { modelLine, plainText, quoted } from "./core-names.ts";
import { partOf, waitsOf } from "./core-order.ts";
import { aboutToStart, planning, planningWords } from "./core-plan.ts";
import { asksUser } from "./core-question.ts";
import { tryActions } from "./core-see.ts";
import { idOf, proofOf, type State } from "./core-state.ts";
import { missed, queued } from "./core-taste.ts";
import type { ActionButton, Card, TicketAction, TicketView } from "./view.ts";

type Said = Pick<Card, "line" | "tag" | "tone"> &
  Pick<TicketView, "because" | "calm" | "latest" | "note" | "still" | "spent" | "hasLog"> & {
    actions: TicketAction[];
    /** What the first button says instead of its own label. */
    mainLabel?: string;
    /** The one that stands out, when that isn't the first; null for none. */
    main?: TicketAction | null;
    /** One put before its own buttons, which keep their labels. */
    gained?: TicketAction;
    /** What that one says instead of its own label. */
    gainedLabel?: string;
  };

const BUTTONS: Record<TicketAction, Pick<ActionButton, "label" | "key">> = {
  approve: { label: "Approve", key: "A" },
  sendBack: { label: "Send back", key: "S" },
  keep: { label: "Keep it as it is", key: null },
  undo: { label: "Undo", key: "Z" },
  run: { label: "Start work", key: null },
  stop: { label: "Stop", key: null },
  tryAgain: { label: "Try again", key: null },
  change: { label: "Say what to change", key: null },
  reviewAgain: { label: "Review again", key: null },
  withoutOutside: { label: "Go on without it", key: null },
  askOutside: { label: "Ask it again", key: null },
  openPr: { label: "Open pull request", key: null },
  openFirst: { label: "Open the other pull request", key: null },
  openRuns: { label: "See on GitHub", key: null },
  tryIt: { label: "Try it", key: null },
  closeTry: { label: "Close the sample app", key: null },
  resume: { label: "Resume reviews", key: null },
  settings: { label: "Open settings", key: null },
};

/** The buttons for `actions`: the first is the main one, unless `main` says which is. */
export const buttons = ({
  actions,
  mainLabel,
  gained,
  gainedLabel,
  main: chosen = actions[0],
}: Said): ActionButton[] => {
  const own = actions.find((one) => one !== gained);
  return actions.map((action) => {
    const first = action === own;
    const main = action === chosen && action !== "stop"; // nothing to invite the user to
    const { label, key } = BUTTONS[action];
    const says = action === gained ? gainedLabel : first && mainLabel;
    return { action, label: says || label, key, main };
  });
};

const said = (line: string, more: Partial<Said> = {}): Said => ({
  ...{ line, tag: null, tone: "normal" as const, because: null, latest: null, note: null },
  ...{ actions: [], ...more },
});

const openPr = ({ pr }: BoardTicket): TicketAction[] => (pr ? ["openPr"] : []);

/** GitHub may still be running its last run, which the user stopped: they can look, and stop it there. */
const openRuns = ({ last_try: last }: BoardTicket): TicketAction[] =>
  last?.cloud?.state === "unlisted" ? ["openRuns"] : [];

const TIMES = ["Didn't finish", "Failed once", "Failed twice"];

/** The mark of a ticket whose last run opened no pull request. */
function triedMark({ outcome, failures, saved }: LastTry): string {
  if (outcome === "stopped") return "You stopped it";
  if (outcome === "waiting") return "Handed in small parts";
  // None of these counts as a failed run (RUN_OUTCOMES).
  if (["orphaned", "unstarted", "outside", "paused", "quiet", "not_trivial"].includes(outcome))
    return "Didn't finish";
  if (outcome === "killed" && saved) return "Didn't finish";
  return TIMES[failures] ?? `Failed ${failures} times`;
}

const dollars = (usd: number) => `$${usd.toFixed(2)}`;

/** What a run in the cloud counts for: all it may cost, since only its own agent says what it used. */
const counted = (usd: number, { about_usd: about }: CloudRunView) =>
  `counts as ${dollars(usd)}, its whole budget${about === null ? "" : ` (by its own word, about ${dollars(about)})`}`;

/** Why the last run ended, and what it cost. */
const tried = ({ why, usd, cloud }: LastTry) =>
  `${why} It ${cloud && usd > 0 ? counted(usd, cloud) : `cost ${dollars(usd)}`}.`;

/** Who is on the ticket's next try, by whether the run remembers the ones before. */
const WHO = {
  queued: "It goes on by itself: the same agent fixes its own work",
  same: "The same agent is fixing its own work",
  fresh: "Its agent is on it again, starting over: it couldn't pick up where it left off",
};

/** Which try a ticket that goes on by itself is on, who has it, and why there is another. */
function goesOn({ again }: BoardTicket): Partial<Said> {
  if (!again) return {};
  const { try: nth, most, why, same, look }: AgainView = again;
  if (look) {
    const what =
      "Its tries are used up, so its agent takes one last look at what they took for granted. It changes nothing, and then the ticket comes to you.";
    return { tag: "Last look", because: `${what} ${why}`, calm: true };
  }
  const tag = most === null ? `Try ${nth}` : `Try ${nth} of ${most}`;
  const who = same === null ? WHO.queued : WHO[same ? "same" : "fresh"];
  return { tag, because: `${tag}. ${who}. ${why}`, calm: true };
}

/** Why a ticket waits for a new yes: it would have started by itself, or the last yes came to nothing. */
function newYes({ yes_again, not_started }: BoardTicket): string | null {
  if (yes_again) return `It didn't go on by itself: ${yes_again}.`;
  return not_started ? `It didn't start after your yes: ${not_started}.` : null;
}

/** How its last run ended, as the mark and the words of a ticket that waits for a yes. */
function lastEnded(last: LastTry): Pick<Said, "tag" | "tone" | "because" | "calm"> {
  const tag = triedMark(last);
  const calm = last.outcome === "stopped"; // the user's own doing, which `tried` says too
  const because = calm ? tried(last) : `${tag}. ${tried(last)}`;
  return { tag, tone: calm ? "normal" : "problem", because, calm };
}

/** Finished work whose change to the user's pick didn't start by itself, though they had picked it. */
const pickWaits = ({ yes_again: why, pr }: BoardTicket): Said =>
  said("Your pick needs your yes", {
    tag: "Your pick",
    because: `The change to your pick didn't start${why ? `: ${why}` : ""}.`,
    actions: ["approve", "keep", ...(pr ? (["openPr"] as const) : [])],
    mainLabel: "Make the change",
  });

function waiting(ticket: BoardTicket): Said {
  const { last_try: last } = ticket;
  const line = modelLine(ticket) ?? "Needs your yes";
  if (queued(ticket)) return pickWaits(ticket);
  const actions: TicketAction[] = ["approve", "sendBack", ...openRuns(ticket)];
  const held = newYes(ticket);
  const ended = last && lastEnded(last);
  const why = [ended?.because, held].filter(Boolean).join(" ") || null;
  if (ticket.plan?.step === "waits" && !ticket.plan.skips) {
    const okay = { tag: "Plan ready", actions, mainLabel: "Okay the plan" };
    const log = last && { hasLog: true, calm: ended?.calm };
    return said("Its plan waits for your okay", { ...okay, because: why, ...log });
  }
  if (ended) {
    const { because: _, ...how } = ended;
    return said(line, { ...how, because: why, actions, hasLog: true, mainLabel: "Try again" });
  }
  return said(line, { actions, ...(held && { tag: "Needs a new yes", because: held }) });
}

const undoable = ({ sentBack }: State, ticket: BoardTicket, now: number) =>
  sentBack?.id === idOf(ticket) && now < sentBack.until;

const SENT_BACK = "You sent this back.";

/** Why the ticket is where it is, in words for the user: the engine's name them as someone else. */
export const reasonOf = ({ sent_back, reason }: BoardTicket): string | null =>
  sent_back ? SENT_BACK : reason;

/** The user's own doing, so nothing is wrong: they say what to change, or have it back as it was. */
function sentBack(ticket: BoardTicket, state: State, now: number): Said {
  const undo = undoable(state, ticket, now);
  return said("Sent back", {
    ...{ tag: "Sent back", note: undo ? "Sent back." : null },
    because: undo ? SENT_BACK : `${SENT_BACK} Put it back, or say what to change.`,
    calm: true,
    actions: [undo ? "undo" : "tryAgain", "change", ...openPr(ticket), ...openRuns(ticket)],
    ...(!undo && { mainLabel: "Put it back" }),
  });
}

/** Its agent says that it can't be done as written, and it is still written so. */
const isProblem = ({ last_try }: BoardTicket) =>
  last_try?.outcome === "ticket_problem" && !last_try.changed;

/** The way on for a ticket that stopped: another try, unless the ticket has to change first. */
function wayOn(ticket: BoardTicket): TicketAction[] {
  if (ticket.github !== "open") return [];
  return [isProblem(ticket) ? "change" : "tryAgain"];
}

/** What a ticket whose tries are used up came to: each try, and what the last look found. */
function usedUp({ tries, found }: LastLookView): string {
  const each = tries.map((how, i) => `Try ${i + 1}: ${how}`);
  const looked = found
    ? `What they took for granted, in its agent's words: ${quoted(found)}`
    : "Its agent couldn't say what they took for granted.";
  return [...each, looked].join(" ");
}

/** How the runs of a ticket that came back went, and what the last one cost; null for none. */
function howItWent({ last_try: last, last_look: look }: BoardTicket, state: State): string | null {
  if (!look) return last ? tried(last) : null;
  const cost = last ? ` The last one cost ${dollars(last.usd)}.` : "";
  return plainText(state, usedUp(look)) + cost;
}

function whyStopped(ticket: BoardTicket, state: State): string {
  const reason = plainText(state, reasonOf(ticket) ?? "It needs you.");
  const gone = ticket.github !== "open" && "Its issue is no longer open for work on GitHub.";
  return [reason, howItWent(ticket, state), gone].filter(Boolean).join(" ");
}

/** Whether iStack may merge a ticket's pull request by itself. */
const mayMerge = (state: State, { number }: BoardTicket) =>
  state.autoMerge?.auto_merge === "on" || onAutopilot(state, number);

/** Its pull request got neither a yes nor a no from the outside reviewer: the user says whether it goes on without. */
function unanswered(ticket: BoardTicket, state: State): Said {
  const tag = ticket.outside?.wrote ? "No outside approval" : "No outside review";
  return said(tag, {
    ...{ tag, tone: "problem", because: whyStopped(ticket, state) },
    actions: ["withoutOutside", "askOutside", ...openPr(ticket)],
    ...(mayMerge(state, ticket) && { mainLabel: "Merge without it" }),
    hasLog: ticket.last_try !== undefined,
  });
}

function stopped(ticket: BoardTicket, state: State, now: number): Said {
  if (ticket.sent_back && ticket.github === "open") return sentBack(ticket, state, now);
  if (ticket.outside?.silent) return unanswered(ticket, state);
  const undo = undoable(state, ticket, now);
  const last = ticket.last_try;
  const review: TicketAction[] =
    ticket.pr && state.board?.reviews.state !== "off" ? ["reviewAgain"] : [];
  const mark = isProblem(ticket) ? "Ticket problem" : "Stopped";
  return said(mark, {
    ...{ tag: mark, tone: "problem", note: undo ? "Sent back." : null },
    because: whyStopped(ticket, state),
    actions: [
      ...(undo ? (["undo"] as const) : wayOn(ticket)),
      ...(ticket.outside ? (["withoutOutside"] as const) : []),
      ...[...review, ...openPr(ticket), ...openRuns(ticket)],
    ],
    hasLog: last !== undefined,
  });
}

const seconds = (n: number) => `${n} second${n === 1 ? "" : "s"}`;

const HELD: Record<Exclude<StartView["state"], "undo" | "starting">, string> = {
  slot: "Waiting for a free slot",
  daily_limit: "At the daily limit",
  paused: "Paused: daily limit",
  retrying: "Trying again",
  ticket: "Waiting for a ticket",
  piece: "Checking its small parts",
  question: "Waiting for your answer",
};

const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** A ticket whose next try waits to start by itself: what it goes on with, and what that waits for. */
function startsAgain(ticket: BoardTicket, { state, why }: StartView): Said {
  const held = state === "undo" || state === "starting" ? null : HELD[state];
  const wait = held && why && `${sentence(why.replace(/\.$/, ""))}.`;
  const { because, ...on } = goesOn(ticket);
  const says = [because, wait].filter(Boolean).join(" ");
  const tag = state === "paused" ? held : on.tag; // no try of it was used up
  return said(held ?? "Starting again", { ...on, tag, because: says, actions: ["stop"] });
}

/** What is said as it starts, by what `aboutToStart` calls it; its plan for the rest. */
const STARTING: Record<string, string> = {
  ...{ Work: "Starting work…", "The change": "Starting the change…" },
};

function approved(ticket: BoardTicket, _state: State, now: number): Said {
  const { start, again } = ticket;
  if (start && (again || start.state === "piece" || start.state === "question"))
    return startsAgain(ticket, start);
  if (!start) {
    const because = "It is approved, but nothing has started it.";
    return said("Approved", { because, actions: ["run", "undo"] });
  }
  const left = Math.ceil((Date.parse(start.at) - now) / 1000);
  const { done, what } = aboutToStart(ticket);
  if (start.state === "undo" && left > 0) {
    const still = `${done} ${what} starts in a few seconds.`;
    const note = `${done} ${what} starts in ${seconds(left)}.`;
    return said("Starts in a moment", { note, still, actions: ["undo"] });
  }
  if (start.state === "undo" || start.state === "starting")
    return said("Starting", { note: STARTING[what] ?? "Starting its plan…" });
  const tag = HELD[start.state];
  return said(tag, { tag, because: sentence(start.why ?? `${tag}.`), actions: ["undo"] });
}

/** What the engine logs before the worker says anything, and what it logs for itself later. */
const OPENING =
  /^(?:pre-install:|run \S+: claude in|started:|starts over, with the whole brief: |goes on with the conversation of attempt \d+$)/;
const INTERNAL = /^(?:stderr:|snapshot:|stdin:|can't (?:count this message|price this run):)/;
/** What it logs once the worker is done or stopped (run.ts, claude-adapter.ts): commands and paths. */
const CLOSING =
  /^(?:couldn't (?:open its PR|(?:push to|check its|update) PR #\d+|remove its clone)\b|its PR #\d+ holds |PR #\d+ .*so nothing was pushed$|(?:opened its|pushed its fixes to) PR\b|killed \d+ process|stopping: (?:you stopped it|past its|the engine|the daily limit|it said nothing)|ended(?:: \w+(?: \(|$)| elsewhere$)|it says the ticket has a problem$|it handed in its plan$|it committed changes too\b|it listed \d+ other problems?\b|(?:saved|couldn't save all) its work: |kept its conversation for |couldn't keep its conversation: |\(that was all it said\)$|ledger: \$|no ledger row: )/;

/** Where a run in the cloud is. Nothing it says is heard before it ends. */
const IN_CLOUD: Record<CloudRunView["state"], string> = {
  waiting: "Waiting for GitHub",
  running: "Running on GitHub",
  finished: "Finished, handing in its work",
  unlisted: "GitHub may still be running it",
};
/** The same once the user stopped it: GitHub is asked until it has. */
const STOPPING = "Stopping: iStack keeps asking GitHub to end it";

/** Where the ticket's run is, or was; undefined for a ticket without one on the board. */
export const placeOf = ({ run }: BoardTicket): Card["place"] =>
  run ? (run.cloud ? "Cloud" : "Mac") : undefined;

/** The same as a sentence, and why it isn't in the cloud when it was to be. */
export function placeSaid({ run, not_cloud: why }: BoardTicket): string | null {
  if (why) return `On this Mac, because ${why.replace(/\.$/, "")}.`;
  if (!run) return null;
  return run.cloud ? "In the cloud, on GitHub's machines" : "On this Mac";
}

/** The last thing the worker's log says, without its time; a tool call given JSON is only named. */
function latestLine(state: State, run: BoardRun | null): string {
  if (run?.cloud) return run.cloud.stopping ? STOPPING : IN_CLOUD[run.cloud.state];
  const lines = (run?.log_tail ?? [])
    .map((one) => one.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z?\s+/, ""))
    .filter((one) => one.trim() && !OPENING.test(one));
  // Also when it isn't the last line: gh's own words may fill the ones after it.
  if (lines.some((one) => CLOSING.test(one))) return "Finishing up";
  const line = lines.findLast((one) => !INTERNAL.test(one));
  if (!line) return lines.length ? "Working" : "Getting started";
  return plainText(state, line.replace(/^> (\S+) \{["}].*$/, "Using $1"));
}

/** "4 min, $0.80 so far"; null when the engine doesn't say when it started. */
function spentSoFar(run: BoardRun | null, now: number): string | null {
  const minutes = Math.floor((now - Date.parse(run?.attempt.started_at ?? "")) / 60_000);
  if (!run || Number.isNaN(minutes)) return null;
  const time = minutes < 1 ? "Under a minute" : `${minutes} min`;
  if (run.cloud) return `${time}, ${counted(run.attempt.usd, run.cloud)}`;
  return `${time}, ${dollars(run.attempt.usd)} so far`;
}

/** The minutes without a word after which a run may be stuck. */
const QUIET = 20;

/** That nothing was heard from a run for a while; null when it was. At QUIET_STOP the engine starts it again (pause.ts). */
function quiet(run: BoardRun | null, now: number): string | null {
  if (run?.cloud) return null; // it never says a word before it ends
  const minutes = Math.floor((now - Date.parse(run?.last_word ?? "")) / 60_000);
  return minutes >= QUIET
    ? `No word from it for ${minutes} minutes. At 40 iStack saves its work and starts it again from there`
    : null;
}

const TO_PICK = "Its work is done. The same agent is changing it to the answer you picked.";

function running(ticket: BoardTicket, state: State, now: number): Said {
  const { run } = ticket;
  const last = latestLine(state, run);
  const silent = quiet(run, now);
  const latest = silent ? `${silent}. The last: ${last}` : last;
  const stopping = state.busy.has(idOf(ticket)); // the one write there is on it
  const spent = spentSoFar(run, now);
  return said(silent ?? last, {
    tone: "live",
    latest,
    spent,
    ...(planning(ticket) && { tag: "Planning", because: planningWords(ticket), calm: true }),
    ...(queued(ticket) && { tag: "Your pick", because: TO_PICK, calm: true }),
    ...goesOn(ticket),
    ...(asksUser(ticket) && { tag: "Asks you something" }),
    actions: run?.cloud?.stopping ? [] : ["stop"], // it is pressed
    ...(stopping && { mainLabel: "Stopping…" }),
  });
}

const REVIEWS: Record<ReviewsState["state"], string> = {
  on: "Its pull request is open. Waiting for its checks to finish, then for its review.",
  off: "Its pull request is open. Waiting for its checks to finish. Automatic reviews are off.",
  paused: "Its pull request is open. Automatic reviews are paused.",
};

/** Why a ticket in review isn't ready yet. */
function reviewWait({ run }: BoardTicket, { board }: State): string {
  const { review, review_wait, merge_wait } = run ?? {};
  const reviews = board?.reviews.state ?? "on";
  if (review_wait) {
    const what = reviews === "off" ? "It" : "Its review";
    return `${what} is waiting: ${review_wait}`;
  }
  if (review?.verdict === "ship") {
    const left = review.notes.join("; ") || "the last checks are still running";
    return `The review passed. Not ready yet: ${left}`;
  }
  if (merge_wait && reviews === "on") return `Not merged: ${merge_wait}.`; // it is checked again for that
  if (review) return "Its pull request is being reviewed.";
  return REVIEWS[reviews];
}

/** Why iStack hasn't merged a ready ticket by itself, while it may; null when it has nothing to say. */
function notMerged(ticket: BoardTicket, state: State): string | null {
  const { autoMerge } = state;
  if (!mayMerge(state, ticket) || autoMerge?.held) return null;
  const waits = waitsFor(ticket, state);
  if (waits) return waits.not_merged; // by what GitHub shows now, not at the last look at merging it
  return ticket.run?.merge_wait ? `Not merged: ${ticket.run.merge_wait}.` : null;
}

/** What the done check flags: as the engine sends it with its lists, which know what GitHub shows now. */
function notesOf(ticket: BoardTicket, state: State): string[] {
  const ready = state.board?.ready.find((one) => one.number === ticket.number);
  return (waitsFor(ticket, state) ?? ready)?.notes ?? ticket.run?.review?.notes ?? [];
}

/** What to look at on a ready ticket: what the done check flags, or what its proof is short of. */
function flags(ticket: BoardTicket, state: State): string | null {
  const { review = null, ci = null } = ticket.run ?? {};
  if (review) {
    const all = notesOf(ticket, state);
    const notes = all.length ? `Look at: ${all.join("; ")}` : null;
    return [notes, notMerged(ticket, state)].filter(Boolean).join(". ") || null;
  }
  const checks = ci?.passed === false ? "Its checks failed" : "Its checks passed";
  const page = proofOf(state, ticket)?.page;
  const left = page?.reasons.filter((reason) => reason !== "no review verdict yet") ?? [];
  return [`${checks}, and nobody has reviewed it.`, ...left].join(" ");
}

const GONE = "Its pull request isn't open any more. iStack is about to note it.";

/** Whether its pull request is finished, and the user's or iStack's to merge: as the engine lists it. */
export function isDone(ticket: BoardTicket, state: State): boolean {
  if (ticket.category === "ready") return !state.board || partOf(ticket, state.board) !== "working";
  return ["check", "label"].includes(waitsFor(ticket, state)?.for ?? "");
}

/** What a finished ticket is called: ready, unless what iStack recommends is to leave it for now. */
function readiness(ticket: BoardTicket, state: State): string {
  const { press, recommended, for: wants } = waitsFor(ticket, state) ?? {};
  if (wants === "clash") return "Clashes with other work";
  const left = press === "none" && recommended?.pick?.replace(/\.$/, "");
  return left || "Ready to try";
}

const TO_SETTLE =
  "Its work is done, but the answer you picked couldn't be made. It isn't merged until you pick again or keep it as it is.";

function inReview(ticket: BoardTicket, state: State): Said {
  const actions = openPr(ticket);
  if (missed(ticket)) {
    const what = { tag: "Your pick", because: TO_SETTLE, hasLog: true };
    return said("Your pick couldn't be made", { ...what, actions: ["keep", ...actions] });
  }
  if (!isDone(ticket, state)) {
    const wait = ticket.category === "ready" ? GONE : reviewWait(ticket, state);
    return said("In review", { because: plainText(state, wait), actions });
  }
  actions.push(...tryActions(ticket, state)); // last, so no button moves when its proof comes
  const failed = ticket.run?.ci?.passed === false;
  const because = flags(ticket, state);
  return said(failed ? "Its checks failed" : readiness(ticket, state), {
    ...{ tag: ticket.run?.review ? null : "Not reviewed", tone: failed ? "problem" : "normal" },
    ...{ because: because && plainText(state, because), actions },
  });
}

const NO_ISSUE: Partial<Record<GithubStatus, string>> = {
  ...{ closed: "Its issue is closed", gone: "Its issue was deleted" },
  unlabelled: "Its issue is no longer for iStack",
};

/** A merged ticket, and what main waits for the user for since its merge. */
function shipped(ticket: BoardTicket, state: State): Said {
  const actions = [...openPr(ticket), ...tryActions(ticket, state)];
  const main = waitsFor(ticket, state);
  if (main?.for !== "main") {
    const because = [ticket.why_merged, ticket.unasked].filter(Boolean).join(" ") || null;
    return said("Shipped", { because, calm: true, actions });
  }
  const because = plainText(state, main.what);
  return said("Main needs you", { tag: "Main needs you", tone: "problem", because, actions });
}

const STANDS: Record<TicketState, (ticket: BoardTicket, state: State, now: number) => Said> = {
  // Only on the board for what is left of it on this Mac, once its issue is no longer open work.
  new: ({ github }) => said(NO_ISSUE[github] ?? "New"),
  awaiting_approval: waiting,
  needs_user: stopped,
  approved,
  running,
  in_review: inReview,
  merged: shipped,
};

/** What the ticket waits for the user for, as the engine lists it; undefined when it doesn't. */
export const waitsFor = (ticket: BoardTicket, { board }: State): BoardWaiting | undefined =>
  board ? waitsOf(ticket, board) : undefined;

/** The buttons that do what is recommended, the first a ticket has being the one. */
const PRESSED: Record<Exclude<Press, "none" | "draft">, TicketAction[]> = {
  ...{ change: ["change", "sendBack"], review_again: ["reviewAgain"], open_pr: ["openPr"] },
  ...{ open_first: ["openFirst"], without_outside: ["withoutOutside"] },
  ...{ try: ["tryIt"], resume: ["resume"], settings: ["settings"] },
};

/** Whether a ticket that doesn't have the button for what is recommended gets it. */
function gains(action: TicketAction, ticket: BoardTicket, waits: BoardWaiting): boolean {
  const { state, github } = ticket;
  if (action === "openPr") return waits.pr !== null;
  if (action === "settings") return true;
  if (action === "openFirst") return waits.first !== undefined;
  if (action === "resume") return state === "in_review";
  return action === "change" && state === "needs_user" && github === "open";
}

/**
 * One thing to press: the button for what iStack recommends stands out, where it stands, so that no
 * button changes places. One the ticket had no button for comes first.
 */
function pressed(said: Said, ticket: BoardTicket, state: State): Said {
  const waits = waitsFor(ticket, state);
  const { actions } = said;
  const { press } = waits ?? {};
  // Right after a press there is only its Undo; a yes that waits for the daily limit isn't that.
  if (!waits || !press || (actions.includes("undo") && press !== "settings")) return said;
  // Alfred's draft has a button of its own, beside why the ticket stopped (looks/problem-parts.ts).
  if (press === "none" || press === "draft") return { ...said, main: null };
  const has = PRESSED[press].find((one) => actions.includes(one));
  if (has) return { ...said, main: has };
  const [first] = PRESSED[press];
  if (!first || !gains(first, ticket, waits)) return said;
  const label = waits.first && `Open pull request #${waits.first.pr}`;
  return { ...said, actions: [first, ...actions], gained: first, gainedLabel: label, main: first };
}

/** With what the user never okayed of a pull request that isn't merged yet: that is said after all else. */
function withUnasked(said: Said, { state, unasked }: BoardTicket): Said {
  if (!unasked || state === "merged") return said; // `shipped` says it
  if (said.because === null) return { ...said, because: unasked, calm: true };
  return { ...said, because: `${said.because.replace(/\.$/, "")}. ${unasked}` };
}

export const stand = (ticket: BoardTicket, state: State, now: number): Said =>
  pressed(withUnasked(STANDS[ticket.state](ticket, state, now), ticket), ticket, state);
