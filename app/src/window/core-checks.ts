// What the window says of the checks that judge every change: what a finished ticket's change does to
// them, line by line, and the ones switched off on GitHub, for which nothing merges by itself.
import type {
  BoardTicket,
  ChangedCheck,
  ChecksOff,
  EvidencePage,
} from "../../../engine/src/api.ts";
import { plainText } from "./core-names.ts";
import { proofOf, type State } from "./core-state.ts";
import type { ChecksView } from "./view.ts";

/** How many of a file's lines are shown before they fold. */
const MOST_LINES = 12;

function fileView({ file, facts, changes }: ChangedCheck): ChecksView["files"][number] {
  const lines = changes.reduce((sum, one) => sum + one.lines, 0);
  const fold = lines > MOST_LINES ? `Show its ${lines} changed lines` : null;
  return { file, facts, fold, changes: changes.map(({ before, after }) => ({ before, after })) };
}

const ASKS = "Your tests-approved label on its pull request is your yes to all of it.";
const UNSURE = "iStack couldn't check whether it changes others.";

/** What a finished ticket's change does to the tests and checks, as its proof was read; null when it
 * leaves them alone. */
export function checksView(ticket: BoardTicket, state: State): ChecksView | null {
  const page: EvidencePage | null | undefined = proofOf(state, ticket)?.page;
  if (page?.checks === undefined) return null; // not read yet
  if (page.checks === null) {
    const intro = "iStack couldn't read from GitHub whether this change touches tests or checks.";
    return { intro, files: [], says: null };
  }
  const { files, all, says } = page.checks;
  if (!files.length && all) return null;
  const waits = ticket.category === "ready" && page.guard.state === "needs-label";
  const these = files.length ? "Every line it changes in the tests and checks that judge it." : "";
  const intro = [these, !all && UNSURE, waits && ASKS].filter(Boolean).join(" ");
  return {
    intro,
    files: files.map(fileView),
    says: says && `Its agent says: ${plainText(state, says)}`,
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

/** What is switched off, while iStack may merge by itself; null while nothing is, as far as it knows.
 * While reviews hold all merging, nobody asks GitHub, so what was last found may no longer be so. */
export function checksOffWords({ autoMerge, board }: State): string | null {
  if (autoMerge?.auto_merge !== "on" || autoMerge.held || !board?.checks_off) return null;
  return offWords(board.checks_off);
}
