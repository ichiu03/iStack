// What a finished ticket's run did and how far that was checked, in a line or two. The catch-up report
// says the same of its checks (engine/src/conductor/catch-up.ts).
import type { BoardTicket, EvidencePage } from "../../../engine/src/api.ts";
import { plainText } from "./core-names.ts";
import { proofOf, type State } from "./core-state.ts";

const PASSED = "Its checks and its review passed";
/** Not a gap in a ticket whose review is known to have passed. */
const NO_VERDICT = "no review verdict yet";

/** What `page` is short of, though the review passed; null when nothing is. */
function gap({ done, criteria, reasons }: EvidencePage): string | null {
  if (done) return null;
  const open = criteria.filter((one) => one.status !== "proven").length;
  if (open) {
    const of = `${open} of ${criteria.length} parts of the definition of done`;
    return `${of} ${open === 1 ? "isn't" : "aren't"} proven`;
  }
  return reasons.filter((reason) => reason !== NO_VERDICT).join("; ") || null;
}

/** How a reviewed ticket was checked; what nobody has reviewed says so by itself (`flags`). */
function checked({ run }: BoardTicket, page: EvidencePage | null): string | null {
  if (!run?.review) return null;
  if (!page) return `${PASSED} when iStack last looked.`;
  const short = gap(page);
  return short ? `Its review passed, but ${short}.` : `${PASSED}.`;
}

/** Null unless the ticket is ready to check. The pull request's title is what its run says it did. */
export function finished(ticket: BoardTicket, state: State): string | null {
  if (ticket.category !== "ready") return null;
  const page = proofOf(state, ticket)?.page ?? null;
  const title = page?.pr?.title.trim().replace(/\.$/, "");
  const did = title && title !== ticket.title ? `${title}.` : null;
  const words = [did, checked(ticket, page)].filter((one) => one !== null).join(" ");
  return words ? plainText(state, words) : null;
}
