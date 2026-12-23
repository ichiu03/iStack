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
  const open = criteria.filter((one) => one.status !== "proven").length;
  if (open) {
    const of = `${open} of ${criteria.length} parts of the definition of done`;
    return `${of} ${open === 1 ? "isn't" : "aren't"} proven`;
  }
  return done ? null : reasons.filter((reason) => reason !== NO_VERDICT).join("; ") || null;
}

/** How a reviewed ticket was checked; what nobody has reviewed says so by itself (`flags`). */
function checked({ run }: BoardTicket, page: EvidencePage | null): string | null {
  if (!run?.review) return null;
  if (!page) return `${PASSED} when iStack last looked.`;
  const short = gap(page);
  return short ? `Its review passed, but ${short}.` : `${PASSED}.`;
}

const bare = (title: string) => title.trim().replace(/\.$/, "");

/**
 * What its run says it did: the pull request's title, unless the ticket or the description says the
 * same, and what the description says changed.
 */
function did({ title: asked }: BoardTicket, page: EvidencePage | null): string[] {
  const title = bare(page?.pr?.title ?? "");
  const changed = page?.pr?.changed ?? "";
  const known =
    !title || title === bare(asked) || changed.toLowerCase().includes(title.toLowerCase());
  return [known ? "" : `${title}.`, changed];
}

/** Null unless the ticket is ready to check. */
export function finished(ticket: BoardTicket, state: State): string | null {
  if (ticket.category !== "ready") return null;
  const page = proofOf(state, ticket)?.page ?? null;
  const words = [...did(ticket, page), checked(ticket, page)].filter(Boolean).join(" ");
  return words ? plainText(state, words) : null;
}
