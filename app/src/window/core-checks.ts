// What the window says of the checks that judge every change: the ones a finished ticket's change
// loosens, and the ones switched off on GitHub, for which nothing merges by itself.
import type { BoardTicket, ChecksOff } from "../../../engine/src/api.ts";
import { plainText } from "./core-names.ts";
import { proofOf, type State } from "./core-state.ts";
import type { LoosenedView } from "./view.ts";

/** The checks a ready ticket's change loosens, as its proof was read; null when it loosens none. */
export function loosenedView(ticket: BoardTicket, state: State): LoosenedView | null {
  const loosened = proofOf(state, ticket)?.page?.loosened;
  if (loosened === undefined || loosened?.checks.length === 0) return null; // not read yet, or none
  if (loosened === null) {
    const intro = "iStack couldn't read from GitHub whether this change loosens a check.";
    return { intro, rows: [], says: null };
  }
  const { checks, says } = loosened;
  const it = checks.length > 1 ? `${checks.length} checks` : "a check";
  return {
    intro: `This change loosens, or may loosen, ${it}. Look closely before you merge it.`,
    rows: checks.map(({ check, file, before, after }) => ({
      ...{ check, file, before: `Before: ${before}`, after: `After: ${after}` },
    })),
    says: says ? `Its agent says why: “${plainText(state, says)}”` : "Its agent doesn't say why.",
  };
}

/** In the user's own time zone. */
export const when = (at: string): string =>
  new Date(at).toLocaleString("en-US", {
    ...{ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
  });

/** How many checks that are off are named; more are counted. */
const NAMED = 3;

function offWords({ off, unread }: ChecksOff): string {
  if (!off.length)
    return `Nothing merges by itself: iStack couldn't read from GitHub whether its checks are on (${unread?.why}), since ${when(unread?.since ?? "")}. Merging waits until it can.`;
  const named = off.slice(0, NAMED).map(({ what, since }) => `${what} (noticed ${when(since)})`);
  const more = off.length > NAMED ? `; and ${off.length - NAMED} more` : "";
  const [one, back] = off.length > 1 ? ["Checks are", "they are"] : ["A check is", "it is"];
  const rest = unread ? ` iStack couldn't read whether the others are on: ${unread.why}.` : "";
  return `${one} switched off on GitHub: ${named.join("; ")}${more}.${rest} Merging waits until ${back} back on.`;
}

/** What is switched off, while iStack may merge by itself; null while nothing is, as far as it knows. */
export function checksOffWords({ autoMerge, board }: State): string | null {
  if (autoMerge?.auto_merge !== "on" || !board?.checks_off) return null;
  return offWords(board.checks_off);
}
