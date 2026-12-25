// What the window says of a newer pstack that iStack didn't take by itself (engine/src/pstack/newest.ts): a
// card under "Needs you" that opens on why, with the user's choice; and of one it did take, in the report, with
// the way back. Pure. It is no ticket.
import type { CatchUp, PstackWaiting } from "../../../engine/src/api.ts";
import type { State } from "./core-state.ts";
import type { Card, ReportButton, ReportEntry, ReportGroup } from "./view.ts";

export const PSTACK_CARD = "pstack-update";

const waiting = ({ board }: State): PstackWaiting | null => board?.pstack?.waiting ?? null;

/** Whether nothing is known of a newer one: no look for it has worked for long. */
const isUnseen = ({ id }: PstackWaiting) => id === 0;

function headOf(one: PstackWaiting): [title: string, line: string] {
  if (one.usable) return ["pstack has an update for you to look at", `New: ${one.changed}`];
  return isUnseen(one)
    ? ["iStack can't look for a newer pstack", "Your agents go on with the one they have"]
    : ["pstack's newest version doesn't work here", "Your agents go on with the one before"];
}

/** Its card, which stands above the tickets; none while nothing waits. */
export function pstackCards(state: State): Card[] {
  const one = waiting(state);
  if (!one) return [];
  const [title, line] = headOf(one);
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
  const cant = isUnseen(one)
    ? `${first}. Your agents go on with the one they have.`
    : `Your agents can't use ${named}: ${first}. They go on with the one before.`;
  const text = one.usable
    ? `${first}.${rest.length ? ` And ${rest.length} more.` : ""} So your agents don't use ${named} yet.`
    : cant;
  const [action, other] = one.usable ? ["Use it", "Keep the old one"] : ["Got it", null];
  return { kind: "pstack" as const, notice: { text, tone: "error" as const, action, other } };
}

/** What a button of the notice answers: whether to use that version. */
export function pstackAnswer(state: State, other: boolean): { id: number; use: boolean } | null {
  const one = waiting(state);
  return one && { id: one.id, use: one.usable && !other };
}

/** The report's part on one iStack took by itself. Only while it is in use is there a way back. */
export function pstackGroup(
  { board }: State,
  { pstack: one }: CatchUp,
  when: (at: string) => string,
): ReportGroup {
  const label = "What your agents work by";
  if (!one) return { id: "pstack", label, entries: [] };
  const back: ReportButton = {
    ...{ id: "back", label: "Go back to the pstack before this one" },
    intent: { do: "pstackBack", id: one.id },
  };
  const isUsed = board?.pstack?.id === one.id;
  const entry: ReportEntry = {
    ...{ id: `pstack-${one.id}`, number: "pstack", title: one.version, tag: when(one.at) },
    ...{ what: null, advice: null, risk: null, todo: null, said: null, proof: null },
    why: `Your agents work by it since then. What is new: ${one.changed}.`,
    notes: isUsed ? [] : ["Your agents don't use it any more."],
    buttons: isUsed ? [back] : [],
  };
  return { id: "pstack", label, entries: [entry] };
}
