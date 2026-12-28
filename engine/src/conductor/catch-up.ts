// The catch-up report (api.ts, CatchUp): what waits on the user, then what happened since they last
// read one, from the store and one look at GitHub for the PRs that wait on them. Plain code: no model
// is asked, so it costs nothing. `catchUp` makes one, for whoever asks: the window's route, or the
// engine by itself. See docs/architecture.md, "Catch-up report".
//
// Its order (what waits first, each with one pick, why and its risk, then what changed) follows Lauren
// Tan's `ketchup` skill, pstack 0.15.51 (MIT): https://github.com/cursor/plugins, pstack/skills/ketchup.
import { randomUUID } from "node:crypto";
import {
  type Attempt,
  type AutoMergeSetting,
  type BoardTicket,
  type CatchUp,
  type CatchUpAnswer,
  type CatchUpMerged,
  type CatchUpReady,
  type CatchUpReason,
  type CatchUpRough,
  type CatchUpSetback,
  type CatchUpShipped,
  type CatchUpSpent,
  type CatchUpTicket,
  type CatchUpWaiting,
  modelName,
  type PaidBy,
  type RoutedTicket,
  type RunOutcome,
  type TicketKey,
} from "../api.ts";
import type { Gh } from "../gh.ts";
import { readCostKinds } from "../registry.ts";
import { ciFailed, staysUndone } from "../review/done-check.ts";
import { BLOCK, plain } from "../review/plain.ts";
import { CLASH } from "../review/result.ts";
import { readAutoMerge } from "../settings.ts";
import { prOf } from "./approval.ts";
import { autopilotMerges, unaskedWords } from "./autopilot.ts";
import { type BoardTickets, plainNames, readBoard } from "./board.ts";
import {
  byUrgency,
  COPY,
  checkPick,
  closeFirst,
  hasPick,
  isForeign,
  isToLookAt,
  isUnproven,
  type Known,
  labelPick,
  MERGE,
  mainPick,
  notReady,
  outsideOf,
  pickOf,
  planWaits,
  resumePick,
  sentence,
  ticketPick,
  todoFor,
  unproven,
  WHAT,
  waitsBehind,
  YOUR_PICK,
} from "./catch-up-picks.ts";
import type { Basis, Made, Move, Payer, Whose } from "./catch-up-rows.ts";
import { changesChecks, checkNotes } from "./check-lines.ts";
import { CONFLICTS, leftOpenBy, NO_CHECKS, ONLY_GITHUB, settlesItself } from "./clashes.ts";
import { clockTime } from "./clock-time.ts";
import { NEVER_FITS, type StartLimits, spentToday, startLimits } from "./dispatch.ts";
import { ghProblem } from "./gh-problem.ts";
import {
  blockedWords,
  CANT_DO,
  causeOf,
  plainWhy,
  secretPr,
  UNSAID,
  workWords,
} from "./last-try.ts";
import { firstSentences, lastWords } from "./last-words.ts";
import { type LiveReads, liveReads } from "./live-reads.ts";
import type { MergeRow } from "./merge-rows.ts";
import { brokeMain, whyMerged } from "./merged-words.ts";
import {
  autoMergeSetting,
  EDITED,
  GOING_IN,
  goesElsewhere,
  MISSED,
  type Readiness,
  readiness,
  SETTLE_MS,
  WORKING_IT_OUT,
  waitsForLabel,
  whyNot,
  withdrawn,
} from "./merges.ts";
import { outsiderOf } from "./outside-review.ts";
import { CHANGED, LABEL_WHY } from "./pr-waits.ts";
import { noHome, noPaths } from "./review-words.ts";
import { riskyWords } from "./risky.ts";
import { type RoutingInput, routingInput } from "./route.ts";
import { findSecret } from "./secrets.ts";
import { openStore, type TicketStore } from "./store.ts";
import { checksOff, heldByChecks, isHeldByChecks } from "./switched-off.ts";
import { isOpen, tasteView } from "./taste.ts";
import { withoutPstack } from "./trivial.ts";
import { heldAs, mainStands } from "./undo-words.ts";
import { fixesAsked } from "./verdict.ts";

export interface CatchUpDeps {
  repo: string;
  gh: Gh;
  input: RoutingInput;
  registryFile: string;
  settingsFile: string;
  now: () => Date;
  /** How long to wait for GitHub in all; GITHUB_MS by default. */
  githubMs?: number;
  /** Where what GitHub showed is kept, for the page to go by too. */
  seen?: LiveReads;
}

/** How long a report waits for GitHub: less as the app quits. */
const GITHUB_MS: Record<CatchUpReason, number> = {
  ...{ requested: 30_000, night_end: 30_000, session_end: 5_000 },
};
const NO_SETTINGS =
  "The project's settings (agents.yaml) couldn't be read, so its daily limit isn't shown.";
const NOT_READ = "GitHub couldn't be read in time, so some of this is as iStack last saw it.";

/** The agent and model a text may name besides the registry's, which they may have left. */
type Named = Parameters<typeof plainNames>[1];

/**
 * What iStack or a run said, such as why a run failed, for the user: agents and models named plainly,
 * no path of this Mac, and gh's errors in words. Not for text from GitHub, such as a title: it is
 * public, and may name such things.
 */
function told(text: string, input: RoutingInput, of?: Named): string {
  if (text.startsWith("Command failed")) return ghProblem(new Error(text)).why;
  // Left whole, for `scrub` to hide: cut short, a secret may no longer look like one.
  if (findSecret(text)) return text;
  return plain(hidden(text, input, of), BLOCK);
}

/** The text with agents and models named plainly and no path of this Mac: before it is ever cut short. */
const hidden = (text: string, input: RoutingInput, of: Named = NOBODY): string =>
  noPaths(plainNames(noHome(text), of, input));

const NOBODY: Named = { agent: null, model: null, reason: "" };

/** How much of an agent's last words is told; and of what it says is wrong with its ticket. */
const SAID = { sentences: 3, characters: 320 };
const PROBLEM = { sentences: 10, characters: 800 };

/** An agent's own words for the user: the first of them, or all for `scrub` to hide. */
function quoted(words: string, input: RoutingInput, of: Named, most = SAID): string {
  if (findSecret(words)) return words;
  const all = plain(hidden(words, input, of), BLOCK, true);
  return firstSentences(all, most.sentences, most.characters);
}

/** Any text for the user: nothing that looks like a secret, nor this Mac's home folder. */
function scrub(text: string): string {
  const secret = findSecret(text);
  if (secret) return `(hidden: it holds what looks like ${secret})`;
  return noHome(text);
}

/** `scrub` on all of a report's text but its links. */
export const scrubbed = <T>(report: T): T =>
  JSON.parse(JSON.stringify(report), (name, value) =>
    typeof value === "string" && !name.endsWith("link") ? scrub(value) : value,
  );

const count = (n: number, one: string, more = `${one}s`) =>
  n ? [`${n} ${n === 1 ? one : more}`] : [];

/** Everything the report's parts are read with, once GitHub has been. */
interface Reading {
  store: TicketStore;
  input: RoutingInput;
  board: BoardTickets;
  tickets: RoutedTicket[];
  since: string | null;
  until: string;
  auto: AutoMergeSetting;
  /** Null when the project's settings can't be read. */
  limits: StartLimits | null;
  /** The last words of the agents whose last run opened no PR, by the run's log. */
  words: Map<string, string>;
  /** What GitHub showed of the PRs that may wait on the user, by ticket. */
  live: Map<number, Readiness>;
  /** Those it hasn't been asked about yet. */
  asking: ReadonlySet<number>;
  /** Every change of state there has been. */
  moves: Move[];
}

const prLink = (repo: string, pr: number) => `https://github.com/${repo}/pull/${pr}`;

function about(
  store: TicketStore,
  ticket: Pick<RoutedTicket, "repo" | "number" | "title" | "state">,
): CatchUpTicket {
  const { repo, number, title } = ticket;
  const taste = tasteView(store, ticket).taste?.filter(isOpen) ?? [];
  const pr = secretPr(store, { repo, number }) ?? prOf(store, { repo, number });
  const site = `https://github.com/${repo}`;
  return {
    ...{ number, title: plain(title), link: `${site}/issues/${number}` },
    ...{ pr, pr_link: pr === null ? null : prLink(repo, pr) },
    ...(taste.length && { taste }),
    ...withoutPstack(store, ticket, pr),
  };
}

/**
 * What the engine merged a PR by, if it did. The review watch may have seen it merged `at` a time
 * before the engine settled the merge it asked for: soon enough after, it is that one.
 */
function proofOf(store: TicketStore, repo: string, pr: number | null, at: string) {
  const row = pr === null ? undefined : store.merge(repo, pr);
  if (!row || row.state === "waiting") return null;
  const soon = Date.parse(at) - Date.parse(row.claimed_at ?? "") <= SETTLE_MS;
  return row.state === "merged" || soon ? row.proof : null;
}

/**
 * The tickets merged in the period: by the engine, with what it went by, and by the user. One whose
 * merge broke main or was undone since isn't, nor twice when it was merged again.
 */
function shipped({ store, board, tickets, since, until }: Reading) {
  const merged: CatchUpMerged[] = [];
  const byUser: CatchUpShipped[] = [];
  const moves = store.moves(board.repo, since, until).filter((one) => one.state === "merged");
  const last = new Map(moves.map(({ number, at }) => [number, at]));
  for (const { number, at } of moves) {
    const ticket = tickets.find((one) => one.number === number);
    if (ticket?.state !== "merged" || last.get(number) !== at) continue;
    const entry = { ...about(store, ticket), at };
    const { pr } = entry;
    if (pr !== null && brokeMain(store, board.repo, pr)) continue; // the report says that instead
    const proof = proofOf(store, board.repo, pr, at);
    const words = { ...whyMerged(store, board.repo, pr), ...unaskedWords(proof) };
    if (proof) merged.push({ ...entry, risk: ticket.risk, ...proof, ...words });
    else byUser.push(entry);
  }
  return { merged, shipped: byUser };
}

/** The reason a ticket came to the user in iStack's own words, and apart, what the reviewer said. */
const apart = (store: TicketStore, ticket: BoardTicket) =>
  blockedWords(store, ticket) ?? {
    own: ticket.reason ?? "it was sent to you, with no reason kept",
    found: null,
  };

/**
 * Why a ticket was sent to the user, which dropped its route: its last run still names its agent. What
 * a reviewer or its agent said is apart from what iStack says.
 */
function whyStopped({ store, input }: Reading, ticket: BoardTicket, run: Attempt | undefined) {
  const { agent = null, model = null } = store.attempts(ticket.repo, ticket.number).at(-1) ?? {};
  const { own, found } = apart(store, ticket);
  const last = triedWhy(store, ticket, run);
  // Its reason already says what its last try did, when that is why it came back.
  const why = [own, last?.replace(own, "").trim()].filter(Boolean).join(" ");
  const of = { agent, model, reason: ticket.route?.reason ?? "" };
  return { why: told(why, input, of), reviewer_said: found ? quoted(found, input, of) : null };
}

/** Why a ticket's last try ended, in iStack's words alone: what its agent said of the ticket is apart. */
function triedWhy(store: TicketStore, { last_try }: BoardTicket, run: Attempt | undefined) {
  if (run?.outcome !== "ticket_problem") return last_try?.why ?? null;
  const unsaid = UNSAID.test(run.reason ?? "") && "iStack couldn't read why.";
  return [CANT_DO, unsaid, workWords(store, run)].filter(Boolean).join(" ");
}

/** What the agent of a run that opened no PR said last, or of its ticket, for the user. */
function saidBy({ words, input }: Reading, run: Attempt | undefined): string | null {
  if (!run) return null;
  const of = { agent: run.agent, model: run.model, reason: "" };
  // What a last look found is kept as its reason; it is the agent's own words all the same.
  if (run.outcome === "looked") return run.reason && quoted(run.reason, input, of, PROBLEM);
  const problem = run.outcome === "ticket_problem" ? (run.reason ?? "") : null;
  if (problem !== null) return UNSAID.test(problem) ? null : quoted(problem, input, of, PROBLEM);
  const said = words.get(run.log);
  return said ? quoted(said, input, of) : null;
}

const FAILED: readonly RunOutcome[] = [
  ...(["failed", "killed", "orphaned", "unstarted", "outside", "unplanned"] as const),
];

/** The runs that ended in the period, oldest first, each with its ticket. */
function ended({
  store,
  tickets,
  since,
  until,
}: Pick<Reading, "store" | "tickets" | "since" | "until">) {
  const runs = tickets.flatMap((ticket) =>
    store.attempts(ticket.repo, ticket.number).flatMap((run) => {
      const at = run.ended_at;
      return at && at > (since ?? "") && at <= until ? [{ ticket, run, at }] : [];
    }),
  );
  return runs.sort((a, b) => a.at.localeCompare(b.at));
}

/**
 * Why a run failed, as the board says it; `told` for a reason the engine doesn't write itself. Its
 * ticket's route, which may be gone or another by now, only adds names.
 */
function whyFailed(run: Attempt, { route }: RoutedTicket, input: RoutingInput): string {
  const { agent, model, reason } = run;
  const plainly = plainWhy(reason);
  if (plainly) return plainly;
  const why = reason ?? "it ended without saying why";
  return told(why, input, { agent, model, reason: route?.reason ?? "" });
}

/**
 * Whether a ticket's PR is finished and the user's to look at: once the store says so, for as long as it
 * is open, since nothing else is done about what GitHub shows of it later, such as CI failing.
 */
function finished(ticket: BoardTicket, live: Readiness | undefined): boolean {
  if (ticket.state !== "in_review" || (live && live.state !== "OPEN")) return false;
  // With reviews off no review makes it done: CI's result does (ticketCategory).
  return ticket.category === "ready" || (!ticket.run?.ci && live?.page.done === true);
}

const NEXT = "It passed everything: iStack merges it next.";
const ASKED = "iStack asked GitHub to merge it and is waiting for the answer.";
/** Why a PR isn't merged yet when the engine is on it, so there is nothing for the user to do. */
const ON_IT: readonly string[] = [NEXT, ASKED];
/** Whether autopilot would merge this ticket's PR, but for the ticket having changed on GitHub. */
const edited = ({ store, live }: Reading, ticket: BoardTicket) =>
  live.get(ticket.number)?.edited === true && autopilotMerges(store, ticket);

/** What GitHub showed of the PRs, with why each isn't merged as things are set now. */
function letIn(
  store: TicketStore,
  { auto_merge }: AutoMergeSetting,
  { live, asking }: Pick<Reading, "live" | "asking">,
  repo: string,
): Pick<Reading, "live" | "asking"> {
  const by = (number: number) => auto_merge !== "on" && autopilotMerges(store, { repo, number });
  const now = [...live].map(([number, one]): [number, Readiness] => [
    number,
    { ...one, why: whyNot(one, by(number) ? "autopilot" : "setting") },
  ]);
  return { live: new Map(now), asking };
}

/** Whether the engine may merge this ticket's PR: the user's setting says so, or autopilot covers it. */
const mayMerge = (reading: Reading, ticket: BoardTicket) =>
  reading.auto.auto_merge === "on" ||
  (autopilotMerges(reading.store, ticket) && !edited(reading, ticket));
/** Whether it merges it by itself now, so that a clash is its to sort out and not the user's. */
const merges = (reading: Reading, ticket: BoardTicket) =>
  mayMerge(reading, ticket) && !reading.auto.held;
const onIt = (reading: Reading, ticket: BoardTicket, said: string) =>
  ON_IT.includes(said) || (merges(reading, ticket) && passes(said));

/** What GitHub said when it turned a merge down, which iStack asks for again by itself. */
const TURNED_DOWN = "iStack asked GitHub to merge it, but it didn't: ";
/** Whether what holds a merge up is soon over with nobody doing anything, while iStack merges. */
const passes = (said: string) =>
  !isHeldByChecks(said) &&
  (settlesItself(said) || said.includes(WORKING_IT_OUT) || said.startsWith(TURNED_DOWN));

/** What came of asking GitHub to merge a PR at its reviewed head, if it was and it hasn't merged it. */
function asked(row: MergeRow | undefined): string | null {
  if (row?.state === "merging") return ASKED;
  if (row?.state !== "waiting" || !row.claimed_at) return null;
  return `${TURNED_DOWN}${row.why}. iStack tries again at ${clockTime(row.next_at)}.`;
}

/** Why the engine hasn't merged a PR while it may: what GitHub shows, else what it last kept. */
function stuck(reading: Reading, ticket: BoardTicket, row: MergeRow | undefined): string {
  const now = reading.live.get(ticket.number);
  // What came of asking GitHub is told as that, not as why it wasn't asked.
  const kept = row?.claimed_at ? null : row?.why;
  // Of that one GitHub shows nothing.
  const going = kept === GOING_IN ? kept : null;
  const live = now ? (now.why ?? going) : (withdrawn(ticket.github) ?? kept ?? null);
  const why = andChecks(reading, ticket, live);
  if (why) return `Not merged: ${why}.`;
  return asked(row) ?? (now ? NEXT : "iStack hasn't checked it on GitHub yet.");
}

/** What the user should know before they merge a PR themselves: more risk than its ticket says, or newer code. */
function warnings(live: Readiness | undefined, one_way = live?.one_way): string[] {
  const { moved } = live?.latest ?? {};
  const all = [
    one_way && `it can't be undone (${one_way})`,
    live?.unsafe ?? live?.risk.raised,
    moved && `since it was checked, ${moved}`,
  ].filter(Boolean);
  return all.length ? [`Look closely: ${all.join("; ")}.`] : [];
}

/** Why a PR that needs the user's label isn't merged: the label, once no clash is the engine's to settle. */
function unlabelled(reading: Reading, ticket: BoardTicket): string {
  const live = reading.live.get(ticket.number);
  const why = live?.why ?? mergeRow(reading, ticket)?.why ?? LABEL_WHY;
  const stays = settlesItself(why) && !merges(reading, ticket);
  return `Not merged: ${andChecks(reading, ticket, stays ? (live?.label_why ?? LABEL_WHY) : why)}.`;
}

/** A PR's own reason for not being merged, then that nothing is for a check that is switched off or that
 * GitHub couldn't tell about; null for neither. */
function andChecks(reading: Reading, ticket: BoardTicket, own: string | null): string | null {
  const off = merges(reading, ticket) ? checksOff(reading.store, reading.board.repo) : null;
  if (!off) return own;
  const isSame = !off.off.length && own === off.unread?.why; // GitHub can't be read, for either
  const others = own && isHeldByChecks(own) ? null : own; // kept when they were first seen off
  return [others, !isSame && heldByChecks(off)].filter(Boolean).join("; and ") || null;
}

const OFF = "Merging by itself is off, so it waits for you to merge it.";

/** Why the engine may not merge a PR, and what the user should know before they do. */
function notMine(reading: Reading, ticket: BoardTicket): string {
  const why = edited(reading, ticket) ? `Not merged: ${EDITED}.` : OFF;
  return [why, ...warnings(reading.live.get(ticket.number))].join(" ");
}

/** Why a PR that is ready for the user isn't merged. */
function notMerged(reading: Reading, ticket: BoardTicket, label: boolean): string {
  const { auto } = reading;
  const row = mergeRow(reading, ticket);
  if (row?.state !== "merging") {
    if (label) return unlabelled(reading, ticket);
    if (!mayMerge(reading, ticket)) return notMine(reading, ticket);
    if (auto.held) return auto.held;
  }
  return asked(row?.state === "merging" ? row : undefined) ?? stuck(reading, ticket, row);
}

/** What the engine last kept of merging a PR, if it is about the commit GitHub shows, or reviewed. */
function mergeRow({ store, board, live }: Reading, { number, pr }: BoardTicket) {
  const row = pr === null ? undefined : store.merge(board.repo, pr);
  const head = live.get(number)?.page.pr.head ?? store.latestReview(board.repo, number)?.head;
  return row?.head === head ? row : undefined;
}

/** CI on a finished PR's head: as GitHub shows it, or as it last was. */
function ciWord({ run }: BoardTicket, live: Readiness | undefined): string {
  if (!live) return `CI ${run?.ci?.passed ? "passed" : "failed"} when iStack last looked`;
  const { ci } = live.page;
  if (ci.state === "success") return "CI passed";
  return ci.state === "failure" ? ciFailed(ci) : "CI hasn't finished";
}

/** The done check's flag on a done criterion, as a review's notes keep it. */
const UNPROVEN_NOTE = /^C\d+ is (?:unproven|inconclusive|unmet): /;

/**
 * How a PR that passed was checked: by what GitHub shows, else by the notes the done check last left.
 * The ticket in the window says the same (`checked` in app/src/window/core-finished.ts).
 */
function checked({ run, brief }: BoardTicket, live: Readiness | undefined): string {
  const last = live ? "" : " when iStack last looked";
  const open = live
    ? live.page.criteria.filter((one) => one.status !== "proven")
    : (run?.review?.notes ?? []).filter((note) => UNPROVEN_NOTE.test(note));
  if (!open.length) return `Its checks and its review passed${last}.`;
  const all = (live?.page.criteria ?? brief.done).length;
  const what = all > 1 ? `${open.length} of ${all} parts of the definition` : "its definition";
  const verb = `${live ? "is" : "was"}n't`;
  const verbs = `${live ? "are" : "were"}n't`;
  return `Its review passed, but ${what} of done ${open.length > 1 ? verbs : verb} proven${last}.`;
}

/** Why a finished PR is the user's to look at. */
function whyCheck(
  { store, board }: Reading,
  ticket: BoardTicket,
  live: Readiness | undefined,
): string {
  const { repo, number, run } = ticket;
  // While reviews are on, CI's result isn't kept, and only the done check finishes a PR.
  if (live ? live.page.done : run?.review?.done || !run?.ci) {
    return checked(ticket, live);
  }
  const review = store.latestReview(repo, number);
  const head = live?.page.pr.head ?? run?.ci?.head;
  const ci = ciWord(ticket, live);
  if (review?.head === head && !review?.stale)
    return `${ci}. The final check passed it, but it isn't ready yet.`;
  return board.reviews.state === "off"
    ? `${ci}. Nobody reviewed it: automatic reviews are off.`
    : `${ci}. New commits came in after its review.`;
}

/** The done check's flag on a PR that waits for the label, as a review's notes keep it. */
const LABEL_NOTE = /^needs your test approval:/;

/**
 * Whether a finished PR GitHub couldn't be asked about waits for the label: by the engine's last look at
 * merging it, else at whether it is done. A clash is said before the label is, so it tells nothing.
 */
function waitedForLabel(reading: Reading, ticket: BoardTicket): boolean {
  const last = mergeRow(reading, ticket)?.why;
  if (last && !settlesItself(last)) return waitsForLabel(last);
  return (ticket.run?.review?.notes ?? []).some((note) => LABEL_NOTE.test(note));
}

/** What every ticket that waits has, whatever for. */
function entryOf({ store }: Reading, ticket: BoardTicket) {
  const { goal } = ticket.brief;
  return {
    ...about(store, ticket),
    ...{ risk: ticket.risk, goal: goal && firstSentences(noHome(goal), 1, 200) },
    ...{ at: null, why: null, said: null, reviewer_said: null, notes: [], not_merged: null },
  };
}

/** A ticket's risk: once GitHub was read for its PR, by its label and its files as they are now. */
const riskNow = ({ risk }: BoardTicket, live: Readiness | undefined): string | null =>
  live ? live.risk.level : risk;

/** Whose a PR is once what holds it up for now is over, which `not_merged` leaves out; or "". */
function afterThat(
  not_merged: string,
  label: boolean,
  risk: string | null,
  one_way: string | null,
) {
  if (!passes(not_merged)) return "";
  const theirs = one_way !== null || (risk !== "low" && risk !== "medium");
  const merge = theirs ? "waits for you to merge it" : "";
  const needs = [label && "needs your tests-approved label", merge].filter(Boolean).join(", then ");
  return needs && ` After that it ${needs}.`;
}

/**
 * What a finished PR's checks found wanting or flagged, and whether it waits for the label: as GitHub
 * shows them, else by the engine's last look, at merging it or at whether it is done.
 */
function flags(reading: Reading, ticket: BoardTicket) {
  const now = reading.live.get(ticket.number);
  if (now) {
    const { reasons, flags, ...page } = now.page;
    return { notes: [...reasons, ...flags, ...checkNotes(page)], label: now.label };
  }
  return { notes: ticket.run?.review?.notes ?? [], label: waitedForLabel(reading, ticket) };
}

const ONLY_YOU = "Only you can add the tests-approved label.";

const SETTLES =
  "It clashes with what has merged since: its agent settles that next, in the same PR";

/**
 * What clashes with a finished PR, by what GitHub shows, else by the engine's last look: its own
 * conflicts, or a pull request nobody works on any more; and whether its agent settles that, which it
 * does only of conflicts with the default branch that git finds too, while reviews are on.
 */
function clashOf(reading: Reading, ticket: BoardTicket) {
  const now = reading.live.get(ticket.number);
  const why = (now ?? mergeRow(reading, ticket))?.why ?? "";
  const conflicts = now ? now.conflicts && !settlesItself(why) : why === CONFLICTS;
  const left = leftOpenBy(why) ?? leftOpenBy(now ? null : (ticket.run?.review_wait ?? null));
  const nothing = ticket.run?.review_wait === ONLY_GITHUB;
  const agents = reading.board.reviews.state === "on" && !goesElsewhere(why) && !nothing;
  return { left, conflicts, settled: conflicts && !left && agents };
}

/** What iStack does about one whose agent settles it. */
function settling(reading: Reading, ticket: BoardTicket): string {
  const wait = ticket.run?.review_wait;
  return wait ? `${SETTLES}. Waiting: ${told(wait, reading.input)}.` : `${SETTLES}.`;
}

/** A ticket whose PR is finished: for the user to check or to label, or to try as iStack goes on with it. */
function toCheck(reading: Reading, ticket: BoardTicket): CatchUpWaiting | CatchUpReady {
  const now = reading.live.get(ticket.number);
  const { notes, label } = flags(reading, ticket);
  const not_merged = notMerged(reading, ticket, label);
  const passed = whyCheck(reading, ticket, now);
  const risk = riskNow(ticket, now);
  const one_way = now?.one_way ?? keptOneWay(reading, ticket);
  if (clashOf(reading, ticket).settled) {
    const next = settling(reading, ticket);
    return { ...about(reading.store, ticket), risk, why: passed, next, notes };
  }
  if (onIt(reading, ticket, not_merged)) {
    const next = `${not_merged}${afterThat(not_merged, label, risk, one_way)}`;
    return { ...about(reading.store, ticket), risk, why: passed, next, notes };
  }
  const kind = label ? ("label" as const) : ("check" as const);
  const asking = reading.asking.has(ticket.number);
  const entry = {
    ...{ ...entryOf(reading, ticket), for: kind, what: WHAT[kind], risk },
    ...{ notes, not_merged, todo: todoFor(kind, ticket.github) },
    risky: riskyWords({ now, risk, one_way, asking }),
  };
  if (!label) {
    const first = mergesFirst(reading, now);
    const may = merges(reading, ticket);
    const off = may ? checksOff(reading.store, reading.board.repo) : null;
    const recommended = checkPick({ now, passed, one_way, merges: may, first, off, asking });
    return { ...entry, ...notReady(recommended, now?.alone), recommended, why: passed };
  }
  const tests = changesChecks(now?.page.checks);
  const says = now ? `${tests ? "It changes tests or checks: the" : "The"} ${ASKS}.` : GUARD_ASKED;
  return { ...entry, recommended: labelPick(one_way, tests), why: `${says} ${ONLY_YOU}` };
}

/** Whether a PR waits for another that is one to merge itself: opened earlier, so this ends. */
function mergesFirst(reading: Reading, now: Readiness | undefined): boolean {
  const number = waitsBehind(now?.why ?? null);
  const ticket = reading.board.tickets.find((one) => one.number === number);
  const one = ticket && yours(reading, ticket);
  return one !== undefined && one !== null && "for" in one && one.recommended.pick === MERGE;
}

/** Why a PR can't be undone, as was found the last time it was looked at. */
const keptOneWay = ({ store, board }: Reading, { pr }: BoardTicket) =>
  pr === null ? null : store.oneWay(board.repo, pr);

/** What is known of any PR that waits for the label. */
const ASKS = "test-change guard asks for your yes";
const GUARD_ASKED = "The test-change guard asked for your yes when iStack last looked.";

/** Whether a PR in review can't go on until the user resumes automatic reviews. */
function held({ board, live }: Reading, { number, state, run }: BoardTicket): boolean {
  const open = (live.get(number)?.state ?? "OPEN") === "OPEN";
  return board.reviews.state === "paused" && state === "in_review" && open && !run?.review;
}

/** Why automatic reviews are paused. */
const pausedWhy = ({ board, input }: Reading) =>
  told(board.reviews.why ?? "no reason was kept", input);

/** Whether Alfred's draft of the ticket as it should read, after what that run said of it, waits for a yes. */
const hasCorrected = ({ store, board }: Reading, run: Attempt | undefined): boolean =>
  store
    .problems(board.repo)
    .some(
      ({ number, attempt, n, state }) =>
        n === 0 && state === "ready" && number === run?.number && attempt === run.attempt,
    );

/** What the rules for a pick go by (catch-up-picks.ts). */
function known(reading: Reading, ticket: BoardTicket, run: Attempt | undefined): Known {
  const { input, limits, words } = reading;
  const off = input.unavailable.get(ticket.route?.agent ?? "");
  return {
    ...{ risk: ticket.risk, withdrawn: withdrawn(ticket.github) },
    agentOff: off ? told(off, input) : null,
    reason: ticket.route?.reason ?? "",
    ...{ cause: run ? causeOf(run) : null, said: words.has(run?.log ?? "") },
    ...{ corrected: hasCorrected(reading, run) },
    clashes: (run && causeOf(run)) !== "user" && stillClashes(reading, ticket),
    one_way: reading.live.get(ticket.number)?.one_way ?? keptOneWay(reading, ticket),
    mostFailures: limits?.max_failed_attempts ?? null,
  };
}

/** Whether its agent was last asked to settle a clash of its PR, which GitHub doesn't say is gone. */
function stillClashes({ store, live }: Reading, { repo, number }: BoardTicket): boolean {
  const last = store.latestReview(repo, number);
  return last?.adapter === CLASH && !last.stale && live.get(number)?.conflicts !== false;
}

/** When a ticket came to the state it is in. */
const cameAt = ({ moves }: Reading, { number, state }: BoardTicket) =>
  moves.findLast((one) => one.number === number && one.state === state)?.at ?? null;

/** What the ticket's review asked to be fixed, if a yes to it starts those fixes. */
function fixOf({ store }: Reading, { repo, number, last_try }: BoardTicket): string | null {
  const fix = last_try ? null : store.pendingFix(repo, number);
  return fix && sentence(fixesAsked(fix.review));
}

/**
 * Why a ticket that waits for a yes does: how its last try ended, and why no next one started by itself,
 * or after the user's last yes.
 */
function whyYes(
  store: TicketStore,
  ticket: BoardTicket,
  run: Attempt | undefined,
  fix: string | null,
) {
  const { yes_again, not_started } = ticket;
  const alone = yes_again && `It didn't go on by itself: ${yes_again}.`;
  const back = not_started && `It didn't start after your yes: ${not_started}.`;
  return [triedWhy(store, ticket, run) ?? fix, alone, back].filter(Boolean).join(" ") || null;
}

/** What a yes to a ticket is to: another try, its plan, the fixes its review asked for, or its start. */
function yesTo(ticket: BoardTicket, fix: string | null) {
  if (hasPick(ticket, "queued")) return "pick";
  if (ticket.last_try) return ticket.last_try.saved ? "saved" : "again";
  if (planWaits(ticket)) return "plan";
  return fix ? "fix" : "yes";
}
const TODO_OF = {
  ...({ saved: "again", again: "again", plan: "plan", fix: "yes", yes: "yes" } as const),
  pick: "pick",
} as const;

/** A ticket that waits for a yes, to start or to go on. */
function toStart(reading: Reading, ticket: BoardTicket): CatchUpWaiting {
  const { last_try } = ticket;
  const run = last_try && reading.store.lastAttempt(ticket.repo, ticket.number);
  const fix = fixOf(reading, ticket);
  const kind = yesTo(ticket, fix);
  return {
    ...{ ...entryOf(reading, ticket), for: "yes", at: cameAt(reading, ticket) },
    ...{ what: WHAT[kind], todo: todoFor(TODO_OF[kind], ticket.github) },
    recommended: ticketPick("yes", ticket, known(reading, ticket, run), fix),
    ...{ why: whyYes(reading.store, ticket, run, fix), said: saidBy(reading, run) },
    ...(last_try && { again: true }),
  };
}

/**
 * What a ticket that stopped waits for, more closely: an answer, a yes to Alfred's corrected one, a look at
 * what isn't proven, an issue of the user's own, or null.
 */
function stoppedFor({ sent_back, last_try }: BoardTicket, known: Known) {
  if (sent_back) return null;
  if (isForeign(known.reason)) return "foreign";
  const outside = outsideOf(known.reason);
  if (outside) return outside;
  if (last_try?.outcome === "ticket_problem") {
    if (last_try.changed) return null;
    return known.corrected ? "corrected" : "problem";
  }
  if (known.clashes) return "clash_stuck";
  return isToLookAt(known.reason) ? "unproven" : null;
}

/** The ones of those that are said to be so, and not only that work on it stopped. */
const OWN = ["problem", "corrected", "unanswered", "words_only"] as const;
const isOwn = (more: string | null): more is (typeof OWN)[number] =>
  OWN.some((one) => one === more);

/** A ticket that is with the user: it stopped, or they sent it back. */
function withUser(reading: Reading, ticket: BoardTicket): CatchUpWaiting {
  const kind = ticket.sent_back ? "sent_back" : "stopped";
  const run = ticket.last_try && reading.store.lastAttempt(ticket.repo, ticket.number);
  const live = reading.live.get(ticket.number);
  const by = known(reading, ticket, run);
  const more = stoppedFor(ticket, by);
  const what = WHAT[isOwn(more) ? more : kind];
  return {
    ...{ ...entryOf(reading, ticket), for: kind, at: cameAt(reading, ticket) },
    ...{ what, todo: todoFor(more ?? kind, ticket.github) },
    recommended: ticketPick(kind, ticket, by, null),
    ...(!ticket.sent_back && whyStopped(reading, ticket, run)),
    ...(more === "unproven" && {
      risk: riskNow(ticket, live),
      notes: warnings(live, by.one_way),
    }),
    said: saidBy(reading, run),
  };
}

/** A PR whose review waits for the user to resume them all. */
function toResume(reading: Reading, ticket: BoardTicket): CatchUpWaiting {
  const paused = pausedWhy(reading);
  return {
    ...{ ...entryOf(reading, ticket), for: "resume", what: WHAT.resume },
    todo: todoFor("resume", "open"),
    recommended: resumePick(paused),
    why: `Its review waits: automatic reviews are paused (${paused}). Resume them.`,
  };
}

const isUnsettled = (ticket: BoardTicket) =>
  ticket.state === "in_review" && hasPick(ticket, "missed");

/** Finished work with an answer the user picked that couldn't be made: it merges only once they settle that. */
function toSettle(reading: Reading, ticket: BoardTicket): CatchUpWaiting {
  const why = ticket.taste?.flatMap((one) => (one.went === "missed" ? (one.why ?? []) : []));
  return {
    ...{ ...entryOf(reading, ticket), for: "check", what: WHAT.missed },
    ...{ todo: todoFor("missed", "open"), recommended: YOUR_PICK },
    why: [...new Set(why)].join(" ") || null,
    not_merged: `Not merged: ${MISSED}.`,
  };
}

/** Whether its run in the cloud can never start under the daily limit. */
const neverFits = ({ state, start }: BoardTicket): boolean =>
  state === "approved" && (start?.why ?? "").endsWith(NEVER_FITS);

/** Whether a PR's checks can't run on it, before its first review, as it clashes. */
const unchecked = ({ state, run }: BoardTicket) =>
  state === "in_review" &&
  !run?.review &&
  [NO_CHECKS, ONLY_GITHUB].includes(run?.review_wait ?? "");

/** What is in the way of a PR: its own conflicts, or a pull request nobody works on any more. */
type InItsWay = "conflicts" | NonNullable<ReturnType<typeof leftOpenBy>>;

/**
 * The clash of a PR in review that is the user's to settle, however far it got; null for none, or for one
 * that iStack settles: its agent, or whatever merges one before it.
 */
function clashFor(reading: Reading, ticket: BoardTicket): InItsWay | null {
  if (unchecked(ticket)) return "conflicts";
  if (ticket.state !== "in_review" || ticket.github !== "open") return null;
  const { left, conflicts, settled } = clashOf(reading, ticket);
  return left ?? (conflicts && !settled ? "conflicts" : null);
}

/** A PR with a clash that is the user's: GitHub can't settle it by itself, and no agent is told to. */
function toUnclash(reading: Reading, ticket: BoardTicket, clash: InItsWay): CatchUpWaiting {
  const own = unchecked(ticket) ? "clash" : "clash_late";
  const kind = clash === "conflicts" ? own : "clash_left";
  const live = reading.live.get(ticket.number);
  const entry = {
    ...{ ...entryOf(reading, ticket), for: "clash" as const, risk: riskNow(ticket, live) },
    ...{ what: WHAT[kind], todo: todoFor(kind, "open") },
  };
  if (clash === "conflicts") return { ...entry, recommended: pickOf(own) };
  const first = { pr: clash.pr, link: prLink(ticket.repo, clash.pr) };
  return { ...entry, first, recommended: closeFirst(clash) };
}

/** A PR whose check waits for its ticket's old words, which only the user can put back. */
const toPutBack = (reading: Reading, ticket: BoardTicket): CatchUpWaiting => ({
  ...{ ...entryOf(reading, ticket), for: "unproven", what: WHAT.changed },
  ...{ todo: todoFor("changed", "open"), recommended: pickOf("changed") },
  why: "Its newest commit hasn't been checked: that waits too.",
});

/** Why a PR whose review passed will never be done by itself: what isn't proven; empty when it may be. */
function unprovenOf({ state, run }: BoardTicket, live?: Readiness): string[] {
  const { review } = run ?? {};
  if (state !== "in_review" || review?.verdict !== "ship" || review.done) return [];
  const all = live?.page.reasons ?? review.notes;
  return staysUndone(all);
}

/** A PR whose review passed, with something nothing will prove by itself. */
function toProve(reading: Reading, ticket: BoardTicket, left: string[]): CatchUpWaiting {
  const live = reading.live.get(ticket.number);
  const one_way = live?.one_way ?? keptOneWay(reading, ticket);
  return {
    ...{ ...entryOf(reading, ticket), for: "unproven", risk: riskNow(ticket, live) },
    ...{
      what: WHAT.unproven,
      todo: "Look at its pull request on GitHub, and merge it there if that is enough.",
    },
    ...{ recommended: unproven({ one_way }), notes: warnings(live, one_way) },
    why: `The final check passed it, but it isn't ready: ${left.join("; ")}.`,
  };
}

/** Work that may cost more in the cloud than a whole day's limit: `todo` says how to take back a yes. */
function toFit(reading: Reading, ticket: BoardTicket): CatchUpWaiting {
  const why = told(ticket.start?.why ?? "", reading.input);
  const todo = ticket.again ? "limit_again" : "limit_undo";
  return {
    ...{ ...entryOf(reading, ticket), for: "limit", what: WHAT.limit },
    ...{ todo: todoFor(todo, "open"), recommended: pickOf("limit"), why: sentence(why) },
  };
}

/** What work the user has said yes to waits on them for: only what goes no further by itself. */
function heldUp(reading: Reading, ticket: BoardTicket): CatchUpWaiting | CatchUpReady | null {
  const live = reading.live.get(ticket.number);
  if (isUnsettled(ticket)) return toSettle(reading, ticket);
  const clash = clashFor(reading, ticket);
  if (clash) return toUnclash(reading, ticket, clash);
  if (!ticket.run?.review && ticket.run?.review_wait === CHANGED) return toPutBack(reading, ticket);
  if (finished(ticket, live)) return toCheck(reading, ticket);
  if (neverFits(ticket)) return toFit(reading, ticket);
  const left = unprovenOf(ticket, live);
  if (left.length) return toProve(reading, ticket, left);
  return held(reading, ticket) ? toResume(reading, ticket) : null;
}

/** A question about the product that its agent put to the user, in its own words; others are counted. */
function toAnswer(reading: Reading, ticket: BoardTicket): CatchUpWaiting | null {
  const open = ticket.questions?.filter(({ answer }) => answer === undefined) ?? [];
  const [first] = open;
  if (!first) return null;
  const more = open.length > 1 ? ` ${open.length} questions wait.` : "";
  const run = reading.store
    .attempts(ticket.repo, ticket.number)
    .find(({ attempt }) => attempt === first.attempt);
  const say = (words: string) =>
    quoted(words, reading.input, {
      ...{ agent: run?.agent ?? null, model: run?.model ?? null, reason: "" },
    });
  return {
    ...{ ...entryOf(reading, ticket), for: "question", at: null },
    ...{ what: WHAT.question, todo: todoFor("question", ticket.github) },
    recommended: { pick: null, why: `It is your call.${more}` },
    said: say(`${first.question} I would say: ${first.options[0]}`),
  };
}

/** What the ticket waits on the user for, if it does; or a PR that passed, for them to try. */
function yours(reading: Reading, ticket: BoardTicket): CatchUpWaiting | CatchUpReady | null {
  // A `new` one is on the board only for what is left of it on this Mac (withCopies).
  if (ticket.state === "new") return null;
  const asked = toAnswer(reading, ticket);
  if (asked) return asked;
  if (ticket.state === "needs_user") return withUser(reading, ticket);
  if (ticket.state === "awaiting_approval") return toStart(reading, ticket);
  const state = reading.live.get(ticket.number)?.state ?? "OPEN";
  return state === "OPEN" ? heldUp(reading, ticket) : null;
}

/** Where an approved ticket is. */
function starting({ start, again }: BoardTicket, input: RoutingInput): string {
  if (again && start) {
    const next = again.look ? "Its last look" : "Its next try";
    return start.why
      ? `${next} starts by itself. Waiting: ${told(start.why, input)}.`
      : `${next} is about to start by itself.`;
  }
  if (!start) return "Approved. It starts when you press Start work.";
  if (!start.why) return "Approved. It is about to start.";
  const why = told(start.why, input);
  return start.state === "ticket" ? `Approved, and ${why}.` : `Approved. Waiting: ${why}.`;
}

/** Where a PR in review that isn't finished is. */
function reviewing({ run }: BoardTicket, live: Readiness | undefined, input: RoutingInput): string {
  if (live && live.state !== "OPEN") {
    return `Its PR is ${live.state.toLowerCase()} on GitHub; iStack is about to note it.`;
  }
  const { review = null, review_wait = null } = run ?? {};
  if (review?.verdict === "ship") {
    const reasons = (live?.page.reasons ?? review.notes).join("; ");
    return `The final check passed it, but it isn't ready: ${reasons || "iStack hasn't looked at its proof yet"}.`;
  }
  if (review) return "Its PR is being reviewed.";
  return review_wait
    ? `Its PR's review waits: ${told(review_wait, input)}.`
    : "Its PR waits for CI and a review.";
}

function doing(ticket: BoardTicket, live: Readiness | undefined, input: RoutingInput): string {
  if (ticket.state === "running") return "A run is going.";
  return ticket.state === "approved" ? starting(ticket, input) : reviewing(ticket, live, input);
}

/** Each ticket's last setback in the period: a run that failed, or a PR sent back for fixes. */
function setbacks(reading: Reading) {
  const { store, input, board, since, until } = reading;
  const all = new Map<
    number,
    Omit<CatchUpSetback, "doing" | keyof CatchUpTicket> & { list: Setback }
  >();
  // A ticket is as finished as before when the run that was to change it to the user's pick failed.
  const failed = ended(reading).filter(
    ({ run }) => FAILED.includes(run.outcome) && !store.isTasteRun(run),
  );
  for (const { ticket, run, at } of failed) {
    const why = `${modelName(run.model)}: ${whyFailed(run, ticket, input)}`;
    const said = saidBy(reading, run);
    all.set(ticket.number, { list: "stuck", at, why, said, reviewer_said: null });
  }
  for (const { number, at, result } of store.sentBack(board.repo, since, until)) {
    if (at < (all.get(number)?.at ?? "")) continue;
    const found = ["ci", CLASH].includes(result.adapter)
      ? ""
      : quoted(result.summary, input, NOBODY);
    const why = sentence(fixesAsked(result));
    all.set(number, { list: "sent_back", at, why, said: null, reviewer_said: found || null });
  }
  return all;
}

type Setback = "stuck" | "sent_back";

/** The lists of what nobody has to do anything about, and what waits. */
type Now = Pick<CatchUp, "waiting" | "ready" | "stuck" | "sent_back" | "working">;

const NONE: Now = { waiting: [], ready: [], stuck: [], sent_back: [], working: [] };

/** What the ticket asks the user of its work that is only on this Mac, in words; "" for nothing. */
const holdsOf = ({ copies = [] }: BoardTicket) =>
  [...new Set(copies.flatMap(({ going, holds }) => (going ? [] : [holds])))].join("; ");

/** What waits, with what those tickets and all others ask about their work that is only on this Mac. */
function withCopies(reading: Reading, waiting: CatchUpWaiting[]): CatchUpWaiting[] {
  const asked = reading.board.tickets.filter((one) => holdsOf(one));
  const of = ({ number }: CatchUpTicket) => asked.find((one) => one.number === number);
  const also = waiting.map((one) => {
    const ticket = of(one);
    const note = ticket && `${WHAT.copy} It holds ${holdsOf(ticket)}.`;
    return note ? { ...one, notes: [...one.notes, note] } : one;
  });
  const others = asked.filter(({ number }) => !waiting.some((one) => one.number === number));
  const alone = others.map(
    (ticket): CatchUpWaiting => ({
      ...{ ...entryOf(reading, ticket), for: "copy", what: WHAT.copy, recommended: COPY },
      ...{ todo: todoFor("copy", ticket.github), why: `It holds ${holdsOf(ticket)}.` },
    }),
  );
  return [...also, ...alone];
}

/** How things are with main, as the window says it; null while it is fine. */
const mainNow = ({
  store,
  board,
  until,
  auto,
}: Pick<Reading, "store" | "board" | "until" | "auto">) =>
  mainStands(store, board.repo, new Date(until), auto.auto_merge === "on");

/** What is wrong with main, when only the user can end it: under the ticket whose merge that is about. */
function forMain(reading: Reading): CatchUpWaiting[] {
  const { store, board } = reading;
  const stand = mainNow(reading);
  const ticket = stand?.yours && store.routedTicket(board.repo, stand.row.number);
  if (!ticket) return [];
  const { undo_pr } = stand.row;
  const pr_link = `https://github.com/${board.repo}/pull/${undo_pr}`;
  return [
    {
      ...{ ...about(store, ticket), ...(undo_pr !== null && { pr: undo_pr, pr_link }) },
      ...{ for: "main", what: stand.says, todo: todoFor("main", ticket.github), goal: null },
      ...{ recommended: mainPick(stand.broken), risk: ticket.risk, at: null, why: null },
      ...{ said: null, reviewer_said: null, notes: [], not_merged: null },
    },
  ];
}

/**
 * What waits for the user, most urgent first, each with its pick, and the PRs that passed and iStack
 * merges. The one place that works it out: for a report and for the page (page.ts).
 */
export function forYou(reading: Reading): Pick<Now, "waiting" | "ready"> {
  const all = reading.board.tickets.flatMap((ticket) => {
    const one = yours(reading, ticket);
    return one ? { ...one, ...(ticket.unasked && { unasked: ticket.unasked }) } : [];
  });
  const main = forMain(reading);
  return {
    waiting: byUrgency(withCopies(reading, [...main, ...all.filter((one) => "for" in one)])),
    ready: all.filter((one) => "next" in one),
  };
}

/** The one list a ticket that is nobody's to act on is in; none when it is back in line, with no news. */
function place(reading: Reading, routed: RoutedTicket, wrong: ReturnType<typeof setbacks>): Now {
  const { store, input, board, live } = reading;
  const ticket = board.tickets.find(
    (one) => one.number === routed.number && routed.state !== "new",
  );
  const where = ticket ? doing(ticket, live.get(routed.number), input) : IN_LINE;
  const entry = { ...about(store, routed), doing: where };
  const back = wrong.get(routed.number);
  if (back) {
    const { list, ...said } = back;
    return { ...NONE, [list]: [{ ...entry, ...said }] };
  }
  const model = ticket?.run?.model ?? ticket?.model ?? null;
  return ticket ? { ...NONE, working: [{ ...entry, model }] } : NONE;
}

/**
 * Where each ticket that hasn't shipped stands, each in one list: what waits for the user, else what
 * passed, else what went wrong with it since, else that it is being worked on. Only one that asks about
 * work on this Mac (`copy`) is also where it would be without that.
 */
function standing(reading: Reading): Now {
  const wrong = setbacks(reading);
  const { waiting, ready } = forYou(reading);
  const next = [...waiting.filter((one) => one.for !== "copy"), ...ready];
  const theirs = new Set(next.map(({ number }) => number));
  const all = reading.tickets
    .filter(({ number, state }) => state !== "merged" && !theirs.has(number))
    .map((ticket) => place(reading, ticket, wrong));
  return {
    ...{ waiting, ready },
    stuck: all.flatMap((one) => one.stuck),
    sent_back: all.flatMap((one) => one.sent_back),
    working: all.flatMap((one) => one.working),
  };
}

const IN_LINE = "It is back in line, for iStack to hand out.";

/** Resolves to `work`'s answer, or null when it fails or the time is up. */
const inTime = <T>(work: Promise<T>, up: Promise<null>): Promise<T | null> =>
  Promise.race([work.catch(() => null), up]);

/**
 * The PRs the user may be asked to look at: their tickets. In review, those something has finished on;
 * and those that came back with something unproven, last, as less rests on them.
 */
export const finishedOn = (store: TicketStore, repo: string): TicketKey[] => {
  const all = store.routedTickets().filter((one) => one.repo === repo && prOf(store, one) !== null);
  const back = all.filter(
    ({ state, route }) => state === "needs_user" && isUnproven(route?.reason ?? null),
  );
  return [...all.filter((one) => reviewedOn(store, one)), ...back];
};

/** Whether something has finished on a ticket's PR in review. */
function reviewedOn(store: TicketStore, { repo, number, state }: RoutedTicket): boolean {
  if (state !== "in_review") return false;
  const reviewed = store.latestReview(repo, number)?.verdict === "ship";
  return reviewed || store.ciResult(repo, number) !== null;
}

/**
 * What GitHub shows now of those PRs, or of `all`, for as long as there is time: one at a time, as each
 * asks a lot.
 */
export async function look(
  store: TicketStore,
  {
    repo,
    gh,
    now,
    settingsFile,
    registryFile,
  }: Pick<CatchUpDeps, "repo" | "gh" | "now" | "settingsFile" | "registryFile">,
  ms: number,
  all: TicketKey[] = finishedOn(store, repo),
) {
  const live = new Map<number, Readiness>();
  let late = false;
  let over = () => {};
  const up = new Promise<null>((done) => {
    over = () => done(null);
  });
  const timer = setTimeout(() => {
    late = true;
    over();
  }, ms);
  const setting = (await readAutoMerge(settingsFile)) === "on";
  const terms = { now, setting, outside: await outsiderOf({ settingsFile, registryFile }, repo) };
  for (const { number } of all) {
    if (late) break;
    const pr = prOf(store, { repo, number }) as number;
    const read = await inTime(readiness(store, gh, { repo, number }, pr, terms), up);
    if (read) live.set(number, read);
  }
  clearTimeout(timer);
  return { live, stale: live.size < all.length ? NOT_READ : null };
}

/** The rough versions and measurements that ended in a period and the user hasn't heard of. */
function roughs({ store, board, since, until }: Pick<Lately, "store" | "board" | "until"> & Since) {
  return store
    .roughs(board.repo)
    .flatMap(({ id, kind, title, page, seen, ...one }): CatchUpRough[] => {
      const { ended: at, state } = one;
      if (seen || !at || at <= (since ?? "") || at > until) return [];
      if (state === "done") return [{ id, kind, title, page, state, says: one.says, at }];
      return state === "failed" ? [{ id, kind, title, page, state, says: one.note ?? "", at }] : [];
    });
}

type Since = { since: string | null };
type Parts = Now & Pick<CatchUp, "merged" | "shipped" | "rough" | "planted_missed" | "pstack">;

/** The newer pstack that runs work by since the period, if the user wasn't asked about it. */
function newPstack(store: TicketStore, since: string | null, until: string) {
  const row = store.tookUpdate(since, until);
  if (!row) return undefined;
  const { id, version, changed, ended_at } = row;
  return { id, version, changed, at: ended_at ?? until };
}

/** What happened in a report's period besides what its lists show. */
interface Period {
  empty: boolean;
  /** No report the user has seen comes before it. */
  first: boolean;
  /** Automatic reviews paused in it, and still are. */
  paused: boolean;
  /** What is wrong with main, in a sentence or more; null while it is fine. */
  main: string | null;
}

/** What each thing that waits is counted as, in the order they are said. */
const WAITS_AS: Record<CatchUpWaiting["for"], string> = {
  main: "about main",
  resume: "held up",
  clash: "held up",
  limit: "held up",
  unproven: "held up",
  check: "finished",
  label: "finished",
  question: "to answer",
  stopped: "stopped",
  yes: "for your yes",
  sent_back: "you sent back",
  copy: "with work only on this Mac",
};

/** What waits, in counts: "3 wait for you (1 finished, 1 stopped, 1 for your yes)". */
function waitsWords(all: CatchUpWaiting[]): string[] {
  const kinds = [...new Set(Object.values(WAITS_AS))].flatMap((as) =>
    count(all.filter((one) => WAITS_AS[one.for] === as).length, as, as),
  );
  return count(all.length, "waits for you", "wait for you").map(
    (one) => `${one} (${kinds.join(", ")})`,
  );
}

/** What came of what Alfred made, in counts: "2 rough versions or measurements done, 1 can't go on". */
function roughWords(all: CatchUpRough[]): string[] {
  const of = (state: CatchUpRough["state"]) => all.filter((one) => one.state === state).length;
  const one = "rough version or measurement";
  return [
    ...count(of("done"), `${one} done`, "rough versions or measurements done"),
    ...count(
      of("failed"),
      `${one} that can't go on`,
      "rough versions or measurements that can't go on",
    ),
  ];
}

/** What changed in how iStack itself works. */
const changedWords = ({ pstack }: Parts, paused: boolean): string[] => [
  ...(paused ? ["automatic reviews paused"] : []),
  ...(pstack ? ["pstack updated"] : []),
];

/** The report's one line, after what is wrong with main. */
const summed = (parts: Parts, usd: number, period: Period) =>
  [period.main, counted(parts, usd, period)].filter(Boolean).join(" ");

/** How many of the merges the user never okayed, or whose plan they didn't. */
function withoutYou(merged: CatchUpMerged[]): string {
  const on = merged.filter((one) => one.unasked).length;
  if (!on) return "";
  return on === merged.length ? " on autopilot" : ` (${on} on autopilot)`;
}

function counted(parts: Parts, usd: number, { empty, first, paused }: Period) {
  const waits = waitsWords(parts.waiting);
  const going = count(parts.working.length, "in progress", "in progress");
  if (empty) {
    const nothing = first ? "Nothing has happened yet" : "Nothing happened since your last report";
    return `${[nothing, ...waits, ...going].join("; ")}.`;
  }
  const { planted_missed: missed = [] } = parts;
  const happened = [
    ...count(
      missed.length,
      "test mistake got past the final check",
      "test mistakes got past the final check",
    ),
    ...count(parts.merged.length, "merged by iStack", "merged by iStack").map(
      (one) => `${one}${withoutYou(parts.merged)}`,
    ),
    ...count(parts.shipped.length, "merged by you", "merged by you"),
    ...count(parts.ready.length, "ready to try", "ready to try"),
    ...count(parts.stuck.length, "got stuck", "got stuck"),
    ...count(parts.sent_back.length, "sent back for fixes", "sent back for fixes"),
    ...roughWords(parts.rough ?? []),
    ...changedWords(parts, paused),
  ];
  const news = happened.length || waits.length ? happened : ["nothing shipped or got stuck"];
  const opens = waits.length ? waits : ["Nothing waits for you"];
  return `${[...opens, ...news, ...going, `$${usd.toFixed(2)} spent`].join("; ")}.`;
}

/** The least dollars that show as spent. */
const CENT = 0.005;

/** What says whether anything has happened. */
type Lately = Pick<Reading, "store" | "tickets" | "until"> & {
  board: Pick<BoardTickets, "repo" | "reviews">;
};

/** Where a report's lists have the tickets whose next step is known: with the user, or with iStack. */
const whose = ({ waiting, ready }: Pick<CatchUp, "waiting" | "ready">): [number, Whose][] => [
  ...waiting.map((one): [number, Whose] => [one.number, "waits"]),
  ...ready
    .filter(({ number }) => !waiting.some((one) => one.number === number))
    .map((one): [number, Whose] => [one.number, "ready"]),
];

/** Whether a ticket came to the user, or to iStack to merge, that the report `last` didn't say so of. */
const newlyTheirs = (parts: Parts, last: Made | undefined): boolean =>
  last !== undefined && whose(parts).some(([number, by]) => last.told.get(number) !== by);

/** Whether nothing happened after the report `last`: no move, run's end, pause or money spent. */
function quiet(now: Lately, last: Made | undefined): boolean {
  const { store, board, until } = now;
  if (pausedSince(now, last?.made_at ?? null)) return false;
  const since = last?.made_at ?? null;
  const spent = store.spentInAll(board.repo) - (last?.spent ?? 0);
  const news =
    ended({ ...now, since }).length +
    store.moves(board.repo, since, until).length +
    roughs({ ...now, since }).length +
    store.missesBetween(board.repo, since, until).length +
    (newPstack(store, since, until) ? 1 : 0);
  return spent < CENT && !news;
}

/** Whether automatic reviews are paused, and only since then. */
const pausedSince = ({ store, board }: Lately, since: string | null) =>
  board.reviews.state === "paused" && (store.reviewsPausedAt(board.repo) ?? "") > (since ?? "");

/** What an agent's `cost_kind:` in agents.yaml means; anything else is `unknown`. */
const COST_KINDS: Record<string, PaidBy> = { plan_share: "plan", real_money: "money" };
/** The Claude reviewer is given no API key, so it can only use the plan (review/claude.ts). */
const REVIEWERS: Record<string, PaidBy> = { claude: "plan" };

const paidBy = ({ kind, name }: Payer, costs: Record<string, string | undefined>): PaidBy =>
  (kind === "review" ? REVIEWERS[name] : COST_KINDS[costs[name] ?? ""]) ?? "unknown";

/**
 * What was spent since the report `last`, by what it is: each payer's own difference, so what was spent
 * before it never counts again, whatever its agent's `cost_kind` is now. One from before payers were
 * kept says only how much there was in all, so what came after it is of no known kind.
 */
function spentSince(
  payers: Payer[],
  costs: Record<string, string | undefined>,
  last: Made | undefined,
): Pick<CatchUpSpent, "usd" | "by"> {
  const by = { plan: 0, money: 0, unknown: 0 };
  const all = payers.reduce((sum, { usd }) => sum + usd, 0);
  const usd = Math.max(0, all - (last?.spent ?? 0));
  if (last && !last.basis) return { usd, by: { ...by, unknown: usd } };
  for (const one of payers) {
    const had = last?.basis?.payers.find(
      ({ kind, name }) => kind === one.kind && name === one.name,
    );
    by[paidBy(one, costs)] += Math.max(0, one.usd - (had?.usd ?? 0));
  }
  return { usd, by };
}

/** Whether a ticket waits for the user by what the board has of it alone. */
const isHeldUp = (ticket: BoardTicket) =>
  unchecked(ticket) || neverFits(ticket) || unprovenOf(ticket).length > 0;

/**
 * Where the board has each ticket that hasn't shipped, why the engine hasn't merged it, and whether it is
 * held up: what may change with no ticket moving, such as a PR that becomes finished or gains conflicts.
 * And how main is.
 */
function stands({ store, board, until }: Lately & { board: BoardTickets }): string {
  const main = mainStands(store, board.repo, new Date(until), true)?.says;
  const tickets = board.tickets
    .filter(({ state }) => state !== "merged")
    .map((ticket) => {
      const { number, category, run } = ticket;
      return [number, category, run?.merge_wait ?? null, ...(isHeldUp(ticket) ? ["held up"] : [])];
    });
  return JSON.stringify(main ? [...tickets, main] : tickets);
}

/** What a report has the user do, and iStack merge or first settle, to compare two by. */
const asks = ({ waiting, ready }: CatchUp): string =>
  JSON.stringify([
    waiting.map((one) => [one.number, one.for, one.what, one.recommended]),
    ready.map(({ number, next }) => [number, next.startsWith(SETTLES)]),
  ]);

/** Whether the unread report still says what `made`, a new one, does: then it stands. */
function sameNews(unread: CatchUp, made: CatchUp): boolean {
  // Made without GitHub, a new one knows no better.
  return made.stale !== null || (unread.stale === null && asks(unread) === asks(made));
}

/** How long an unread report may stand with nobody asking GitHub, which only a new one does. */
const FRESH_MS = 10 * 60_000;

/** The last words of the agents of the tickets' last runs, of those that opened no PR. */
async function readWords(store: TicketStore, tickets: RoutedTicket[]) {
  const words = new Map<string, string>();
  for (const { repo, number, state } of tickets) {
    const runs = store.attempts(repo, number).filter((one) => FAILED.includes(one.outcome));
    const log = state === "merged" ? undefined : runs.at(-1)?.log;
    const said = log && (await lastWords(log));
    if (said) words.set(log, said);
  }
  return words;
}

/** The repo as the store has it now, with what GitHub showed of its tickets. */
export async function readAll(
  store: TicketStore,
  deps: Omit<CatchUpDeps, "gh">,
  shown: (tickets: BoardTicket[]) => Pick<Reading, "live" | "asking">,
  since: string | null,
): Promise<Reading> {
  const { repo, input, registryFile } = deps;
  const ours = () => store.routedTickets().filter((ticket) => ticket.repo === repo);
  const now = deps.now();
  const until = now.toISOString();
  const board = await readBoard(store, repo, input, registryFile, now);
  const setting = await autoMergeSetting(store, repo, deps, now);
  const auto = { ...setting, held: heldAs(store, repo, setting, now) };
  const limits = await startLimits(deps).catch(() => null);
  const words = await readWords(store, ours());
  return {
    ...{
      store,
      input,
      board,
      tickets: ours(),
      since,
      until,
      auto,
      limits,
      words,
      ...letIn(store, auto, shown(board.tickets), repo),
    },
    moves: store.moves(repo, null, until),
  };
}

/** Makes a report and keeps it; answers the one that then stands (api.ts, `POST catchUp`). */
export async function makeCatchUp(
  store: TicketStore,
  reason: CatchUpReason,
  deps: CatchUpDeps,
): Promise<CatchUp> {
  const { repo, registryFile } = deps;
  const { live, stale } = await look(store, deps, deps.githubMs ?? GITHUB_MS[reason]);
  // GitHub first, so the rest is as it is now, not as it was before a wait.
  const costs = await readCostKinds(registryFile).catch(() => ({}));
  const last = store.caughtUp(repo);
  const since = last?.made_at ?? null;
  const reading = await readAll(store, deps, () => ({ live, asking: new Set() }), since);
  const { board, auto, limits, until } = reading;
  deps.seen?.keep(board.tickets, live, deps.now());
  const missed = store.missesBetween(repo, since, until);
  const made_for = roughs(reading);
  const pstack = newPstack(store, since, until);
  const parts: Parts = {
    ...{ ...standing(reading), ...shipped(reading) },
    ...(missed.length && { planted_missed: missed }),
    ...(made_for.length && { rough: made_for }),
    ...(pstack && { pstack }),
  };
  const basis: Basis = { payers: store.payers(repo), stood: stands(reading) };
  const spent = spentSince(basis.payers, costs, last);
  const stand = mainNow(reading);
  // A broken main is news for as long as it is.
  const empty = quiet(reading, last) && !newlyTheirs(parts, last) && !stand?.broken;
  const period = { empty, first: since === null, paused: pausedSince(reading, since) };
  const made: CatchUp = scrubbed({
    ...{ id: randomUUID(), reason, since, made_at: until, seen: false, empty },
    summary: summed(parts, spent.usd, { ...period, main: stand?.says ?? null }),
    ...parts,
    spent: {
      ...spent,
      today_usd: spentToday(store, new Date(until)),
      daily_limit_usd: limits?.daily_cap_usd ?? null,
    },
    ...{
      auto_merge: auto,
      stale: [stale, limits ? null : NO_SETTINGS].filter(Boolean).join(" ") || null,
    },
  });
  return store.transaction(() => {
    const unread = store.lastCatchUp(repo);
    const same = (one: CatchUp) => !movedOn(reading, store.lastMade(repo)) && sameNews(one, made);
    if (reason !== "requested" && unread && !unread.seen && same(unread)) return unread;
    store.keepCatchUp(repo, made, basis);
    return made;
  });
}

/** Whether the store has more to tell than the report `last` did. */
const movedOn = (now: Lately & { board: BoardTickets }, last: Made | undefined): boolean =>
  !quiet(now, last) || last?.basis?.stood !== stands(now);

/** Where a report comes from: what the engine's Runner has, and the repo. */
export interface CatchUpSource {
  repo: string;
  storeFile: string;
  registryFile: string;
  settingsFile: string;
  gh: Gh;
  now?: () => Date;
  /** The agents this engine can run; all it has an adapter for, if not said. */
  agents?: readonly string[];
}

/** What a report names agents and models by: none of the registry's when it can't be read. */
const NO_ROUTING: RoutingInput = {
  table: { models: {}, efforts: {}, strengths: {}, fallbackOnly: [], rules: [] },
  unavailable: new Map(),
};

export async function withStore<T>(
  file: string,
  work: (store: TicketStore) => Promise<T>,
): Promise<T> {
  const store = openStore(file);
  try {
    return await work(store);
  } finally {
    store.close();
  }
}

/**
 * Makes a catch-up report and keeps it, for the next window to offer: all that anything in the engine
 * needs to call, with no window open. `reason` says who asked.
 */
export async function catchUp(source: CatchUpSource, reason: CatchUpReason): Promise<CatchUp> {
  const { storeFile, agents: _, now = () => new Date(), ...deps } = source;
  const input = await namesFrom(source);
  const seen = liveReads(source);
  return withStore(storeFile, (store) => makeCatchUp(store, reason, { ...deps, input, now, seen }));
}

const namesFrom = ({ registryFile, settingsFile, agents }: CatchUpSource) =>
  routingInput(registryFile, settingsFile, agents).catch(() => NO_ROUTING);

/**
 * The last report made, and whether one made now may tell of more. GitHub isn't asked here, so one made
 * without it, or a while ago, counts as behind too: only a new one can say what GitHub shows since.
 */
export const lastCatchUp = (source: CatchUpSource): Promise<CatchUpAnswer> =>
  withStore(source.storeFile, async (store) => {
    const { repo, registryFile, now = () => new Date() } = source;
    const report = store.lastCatchUp(repo) ?? null;
    if (!report || report.seen) return { report };
    const at = now();
    const old = at.getTime() - Date.parse(report.made_at) > FRESH_MS;
    if (report.stale !== null || old) return { report, behind: true };
    const board = await readBoard(store, repo, await namesFrom(source), registryFile, at);
    const tickets = store.routedTickets().filter((ticket) => ticket.repo === repo);
    const lately = { store, board, tickets, until: at.toISOString() };
    const behind = movedOn(lately, store.lastMade(repo));
    return { report, ...(behind && { behind: true as const }) };
  });
