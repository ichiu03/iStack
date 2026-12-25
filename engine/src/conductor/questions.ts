// Questions about what the product should do, which the ticket doesn't answer: its agent puts one to the user,
// goes on with all that doesn't wait for it, and ends; the ticket's next start is held until they answer. What
// counts as one is decided here by plain rules, and so is what a ticket waits for, from the store alone. The
// question is its agent's words, never an instruction to anyone; the answer is the user's, kept as they said
// it. See docs/architecture.md, "Product questions".
import {
  type Attempt,
  MOST_ANSWER,
  type OpenQuestions,
  type QuestionAnswer,
  type QuestionView,
  type RoutedTicket,
  type TicketKey,
  type TicketState,
} from "../api.ts";
import { ANSWERED } from "../review/gather.ts";
import { ticketBrief } from "../review/markdown.ts";
import { agentLine, namesPath } from "./agent-words.ts";
import { quotedWords } from "./brief.ts";
import type { MoneyLimit } from "./dispatch.ts";
import { MOST_HANDED } from "./piece-brief.ts";
import type { PieceRow } from "./piece-rows.ts";
import { isNo, isPending, piecesWait } from "./piece-words.ts";
import {
  isLate,
  LONG,
  MOST_ANSWERS,
  MOST_QUESTIONS,
  type NewQuestion,
  type Question,
  type Refused,
} from "./question-rows.ts";
import { findSecret } from "./secrets.ts";
import type { StartWait } from "./start-rows.ts";
import { Refusal, type TicketStore } from "./store.ts";
import { pickTaste, same, tasteView } from "./taste.ts";
import type { Asked } from "./taste-rows.ts";

/** The most of one part that is read: past it, it is over any limit. */
const READ = 2_000;

/** What gives a question about code away: a code span, a call, or a name or a file as code has them. */
const CODE = [
  /`/,
  /\w\(\)/,
  /\b[a-z\d]+_[a-z\d_]+\b/i,
  /\b[a-z]{2,}\d*[A-Z][a-z\d]/,
  /\w\.(?:[cm]?tsx?|[cm]js|jsx|json|css|html|md|py|sh|sql|ya?ml|toml)\b/i,
  /(?<![\w.])[a-z][\w-]{0,100}\.js\b/, // not Next.js
  /(?:^|\s)~\/\w/,
];
const isAboutCode = (words: string[]) =>
  words.some((one) => namesPath(one) || CODE.some((pattern) => pattern.test(one)));

const TECHNICAL =
  "it names code, so it is a technical call and yours to make. If it is about what the product should do, ask that in plain words";
const PARTS = `it needs a question, your pick, 1 to ${MOST_ANSWERS - 1} others, and why a wrong guess would cost real rework`;
const SECRET = "the file holds what looks like a password or a key";
const TOO_LONG = `a question may have ${LONG.question} characters and an answer ${LONG.option}, and it or one of its answers has more: say it shorter`;
const NO_LIST =
  "it isn't a JSON list, so nothing in it was read: write the whole list again, with nothing around it and no comma after the last";

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((one) => typeof one === "string") : [];

/** One question as its agent wrote it, or why it isn't one for the user; `criteria` are the ticket's, by id. */
function readOne(one: unknown, clone: string, criteria: string[]): NewQuestion | Refused {
  const said = (one ?? {}) as Record<string, unknown>;
  const read = (part: unknown) => (typeof part === "string" ? part.slice(0, READ) : "");
  const [ask, pick, why] = [read(said.question), read(said.pick), read(said.why)];
  const others = strings(said.others).slice(0, 50).map(read);
  const line = (text: string, most: number) => agentLine(text, clone, most);
  const isLong = (text: string, most: number) =>
    text.length === READ || line(text, READ).length > most;
  const question = line(ask, LONG.question);
  if (isLong(ask, LONG.question) || [pick, ...others].some((one) => isLong(one, LONG.option))) {
    return { question, why: TOO_LONG };
  }
  if (isAboutCode([ask, pick, why, ...others])) return { question, why: TECHNICAL };
  const options = [...new Set([pick, ...others].map((text) => line(text, LONG.option)))]
    .filter(Boolean)
    .slice(0, MOST_ANSWERS);
  const kept = { question, options, why: line(why, LONG.why) };
  if (!question || !line(pick, LONG.option) || options.length < 2 || !kept.why) {
    return { question, why: PARTS };
  }
  const waits = [...new Set(strings(said.waits))];
  if (!criteria.length) return { ...kept, waits: [] };
  if (!waits.length || waits.some((id) => !criteria.includes(id))) {
    const why = `\`waits\` must name the done criteria that hang on it, by their place in the ticket (${criteria.join(", ")}). One that none hangs on is yours to decide`;
    return { question, why };
  }
  return { ...kept, waits };
}

/** What a run's file of questions holds. One that is no list may be half written, until it is `whole`. */
function readQuestions(
  text: string | null | undefined,
  clone: string,
  criteria: string[],
  whole: boolean,
) {
  if (!text?.trim()) return [];
  let listed: unknown;
  try {
    listed = JSON.parse(text);
  } catch {}
  if (!Array.isArray(listed)) return whole ? [{ question: "", why: NO_LIST }] : [];
  if (findSecret(text)) return [{ question: "", why: SECRET }];
  const read = listed.slice(0, 20).map((one) => readOne(one, clone, criteria));
  // Also as the user would read it: markup, or JSON's own signs, can break a key up.
  return findSecret(JSON.stringify(read)) ? [{ question: "", why: SECRET }] : read;
}

const bodyNow = (store: TicketStore, { repo, number }: TicketKey) =>
  store.approvedBody(repo, number)?.hash ?? "";

/** Those still open and those answered: one asked of a text that has changed since, and never answered, is over. */
export function standing(store: TicketStore, key: TicketKey): Question[] {
  const body = bodyNow(store, key);
  return store.questions(key).filter((one) => one.by !== null || one.body === body);
}

/** The questions that still wait for the user: of the ticket as they approved it, as a change may answer one. */
export const openQuestions = (store: TicketStore, key: TicketKey): Question[] =>
  standing(store, key).filter(({ by }) => by === null);

/** Has the agent's own answer stand on every question still open: nobody will answer it, or it `passed` them. */
export function settleQuestions(
  store: TicketStore,
  key: TicketKey,
  now: Date,
  passed = false,
): void {
  const { repo, number } = key;
  for (const { attempt, place } of openQuestions(store, key)) {
    store.settleQuestion({ repo, number, attempt, place }, now.toISOString(), passed);
  }
}

/** Whether a run may put a question to the user: only one that builds its ticket. */
export const mayAsk = (store: TicketStore, run: Attempt): boolean =>
  !run.fix_pr &&
  !store.isPlanRun(run) &&
  !store.isTasteRun(run) &&
  store.lastLook(run.repo, run.number)?.attempt !== run.attempt;

/**
 * Keeps the questions in a run's file that are for the user, each once however often it is read, and answers
 * those that aren't. While autopilot covers the ticket the agent's own answer stands at once. `whole` says that
 * the run is done writing the file.
 */
export function takeQuestions(
  store: TicketStore,
  run: Attempt,
  text: string | null | undefined,
  now: Date,
  whole = true,
): { took: string[]; refused: Refused[] } {
  const { repo, number, worktree } = run;
  const body = bodyNow(store, run);
  const criteria = ticketBrief(store.approvedBody(repo, number)?.text ?? null).done;
  const read = readQuestions(
    text,
    worktree,
    criteria.map(({ id }) => id),
    whole,
  );
  const [took, refused]: [string[], Refused[]] = [[], []];
  for (const one of read) {
    const its = store.questions(run).filter((had) => had.body === body);
    if (its.some(({ question }) => same(question) === same(one.question))) continue;
    if (!("options" in one)) refused.push(one);
    else if (its.length >= MOST_QUESTIONS) {
      const why = `a ticket gets ${MOST_QUESTIONS} questions, and this one has had them: decide it yourself`;
      refused.push({ question: one.question, why });
    } else {
      store.askUser(run, one, body, now.toISOString());
      took.push(one.question);
    }
  }
  if (store.isCovered(run)) settleQuestions(store, run, now);
  return { took, refused };
}

/** The answers that no run has started with; one whose claim was taken back never did. */
function news(store: TicketStore, key: TicketKey): Question[] {
  const last = store.attempts(key.repo, key.number).at(-1)?.attempt ?? 0;
  return store.questions(key).filter(({ by, told }) => by !== null && (told ?? Infinity) > last);
}

/**
 * Whether a run that ended with nothing to hand in may leave its ticket waiting for the user (`waits`): some of it
 * waits for an answer, or has one for the next run, and the rest is under way, or there is none. `idle` when
 * none of the rest was done, which is a failed try. Null when nothing waits, as autopilot waits for no answer.
 */
export function endsAsking(store: TicketStore, run: Attempt): "waits" | "idle" | null {
  if (store.isCovered(run) || !mayAsk(store, run)) return null;
  const asked = [...openQuestions(store, run), ...news(store, run)];
  if (!asked.length) return null;
  const { repo, number } = run;
  const criteria = ticketBrief(store.approvedBody(repo, number)?.text ?? null).done;
  const all = criteria.every(({ id }) => asked.some(({ waits }) => waits.includes(id)));
  return all || hasWork(store, run) ? "waits" : "idle";
}

/** Whether a run of the ticket handed in a part, or left work that is saved, or is yet to be. */
function hasWork(store: TicketStore, { repo, number }: TicketKey): boolean {
  if (store.ticketPieces({ repo, number }).some(({ tip }) => tip !== null)) return true;
  return store.attempts(repo, number).some((run) => {
    const { saved, kept } = store.savedBy(run) ?? {};
    return !!saved || kept === true;
  });
}

/** How long before its end a run may have decided to end: what was answered since, it may not have heard of. */
const ENDS_MS = 2 * 60_000;

/** The parts of a run that it ended without the answer to, or with one still to be put right. */
const unheard = (store: TicketStore, run: Attempt, now: string): PieceRow[] =>
  store.piecesOf(run).filter((piece) => {
    const isNew = Date.parse(now) - Date.parse(piece.answered_at ?? "") < ENDS_MS;
    return isPending(piece) || isNo(piece) || isNew;
  });

/** How a run ended, as far as its ticket's questions go. */
interface Ended {
  pr: boolean;
  well: boolean;
  handed: boolean;
  /** When it last wrote its pull request's text, by the clock of its files; null when it has none. */
  wrote: number | null;
  now: string;
}

/**
 * What a run's end means for its ticket's questions. One that handed in the whole was built on its own answer
 * to each still open; one that ended by itself (`well`) has nothing left but what waits for the user, unless it
 * ended to hear of its small pull requests, or iStack couldn't take the whole it `handed` in. An answer it was
 * told only after it `wrote` its pull request's text isn't in the whole. Answers those it went on with its own
 * answer to, for the user as questions of taste.
 */
export function endQuestions(
  store: TicketStore,
  run: Attempt,
  { pr, well, handed, wrote, now }: Ended,
): Asked[] {
  const own = store.ticketBranch(run);
  const more = unheard(store, run, now).length >= MOST_HANDED || (handed && own?.problem);
  const whole = pr || own?.attempt === run.attempt;
  if (whole) {
    settleQuestions(store, run, new Date(now), true);
    store.unhearAnswers(run, wrote);
  } else if (well && !more) store.restOnQuestions(run);
  return store.questions(run).flatMap((one) => {
    const { by, question, options, answer } = one;
    if (by === "agent") return [{ question, options }];
    const late = whole && isLate(one);
    return late ? [{ question, options: [...new Set([...options, answer as string])] }] : [];
  });
}

/**
 * Has finished work changed to an answer that came too late for the run that built it, as the user's pick of
 * another answer to a question of taste does.
 */
export function pickLate(store: TicketStore, of: string, now: Date): void {
  const done = store
    .routedTickets()
    .filter(({ repo, state }) => repo === of && state === "in_review");
  for (const ticket of done) {
    const picks = store
      .questions(ticket)
      .flatMap((one) => (isLate(one) ? lateTaste(store, ticket, one) : []));
    if (!picks.length) continue;
    for (const pick of picks) pickTaste(store, ticket, pick, now);
    const attempt = Math.max(...picks.map((pick) => pick.attempt));
    store.tellAnswers({ repo: ticket.repo, number: ticket.number, attempt }); // once: they may undo it
  }
}

/** The answer as a pick on the question of taste that endQuestions left for it. */
function lateTaste(store: TicketStore, ticket: RoutedTicket, { question, answer }: Question) {
  const its = tasteView(store, ticket).taste ?? [];
  const one = its.findLast((taste) => same(taste.question) === same(question));
  const choice = one?.options.indexOf(answer as string) ?? -1;
  return !one || choice < 0 || choice === one.current ? [] : [{ ...one, choice }];
}

/** Notes which answers a run that works was told, `at` a time by the clock of its files. */
export function hearAnswers(
  store: TicketStore,
  { repo, number, attempt: by_run }: Attempt,
  asked: readonly Question[],
  at: number,
): void {
  for (const { attempt, place, by } of asked) {
    if (by !== null) store.hearAnswer({ repo, number, attempt, place }, by_run, at);
  }
}

/**
 * Why nothing of the ticket may start before the user answers, in plain words; null while there is anything to
 * go on with: an answer to hear, a part that was sent back, or work its last run left undone. Autopilot waits
 * for no answer.
 */
export function questionWait(store: TicketStore, key: TicketKey): string | null {
  const { repo, number } = key;
  const last = store.attempts(repo, number).at(-1);
  if (last?.outcome !== "waiting" || store.lastLook(repo, number) || store.isCovered(key)) {
    return null;
  }
  const open = openQuestions(store, key);
  if (!open.some(({ rested }) => rested === last.attempt)) return null;
  if (news(store, key).length || store.piecesOf(last).some(isNo)) return null;
  const what = open.length > 1 ? "one of its questions" : "its question";
  return `the rest of it waits for your answer to ${what}`;
}

/**
 * What holds up the ticket's next start before any other ticket could: its small parts, whose check `limit` may
 * hold up, or an answer.
 */
export function ownWait(
  store: TicketStore,
  key: TicketKey,
  limit: MoneyLimit | null = null,
): StartWait | null {
  const pieces = piecesWait(store, key, limit);
  if (pieces) return { wait: "piece", why: pieces };
  const answer = questionWait(store, key);
  return answer === null ? null : { wait: "question", why: answer };
}

const SHOWN: readonly TicketState[] = ["approved", "running"];

/** The ticket's questions as the window and Alfred show them, as they were asked; none on finished work. */
export function questionsView(
  store: TicketStore,
  ticket: TicketKey & Pick<RoutedTicket, "state">,
): { questions?: QuestionView[] } {
  const { repo, number, state } = ticket;
  if (!SHOWN.includes(state)) return {};
  const isCovered = store.isCovered(ticket);
  const shown = standing(store, ticket).filter(({ by }) => (by ? by === "user" : !isCovered));
  const { done } = ticketBrief(store.approvedBody(repo, number)?.text ?? null);
  const questions = shown.map((one): QuestionView => {
    const { attempt, place, question, options, why, waits, answer } = one;
    const by = store.agentName({ repo, number, attempt });
    return {
      ...{ attempt, place, question, options, why },
      waits: done.filter(({ id }) => waits.includes(id)).map(({ text }) => text),
      ...(answer !== null && { answer }),
      ...(by && { by }),
    };
  });
  return questions.length ? { questions } : {};
}

/** Every question that waits for the user, by ticket, as Alfred reads them out. */
export const allOpen = (store: TicketStore, of: string): OpenQuestions => ({
  questions: store.routedTickets().flatMap((ticket) => {
    const { repo, number, title } = ticket;
    if (repo !== of) return [];
    const its = questionsView(store, ticket).questions ?? [];
    return its.flatMap((one) =>
      one.answer === undefined ? [{ ...one, repo, number, title }] : [],
    );
  }),
});

/** Names a question among its ticket's: the run that asked it, and which of its it is. */
type Which = Pick<QuestionView, "attempt" | "place">;

/** Whether one of them still waits for the user. */
export const waitsForUser = ({ questions = [] }: { questions?: QuestionView[] }): boolean =>
  questions.some(({ answer }) => answer === undefined);

/** The user's words, or the option they pressed; null for the agent's own answer. */
function answerOf({ options }: Question, said: QuestionAnswer): string | null {
  if ("decide" in said) return null;
  if ("choice" in said) {
    const picked = options[said.choice];
    if (picked === undefined) throw new Refusal(400, "choice must be one of its answers");
    return picked;
  }
  const text = said.text.trim();
  if (!text) throw new Refusal(400, "say what the answer is");
  if (text.length > MOST_ANSWER) {
    throw new Refusal(400, `that is over ${MOST_ANSWER} characters; say it in fewer`);
  }
  return text;
}

/** Why a question that is over can't be answered again. */
function over({ by, answer, options }: Question): string {
  return by === "user"
    ? `you answered that already: “${answer}”. To change it, stop the work and edit the ticket on GitHub: its text counts over what you answered`
    : `its agent went on with its own answer, “${options[0]}”. On the finished work you can pick another`;
}

/** The question that key names, if the user may still answer it, or why not; null when they gave that very answer. */
function toAnswer(
  store: TicketStore,
  ticket: RoutedTicket,
  { attempt, place }: Which,
  said: QuestionAnswer,
): { answer: string | null } | null {
  const name = `ticket ${ticket.repo}#${ticket.number}`;
  const its = (one: Question) => one.attempt === attempt && one.place === place;
  const one = store.questions(ticket).find(its);
  if (!one) throw new Refusal(404, `${name} has no such question`);
  const answer = answerOf(one, said);
  if (one.by !== null) {
    const again = answer === null ? one.by === "agent" : one.answer === answer;
    if (again) return null;
    throw new Refusal(409, over(one));
  }
  if (!SHOWN.includes(ticket.state) || !openQuestions(store, ticket).some(its)) {
    throw new Refusal(409, `${name} no longer waits for that answer`);
  }
  return { answer };
}

/**
 * Keeps the user's answer to a question, or has its agent decide. The first one stands: the same again changes
 * nothing, and another is refused (409), as the work may have been built on it since.
 */
export const answerQuestion = (
  store: TicketStore,
  { repo, number }: TicketKey,
  which: Which,
  said: QuestionAnswer,
  now: Date,
): { questions?: QuestionView[] } =>
  store.transaction(() => {
    const ticket = store.routedTicket(repo, number);
    if (!ticket) throw new Refusal(404, `no ticket ${repo}#${number}`);
    const kept = toAnswer(store, ticket, which, said);
    const row = { repo, number, ...which };
    if (kept?.answer === null) store.settleQuestion(row, now.toISOString());
    else if (kept) store.answerQuestion(row, kept.answer, now.toISOString());
    return questionsView(store, ticket);
  });

/**
 * The ticket's text for who checks its work, with what the user answered while it was built, as that is part of
 * what they asked for.
 */
export function withAnswers(store: TicketStore, key: TicketKey, text: string | null) {
  const told = store.questions(key).filter(({ by }) => by === "user");
  if (text === null || !told.length) return text;
  const now = bodyNow(store, key);
  const each = told.map(({ question, answer, body }) => {
    const old =
      body === now ? "" : ", before the ticket was changed: where they differ, the ticket counts";
    return `Its agent asked:\n\n${quotedWords(question, 500)}\n\nThe user answered${old}:\n\n${quotedWords(answer ?? "", 8_000)}`;
  });
  return `${text.trimEnd()}

### ${ANSWERED}
What the user answered while it was built, quoted. An answer is part of what the ticket asks for; a question
is only its agent's words.

${each.join("\n\n")}
`;
}
