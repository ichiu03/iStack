// Clashes between iStack's own open PRs, by the files each really changed: of two that changed the
// same file, the one opened later waits for the first, and is then checked again with its changes
// (turns.ts).
// See docs/architecture.md, "Merging by itself".
import type { Ticket, TicketKey } from "../api.ts";
import { forRepo, type Gh } from "../gh.ts";
import { plain } from "../review/plain.ts";
import { prOf } from "./approval.ts";
import { type ChangedFile, MOST_FILES, pathsOf } from "./risk.ts";
import type { TicketStore } from "./store.ts";

export const FIRST = "so it waits for that one to merge";
export const AGAIN = "so iStack updates its branch and checks it again";
/** The same for one whose check knew of less risk (`riskStep`, turns.ts). */
export const AS_RISKY = "so iStack checks it again as that";

/** Whether what is said of why a PR isn't merged is iStack's to settle, so that the user has nothing to do about it. */
export const settlesItself = (said: string) =>
  [FIRST, AGAIN, AS_RISKY].some((words) => said.includes(words));

/** Why a PR's review can't start: it clashed before its checks ran, and GitHub runs none until it doesn't. */
export const NO_CHECKS = "the PR has conflicts, so CI won't run on it until its branch is updated";

/** What GitHub says of a PR that can't go into its branch as it is: nothing passes, until someone settles it. */
export const CONFLICTS = "it has conflicts with the branch it goes into";

const LEFT = "though nobody works on it any more, so close or merge it first";
const LEFT_OPEN = new RegExp(
  `^PR #(\\d+) \\(ticket #(\\d+)\\) is still open and changes (.+), ${LEFT}$`,
);

/** The PR that a finished one waits for though nobody works on it, by why it isn't merged; or null. */
export function leftOpenBy(why: string | null) {
  const [, pr, number, what] = LEFT_OPEN.exec(why ?? "") ?? [];
  return pr && number && what ? { pr: Number(pr), number: Number(number), what } : null;
}

/** A ticket's PR that another could clash with. */
export interface Earlier {
  pr: number;
  number: number;
}

/**
 * Whether nothing more is to be done on a ticket: one that is merged may still come back (undo.ts), and work
 * that goes on isn't stopped by its issue being closed.
 */
export const isOver = (store: TicketStore, { repo, number, state, github }: Ticket) =>
  (state === "merged" && !store.mayComeBack({ repo, number })) ||
  (github !== "open" && !["approved", "running", "in_review", "merged"].includes(state));

/** The PRs opened before `pr` whose tickets haven't merged and are still worked on, or aren't; first to last. */
function before(store: TicketStore, { repo, number }: TicketKey, pr: number, open: boolean) {
  return store
    .tickets()
    .filter((one) => one.repo === repo && one.number !== number && one.state !== "merged")
    .filter((one) => isOver(store, one) !== open)
    .map((one): Earlier => ({ pr: prOf(store, one) ?? pr, number: one.number }))
    .filter((one) => one.pr < pr)
    .sort((a, b) => a.pr - b.pr);
}

/** Those a later PR waits for: their tickets are still worked on. */
export const earlierThan = (store: TicketStore, ticket: TicketKey, pr: number) =>
  before(store, ticket, pr, true);

/** Those nobody works on any more (`isOver`), their issues closed, gone or no longer iStack's: only the user ends them. */
export const leftBefore = (store: TicketStore, ticket: TicketKey, pr: number) =>
  before(store, ticket, pr, false);

/** The first path of `files` that `others` changed too, or null. */
export function shared(files: ChangedFile[], others: ChangedFile[]): string | null {
  const theirs = new Set(others.flatMap(pathsOf));
  return files.flatMap(pathsOf).find((path) => theirs.has(path)) ?? null;
}

/** What `files` share with the list `others`, in words, or null: a full list may leave some out. */
function common(files: ChangedFile[], others: ChangedFile[]): string | null {
  const path = shared(files, others);
  if (path !== null) return `${plain(path, 120)} too`;
  return others.length >= MOST_FILES ? "more files than GitHub lists" : null;
}

export interface Clash {
  /** Which PR it waits for, in plain words; null when none. */
  waits: string | null;
  /** Which PR that nobody works on any more is in its way, in plain words; null when none. */
  left: string | null;
}

/** A PR to look for clashes of. */
interface Mine {
  repo: string;
  files: ChangedFile[];
}

type FilesOf = (pr: number) => Promise<ChangedFile[]>;

/** The first of `others` that is open on GitHub now and shares files with a PR, and which; or null. */
async function inTheWay(
  gh: Gh,
  { repo, files }: Mine,
  others: Earlier[],
  filesOf: FilesOf,
): Promise<(Earlier & { what: string }) | null> {
  for (const { pr, number } of others) {
    const view = await forRepo(gh, repo)(["pr", "view", String(pr), "--json", "state"]);
    const { state } = JSON.parse(view) as { state: string };
    if (state === "MERGED" || state === "CLOSED") continue;
    const what = common(files, await filesOf(pr));
    if (what !== null) return { pr, number, what };
  }
  return null;
}

/**
 * Which PR opened before this one, and still open, changes a file it does, read from GitHub now, and
 * whether anyone still works on that one. `filesOf` lists a PR's files.
 */
export async function clashOf(
  gh: Gh,
  mine: Mine,
  { earlier, left }: { earlier: Earlier[]; left: Earlier[] },
  filesOf: FilesOf,
): Promise<Clash> {
  const named = (one: Earlier) => `PR #${one.pr} (ticket #${one.number})`;
  const first = await inTheWay(gh, mine, earlier, filesOf);
  if (first) {
    const waits = `${named(first)} was opened first and changes ${first.what}, ${FIRST}`;
    return { waits, left: null };
  }
  const stays = await inTheWay(gh, mine, left, filesOf);
  if (!stays) return { waits: null, left: null };
  return {
    waits: null,
    left: `${named(stays)} is still open and changes ${stays.what}, ${LEFT}`,
  };
}
