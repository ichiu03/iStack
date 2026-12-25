// Whether one of the engine's own calls (gh, git push) failed for a reason outside the run: the
// network, GitHub down or limiting, gh missing or signed out, or a line of the settings that can't be read. Such a run isn't a failed try. Only for
// the engine's own errors, never for text a worker could have written.

import { OddSettings } from "../repos.ts";

/** By what gh, git or Node says of it. Anything else counts as the run's own failure. */
const OUTSIDE: RegExp[] = [
  /could not resolve|failed to connect|couldn't connect|error connecting to|unable to access/i,
  /connection (?:was )?(?:refused|reset|closed|timed out)|network is unreachable|no route to host/i,
  /timed? ?out|\btook over \d+ s\b|early EOF|hung up|unexpected disconnect|\bEOF$/i,
  /\b(?:ENOENT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH)\b/,
  /\b(?:HTTP|error:) (?:401|429|5\d\d)\b|rate limit|bad credentials|not logged in|gh auth login/i,
];

/**
 * gh's own words, without the command line Node puts first ("Command failed: gh pr create --title
 * ..."), which holds the title the worker wrote.
 */
function said(error: unknown): string {
  const { message, stderr } = error as Error & { stderr?: string };
  return stderr || message.replace(/^Command failed: .*(?:\n|$)/, "");
}

/** GitHub answered, and turned a push down: that is about the branch. */
const REJECTED = /\[(?:remote )?rejected\]/;

export function isOutside(error: unknown): boolean {
  if ((error as { killed?: boolean }).killed || error instanceof OddSettings) return true;
  const words = said(error);
  return !REJECTED.test(words) && OUTSIDE.some((pattern) => pattern.test(words));
}
