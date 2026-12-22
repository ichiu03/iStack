// Where one ticket stands: the few words its card and its page say about it, and what the user may
// do with it now. One function per state of the conductor.
import type {
  BoardRun,
  BoardTicket,
  ReviewsState,
  StartView,
  TicketState,
} from "../../../engine/src/api.ts";
import { modelLine, plainText } from "./core-names.ts";
import { idOf, proofOf, type State } from "./core-state.ts";
import type { ActionButton, Card, TicketAction, TicketView } from "./view.ts";

type Said = Pick<Card, "line" | "tag" | "tone"> &
  Pick<TicketView, "because" | "latest" | "note"> & { actions: TicketAction[] };

const BUTTONS: Record<TicketAction, Pick<ActionButton, "label" | "key">> = {
  approve: { label: "Approve", key: "A" },
  sendBack: { label: "Send back", key: "S" },
  undo: { label: "Undo", key: "Z" },
  run: { label: "Start work", key: null },
  tryAgain: { label: "Try again", key: null },
  reviewAgain: { label: "Review again", key: null },
  openPr: { label: "Open pull request", key: null },
};

/** The buttons for `actions`, the first being the main one. */
export const buttons = (actions: TicketAction[]): ActionButton[] =>
  actions.map((action, i) => ({ action, ...BUTTONS[action], main: i === 0 }));

const said = (line: string, more: Partial<Said> = {}): Said => ({
  ...{ line, tag: null, tone: "normal" as const, because: null, latest: null, note: null },
  ...{ actions: [], ...more },
});

const openPr = ({ pr }: BoardTicket): TicketAction[] => (pr ? ["openPr"] : []);

const waiting = (ticket: BoardTicket) =>
  said(modelLine(ticket) ?? "Needs your yes", { actions: ["approve", "sendBack"] });

function stopped(ticket: BoardTicket, state: State, now: number): Said {
  const undo = state.sentBack?.id === idOf(ticket) && now < state.sentBack.until;
  const gone = ticket.github !== "open";
  const again: TicketAction[] = gone ? [] : ["tryAgain"];
  const review: TicketAction[] =
    ticket.pr && state.board?.reviews.state !== "off" ? ["reviewAgain"] : [];
  const why = plainText(state, ticket.reason ?? "It needs you.");
  return said("Stopped", {
    ...{ tag: "Stopped", tone: "problem", note: undo ? "Sent back." : null },
    because: gone ? `${why} Its issue is no longer open for work on GitHub.` : why,
    actions: [...(undo ? (["undo"] as const) : again), ...review, ...openPr(ticket)],
  });
}

const seconds = (n: number) => `${n} second${n === 1 ? "" : "s"}`;

const HELD: Record<Exclude<StartView["state"], "undo" | "starting">, string> = {
  slot: "Waiting for a free slot",
  daily_limit: "Waiting for tomorrow",
  retrying: "Trying again",
};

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
  return said(tag, { tag, because: start.why ?? `${tag}.`, actions: ["undo"] });
}

/** What the engine logs before the worker says anything, and what it logs for itself later. */
const OPENING = /^(?:pre-install:|run \S+: claude in|started:)/;
const INTERNAL = /^(?:stderr:|snapshot:)/;

/** The last thing the worker's log says, without its time; a tool call given JSON is only named. */
function latestLine(state: State, run: BoardRun | null): string {
  const lines = (run?.log_tail ?? [])
    .map((one) => one.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z?\s+/, ""))
    .filter((one) => one.trim() && !OPENING.test(one));
  const line = lines.findLast((one) => !INTERNAL.test(one));
  if (!line) return lines.length ? "Working" : "Getting started";
  return plainText(state, line.replace(/^> (\S+) \{["}].*$/, "Using $1"));
}

function running({ run }: BoardTicket, state: State): Said {
  const latest = latestLine(state, run);
  return said(latest, { tone: "live", latest });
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

/** What to look at on a ready ticket: its review's notes, or what its proof is short of. */
function flags(ticket: BoardTicket, state: State): string | null {
  const { review = null, ci = null } = ticket.run ?? {};
  if (review) return review.notes.length ? `Look at: ${review.notes.join("; ")}` : null;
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
  const failed = ticket.run?.ci?.passed === false;
  const because = flags(ticket, state);
  return said(failed ? "Its checks failed" : "Ready to check", {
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
  merged: (ticket) => said("Shipped", { actions: openPr(ticket) }),
};

export const stand = (ticket: BoardTicket, state: State, now: number): Said =>
  STANDS[ticket.state](ticket, state, now);
