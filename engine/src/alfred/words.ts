// What goes wrong with Alfred, in words for the user: fixed sentences, never a tool's own output,
// which can hold a path or a secret. The engine's log gets that.
import { Refusal } from "../conductor/store.ts";
import { plain } from "../review/plain.ts";
import { ReviewFailure } from "../review/port.ts";

/** An error whose message is fit to show. */
export class Shown extends Error {}

const message = (error: unknown) => (error as Error)?.message ?? String(error);

/** Notes an error in the engine's log. */
export const log = (error: unknown) =>
  console.error(`istack engine: Alfred: ${plain(message(error))}`);

/** An error as the user is told of it; one with no words of its own is only logged. */
export function wordsOf(error: unknown): string {
  if (error instanceof Shown || error instanceof Refusal) return error.message;
  log(error);
  return "Something went wrong in the iStack engine; its log says more. Try again.";
}

/** Resolves as `work` does; its failure is logged and becomes `words`. */
export async function orSay<T>(words: string, work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof Shown) throw error;
    log(error);
    throw new Shown(words);
  }
}

/** What claude's own failures mean, by what it says of them. */
const CLAUDE: [RegExp, string][] = [
  [/error_max_budget/, "Alfred reached his dollar limit for one request and stopped."],
  [
    /\/login|log ?in|logged out|authenticat|oauth/i,
    "Claude Code isn't signed in on this Mac. Run claude in a terminal, sign in, and try again.",
  ],
  [
    /usage limit|hit your|limit reached|rate limit/i,
    "Your Claude plan's limit is reached for now. Try again once it resets.",
  ],
];

/** Why claude gave no answer. */
export function claudeFailure(error: unknown): Shown {
  if (error instanceof Shown) return error;
  log(error);
  if (error instanceof ReviewFailure && error.costUsd === 0 && error.model === null) {
    return new Shown("Claude Code couldn't be started. Is it installed on this Mac?");
  }
  const known = CLAUDE.find(([pattern]) => pattern.test(message(error)));
  return new Shown(known?.[1] ?? "Alfred stopped without an answer. Try again.");
}

/** Why `file-drafts.sh` turned the drafts down, when it is something the user can put right. */
export function scriptFailure(error: unknown): string {
  const labels = /labels missing from the repo: ([\w:, -]+)\./.exec(message(error))?.[1];
  return labels
    ? `the repo on GitHub doesn't have the labels ${labels.trim()}; add them there first`
    : "GitHub didn't take it, or couldn't be reached";
}

export const dollars = (usd: number) => `$${usd.toFixed(2)}`;
