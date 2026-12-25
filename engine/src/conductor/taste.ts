// Questions of looks or taste: an agent answers one by itself, finishes, and leaves it for the user with its
// answer and the others. Nothing waits for that, review and merge included. Another answer the user picks is
// one more change by the same agent on the ticket's open pull request; once that has merged, a draft of a
// new ticket (tasteDraft). See docs/architecture.md, "Questions of taste".
import { randomUUID } from "node:crypto";
import type { Draft } from "../alfred/rows.ts";
import {
  type Attempt,
  MOST_TASTE,
  type RoutedTicket,
  type StartView,
  type TastePick,
  type TasteView,
  type TicketKey,
  UNDO_MS,
} from "../api.ts";
import { noComment } from "../review/markdown.ts";
import { goesOn } from "./again.ts";
import { agentLine } from "./agent-words.ts";
import { handedParts } from "./piece-words.ts";
import { isLate } from "./question-rows.ts";
import type { RoutingInput } from "./route.ts";
import { findSecret } from "./secrets.ts";
import { onTicket, Refusal, type TicketStore } from "./store.ts";
import type { Asked, Taste } from "./taste-rows.ts";
import type { Left, Picked } from "./worker.ts";

/** The most characters kept of a question, and of an answer. */
const LONG = { question: 300, option: 120 };

const line = (said: unknown, clone: string, most: number): string =>
  typeof said === "string" ? agentLine(said, clone, most) : "";

/** One question as its agent wrote it; none unless it has its own answer and another. */
function readOne(one: unknown, clone: string): Asked[] {
  const { question, pick, others } = (one ?? {}) as Record<string, unknown>;
  const asked = line(question, clone, LONG.question);
  const said = [pick, ...(Array.isArray(others) ? others.slice(0, 50) : [])];
  const [own, ...rest] = said.map((answer) => line(answer, clone, LONG.option));
  const options = [...new Set([own, ...rest])].filter(Boolean).slice(0, MOST_TASTE.options);
  return asked && own && options.length > 1
    ? [{ question: asked, options: options as string[] }]
    : [];
}

/**
 * The questions in a run's file, as the user reads them; none in one that isn't as it was asked for, or that
 * holds what looks like a secret. `clone` is the run's folder.
 */
export function readTastes(text: string | null, clone: string): Asked[] {
  if (!text || findSecret(text)) return [];
  let listed: unknown;
  try {
    listed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(listed)) return [];
  const asked = listed.flatMap((one) => readOne(one, clone)).slice(0, MOST_TASTE.questions);
  // Also as the user would read them: markup, or JSON's own signs, can break a key up.
  const said = asked.flatMap(({ question, options }) => [question, ...options]).join("\n");
  return findSecret(said) ? [] : asked;
}

/** The user's picks that the ticket's next run, or the one going on, is to make. */
export const queuedTastes = (store: TicketStore, { repo, number }: TicketKey): Taste[] =>
  store.tastes(repo, number).filter(({ went }) => went === "queued");

/** The last run whose work the ticket's pull request holds. */
const lastBuilt = (store: TicketStore, { repo, number }: TicketKey): Attempt | undefined =>
  store.attempts(repo, number).findLast(({ pr }) => pr !== null);

/** The pull request the ticket's next run changes, for a review's fix or for the user's picks. */
export function changeOf(store: TicketStore, key: TicketKey) {
  if (!queuedTastes(store, key).length) return store.pendingFix(key.repo, key.number);
  const built = lastBuilt(store, key);
  return built ? { pr: built.pr as number, branch: built.branch } : null;
}

/** What the user picked, for the run that makes the change; none when it isn't for that. */
export const picksOf = (store: TicketStore, key: TicketKey): Picked[] =>
  queuedTastes(store, key).map(({ question, options, current, picked }) => ({
    ...{ question, now: options[current] as string, wanted: options[picked as number] as string },
  }));

/** A question's words alone, as two that ask the same share them. */
export const same = (question: string) =>
  question
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/**
 * The questions behind what the ticket's pull request holds; one asked again counts as its later run has it.
 * Those on one whose merge was undone stand too: what does that work again was told to keep their answers.
 */
function tastesNow(store: TicketStore, key: TicketKey): Taste[] {
  const undone = store.undoneMerges(key).map(({ pr }) => pr);
  const prs = [lastBuilt(store, key)?.pr, ...undone];
  // Its earlier runs left theirs on the small pull requests it is made of (pieces.ts).
  const runs = store
    .attempts(key.repo, key.number)
    .filter((run) => (run.pr ? prs.includes(run.pr) : handedParts(store, run)));
  const from = new Set(runs.map(({ attempt }) => attempt));
  const left = store.tastes(key.repo, key.number).filter(({ attempt }) => from.has(attempt));
  return [...new Map(left.map((one) => [same(one.question), one])).values()];
}

/** Those questions with their answers, for the ticket's next run to know. */
export const leftOf = (store: TicketStore, key: TicketKey): Left[] =>
  tastesNow(store, key).map(({ question, options, current }) => ({
    ...{ question, answer: options[current] as string, theirs: current !== 0 },
  }));

/** Keeps the questions a run left, but for those the user has answered: what they picked stands. */
export function keepLeft(store: TicketStore, run: Attempt, asked: readonly Asked[]): void {
  const theirs = tastesNow(store, run).filter((one) => one.current !== 0 || one.picked !== null);
  const had = new Set(theirs.map(({ question }) => same(question)));
  store.keepTastes(
    run,
    asked.filter(({ question }) => !had.has(same(question))),
  );
}

/**
 * Which of them the user was asked about the product and hasn't said (questions.ts): its agent handed in the whole
 * without them, or their answer isn't made yet. Autopilot waits for no answer.
 */
function unanswered(store: TicketStore, key: TicketKey): (one: Taste) => boolean {
  const body = store.approvedBody(key.repo, key.number)?.hash;
  const asked = store
    .questions(key)
    .filter((one) => (one.passed || isLate(one)) && one.body === body)
    .map(({ question }) => same(question));
  return ({ question, current, picked }) =>
    current === 0 && picked === null && asked.includes(same(question)) && !store.isCovered(key);
}

/** Whether finished work stands on such an answer of its agent's: the user merges it to keep that, or picks another. */
export const isUnanswered = (store: TicketStore, key: TicketKey): boolean =>
  tastesNow(store, key).some(unanswered(store, key));

/** Whether an answer the user picked couldn't be made, and they haven't said what then. */
export const missedPick = (store: TicketStore, key: TicketKey): boolean =>
  tastesNow(store, key).some(({ went }) => went === "missed");

const SHOWN = ["in_review", "merged"];

/** The ticket's questions as the window shows them (TasteView); none but on finished work. */
export function tasteView(
  store: TicketStore,
  ticket: TicketKey & Pick<RoutedTicket, "state">,
): { taste?: TasteView[]; others_commits?: true } {
  const { repo, number, state } = ticket;
  if (!SHOWN.includes(state) && !queuedTastes(store, ticket).length) return {};
  const isAsked = unanswered(store, ticket);
  const taste = tastesNow(store, ticket).map((one): TasteView => {
    const { attempt, place, question, options, current, picked, went, why } = one;
    const by = store.agentName({ repo, number, attempt });
    return {
      ...{ attempt, place, question, options, current },
      ...(picked !== null && { picked }),
      ...(went && { went }),
      ...(went === "missed" && why && { why }),
      ...(by && { by }),
      ...(isAsked(one) && { asked: true as const }),
    };
  });
  if (!taste.length) return {};
  return { taste, ...(store.hasOthers(ticket) && { others_commits: true as const }) };
}

/** Whether its agent's own answer stands, and the user has picked no other. */
export const isOpen = ({ current, picked }: TasteView): boolean =>
  current === 0 && picked === undefined;

/** The question a pick is about, or a `Refusal` when there is none, or it changes nothing. */
function pickedOne(store: TicketStore, key: TicketKey, pick: TastePick): Taste {
  const { attempt, place, choice } = pick;
  const name = `ticket ${key.repo}#${key.number}`;
  const one = tastesNow(store, key).find((q) => q.attempt === attempt && q.place === place);
  if (!one) throw new Refusal(404, `${name} has no such question now`);
  if (one.options[choice] === undefined)
    throw new Refusal(400, "choice must be one of its options");
  if (choice === one.current) throw new Refusal(409, `${name} has that answer already`);
  return one;
}

/**
 * Has the ticket's open pull request changed to the answer the user picked: approved by that, and queued as
 * `approve` does, so it can be undone; one more pick while that waits goes with it. Refuses (409) a ticket
 * that is neither in review nor waiting for such a change.
 */
export function pickTaste(
  store: TicketStore,
  key: TicketKey,
  pick: TastePick,
  now: Date,
): { start: StartView } {
  const at = new Date(now.getTime() + UNDO_MS).toISOString();
  const state = store.ticket(key.repo, key.number)?.state;
  const waits = state === "approved" && queuedTastes(store, key).length > 0;
  const only = "only an in_review ticket can be changed to another answer";
  onTicket(store, key, waits ? "approved" : "in_review", only, () => {
    store.pickTaste(key, pickedOne(store, key, pick), pick.choice, "queued");
    if (!waits) {
      store.setState(key.repo, key.number, "approved", now);
      store.keepPickYes(key);
      store.allowCloud(key); // a new yes asks GitHub again
    }
    store.dropStart(key);
    store.queueStart({ ...key, id: randomUUID(), due_at: at });
  });
  return { start: { state: "undo", at, why: null } };
}

/** How a run that was to change the pull request to the user's picks ended: `built` when it changed it, else why not. */
interface Ended {
  built: boolean;
  why: string | null;
  /** Whether the same run, started again, would go no better. */
  stops: boolean;
  input: RoutingInput;
  now: Date;
}

/**
 * Moves on a ticket whose run was for the user's picks: back in review, changed or as it was, as what came of
 * a pick never costs finished work one of its tries; or the same again when the run was only cut short.
 */
export function afterTaste(
  store: TicketStore,
  ticket: RoutedTicket,
  { built, why, stops, input, now }: Ended,
): void {
  const { repo, number } = ticket;
  if (!built && !stops && goesOn(store, ticket, input, now)) return;
  if (built) store.madeTastes(ticket);
  else store.missTastes(ticket, why);
  const last = store.attempts(repo, number).at(-1);
  if (!built && last) store.forgetFailure(last);
  store.setState(repo, number, "in_review", now);
}

/**
 * The ticket that changes merged work to the answer the user picked, as Alfred drafts one; `from` is the one
 * its question came from, with the risk its work turned out to have and why that can't be undone, or null.
 */
function tasteDraft(
  from: { number: number; risk: string | null; oneWay: string | null; pr: number },
  one: Taste,
  choice: number,
): Draft {
  const { number, risk, oneWay, pr } = from;
  const words = (which: number) => noComment(one.options[which] ?? "");
  const [now, wanted] = [words(one.current), words(choice)];
  const body = `### Goal
Where it is now "${now}", it is "${wanted}". The question it answers: ${noComment(one.question)}

### Why
#${number} left this question of taste to its agent, and pull request #${pr} merged with its answer.

### Done criteria
- [ ] It is "${wanted}" everywhere it was "${now}". Check: a run of the app, or the test that covers it, shows it

### Proof wanted
A picture of it as "${wanted}", or the real output when it isn't on screen.

### Already known
Decided: "${wanted}", picked by the user.

### Limits
Out of scope: anything that question isn't about.

### Risk
${risk ?? "medium"}

### Risk reason
It changes what #${number} made, so it is rated as that was. ${oneWay ? `Can't be undone: ${oneWay}.` : "Can be undone."}

### Depends on
none`;
  return { title: `Change "${now}" to "${wanted}"`, body, type: "feature" };
}

/** The question a pick on merged work is about, and the ticket for it. */
export function draftedTaste(store: TicketStore, key: TicketKey, pick: TastePick) {
  const ticket = store.routedTicket(key.repo, key.number);
  const pr = lastBuilt(store, key)?.pr;
  if (!ticket || !pr) throw new Refusal(404, `no finished ticket ${key.repo}#${key.number}`);
  const one = pickedOne(store, key, pick);
  const risk = store.raisedRisk(key.repo, key.number) === null ? ticket.risk : "high";
  const from = { number: key.number, risk, oneWay: store.oneWay(key.repo, pr), pr };
  return { one, draft: tasteDraft(from, one, pick.choice) };
}
