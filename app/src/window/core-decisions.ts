// A ticket's decision logs: when the window reads them, and what a look draws of them. They are only
// written as a run ends, so they are read as their panel opens and as another ticket comes on show.
import type { BoardTicket, DecisionRow } from "../../../engine/src/api.ts";
import type { IstackBridge } from "../bridge.ts";
import { plainLog } from "./core-names.ts";
import { idOf, NOT_READ, type State, whyNot } from "./core-state.ts";
import type { DecisionsView, DecisionView, TicketView } from "./view.ts";

export interface DecisionsDeps {
  state: State;
  bridge: Pick<IstackBridge, "decisions">;
  ticket(): BoardTicket | null;
  changed(): void;
}

/** Reads the logs of the ticket on show while their panel is open. */
export const decisionsPart =
  ({ state, bridge, ticket, changed }: DecisionsDeps) =>
  async (): Promise<void> => {
    const on = ticket();
    if (state.panel !== "decisions" || !on) return;
    const of = idOf(on);
    if (state.decisions.of !== of) state.decisions = { ...NOT_READ, of };
    changed();
    const read = await bridge.decisions(on).then(
      (runs) => ({ runs, error: null }),
      (why) => ({ runs: null, error: `Couldn't read the decision log: ${whyNot(why)}` }),
    );
    if (state.decisions.of !== of) return; // another ticket was opened meanwhile
    state.decisions = { of, ...read };
    changed();
  };

/** What the ticket itself says of them: that there are some to open, or none, and why. */
export function decisionsOf({ decisions }: BoardTicket): TicketView["decisions"] {
  if (!decisions) return null;
  const { kept, note } = decisions;
  return { kept, text: kept ? "Decision log" : `No decision log. ${note ?? ""}`.trim() };
}

/** "May 24, 9:02 AM", or as it was written where that is no time. */
function when(ts: string): string {
  const at = new Date(ts);
  if (!/T\d\d:\d\d/.test(ts) || Number.isNaN(at.getTime())) return ts;
  return at.toLocaleString("en-US", {
    ...{ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
  });
}

const row = (state: State, one: DecisionRow, i: number): DecisionView => {
  const said = (text: string) => plainLog(state, text);
  return {
    ...{ id: String(i), decision: said(one.decision) },
    tag: [when(one.ts), said(one.phase)].filter(Boolean).join(", "),
    facts: [
      { label: "Why", text: said(one.why) || "It didn't say." },
      { label: "Evidence", text: said(one.evidence) || "None given." },
      ...(one.result ? [{ label: "Result", text: said(one.result) }] : []),
    ],
  };
};

export function decisionsView(state: State, ticket: BoardTicket | null): DecisionsView | null {
  if (state.panel !== "decisions") return null;
  // Those of another ticket stay unread for a moment when it took this one's place by itself.
  const of = ticket && idOf(ticket);
  const { runs, error } = state.decisions.of === of ? state.decisions : NOT_READ;
  const title = ticket ? `#${ticket.number} decision log` : "Decision log";
  const waiting = runs || error || !ticket ? null : "Loading…";
  const none = runs?.length === 0 ? "No run has left a decision log yet." : null;
  return {
    ...{ title, waiting: waiting ?? none, error },
    runs: (runs ?? []).map(({ attempt, note, rows }) => ({
      ...{ id: String(attempt), label: `Run ${attempt}` },
      note: rows.length ? note : `No decision log. ${note ?? ""}`.trim(),
      rows: rows.map((one, i) => row(state, one, i)),
    })),
  };
}
