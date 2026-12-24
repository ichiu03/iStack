// Where one ticket stands: the few words its card and its page say about it, and what the user may
// do with it now. One function per state of the conductor.
import type {
  BoardRun,
  BoardTicket,
  BoardWaiting,
  LastTry,
  Press,
  ReviewsState,
  StartView,
  TicketState,
} from "../../../engine/src/api.ts";
import { modelLine, plainText } from "./core-names.ts";
import { tryActions } from "./core-see.ts";
import { idOf, proofOf, type State } from "./core-state.ts";
import type { ActionButton, Card, TicketAction, TicketView } from "./view.ts";

type Said = Pick<Card, "line" | "tag" | "tone"> &
  Pick<TicketView, "because" | "calm" | "latest" | "note" | "spent" | "hasLog"> & {
    actions: TicketAction[];
    /** What the first button says instead of its own label. */
    mainLabel?: string;
    /** The one that stands out, when that isn't the first; null for none. */
    main?: TicketAction | null;
  };

const BUTTONS: Record<TicketAction, Pick<ActionButton, "label" | "key">> = {
  approve: { label: "Approve", key: "A" },
  sendBack: { label: "Send back", key: "S" },
  undo: { label: "Undo", key: "Z" },
  run: { label: "Start work", key: null },
  stop: { label: "Stop", key: null },
  tryAgain: { label: "Try again", key: null },
  change: { label: "Say what to change", key: null },
  reviewAgain: { label: "Review again", key: null },
  openPr: { label: "Open pull request", key: null },
  tryIt: { label: "Try it", key: null },
  closeTry: { label: "Close the sample app", key: null },
  resume: { label: "Resume reviews", key: null },
};

/** The buttons for `actions`: the first is the main one, unless `main` says which is. */
export const buttons = ({ actions, mainLabel, main: chosen = actions[0] }: Said): ActionButton[] =>
  actions.map((action, i) => {
    const first = i === 0;
    const main = action === chosen && action !== "stop"; // nothing to invite the user to
    const { label, key } = BUTTONS[action];
    return { action, label: (first && mainLabel) || label, key, main };
  });

const said = (line: string, more: Partial<Said> = {}): Said => ({
  ...{ line, tag: null, tone: "normal" as const, because: null, latest: null, note: null },
  ...{ actions: [], ...more },
});

const openPr = ({ pr }: BoardTicket): TicketAction[] => (pr ? ["openPr"] : []);

const TIMES = ["", "Failed once", "Failed twice"];

/** The mark of a ticket whose last run opened no pull request. */
function triedMark({ outcome, failures, saved }: LastTry): string {
  if (outcome === "stopped") return "You stopped it";
  // None of these counts as a failed run (RUN_OUTCOMES).
  if (["orphaned", "unstarted", "outside"].includes(outcome)) return "Didn't finish";
  if (outcome === "killed" && saved) return "Didn't finish";
  return TIMES[failures] ?? `Failed ${failures} times`;
}

const dollars = (usd: number) => `$${usd.toFixed(2)}`;

/** Why the last run ended, and what it cost. */
const tried = ({ why, usd }: LastTry) => `${why} It cost ${dollars(usd)}.`;

function waiting(ticket: BoardTicket): Said {
  const { last_try: last } = ticket;
  const line = modelLine(ticket) ?? "Needs your yes";
  const actions: TicketAction[] = ["approve", "sendBack"];
  if (!last) return said(line, { actions });
  const tag = triedMark(last);
  const calm = last.outcome === "stopped"; // the user's own doing, which `tried` says too
  const because = calm ? tried(last) : `${tag}. ${tried(last)}`;
  const tone = calm ? "normal" : "problem";
  return said(line, {
    ...{ actions, tag, tone, because, calm },
    ...{ hasLog: true, mainLabel: "Try again" },
  });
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
    actions: [undo ? "undo" : "tryAgain", "change", ...openPr(ticket)],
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

function stopped(ticket: BoardTicket, state: State, now: number): Said {
  if (ticket.sent_back && ticket.github === "open") return sentBack(ticket, state, now);
  const undo = undoable(state, ticket, now);
  const gone = ticket.github !== "open";
  const last = ticket.last_try;
  const review: TicketAction[] =
    ticket.pr && state.board?.reviews.state !== "off" ? ["reviewAgain"] : [];
  const reason = plainText(state, reasonOf(ticket) ?? "It needs you.");
  const why = last ? `${reason} ${tried(last)}` : reason;
  const mark = isProblem(ticket) ? "Ticket problem" : "Stopped";
  return said(mark, {
    ...{ tag: mark, tone: "problem", note: undo ? "Sent back." : null },
    because: gone ? `${why} Its issue is no longer open for work on GitHub.` : why,
    actions: [...(undo ? (["undo"] as const) : wayOn(ticket)), ...review, ...openPr(ticket)],
    hasLog: last !== undefined,
  });
}

const seconds = (n: number) => `${n} second${n === 1 ? "" : "s"}`;

const HELD: Record<Exclude<StartView["state"], "undo" | "starting">, string> = {
  slot: "Waiting for a free slot",
  daily_limit: "At the daily limit",
  retrying: "Trying again",
  ticket: "Waiting for a ticket",
};

const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

function approved({ start }: BoardTicket, _state: State, now: number): Said {
  if (!start) {
    const because = "It is approved, but nothing has started it.";
    return said("Approved", { because, actions: ["run", "undo"] });
  }
  const left = Math.ceil((Date.parse(start.at) - now) / 1000);
  if (start.state === "undo" && left > 0) {
    const note = `Approved. Work starts in ${seconds(left)}.`;
    return said("Starts in a moment", { note, actions: ["undo"] });
  }
  if (start.state === "undo" || start.state === "starting")
    return said("Starting", { note: "Starting work…" });
  const tag = HELD[start.state];
  return said(tag, { tag, because: sentence(start.why ?? `${tag}.`), actions: ["undo"] });
}

/** What the engine logs before the worker says anything, and what it logs for itself later. */
const OPENING = /^(?:pre-install:|run \S+: claude in|started:)/;
const INTERNAL = /^(?:stderr:|snapshot:|stdin:|can't (?:count this message|price this run):)/;
/** What it logs once the worker is done or stopped (run.ts, claude-adapter.ts): commands and paths. */
const CLOSING =
  /^(?:couldn't (?:open its PR|(?:push to|check its|update) PR #\d+|remove its clone)\b|its PR #\d+ holds |PR #\d+ .*so nothing was pushed$|(?:opened its|pushed its fixes to) PR\b|killed \d+ process|stopping: (?:you stopped it|past its|the engine)|ended(?:: \w+(?: \(|$)| elsewhere$)|it says the ticket has a problem$|it listed \d+ other problems?\b|(?:saved|couldn't save all) its work: |\(that was all it said\)$|ledger: \$|no ledger row: )/;

/** The last thing the worker's log says, without its time; a tool call given JSON is only named. */
function latestLine(state: State, run: BoardRun | null): string {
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
  return `${time}, ${dollars(run.attempt.usd)} so far`;
}

/** The minutes without a word after which a run may be stuck. */
const QUIET = 10;

/** That nothing was heard from a run for a while; null when it was. Nothing is stopped for it. */
function quiet(run: BoardRun | null, now: number): string | null {
  const minutes = Math.floor((now - Date.parse(run?.last_word ?? "")) / 60_000);
  return minutes >= QUIET ? `No word from it for ${minutes} minutes` : null;
}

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
    actions: ["stop"],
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
  const { review, review_wait } = run ?? {};
  if (review_wait) return `Its review is waiting: ${review_wait}`;
  if (review?.verdict === "ship") {
    const left = review.notes.join("; ") || "the last checks are still running";
    return `The review passed. Not ready yet: ${left}`;
  }
  if (review) return "Its pull request is being reviewed.";
  return REVIEWS[board?.reviews.state ?? "on"];
}

/** Why iStack hasn't merged a ready ticket by itself, while it may; null when it has nothing to say. */
function notMerged({ run }: BoardTicket, { autoMerge }: State): string | null {
  const on = autoMerge?.auto_merge === "on" && !autoMerge.held;
  return on && run?.merge_wait ? `Not merged: ${run.merge_wait}.` : null;
}

/** What to look at on a ready ticket: its review's notes, or what its proof is short of. */
function flags(ticket: BoardTicket, state: State): string | null {
  const { review = null, ci = null } = ticket.run ?? {};
  if (review) {
    const notes = review.notes.length ? `Look at: ${review.notes.join("; ")}` : null;
    return [notes, notMerged(ticket, state)].filter(Boolean).join(". ") || null;
  }
  const checks = ci?.passed === false ? "Its checks failed" : "Its checks passed";
  const page = proofOf(state, ticket)?.page;
  const left = page?.reasons.filter((reason) => reason !== "no review verdict yet") ?? [];
  return [`${checks}, and nobody has reviewed it.`, ...left].join(" ");
}

function inReview(ticket: BoardTicket, state: State): Said {
  const actions = openPr(ticket);
  if (ticket.category !== "ready") {
    return said("In review", { because: plainText(state, reviewWait(ticket, state)), actions });
  }
  actions.push(...tryActions(ticket, state)); // last, so no button moves when its proof comes
  const failed = ticket.run?.ci?.passed === false;
  const because = flags(ticket, state);
  return said(failed ? "Its checks failed" : "Ready to try", {
    ...{ tag: ticket.run?.review ? null : "Not reviewed", tone: failed ? "problem" : "normal" },
    ...{ because: because && plainText(state, because), actions },
  });
}

const STANDS: Record<TicketState, (ticket: BoardTicket, state: State, now: number) => Said> = {
  new: () => said("New"), // never on the board
  awaiting_approval: waiting,
  needs_user: stopped,
  approved,
  running,
  in_review: inReview,
  merged: (ticket, state) =>
    said("Shipped", { actions: [...openPr(ticket), ...tryActions(ticket, state)] }),
};

/** What the ticket waits for the user for, as the engine lists it; undefined when it doesn't. */
export const waitsFor = ({ number }: BoardTicket, { board }: State): BoardWaiting | undefined =>
  board?.waiting.find((one) => one.number === number);

/** The buttons that do what is recommended, the first a ticket has being the one. */
const PRESSED: Record<Exclude<Press, "none">, TicketAction[]> = {
  ...{ change: ["change", "sendBack"], review_again: ["reviewAgain"], open_pr: ["openPr"] },
  ...{ try: ["tryIt"], resume: ["resume"] },
};

/** Whether a ticket that doesn't have the button for what is recommended gets it. */
function gains(action: TicketAction, { state, github }: BoardTicket): boolean {
  if (action === "resume") return state === "in_review";
  return action === "change" && state === "needs_user" && github === "open";
}

/**
 * One thing to press: the button for what iStack recommends stands out, where it stands, so that no
 * button changes places. One the ticket had no button for comes first.
 */
function pressed(said: Said, ticket: BoardTicket, state: State): Said {
  const press = waitsFor(ticket, state)?.press ?? null;
  const { actions } = said;
  if (press === null || actions.includes("undo")) return said;
  if (press === "none") return { ...said, main: null };
  const has = PRESSED[press].find((one) => actions.includes(one));
  if (has) return { ...said, main: has };
  const [first] = PRESSED[press];
  if (!first || !gains(first, ticket)) return said;
  return { ...said, actions: [first, ...actions], mainLabel: undefined, main: first };
}

export const stand = (ticket: BoardTicket, state: State, now: number): Said =>
  pressed(STANDS[ticket.state](ticket, state, now), ticket, state);
