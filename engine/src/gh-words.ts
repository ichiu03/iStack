// What goes wrong with gh, in words for the window. The engine's log gets gh's own output, which
// starts with the whole command line.
import { UNRESOLVABLE } from "./conductor/sync.ts";
import type { Gh } from "./gh.ts";
import { plain } from "./review/plain.ts";

/** What gh's failures mean, by what it, or Node, says of them. */
const KNOWN: [RegExp, string][] = [
  [/\bENOENT\b/, "The GitHub tool gh isn't installed on this Mac."],
  [
    /gh auth login|not logged in|authentication|HTTP 401/i,
    "GitHub isn't signed in on this Mac. Run gh auth login in a terminal, then try again.",
  ],
];
const UNREACHED = "GitHub couldn't be reached.";

/** What gh's failure means, and what then; its own words go to the engine's log. */
function inSentence(message: string, next = "Try again."): string {
  console.error(`istack engine: gh: ${plain(message)}`);
  return KNOWN.find(([pattern]) => pattern.test(message))?.[1] ?? `${UNREACHED} ${next}`;
}

/** An error's message for the window: a sentence for a gh command that failed, else as it is. */
export const errorWords = (message: string, next?: string): string =>
  /^(?:Command failed: gh|spawn gh) /.test(message) ? inSentence(message, next) : message;

/**
 * This gh, its failures logged and thrown in words the user can act on. That an issue is not on
 * GitHub is an answer, which sync reads, so it stays as it is.
 */
export function inWords(gh: Gh): Gh {
  return async (...call) => {
    try {
      return await gh(...call);
    } catch (error) {
      const { message } = error as Error;
      if (UNRESOLVABLE.test(message)) throw error;
      throw new Error(inSentence(message));
    }
  };
}
