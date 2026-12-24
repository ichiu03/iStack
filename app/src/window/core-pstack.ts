// What the window says of a newer pstack that iStack didn't take by itself (engine/src/pstack/newest.ts): a
// card under "Needs you" that opens on why, with the user's choice. Pure. It is no ticket.
import type { PstackWaiting } from "../../../engine/src/api.ts";
import type { State } from "./core-state.ts";
import type { Card } from "./view.ts";

export const PSTACK_CARD = "pstack-update";

const waiting = ({ board }: State): PstackWaiting | null => board?.pstack?.waiting ?? null;

/** Its card, which stands above the tickets; none while nothing waits. */
export function pstackCards(state: State): Card[] {
  const one = waiting(state);
  if (!one) return [];
  const [title, line] = one.usable
    ? ["pstack has an update for you to look at", `New: ${one.changed}`]
    : ["pstack's newest version doesn't work here", "Your agents go on with the one before"];
  return [
    {
      ...{ id: PSTACK_CARD, number: "pstack", title, line, selected: false, tag: null },
      ...{ tone: "problem" as const, agent: null },
    },
  ];
}

/** What the open card says, while there is one, and its buttons. */
export function pstackNotice(state: State) {
  const one = state.pstackOpen ? waiting(state) : null;
  if (!one) return null;
  const named = `pstack${one.version && ` ${one.version}`}`;
  const [first = "", ...rest] = one.why;
  // Short, as a look shows four lines of a notice.
  const text = one.usable
    ? `${first}.${rest.length ? ` And ${rest.length} more.` : ""} So your agents don't use ${named} yet.`
    : `Your agents can't use ${named}: ${first}. They go on with the one before.`;
  const [action, other] = one.usable ? ["Use it", "Keep the old one"] : ["Got it", null];
  return { kind: "pstack" as const, notice: { text, tone: "error" as const, action, other } };
}

/** What a button of the notice answers: whether to use that version. */
export function pstackAnswer(state: State, other: boolean): { id: number; use: boolean } | null {
  const one = waiting(state);
  return one && { id: one.id, use: one.usable && !other };
}
