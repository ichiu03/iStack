// What a save of a run's work leaves out, file by file, and why, in plain words for the ticket and for the
// next run. What is refused never has the save itself refused: the rest is kept. No file is followed out
// of the clone, and nothing says what a secret is. See docs/architecture.md, "Saved work".
import type { Stats } from "node:fs";
import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { NameCheck } from "../private-names.ts";
import { plain } from "../review/plain.ts";
import { findNewSecret, findSecret, isSecretFile } from "./secrets.ts";

/**
 * A run's work, or its clone, breaks a rule, so it is refused however often it is looked at. Any other error
 * on the way to a save may be over the next time, and never costs the clone (saveWork).
 */
export class Refused extends Error {}

/** Why something isn't in a save. */
export type WhyLeft =
  | "secret"
  | "named"
  | "size"
  | "link"
  | "special"
  | "shared"
  | "unreadable"
  | "github"
  | "name"
  | "history"
  | "rules"
  | "folder";

/** A file, or some of the run's last commits, that a save leaves out. */
export interface LeftOut {
  /** The file or folder in the clone; null when its name can't be said, or for commits. */
  path: string | null;
  /** How many of its last commits aren't kept as commits: what they changed is kept as uncommitted work. */
  commits?: number;
  why: WhyLeft;
}

const WHY: Record<WhyLeft, string> = {
  secret: "it holds something that looks like a password or a key",
  named: "it names another of your repos",
  size: "there is too much of it",
  link: "it is a link",
  special: "it isn't an ordinary file",
  shared: "it is also another file, which may be outside the clone",
  unreadable: "iStack couldn't read it safely",
  github: "GitHub runs what is in .github",
  name: "its name is one iStack doesn't write",
  history: "it doesn't go on from where the run began",
  rules: "git refuses it as it is",
  folder: "it is a folder iStack never saves",
};

/** Why its last commits aren't kept as commits. */
const WHY_COMMITS: Partial<Record<WhyLeft, string>> = {
  secret: "something in them looks like a password or a key",
  named: "something in them names another of your repos",
  size: "they add too much",
  github: "they change what GitHub runs in .github",
  history: "they don't go on from where it began by commits of its own alone",
};

/** The most of them that are named. */
const MOST_NAMED = 5;

const fileWords = ({ path, why }: LeftOut) =>
  `${path === null ? `a ${why === "folder" ? "folder" : "file"}` : plain(path, 100)} (${WHY[why]})`;

/** The files left out, named, with why; "" for none. For the user, a folder that never is needs no name. */
export function filesLeft(left: readonly LeftOut[], user = false): string {
  const said = left.filter((one) => !one.commits && !(user && one.why === "folder")).map(fileWords);
  const folder = user && left.some(({ why }) => why === "folder");
  const files = [...(folder ? ["a folder iStack never saves"] : []), ...said];
  const more = files.length - MOST_NAMED;
  const some = [...files.slice(0, MOST_NAMED), ...(more > 0 ? [`${more} more`] : [])];
  const last = some.pop() ?? "";
  return some.length ? `${some.join(", ")} and ${last}` : last;
}

/** That some of its commits aren't kept as commits, in a sentence; "" when all are. */
export function commitsLeft(left: readonly LeftOut[]): string {
  const one = left.find(({ commits }) => commits);
  if (!one?.commits) return "";
  const what = one.commits === 1 ? "Its last commit is" : `Its last ${one.commits} commits are`;
  const why = WHY_COMMITS[one.why] ?? "iStack couldn't read them safely";
  return `${what} kept as uncommitted changes: ${why}.`;
}

/** Which of them it is, by what the check of a run's commits says (checkIncoming). */
export function whyRefused(reason: string): WhyLeft {
  if (/what looks like a secret/.test(reason)) return "secret";
  if (/^its commits name /.test(reason)) return "named";
  if (/, over \d+$/.test(reason)) return "size";
  if (/^it changes \.github/i.test(reason)) return "github";
  if (/doesn't start from|has a merge/.test(reason)) return "history";
  return "unreadable";
}

/** Characters a Mac's disk passes over in a name. */
const PASSED_OVER = /[\u200c-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;

/** Whether some disk takes a part of the path for git's own folder, whatever this one does. */
function isGits(path: string): boolean {
  const parts = path.replace(PASSED_OVER, "").split(/[/\\]/);
  const names = parts.map((part) =>
    part
      .toLowerCase()
      .replace(/:.*$/, "")
      .replace(/[. ]+$/, ""),
  );
  return names.some((name) => name === ".git" || name === "git~1");
}

/** A path to be named with why it is left out; null for one that holds what looks like a secret itself. */
export const sayable = (path: string): string | null => (findSecret(path) ? null : path);

/** Why a path can't be saved whatever it holds, a deleted one too: the check of what is pushed goes by names. */
function badName(path: string): LeftOut | null {
  if (sayable(path) === null) return { path: null, why: "secret" };
  if (path.includes("\ufffd") || isGits(path)) return { path, why: "name" };
  if (isSecretFile(path)) return { path, why: "secret" };
  return /^\.github(\/|$)/i.test(path) ? { path, why: "github" } : null;
}

function badKind(info: Stats): WhyLeft | null {
  if (info.isSymbolicLink()) return "link";
  if (!info.isFile()) return "special";
  return info.nlink === 1 ? null : "shared";
}

/**
 * The tracked files whose names now differ only in case, theirs or a folder's, each with the name the folders
 * really `list`. On a disk that takes both for one name, as a Mac's does, git sees no change in them. Where
 * the old name isn't there at all, git does see it: who calls this looks. None of a file that can't be saved.
 */
export function onlyCase(tracked: string[], listed: string[]): { was: string; now: string }[] {
  const [there, known] = [new Set(listed), new Set(tracked)];
  const fresh = listed.filter((path) => !known.has(path));
  const names = new Map(fresh.map((path) => [path.toLowerCase(), path]));
  return tracked.flatMap((was) => {
    const now = there.has(was) ? undefined : names.get(was.toLowerCase());
    return now === undefined || badName(was) || badName(now) ? [] : [{ was, now }];
  });
}

export interface SortedOut {
  /** Files to save as they are now, and files that are no longer there. */
  take: string[];
  gone: string[];
  left: LeftOut[];
}

/** How the files' contents are read, and judged. */
export interface Reading {
  /** The most bytes there is room for. */
  room: number;
  /** Reads a file without following anything (readUntrusted). */
  read: (path: string) => Promise<Buffer | null>;
  /** What a file holds on GitHub's side of a merge, whose secrets aren't this run's; null for nothing. */
  known: (path: string) => Promise<string | null>;
  /** What of a file, or of its path, names another repo that may be private; null when there is no other. */
  names: NameCheck | null;
}

/** Whether every folder a path is in is a real one: what is behind a link isn't the clone's. */
function realFolders(dir: string) {
  const seen = new Map<string, Promise<boolean>>([[".", Promise.resolve(true)]]);
  const isReal = (folder: string): Promise<boolean> => {
    const known = seen.get(folder);
    if (known) return known;
    const now = isReal(dirname(folder)).then(
      async (above) =>
        above && (await lstat(join(dir, folder)).catch(() => null))?.isDirectory() === true,
    );
    seen.set(folder, now);
    return now;
  };
  return isReal;
}

const GONE = ["ENOENT", "ENOTDIR"];

/** What is at a path of the clone now: its size when it can be saved, that it went, or why it is left out. */
async function lookAt(
  dir: string,
  path: string,
  isReal: (folder: string) => Promise<boolean>,
): Promise<{ size: number } | "gone" | LeftOut> {
  const bad = badName(path);
  if (bad) return bad;
  if (!(await isReal(dirname(path)))) return "gone";
  try {
    const info = await lstat(join(dir, path));
    if (info.isDirectory()) return "gone"; // what is in it is listed by itself
    const why = badKind(info);
    return why ? { path, why } : { size: info.size };
  } catch (error) {
    const { code = "" } = error as NodeJS.ErrnoException;
    return GONE.includes(code) ? "gone" : { path, why: "unreadable" };
  }
}

/** Sorts the files of `dir` that changed into those to save, those that went, and those to leave out. */
export async function sortOut(dir: string, paths: string[], reading: Reading): Promise<SortedOut> {
  const isReal = realFolders(dir);
  const out: SortedOut = { take: [], gone: [], left: [] };
  const files: { path: string; size: number }[] = [];
  for (const path of [...new Set(paths)].toSorted()) {
    if (await reading.names?.(path)) {
      out.left.push({ path: null, why: "named" }); // nor said: the next run is told what was left out
      continue;
    }
    const found = await lookAt(dir, path, isReal);
    if (found === "gone") out.gone.push(path);
    else if ("why" in found) out.left.push(found);
    else files.push({ path, size: found.size });
  }
  await fits(files, reading, out);
  return out;
}

/** The smallest first, so that one big file leaves out itself alone. */
async function fits(files: { path: string; size: number }[], reading: Reading, out: SortedOut) {
  let bytes = 0;
  for (const { path, size } of files.toSorted((a, b) => a.size - b.size)) {
    bytes += size;
    const why = bytes > reading.room ? "size" : await badContent(path, reading);
    if (why) out.left.push({ path, why });
    else out.take.push(path);
  }
}

async function badContent(path: string, reading: Reading): Promise<WhyLeft | null> {
  const { read, known, names } = reading;
  const body = await read(path).catch(() => null);
  if (!body) return "unreadable";
  const text = body.toString("latin1");
  if (findSecret(text) !== null && findNewSecret(text, await known(path))) return "secret";
  return (await names?.(text)) && (await names?.(text, await known(path))) ? "named" : null;
}
