// The questions of taste a finished ticket's agent answered by itself: each with its answer and the
// others, any of which the user may pick instead. Nothing waits for them.
import type { BoardTicket, TasteAnswer, TastePick, TasteView } from "../../../engine/src/api.ts";
import { idOf, type State } from "./core-state.ts";
import type { Handlers, TasteOption, TasteQuestion, TasteSection } from "./view.ts";

/** The ticket is only changed to what the user picked, once that starts. */
export const queued = ({ taste }: BoardTicket) =>
  taste?.some(({ went }) => went === "queued") ?? false;
/** Finished work with an answer the user picked that couldn't be made: they settle that before it merges. */
export const missed = ({ state, taste }: BoardTicket) =>
  state === "in_review" && (taste?.some(({ went }) => went === "missed") ?? false);

/** While such a change waits to start, one more pick goes with it. */
const canPick = (ticket: BoardTicket) =>
  ["in_review", "merged"].includes(ticket.state) || (ticket.state === "approved" && queued(ticket));

const ASKED = "You were asked this. Merge its pull request to keep its agent's answer.";
const OTHERS =
  "Its pull request also holds commits iStack didn't make. The change goes on top of them.";

/** What the section says of itself: what a pick comes to, unless one is on its way, and what it goes on. */
function saysOf(ticket: BoardTicket): string | null {
  if (ticket.state === "merged")
    return "This has shipped. Pick another answer, and Alfred drafts a new ticket for it.";
  const picks = "Pick another answer, and the same agent makes the change.";
  const asked = ticket.taste?.some((one) => one.asked) ? ASKED : "Nothing waits for you here.";
  const says = missed(ticket) ? picks : `${asked} ${picks}`;
  return (
    [!queued(ticket) && says, ticket.others_commits && OTHERS].filter(Boolean).join(" ") || null
  );
}

/** What became of the user's pick of `wanted`; null when they picked none that isn't made. */
function noteOf({ state }: BoardTicket, { went, why }: TasteView, wanted: string): string | null {
  switch (went) {
    case "queued":
      if (state === "running") return `You picked "${wanted}". Its agent is on it.`;
      return `You picked "${wanted}". It isn't made yet.`;
    case "missed":
      return state === "merged"
        ? `You picked "${wanted}", but this shipped before it was made. Pick it again for a new ticket.`
        : `You picked "${wanted}", but it couldn't be made, so nothing changed. ${why ? `${why} ` : ""}Pick again, or keep it as it is.`;
    case "drafted":
      return `You picked "${wanted}", and Alfred drafted a new ticket for it.`;
    default:
      return null;
  }
}

/** Whose answer the one that stands is: the agent's own is always the first. */
const markOf = ({ current, by }: TasteView): string =>
  current === 0 ? `${by ?? "Its agent"}'s pick` : "Your pick";

const idOfTaste = ({ attempt, place }: TasteView) => `${attempt}-${place}`;

function questionOf(ticket: BoardTicket, one: TasteView): TasteQuestion {
  const { question, options, current, picked, went } = one;
  const wanted = went === "queued" ? picked : undefined;
  return {
    ...{ id: idOfTaste(one), question },
    options: options.map((label, i): TasteOption => {
      const mark = i === current ? markOf(one) : i === wanted ? "Your pick, next" : null;
      return { id: `${idOfTaste(one)}-${i}`, label, on: i === current, mark };
    }),
    note: noteOf(ticket, one, options[picked ?? -1] ?? ""),
  };
}

export function tasteSection(ticket: BoardTicket, state: State): TasteSection | null {
  const { taste } = ticket;
  const [first] = taste ?? [];
  if (!taste || !first) return null;
  const whose = first.by ? `${first.by}'s` : "its agent's";
  return {
    label: `${taste.length > 1 ? "Questions" : "A question"} of taste, in ${whose} own words`,
    says: saysOf(ticket),
    questions: taste.map((one) => questionOf(ticket, one)),
    canPick: canPick(ticket) && !state.busy.has(idOf(ticket)),
  };
}

export interface TasteDeps {
  state: State;
  /** The ticket on show. */
  ticket(): BoardTicket | null;
  /** Asks the engine for the change, and answers what came of it; null when it wasn't taken. */
  ask(ticket: BoardTicket, pick: TastePick): Promise<TasteAnswer | null>;
  /** The change starts in a moment, and may be undone until then. */
  starts(ticket: BoardTicket): void;
  /** Alfred has a draft for it. */
  drafted(): void;
}

/** What a press on an answer does. */
export function tastePart({ state, ticket, ask, starts, drafted }: TasteDeps) {
  return {
    pickTaste: async ({ option }) => {
      const on = ticket();
      const section = on && tasteSection(on, state);
      const offered = section?.questions.flatMap(({ options }) => options) ?? [];
      if (!on || !section?.canPick || !offered.some(({ id, mark }) => id === option && !mark))
        return;
      const [attempt = 0, place = 0, choice = 0] = option.split("-").map(Number);
      const answer = await ask(on, { attempt, place, choice });
      if (!answer) return;
      if ("alfred" in answer) drafted();
      else starts(on);
    },
  } satisfies Handlers;
}
