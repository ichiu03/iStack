// What the window says of the checks that judge every change: what a finished ticket's change does to
// them, line by line, and the ones switched off on GitHub, for which nothing merges by itself.
import type {
  BoardTicket,
  ChangedCheck,
  ChecksChanged,
  ChecksOff,
  EvidencePage,
} from "../../../engine/src/api.ts";
import { plainText } from "./core-names.ts";
import { proofOf, type State } from "./core-state.ts";
import type { ChecksView } from "./view.ts";

/** How many of a file's lines are shown before they fold. */
const MOST_LINES = 12;

const UNCHANGED = { above: "Unchanged, above", below: "Unchanged, below" };
/** In a file that is otherwise free, what stands beside a line may be new as well. */
const NEXT_TO = { above: "Just above", below: "Just below" };

function fileView(one: ChangedCheck): ChecksView["files"][number] {
  const { file, facts, changes, lines_only } = one;
  const lines = changes.reduce((sum, { lines }) => sum + lines, 0);
  return {
    ...{ file, facts, beside: lines_only ? NEXT_TO : UNCHANGED },
    fold: lines > MOST_LINES ? `Show its ${lines} changed lines` : null,
    changes: changes.map(({ above, before, after, below }) => ({ above, before, after, below })),
  };
}

const ASKS =
  "Your tests-approved label on its pull request is your yes to all of it. It covers the newest commit there as you add it.";
const unsure = (rest: string) => `iStack couldn't check whether it changes ${rest}.`;
const MOVES = "test files as they are, to where the tests are run from too.";

/** What there is to see, in a sentence or two; "" for nothing. */
function seen({ files, moved, all }: ChecksChanged, commit: string, waits: boolean): string {
  const what = files.some(({ other }) => other)
    ? "Every line the test-change guard asks about"
    : "Every line it changes in the tests and checks that judge it";
  const every = `${what}, as of commit ${commit}.`;
  const some = files.length > 0 && every;
  const moves = moved && (files.length || waits) && `It ${some ? "also" : "only"} moves ${MOVES}`;
  // The guard reads the commits themselves, where iStack has only what GitHub shows of them.
  const nothing =
    waits && !some && !moves && "GitHub doesn't show what the test guard found in it.";
  return [some, moves, nothing, !all && unsure(some ? "others" : "any")].filter(Boolean).join(" ");
}

/** What a finished ticket's change does to the tests and checks, as its proof was read; null when it
 * leaves them alone. */
export function checksView(ticket: BoardTicket, state: State): ChecksView | null {
  const page: EvidencePage | null | undefined = proofOf(state, ticket)?.page;
  if (page?.checks === undefined) return null; // not read yet
  const link = `https://github.com/${ticket.repo}/pull/${ticket.pr}/files`;
  if (page.checks === null) {
    const intro = "iStack couldn't read from GitHub whether this change touches tests or checks.";
    return { intro, files: [], says: null, link };
  }
  const { files, says } = page.checks;
  const waits = ticket.category === "ready" && page.guard.state === "needs-label";
  const what = seen(page.checks, page.pr.head.slice(0, 7), waits);
  if (!what) return null;
  return {
    intro: waits ? `${what} ${ASKS}` : what,
    files: files.map(fileView),
    says: says && `Its agent says: ${plainText(state, says)}`,
    link,
  };
}

/** In the user's own time zone. */
export const when = (at: string): string =>
  new Date(at).toLocaleString("en-US", {
    ...{ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
  });

/** How many checks that are off are named; more are counted. */
const NAMED = 3;

const EVERYWHERE = "under Settings, Rules, and under Actions there";
const BY_HAND = "You can still merge there yourself.";

/** Where on GitHub what is off is switched on, by the engine's words for it; "" for nowhere. */
function whereOn(off: ChecksOff["off"]): string {
  const has = (words: RegExp) => off.some(({ what }) => words.test(what));
  const places = [
    has(/is no longer required/) && "under Settings, Rules",
    has(/^the workflow /) && "under Actions",
  ].filter(Boolean);
  return places.length ? ` That is ${places.join(", and ")}.` : "";
}

function offWords({ off, unread }: ChecksOff): string {
  // FREE_PLAN (engine/src/api.ts): not something to wait for, or to switch on.
  if (!off.length && unread?.why.startsWith("GitHub's free plan "))
    return `Nothing merges by itself: ${unread.why}, so you merge there on GitHub.`;
  if (!off.length)
    return `Nothing merges by itself: iStack couldn't read from GitHub whether its checks are on (${unread?.why}), since ${when(unread?.since ?? "")}. They are ${EVERYWHERE}. ${BY_HAND}`;
  const named = off.slice(0, NAMED).map(({ what, since }) => `${what} (noticed ${when(since)})`);
  const more = off.length > NAMED ? `; and ${off.length - NAMED} more` : "";
  const [one, back] = off.length > 1 ? ["Checks are", "they are"] : ["A check is", "it is"];
  const rest = unread ? ` iStack couldn't read whether the others are on: ${unread.why}.` : "";
  return `${one} switched off on GitHub: ${named.join("; ")}${more}.${rest} Nothing merges by itself until ${back} back on.${whereOn(off)} ${BY_HAND}`;
}

/** What is switched off, as the board says while iStack may merge by itself; null while nothing is. The
 * window's own copy of that setting isn't asked: it is as old as the last time the settings were open. */
export const checksOffWords = ({ board }: State): string | null =>
  board?.checks_off ? offWords(board.checks_off) : null;
