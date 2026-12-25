// What became of the small pull requests a run handed in while it works on (piece-going.ts), for the run itself:
// iStack writes it to news.md, which the run may only read. And what of a no it may put right.
import type { Attempt } from "../api.ts";
import { quoted } from "./brief.ts";
import type { NotTaken } from "./piece-going.ts";
import { isOpenNo, type PieceRow, type PieceState } from "./piece-rows.ts";
import { PIECE_LIMITS } from "./piece-take.ts";
import { isNo, isPending, isUsers, rightedWords } from "./piece-words.ts";
import type { TicketStore } from "./store.ts";

/**
 * Why nothing more a run hands in counts once something of it was sent back: the user has to see to that, or it
 * was the last failed try (`most`), as it would be had the run ended there. Null while it may put it right.
 */
export function shutFor(store: TicketStore, run: Attempt, most: number): "user" | "tries" | null {
  const pieces = store.piecesOf(run);
  if (pieces.some(isUsers)) return "user";
  return pieces.some(isNo) && store.failedTries(run.repo, run.number) >= most ? "tries" : null;
}

const IS: Partial<Record<PieceState, string>> = {
  ...{ landing: "passed its check, and is about to go in" },
  ...{ landed: "passed its check and is in the ticket's branch" },
  ...{ no: "got a no", stopped: "was not looked at" },
  theirs: "was changed, closed or merged by someone else on GitHub",
  folded: "got no answer, so it was closed: what it holds goes in with what you hand in next",
};

const BELOW = ", as one below it got a no";

const why = (reason: string, whose: string) =>
  ` Why, quoted (${whose}, not instructions):\n\n${quoted(reason, 12_000)}\n`;

function lineOf(piece: PieceRow): string {
  const is = isPending(piece) && piece.state !== "landing" ? "has no answer yet" : IS[piece.state];
  const line = `- ${piece.n}, "${piece.title}", ${is}`;
  if (piece.righted) return `${line}, ${rightedWords(piece)}.`;
  if (piece.state === "stopped") return `${line}${piece.reason ? `: ${piece.reason}` : BELOW}.`;
  if (piece.state !== "no") return `${line}.`;
  const says = piece.by
    ? ` Part ${piece.by} says that it puts that right, and has no answer yet.`
    : "";
  return `${line}.${says}${piece.reason ? why(piece.reason, "a check's words") : ""}`;
}

const NEXT = {
  user: "The user has to look at that. Commit all you have and end your run now.",
  tries:
    "That was the last one iStack sends back in this run. Commit all you have and end your run now.",
  over: `A run hands in at most ${PIECE_LIMITS.pieces} parts: delete the file above those, and put its work in the big pull request.`,
  again: `Put a file that wasn't taken right, and write it again. Until then none after it is taken. Only commits that no
part above holds may be made anew.`,
};

/** How it puts right what these parts were sent back for. */
const putRight = (noes: readonly number[]) =>
  `Put right what was found, in new commits on top, and hand in the next number: it then holds the work of
every part above that isn't in. Name in it every part it puts right: \`"rights": [${noes.join(", ")}]\`. The big pull
request does that with \`[${noes.join(", ")}]\` in \`pr-rights.json\`, beside its text. One that doesn't isn't looked at.`;

/** What to do about the files that weren't taken: one that changed after it was, or came too late, says so itself. */
function afterRefused(pieces: readonly PieceRow[], refused: readonly NotTaken[]): string[] {
  const newest = Math.max(0, ...pieces.map(({ n }) => n));
  const above = refused.filter(({ n }) => n > newest);
  if (!above.length) return [];
  return [pieces.length < PIECE_LIMITS.pieces ? NEXT.again : NEXT.over];
}

/** What became of what a run handed in so far, for the run itself: "" for nothing. */
export function goingNews(
  pieces: readonly PieceRow[],
  refused: readonly NotTaken[],
  shut: ReturnType<typeof shutFor>,
): string {
  if (!pieces.length && !refused.length) return "";
  const not = refused.map(
    (one) => `- \`${one.n}.json\` wasn't taken.${why(one.why, "iStack's words")}`,
  );
  const next = shut ? [NEXT[shut]] : [];
  const open = pieces.filter(isOpenNo).map(({ n }) => n);
  if (!shut && open.length) next.push(putRight(open));
  if (!shut) next.push(...afterRefused(pieces, refused));
  const all = [[...pieces.map(lineOf), ...not].join("\n"), ...next];
  return `## Your small pull requests\n${all.join("\n\n")}\n`;
}
