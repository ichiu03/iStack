// Why a review waits, didn't complete, or paused all of them, in words for the user. The store keeps
// what the reviewer, gh or git said, which may be a state of claude's, a command or a path.
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";
import { AT_LIMIT, SIGNED_OUT } from "../claude-words.ts";
import { ghProblem } from "./gh-problem.ts";

/** A pattern for `path` as text may have it: plain, as a shell writes it, or in a file's URL. */
export function anyForm(path: string): string {
  const shell = path.replace(/[^\w@%+=:,./-]/g, "\\$&");
  const forms = [path, shell, pathToFileURL(path).pathname];
  return `(?:file://)?(?:${forms.map((one) => one.replace(/[^\w/]/g, "\\$&")).join("|")})`;
}

/**
 * The text with this Mac's home folder as `~`, however it is written: its name may hold a space, where
 * a path found by its look alone would end. Not a folder whose name only starts the same.
 */
export function noHome(text: string): string {
  const home = homedir();
  if (home === "/") return text;
  return text.replace(new RegExp(`${anyForm(home)}(?![\\w-]|\\.\\w)`, "g"), "~");
}

/** A web link, which is kept, or an absolute path on this Mac or from the home folder. */
const LINK_OR_PATH =
  /(https?:\/\/[^\s"'`]+)|(?<![\w.~-])(?:file:\/\/)?(?:~|\/+(?:Users|home|private|var|tmp|opt|usr|etc|Library|Applications|Volumes))\/(?:\\ |[^\s"'`;,)])+/g;

/** The text with no path of this Mac, but for those that `known`, a text that is public already, has. */
export function noPaths(text: string, known = ""): string {
  const named = noHome(known);
  return noHome(text).replace(LINK_OR_PATH, (all, link) => {
    if (link) return link;
    return named.includes(all) ? all : "a local file";
  });
}

/** What a tool's own words mean, first match wins (review/claude.ts writes those of claude). */
const MEANS: [RegExp, string][] = [
  [/^claude ended error_max_budget_usd\b/, "the review cost more than it may"],
  [/^claude ended error_max_turns\b/, "the review took more steps than it may"],
  [/^claude ended error_max_structured_output/, "the reviewer gave no answer iStack can read"],
  [
    /^Unexpected (?:end of JSON input|token\b|non-whitespace\b)/,
    "GitHub's answer couldn't be read",
  ],
  [/^spawn gh\b/, "GitHub's command, gh, isn't on this Mac"],
  [/^spawn /, "Claude Code couldn't be started: is it installed on this Mac?"],
  [SIGNED_OUT, "Claude Code isn't signed in on this Mac: run claude in a terminal and sign in"],
  [AT_LIMIT, "your Claude plan's limit is reached for now"],
];

const meaning = (said: string): string =>
  said.startsWith("Command failed")
    ? ghProblem(new Error(said)).why
    : (MEANS.find(([pattern]) => pattern.test(said))?.[1] ?? "the reviewer ended with an error");

/** A tool's own words, after the engine's (reviews.ts, verdict.ts); never those a review found. */
const RAW =
  /^((?:the review of PR #\d+ didn't complete: )?(?:it failed \d+ times after the reviewer ran: )?)(?:the review failed: )?((?:claude (?:ended|exited) \w|spawn \w|Unexpected \w|Command failed: ).*)$/s;

/** What the engine keeps on a review, or on a ticket its review sent to the user, for the user. */
export const reviewWords = (text: string): string =>
  noPaths(text.replace(RAW, (_, engine, said) => `${engine}${meaning(said)}`));
