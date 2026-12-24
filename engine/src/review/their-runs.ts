// Whose program a command of the fresh agent's ran (fresh-agent.ts). What a failed run printed can tell what
// its check wanted, so it is quoted only when the program was the change's own, or there before it: a file of
// either version as it was given. Any other run is the agent's, and so is one this can't tell: there are more
// ways to run a program than can be listed.
import { lstat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { Ran } from "./check-proof.ts";
import { codeIn, isProgram } from "./own-checks.ts";

/** One word of a command, with nothing in it that a shell reads as anything else. */
const WORD = /^(?:[\w@%+,./:=-]+|'[^'\n]*'|"[^"$`\\\n]*")$/;
const WORDS = /'[^'\n]*'|"[^"\n]*"|[^\s'"]+/g;
/** What Node may be given before the program that loads no other. */
const PLAIN_FLAG = /^--(?:test|no-warnings|experimental-strip-types)$/;

/** The words of a plain command, or none for one that is more than that. */
function wordsOf(command: string): string[] {
  const said = command.trim().replace(/ 2>&1$/, "");
  const words = said.match(WORDS) ?? [];
  const isPlain =
    words.join(" ") === said.replace(/ +/g, " ") && words.every((one) => WORD.test(one));
  if (!isPlain || codeIn(said).some((code) => code !== "")) return [];
  return words.map((one) => one.replace(/^(['"])(.*)\1$/, "$2"));
}

/**
 * The programs a command names: what it runs, and any it hands to that, which may run them. None when it
 * can't be told what it runs.
 */
function programsIn(command: string): string[] {
  const [first = "", ...rest] = wordsOf(command);
  const from = first === "node" ? rest.findIndex((one) => !PLAIN_FLAG.test(one)) : 0;
  const [program, ...given] =
    first === "node" ? rest.slice(from < 0 ? rest.length : from) : [first, ...rest];
  if (!program || program.startsWith("-")) return [];
  // With this, each of them is a test to run.
  if (first === "node" && rest.slice(0, from).includes("--test")) return [program, ...given];
  const values = given.map((one) => one.replace(/^-[^=]*=/, ""));
  return [program, ...values.filter((one) => /[./]/.test(one) && isProgram(one))];
}

/** Where a review's two versions are, and the copies of them that nothing has run in. */
export interface Versions {
  /** The folder that holds `before` and `after`, where commands run. */
  work: string;
  before: string | null | undefined;
  after: string | null | undefined;
  /** Files of either that aren't as they were given (check-place.ts). */
  changed: string[];
}

/** Whether `path` is a file of a version none of whose files changed: a program may load any of them. */
async function isGiven(path: string, { work, changed, ...given }: Versions): Promise<boolean> {
  const [version = "", ...rest] = relative(work, resolve(work, path)).split(sep);
  if (version !== "before" && version !== "after") return false;
  const copy = given[version];
  if (!copy || !rest.length || changed.some((one) => one.startsWith(`${version}/`))) return false;
  const found = await lstat(join(copy, ...rest)).catch(() => null);
  return found?.isFile() ?? false;
}

/** Those of the commands run that ran a program of a version as it was given, and none of the agent's. */
export async function theirRuns(
  ran: Pick<Ran, "command">[],
  versions: Versions,
): Promise<Set<string>> {
  // After a `cd` a path may be another's.
  const moved = ran.some(({ command }) => /\b(?:cd|pushd)\b/.test(command));
  const theirs = new Set<string>();
  for (const { command } of ran) {
    const programs = programsIn(command);
    const isSure = programs.length > 0 && (!moved || programs.every((one) => one.startsWith("/")));
    const all = isSure ? await Promise.all(programs.map((one) => isGiven(one, versions))) : [false];
    if (all.every(Boolean)) theirs.add(command);
  }
  return theirs;
}
