// The page of a finished ticket as the user reads it before their yes: what is risky about it, in one place.
import type { BoardTicket } from "../../../engine/src/api.ts";
import { plainText } from "./core-names.ts";
import { isDone, waitsFor } from "./core-stand.ts";
import type { State } from "./core-state.ts";
import type { TicketView } from "./view.ts";

const bare = (text: string) => text.toLowerCase().replace(/\.$/, "");

/** Null for any other ticket. `because` is said at the top of the page, so what that says already is left out. */
export function reviewSection(
  ticket: BoardTicket,
  state: State,
  because: string | null,
): TicketView["review"] {
  if (ticket.state !== "in_review" || !isDone(ticket, state)) return null;
  const said = bare(because ?? "");
  const risks = (waitsFor(ticket, state)?.risky ?? []).map((one) => plainText(state, one));
  return { risks: risks.filter((one) => !said.includes(bare(one))) };
}
