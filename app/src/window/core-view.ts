// The View a look draws, from what the window knows. Pure: no engine, page or clock of its own.
import type {
  Board,
  BoardTicket,
  Category,
  CriterionEvidence,
  DoneItem,
} from "../../../engine/src/api.ts";
import type { AlfredPart } from "./alfred.ts";
import { checksOffWords, checksView } from "./core-checks.ts";
import { decisionsOf, decisionsView } from "./core-decisions.ts";
import { finished } from "./core-finished.ts";
import { leftTag, leftView } from "./core-leftovers.ts";
import { modelLine, plainProof, plainText, saidUnproven } from "./core-names.ts";
import { CATEGORIES, ordered, partOf, selectedTicket } from "./core-order.ts";
import { effortOptions, resultsView, settingsView } from "./core-panels.ts";
import { planSection } from "./core-plan.ts";
import { missCards, missNotice } from "./core-planted.ts";
import { pstackCards, pstackNotice } from "./core-pstack.ts";
import { questionSection } from "./core-question.ts";
import { adviceOf, hasNews, reportPanelView } from "./core-report-view.ts";
import { reviewSection } from "./core-review.ts";
import { roughButtons } from "./core-rough.ts";
import { results, seeView } from "./core-see.ts";
import { buttons, placeOf, placeSaid, reasonOf, stand, waitsFor } from "./core-stand.ts";
import { idOf, isFinished, type ProofRead, proofOf, type State } from "./core-state.ts";
import { agentsOn, atWork } from "./core-tags.ts";
import { tasteSection } from "./core-taste.ts";
import { testsView } from "./named-tests.ts";
import type { Card, DoneRow, Group, TicketView, View, WhyView } from "./view.ts";

/** What each part is called; finished work has two. */
const LABELS: Record<Category, string> = {
  needs_yes: "Needs you",
  working: "Working",
  ready: "Ready to try",
  shipped: "Shipped",
};
function groups(state: State, now: number): Group[] {
  const on = selectedTicket(state);
  return CATEGORIES.map((category) => {
    const tickets = ordered(state, category).map((one): Card => {
      const { line, tag, tone } = stand(one, state, now);
      const mark = tag ?? leftTag(one);
      const names = { id: idOf(one), number: `#${one.number}`, title: one.title };
      const at = { place: placeOf(one), agent: atWork(one) };
      return { ...names, selected: one === on, line, tag: mark, tone, ...at };
    });
    const cards =
      category === "needs_yes" ? [...tickets, ...missCards(state), ...pstackCards(state)] : tickets;
    const count = category === "shipped" ? (state.board?.shipped ?? 0) : cards.length;
    const elsewhere = category === "ready" ? finishedWaits(state) : 0;
    return { category, label: LABELS[category], count, cards, ...(elsewhere && { elsewhere }) };
  });
}

/** How many finished tickets wait for the user. */
const finishedWaits = ({ board }: State): number =>
  board?.waiting.filter((one) => one.for === "check" || one.for === "label").length ?? 0;

/** What the PR's proof says of one criterion; anything not proven says so. */
function verdict(found: CriterionEvidence | undefined): NonNullable<DoneRow["proof"]> {
  if (!found) return { state: "unproven", text: "Not proven: nothing names it as proven" };
  const said = found.status === "inconclusive" && saidUnproven(found.claim ?? "");
  if (said) return { state: "unproven", text: `Not proven. Its agent says: ${said}` };
  if (found.status !== "proven")
    return { state: "unproven", text: `Not proven: ${plainProof(found.why)}` };
  const names = found.proof.map((one) => one.name).join(", ");
  return { state: "proved", text: names ? `Proved by ${names}` : "Proved" };
}

function proofRow(read: ProofRead | null, id: string): DoneRow["proof"] {
  if (read?.page) return verdict(read.page.criteria.find((one) => one.id === id));
  if (read?.state === "failed")
    return { state: "unproven", text: "Not proven yet: iStack couldn't check it" };
  return { state: "loading", text: "Looking for proof…" };
}

function doneRows(ticket: BoardTicket, state: State): DoneRow[] {
  const read = proofOf(state, ticket);
  const over = isFinished(ticket);
  return ticket.brief.done.map(({ id, text, check }: DoneItem) => {
    const proof = !over ? null : ticket.pr ? proofRow(read, id) : verdict(undefined);
    const found = over && read?.page?.criteria.find((one) => one.id === id);
    return { id, text, check, proof, ...(found && { results: results(found, state) }) };
  });
}

/** Why this model, and what else it could be while the ticket still waits for a yes. */
function why(ticket: BoardTicket, state: State): WhyView | null {
  const { board, whyOpen } = state;
  const { route, waiting, model } = ticket;
  if (!route || !model) return null;
  const choices = board?.choices ?? [];
  return {
    open: whyOpen,
    text: plainText(state, waiting?.why ?? reasonOf(ticket) ?? ""),
    choices: !waiting
      ? []
      : choices.map(({ agent, model: key, id, name }) => ({
          ...{
            id: `${agent}/${key}`,
            label: name,
            on: agent === route.agent && id === route.model,
          },
        })),
    efforts: waiting ? effortOptions(route.effort) : [],
  };
}

/**
 * What iStack would do about a ticket that waits for the user; null for one they just sent back,
 * and for a question of its agent's, which has its own answer beside it.
 */
function advice(ticket: BoardTicket, state: State): TicketView["advice"] {
  const one = waitsFor(ticket, state);
  if (!one || one.for === "sent_back" || one.for === "question") return null;
  const { pick, why } = adviceOf(one);
  return { pick, why: plainText(state, why) };
}

/** The group of fresh agents on it, whose words may hold a name to put plainly. */
function checkersOf({ checkers }: BoardTicket, state: State): Pick<TicketView, "checkers"> {
  if (!checkers) return {};
  const said = (text: string) => plainText(state, text);
  return { checkers: { title: said(checkers.title), lines: checkers.lines.map(said) } };
}

function ticketView(ticket: BoardTicket, board: Board, state: State, now: number): TicketView {
  const said = stand(ticket, state, now);
  const category = partOf(ticket, board);
  const { because, calm = false, latest, note, still, spent = null, hasLog = false } = said;
  const { goal, reasoning, proof_wanted: wanted, text } = ticket.brief; // the engine gives `text` when a section is missing
  return {
    ...{ id: idOf(ticket), number: `#${ticket.number}`, title: ticket.title },
    ...{ category, where: LABELS[category], goal, reasoning, wanted },
    advice: advice(ticket, state),
    ...{ done: doneRows(ticket, state), ...testsView(ticket), text },
    ...{ plan: planSection(ticket, state), taste: tasteSection(ticket, state) },
    questions: questionSection(ticket, state),
    ...{ agents: agentsOn(ticket), finished: finished(ticket, state) },
    ...{ checks: checksView(ticket, state), see: seeView(ticket, state) },
    review: reviewSection(ticket, state, because),
    ...(ticket.rough && { rough: roughButtons(ticket.rough) }),
    ...{ because, calm, latest, note, model: modelLine(ticket), why: why(ticket, state) },
    decisions: decisionsOf(ticket),
    ...checkersOf(ticket, state),
    ...(ticket.without_pstack && { withoutPstack: ticket.without_pstack }),
    ...(ticket.unchecked_part && { uncheckedPart: ticket.unchecked_part }),
    ...{ still, spent, place: placeSaid(ticket), hasLog, actions: buttons(said) },
    busy: state.busy.has(idOf(ticket)),
    ...leftView(ticket),
  };
}

/** One notice, and which it is, so the core knows what its button does. */
export interface Notice {
  kind:
    | "failed"
    | "told"
    | "planted"
    | "pstack"
    | "proof"
    | "sync"
    | "paused"
    | "main"
    | "checks"
    | "limits"
    | "left"
    | "report"
    | "off";
  notice: View["notice"];
}

/** What a merge of the engine's did to the default branch, in the engine's words. */
function mainNotice({ board }: State, broken: boolean): Notice | null {
  const main = board?.main;
  if (main?.broken !== broken) return null;
  return {
    kind: "main",
    notice: { text: main.says, tone: broken ? "error" : "info", action: null },
  };
}

/** That a file iStack's limits come from is wrong, so that nothing new starts. */
function limitsNotice(state: State): Notice | null {
  const why = state.board?.limits_wrong;
  if (!why) return null;
  const text = plainText(state, `Nothing new starts until this is put right: ${why}`);
  return { kind: "limits", notice: { text, tone: "error", action: null } };
}

/** That private conversations no longer needed are still on this Mac. */
function leftNotice({ board }: State): Notice | null {
  const whose = board?.left_conversations?.map((number) => `#${number}`).join(", ");
  if (!whose) return null;
  const text = `iStack couldn't delete the saved conversation of ${whose}, which is private and no longer needed. It is only on this Mac, and iStack keeps trying.`;
  return { kind: "left", notice: { text, tone: "error", action: null } };
}

/** What came of what the user did, once nothing is wrong with that. */
const toldNotice = ({ told }: State): Notice | null =>
  told === null ? null : { kind: "told", notice: { text: told, tone: "info", action: "OK" } };

/** The notices of what is no trouble now, or not much. */
function lesserNotice(state: State, because: string | null): Notice | null {
  if (hasNews(state)) {
    const text = "There is a new report of what you missed.";
    return { kind: "report", notice: { text, tone: "info", action: "Read it" } };
  }
  if (!because) return mainNotice(state, false);
  const text = plainText(state, `Automatic reviews are off: ${because}`);
  return { kind: "off", notice: { text, tone: "error", action: null } };
}

/** The one notice shown: what the user opened or did comes first, then the worst. */
export function noticeOf(state: State): Notice | null {
  if (!state.failed)
    return toldNotice(state) ?? missNotice(state) ?? pstackNotice(state) ?? troubles(state);
  const text = plainText(state, state.failed);
  return { kind: "failed", notice: { text, tone: "error", action: "OK" } };
}

/** What stands in the way of the proof of the ticket on show, and of reading GitHub at all. */
function unreadNotice(state: State): { kind: "proof" | "sync"; text: string } | null {
  const ticket = selectedTicket(state);
  const proof = ticket && proofOf(state, ticket);
  if (proof?.state === "failed")
    return { kind: "proof", text: `Couldn't read the proof of #${ticket?.number}: ${proof.error}` };
  if (state.sync.error) return { kind: "sync", text: `Couldn't check GitHub: ${state.sync.error}` };
  return null;
}

/** The worst of what is wrong, else what is new. */
function troubles(state: State): Notice | null {
  const { state: reviews, why: because } = state.board?.reviews ?? { state: "on", why: null };
  const error = (text: string, action: string | null) => ({
    ...{ text: plainText(state, text), tone: "error" as const, action },
  });
  if (reviews === "paused") {
    // Beside a broken main, never instead of it: only the pause has a button.
    const main = mainNotice(state, true)?.notice?.text;
    const paused = `Automatic reviews are paused${because ? `: ${because}` : "."}`;
    return { kind: "paused", notice: error([main, paused].filter(Boolean).join(" "), "Resume") };
  }
  const unread = unreadNotice(state);
  const off = checksOffWords(state);
  // A broken main first: its words say so too once only a check that is off holds its undo.
  return (
    mainNotice(state, true) ??
    limitsNotice(state) ??
    (unread ? { kind: unread.kind, notice: error(unread.text, "Try again") } : null) ??
    (off ? { kind: "checks", notice: error(off, null) } : null) ??
    leftNotice(state) ??
    lesserNotice(state, because)
  );
}

/** The engine's status; else, until the first check of GitHub ends, that an empty board may be early. */
function statusOf({ status, board, sync }: State): View["status"] {
  if (status || !board || sync.at !== null || sync.error) return status;
  // Saved tickets show at once, but until GitHub answers, "nothing waits for you" is only a guess.
  if (board.waiting.length) return null;
  return { state: "connecting", text: "Checking GitHub for tickets…" };
}

export function buildView(state: State, part: ReturnType<AlfredPart["view"]>, now: number): View {
  const ticket = selectedTicket(state);
  const title = ticket ? `#${ticket.number} log` : "Log";
  const open = state.panel === "alfred";
  return {
    repo: state.board?.repo, // the last board stays when a later read fails
    ...{ look: state.look, status: statusOf(state), notice: noticeOf(state)?.notice ?? null },
    groups: groups(state, now),
    ticket: ticket && state.board && ticketView(ticket, state.board, state, now),
    panel: state.panel,
    // An open chat says itself what was filed.
    ...{ alfred: part.alfred, bar: open ? { ...part.bar, filed: null } : part.bar },
    ...{ results: resultsView(state), settings: settingsView(state, now) },
    report: reportPanelView(state),
    log: state.panel === "log" ? { title, text: state.log } : null,
    decisions: decisionsView(state, ticket),
  };
}
