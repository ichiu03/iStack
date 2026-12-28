// What went wrong with a `gh` call, in plain words: gh's own message holds the whole command, and may
// hold paths of this Mac or a token.

import { OddSettings } from "../repos.ts";

export interface GhProblem {
  why: string;
  /** GitHub turned it down, so it did nothing. Else (a timeout, no network) it may have done it. */
  sure: boolean;
}

const LATE = "GitHub didn't answer in time";
const UNKNOWN = "GitHub couldn't be reached, or didn't say why it refused";

/** What GitHub says of a private repo on its free plan, whose branches can't have rules. */
export const FREE_PLAN = "GitHub's free plan has no rules for a private repo's branches";

/** By what gh says, first match wins. */
const PROBLEMS: [RegExp, string][] = [
  [/not logged in|gh auth login|HTTP 401|bad credentials/i, "gh isn't signed in to GitHub"],
  [/rate limit/i, "GitHub is limiting how often this login may ask"],
  [
    /head branch was modified|head commit .*match|expected head sha/i,
    "new commits arrived as it was merging",
  ],
  [/conflict|cannot be cleanly created/i, "it has conflicts with the branch it goes into"],
  [
    /base branch policy|protected branch|rule violation|required status check|HTTP 405/i,
    "GitHub's rules for the branch don't allow it yet",
  ],
  [/merge commits are not allowed/i, "this repository doesn't allow merge commits"],
  [/Upgrade to GitHub Pro or make this repository public.*HTTP 403/s, FREE_PLAN],
  [/HTTP 403|resource not accessible|must have \w+ (?:rights|access)/i, "this login may not do it"],
];

export function ghProblem(error: unknown): GhProblem {
  const { message, stderr, code, killed } = error as NodeJS.ErrnoException & {
    stderr?: string;
    killed?: boolean;
  };
  if (killed) return { why: LATE, sure: false };
  if (error instanceof OddSettings) return { why: message, sure: true }; // iStack's own: nothing was sent
  if (code === "ENOENT") return { why: "GitHub's command, gh, isn't on this Mac", sure: true };
  const said = stderr || message;
  const known = PROBLEMS.find(([pattern]) => pattern.test(said))?.[1];
  return known ? { why: known, sure: true } : { why: UNKNOWN, sure: false };
}
