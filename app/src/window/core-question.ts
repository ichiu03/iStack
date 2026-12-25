// What an agent asked the user about the product: each question with its agent's own answer first, a button
// for each answer, a box for the user's own words, and what became of those they answered.
import type { BoardTicket, QuestionAnswer, QuestionView } from "../../../engine/src/api.ts";
import { idOf, type State } from "./core-state.ts";
import type { AskedQuestion, Handlers, QuestionSection } from "./view.ts";

const isOpen = ({ answer }: QuestionView) => answer === undefined;
/** Its agent asked the user something that they haven't answered. */
export const asksUser = ({ questions = [] }: BoardTicket): boolean => questions.some(isOpen);

const keyOf = ({ attempt, place }: QuestionView) => `${attempt}-${place}`;
/** Where what the user types for one is kept. */
const textKey = (ticket: BoardTicket, id: string) => `${idOf(ticket)} ${id}`;

/** What goes on meanwhile. Once nothing does, what the ticket says of itself is that it waits. */
const saysOf = ({ state }: BoardTicket, open: number): string | null =>
  state === "running" && open
    ? `Only what is named here waits for ${open > 1 ? "an answer" : "your answer"}. The rest goes on.`
    : null;

/** How long after an answer was taken no other is. */
const MOVED_MS = 1_000;

/** The first answer stands, as the work may have gone on from it. */
const CHANGE =
  "To change an answer, stop the work and edit the ticket on GitHub: its text counts over what you answered.";

function askedOf(ticket: BoardTicket, one: QuestionView, state: State): AskedQuestion {
  const { question, options, why, waits, answer = null, by } = one;
  const id = keyOf(one);
  const said = { id, question, why, waits, answer };
  if (answer !== null) return { ...said, options: [], form: null, decide: null };
  const busy = state.busy.has(idOf(ticket));
  const text = state.answerTexts.get(textKey(ticket, id)) ?? "";
  const who = by ?? "its agent";
  return {
    ...said,
    options: options.map((label, i) => ({ label, mark: i ? null : `${by ?? "Its agent"}'s pick` })),
    form: { text, busy, canSend: !busy && text.trim() !== "" },
    decide: `Let ${who} decide`,
  };
}

export function questionSection(ticket: BoardTicket, state: State): QuestionSection | null {
  const { questions = [] } = ticket;
  const [first] = questions;
  if (!first) return null;
  const open = questions.filter(isOpen).length;
  const what = `${questions.length > 1 ? "Questions" : "A question"} for you`;
  return {
    label: `${what}, in ${first.by ? `${first.by}'s` : "its agent's"} own words`,
    says: saysOf(ticket, open),
    questions: questions.map((one) => askedOf(ticket, one, state)),
    change: open < questions.length ? CHANGE : null,
  };
}

export interface QuestionDeps {
  state: State;
  changed(): void;
  /** The ticket on show. */
  ticket(): BoardTicket | null;
  /** The ticket on show came in another's place just now, so a press may be meant for that one. */
  isUnread(): boolean;
  /** Sends the engine the answer; whether it was taken. */
  send(
    ticket: BoardTicket,
    which: { attempt: number; place: number },
    said: QuestionAnswer,
  ): Promise<boolean>;
}

/** What the box and the buttons do. What is typed for one question stays with that one. */
export function questionPart({ state, changed, ticket, isUnread, send }: QuestionDeps) {
  /** When the last answer was taken: what is left moves up then, under a pointer that may press again. */
  let taken = 0;
  const shown = (id: string) => {
    if (isUnread() || Date.now() - taken < MOVED_MS) return null;
    const on = ticket();
    const one = on?.questions?.find((each) => keyOf(each) === id && isOpen(each));
    return on && one && !state.busy.has(idOf(on)) ? { on, one } : null;
  };
  return {
    typeAnswer: ({ question, text }) => {
      const on = ticket();
      if (!on) return;
      state.answerTexts.set(textKey(on, question), text);
      changed();
    },
    answerAgent: async ({ question, said }) => {
      const at = shown(question);
      if (!at) return;
      const { attempt, place } = at.one;
      const kept = textKey(at.on, question);
      const text = state.answerTexts.get(kept)?.trim() ?? "";
      const own = said === "typed" ? { text } : said;
      if ("text" in own && !own.text) return;
      if (await send(at.on, { attempt, place }, own)) {
        taken = Date.now();
        state.answerTexts.delete(kept);
        changed();
      }
    },
  } satisfies Handlers;
}
