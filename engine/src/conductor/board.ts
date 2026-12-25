// The board: everything the one-page window shows of the conductor's repo, read at once, each ticket
// with what it is for, its category and plain names (api.ts, Board).
import { stat } from "node:fs/promises";
import {
  type AgentTag,
  type Board,
  type BoardRun,
  type BoardTicket,
  type Category,
  type CopyQuestion,
  modelName,
  plainName,
  type ReviewsState,
  type Route,
  type RoutedTicket,
  type RunView,
  SHIPPED_SHOWN,
  type StartView,
  type TicketKey,
  type TicketState,
  ticketCategory,
} from "../api.ts";
import { tail } from "../lines.ts";
import { readRunLimits } from "../registry.ts";
import { ticketBrief } from "../review/markdown.ts";
import { BLOCK, plain } from "../review/plain.ts";
import { notUsual } from "../roles.ts";
import { roughOn } from "../rough/on-ticket.ts";
import { isAgain } from "./again.ts";
import { agentChoices, isSentBack, prOf, waitingOn } from "./approval.ts";
import { builtWords, unaskedWords } from "./autopilot.ts";
import { AS_RISKY } from "./clashes.ts";
import { clockTime } from "./clock-time.ts";
import { ticketDecisions } from "./decision-log.ts";
import { checkersView } from "./group.ts";
import {
  againView,
  foldedWords,
  lastLookView,
  lastTry,
  notStarted,
  reasonWords,
} from "./last-try.ts";
import { brokeMain, whyMerged } from "./merged-words.ts";
import type { AgentWork } from "./name-rows.ts";
import { shownTests } from "./named-tests.ts";
import { outsideView } from "./outside-review.ts";
import { planView } from "./plan.ts";
import { questionsView, waitsForUser } from "./questions.ts";
import { reviewWords } from "./review-words.ts";
import type { RoutingInput } from "./route.ts";
import type { TicketStore } from "./store.ts";
import { missedPick, tasteView } from "./taste.ts";
import { withoutPstack } from "./trivial.ts";
import { reviewsState, reviewView } from "./verdict.ts";

/**
 * The ticket's last run as the store has it, its log still to be read; null for one with no attempt. All
 * the store has of a ticket is read in one go, before any file is waited for: a run may end or be dropped
 * meanwhile, and half of what was and half of what is would show a ticket as it never stood.
 */
function lastRun(store: TicketStore, ticket: RoutedTicket): RunView | null {
  const { repo, number, state } = ticket;
  const attempt = store.attempts(repo, number).at(-1);
  if (!attempt) return null;
  const run = { ...ticket, attempt, log_tail: [] };
  if (state !== "in_review") return { ...run, review: null, review_wait: null };
  const review = reviewView(store, ticket);
  return { ...run, review, review_wait: store.reviewWait(repo, number) };
}

/** A running or in-review ticket's last run, with its review; null for one with no attempt. */
export async function runView(store: TicketStore, ticket: RoutedTicket): Promise<RunView | null> {
  const run = lastRun(store, ticket);
  return run && { ...run, log_tail: await tail(run.attempt.log) };
}

/** A pattern for any of `words`; for none, one that never matches. */
const escaped = (words: string[]) =>
  words.map((word) => word.replace(/[^\w-]/g, "\\$&")).join("|") || "(?!)";

/** Where a route's reason names a choice as `agent/key`: its agent may have left the registry since. */
const CHOSEN = /(?:→ |; fallback |reassigned by the user to )([\w.-]+)\//g;

const noLonger = (agent: string) => {
  const name = plainName(agent);
  return `${/^[AEIOU]/.test(name) ? "an" : "a"} ${name} model no longer listed`;
};

/**
 * The conductor's own words on a route with every agent and model named plainly: no
 * `claude-code/default`, also for those that have left the registry, as far as `route` names them.
 */
export function plainNames(
  text: string,
  route: Pick<Route, "agent" | "model" | "reason">,
  { table, unavailable }: RoutingInput,
): string {
  const past = [...route.reason.matchAll(CHOSEN)].flatMap(([, agent]) => agent ?? []);
  const listed = [...Object.keys(table.models), ...unavailable.keys()];
  const agents = escaped([...new Set([...listed, ...past, route.agent ?? []].flat())]);
  const models = Object.values(table.models).flatMap((of) => Object.values(of));
  const ids = escaped([...models, route.model ?? []].flat());
  const whole = (pattern: string) => new RegExp(`(?<![\\w/-])(?:${pattern})(?![\\w/-])`, "g");
  return (
    text
      // How explainRoute writes a model it can't find in the registry: this route's own.
      .replace(`${route.agent}/? (?)`, modelName(route.model ?? route.agent ?? ""))
      .replace(whole(`(?:${agents})/[\\w.-]+ \\(([^()\\s]+)\\)`), (_, id) => modelName(id))
      .replace(whole(`(${agents})/([\\w.-]+)`), (_, agent, key) => {
        const id = table.models[agent]?.[key];
        return id ? modelName(id) : noLonger(agent);
      })
      .replace(whole(ids), modelName)
      .replace(whole(agents), plainName)
  );
}

const APPROVED: readonly TicketState[] = ["approved", "running", "in_review", "merged"];

/** The body to show a ticket by: the one the user approved once they have, else the last synced. */
function bodyOf(store: TicketStore, { repo, number, state }: RoutedTicket): string | null {
  const now = store.body(repo, number);
  const approved = APPROVED.includes(state) && store.approvedBody(repo, number);
  if (!approved || approved.hash === now?.hash) return now?.text ?? null;
  return approved.text;
}

/** Where an approval that starts the work stands; null for a ticket with none queued. */
function startView(store: TicketStore, { repo, number }: TicketKey, now: Date): StartView | null {
  const start = store.start(repo, number);
  if (!start) return null;
  const { due_at: at, wait, why } = start;
  if (Date.parse(at) > now.getTime()) {
    if (!isAgain(store, { repo, number })) return { state: "undo", at, why: null };
    return { state: "retrying", at, why: `it starts again at ${clockTime(at)}` };
  }
  return { state: wait ?? "starting", at, why };
}

/**
 * Why the engine last left the ticket's reviewed PR unmerged, also while it is checked again for that; null for
 * another commit's reason.
 */
function mergeWait(store: TicketStore, ticket: TicketKey): string | null {
  const pr = prOf(store, ticket);
  const row = pr === null ? undefined : store.merge(ticket.repo, pr);
  if (row?.state !== "waiting") return null;
  const now = store.latestReview(ticket.repo, ticket.number)?.head;
  const again = row.why?.endsWith(AS_RISKY);
  return again || row.head === now ? row.why : null;
}

/** The run of a ticket on the board, as the store has it: see lastRun. */
function boardRun(
  store: TicketStore,
  ticket: RoutedTicket,
  reviews: ReviewsState["state"],
): BoardRun | null {
  const { repo, number, state } = ticket;
  if (state !== "running" && state !== "in_review") return null;
  const view = lastRun(store, ticket);
  if (!view) return null;
  const { attempt, log_tail, review } = view;
  const review_wait = view.review_wait && reviewWords(view.review_wait);
  const ci = state === "in_review" && reviews === "off" ? store.ciResult(repo, number) : null;
  const merge_wait = mergeWait(store, ticket);
  const cloud = store.cloudRun(attempt);
  return {
    ...{ attempt, log_tail, review, review_wait, merge_wait, model: modelName(attempt.model), ci },
    ...(cloud && { cloud }),
  };
}

/** The same with what its log says, and while it is running when it last said something. */
async function withLog(run: BoardRun, state: TicketState): Promise<BoardRun> {
  const log_tail = await tail(run.attempt.log);
  const heard = state === "running" ? await stat(run.attempt.log).catch(() => null) : null;
  return { ...run, log_tail, ...(heard && { last_word: heard.mtime.toISOString() }) };
}

/** Who builds and who reviews a ticket, or did, by the names they were given (BoardTicket). */
function agentsOf(store: TicketStore, { repo, number }: TicketKey) {
  const tag = (work: AgentWork | undefined, working: boolean): AgentTag | undefined => {
    const name = work && store.agentName(work);
    return name ? { name, working } : undefined;
  };
  const runs = store.attempts(repo, number);
  const building = runs.at(-1)?.ended_at === null;
  const built = building ? runs.at(-1) : runs.findLast((one) => one.outcome === "pr");
  const open = store.openReviews().find((one) => one.repo === repo && one.number === number);
  const last = store.latestReview(repo, number);
  const stands = last && !last.stale && last.verdict !== "error" ? last : undefined;
  return { builder: tag(built, building), reviewer: tag(open ?? stands, open !== undefined) };
}

/** Why a ticket waits for a new yes: though the last one covered its next tries, or as that started nothing. */
function againWhy(store: TicketStore, ticket: RoutedTicket, named: (text: string) => string) {
  const { repo, number, state } = ticket;
  const why = state === "awaiting_approval" && store.yes(repo, number)?.waits;
  if (why) return { yes_again: why };
  const back = notStarted(ticket);
  return back ? { not_started: named(back) } : {};
}

/** What it runs on, or is to run on, when that isn't the usual. */
function unusual({ route }: RoutedTicket, run: BoardRun | null, { usual }: RoutingInput) {
  const { model, effort } = run?.attempt ?? route ?? {};
  const said = model && effort && notUsual({ model, effort }, usual);
  return said ? { not_usual: said } : {};
}

/** Why it runs, or is to run, on the Mac after all. */
function notInCloud(store: TicketStore, { repo, number, state }: RoutedTicket) {
  const why = ["approved", "running"].includes(state) && store.cloudRefusal(repo, number);
  return why ? { not_cloud: why } : {};
}

/** What is left on this Mac of the ticket's runs that the user should know of. */
function leftOf(
  store: TicketStore,
  ticket: TicketKey,
): Pick<BoardTicket, "copies" | "not_deleted"> {
  const runs = store.attempts(ticket.repo, ticket.number);
  const asked = [
    ...store.keptCopies(ticket),
    ...[store.keptSaved(ticket) ?? []].flat().map((one) => ({ ...one, attempt: null })),
  ];
  const copies = asked.flatMap(({ attempt, what, print, choice }): CopyQuestion[] => {
    const path = runs.find((run) => run.attempt === attempt)?.worktree ?? null;
    if (choice === "keep" || (attempt !== null && !path)) return [];
    return [{ attempt, holds: what, print, path, going: choice === "delete" }];
  });
  const why = store.cleanupFailure(ticket);
  return { ...(copies.length && { copies }), ...(why && { not_deleted: why }) };
}

/** What every ticket on the board is read with. */
interface Reading {
  store: TicketStore;
  input: RoutingInput;
  reviews: ReviewsState["state"];
  /** `max_failed_attempts`; null when it can't be read. */
  most: number | null;
  now: Date;
}

/** What the user never okayed of a pull request: of iStack's merge of it, or before that of its plan. */
function unaskedOf(store: TicketStore, ticket: RoutedTicket): { unasked?: string } {
  const pr = prOf(store, ticket);
  if (pr === null) return {};
  if (HAS_WORK.includes(ticket.state)) return builtWords(store, ticket);
  if (ticket.state !== "merged" || brokeMain(store, ticket.repo, pr)) return {};
  const row = store.merge(ticket.repo, pr);
  return row?.state === "merged" ? unaskedWords(row.proof) : {};
}
/** Where a ticket's pull request is with the user, or on its way to them. */
const HAS_WORK: readonly TicketState[] = ["in_review", "needs_user"];

/**
 * Where a ticket is whose issue is no longer open work, for what is left of it on this Mac: with the user
 * while it asks about that, else with iStack, which goes on trying to delete it. Null when nothing is.
 */
function placeOfLeft({ github }: RoutedTicket, left: ReturnType<typeof leftOf>): Category | null {
  if (github === "open") return null;
  if (left.copies?.some(({ going }) => !going)) return "needs_yes";
  return left.copies || left.not_deleted ? "working" : null;
}

/**
 * One ticket as the board shows it; none for a `new` one, unless something is left of it (placeOfLeft).
 * It waits for nothing before its log.
 */
async function boardTicket(ticket: RoutedTicket, reading: Reading): Promise<BoardTicket[]> {
  const { store, input, reviews, most, now } = reading;
  const { state, route } = ticket;
  const run = boardRun(store, ticket, reviews);
  const { review = null, ci = null } = run ?? {};
  const left = leftOf(store, ticket);
  const body = bodyOf(store, ticket);
  const missed = missedPick(store, ticket);
  const asked = questionsView(store, ticket);
  const asks = waitsForUser(asked);
  const category =
    ticketCategory({ state, review, ci, reviews, missed, asks }) ?? placeOfLeft(ticket, left);
  if (!category) return [];
  const named = (text: string) => plain(route ? plainNames(text, route, input) : text, BLOCK, true);
  const waiting = state === "awaiting_approval" ? waitingOn(store, ticket, input) : null;
  const shown: BoardTicket = {
    ...ticket,
    title: plain(ticket.title),
    category,
    brief: ticketBrief(body),
    ...shownTests(body),
    model: route?.model ? modelName(route.model) : null,
    ...unusual(ticket, run, input),
    reason: route && named(reasonWords(store, { ...ticket, route })),
    waiting: waiting && { ...waiting, why: named(waiting.why) },
    start: startView(store, ticket, now),
    run,
    pr: prOf(store, ticket),
    ...(state === "merged" && whyMerged(store, ticket.repo, prOf(store, ticket))),
    ...lastTry(store, ticket),
    ...againView(store, ticket, most),
    ...againWhy(store, ticket, named),
    ...notInCloud(store, ticket),
    ...lastLookView(store, ticket),
    ...planView(store, ticket),
    ...tasteView(store, ticket),
    ...asked,
    ...ticketDecisions(store, ticket),
    ...checkersView(store, ticket),
    ...withoutPstack(store, ticket, prOf(store, ticket)),
    ...foldedWords(store, ticket),
    ...unaskedOf(store, ticket),
    ...outsideView(store, ticket),
    ...roughOn(store, ticket, body),
    ...(isSentBack(ticket) && { sent_back: true as const }),
    ...agentsOf(store, ticket),
    ...left,
  };
  return [run ? { ...shown, run: await withLog(run, state) } : shown];
}

/** The board without what of it waits for the user, which takes more than the store (page.ts). */
export type BoardTickets = Omit<Board, "waiting" | "ready">;

/** The repo's board as the store has it at `now`; `registryFile` says whether reviews are on. */
export async function readBoard(
  store: TicketStore,
  repo: string,
  input: RoutingInput,
  registryFile: string,
  now: Date,
): Promise<BoardTickets> {
  const reviews = await reviewsState(store, repo, registryFile);
  const limits = await readRunLimits(registryFile).catch(() => null);
  const most = limits?.max_failed_attempts ?? null;
  // From here on nothing is waited for until the store has been read (lastRun).
  const all = store.routedTickets().filter((ticket) => ticket.repo === repo);
  const merged = all.filter((ticket) => ticket.state === "merged");
  const last = new Set(
    merged.toSorted((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, SHIPPED_SHOWN),
  );
  const reading = { store, input, reviews: reviews.state, most, now };
  const tells = (ticket: TicketKey) => Object.keys(leftOf(store, ticket)).length > 0;
  const shown = all.filter((one) => one.state !== "merged" || last.has(one) || tells(one));
  const paused = reviews.state === "paused" && reviews.why;
  const left = store.left().flatMap((one) => (one.repo === repo ? [one.number] : []));
  const tickets = await Promise.all(shown.map((ticket) => boardTicket(ticket, reading)));
  return {
    repo,
    tickets: tickets.flat(),
    shipped: merged.length,
    choices: agentChoices(input).map((one) => ({ ...one, name: modelName(one.id) })),
    reviews: { ...reviews, why: paused ? reviewWords(paused) : reviews.why },
    ...(left.length && { left_conversations: left }),
  };
}
