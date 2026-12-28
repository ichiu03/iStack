// What a finished ticket's run did and how far that was checked, in a line or two. The catch-up report
// says the same of its checks (`checked` in engine/src/conductor/catch-up.ts).
import type { BoardTicket, EvidencePage } from "../../../engine/src/api.ts";
import { plainText } from "./core-names.ts";
import { isFinished, proofOf, type State } from "./core-state.ts";

const PASSED = "Its checks and its review passed";
/** Not a gap in a ticket whose review is known to have passed. */
const NO_VERDICT = "no review verdict yet";

/** A note the done check leaves on a review, of one done item. */
const NOT_PROVEN = /^C\d+ is (?:unproven|inconclusive|unmet): /;

/** That `open` of the `all` parts aren't proven, or weren't; null when none is open. */
function unproven(open: number, all: number, now: boolean): string | null {
  if (!open) return null;
  const [one, many] = now ? ["isn't", "aren't"] : ["wasn't", "weren't"];
  if (all < 2) return `its definition of done ${one} proven`;
  return `${open} of ${all} parts of the definition of done ${open < 2 ? one : many} proven`;
}

/** What `page` is short of, though the review passed; null when nothing is. */
function gap({ done, criteria, reasons }: EvidencePage): string | null {
  const open = criteria.filter((one) => one.status !== "proven").length;
  const left = done ? "" : reasons.filter((reason) => reason !== NO_VERDICT).join("; ");
  return unproven(open, criteria.length, true) ?? (left || null);
}

/** How a reviewed ticket was checked; what nobody has reviewed says so by itself (`flags`). */
function checked({ run, brief }: BoardTicket, page: EvidencePage | null): string | null {
  if (!run?.review) return null;
  const open = run.review.notes.filter((note) => NOT_PROVEN.test(note)).length;
  const short = page ? gap(page) : unproven(open, brief.done.length, false);
  const last = page ? "" : " when iStack last looked";
  return short ? `Its review passed, but ${short}${last}.` : `${PASSED}${last}.`;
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

/** Null unless the ticket is ready to check or has shipped. */
export function finished(ticket: BoardTicket, state: State): string | null {
  if (!isFinished(ticket)) return null;
  const page = proofOf(state, ticket)?.page ?? null;
  const words = [...did(ticket, page), checked(ticket, page)].filter(Boolean).join(" ");
  return words ? plainText(state, words) : null;
}
