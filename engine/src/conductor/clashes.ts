// Clashes between iStack's own open PRs, by the files each really changed: of two that changed the
// same file, the one opened later waits for the first, and is then checked again with its changes.
// See docs/architecture.md, "Merging by itself".
import type { Ticket, TicketKey, TicketState } from "../api.ts";
import { forRepo, type Gh } from "../gh.ts";
import { viewPr } from "../review/gather.ts";
import { plain } from "../review/plain.ts";
import { prOf } from "./approval.ts";
import { lacksRoom } from "./clash-turns.ts";
import { listed } from "./okayed-tests.ts";
import { type ChangedFile, MOST_FILES, pathsOf } from "./risk.ts";
import type { TicketStore } from "./store.ts";

/** How many files GitHub lists of what one branch has that another doesn't. */
const MOST_COMPARED = 300;

const FIRST = "so it waits for that one to merge";
const AGAIN = "so iStack updates its branch and checks it again";

/** Whether what is said of why a PR isn't merged is a clash, which the user has nothing to do about. */
export const settlesItself = (said: string) => said.includes(FIRST) || said.includes(AGAIN);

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
function shared(files: ChangedFile[], others: ChangedFile[]): string | null {
  const theirs = new Set(others.flatMap(pathsOf));
  return files.flatMap(pathsOf).find((path) => theirs.has(path)) ?? null;
}

/**
 * What `files` share with the list `others`, in words, or null: a list as long as GitHub gives (`most`)
 * may leave some out, so it counts as sharing.
 */
function common(files: ChangedFile[], others: ChangedFile[], most: number): string | null {
  const path = shared(files, others);
  if (path !== null) return `${plain(path, 120)} too`;
  return others.length >= most ? "more files than GitHub lists" : null;
}

export interface Clash {
  /** Which PR it waits for, in plain words; null when none. */
  waits: string | null;
  /** Which PR that nobody works on any more is in its way, in plain words; null when none. */
  left: string | null;
  /** Why it has to be checked again before it merges, in plain words; null when it doesn't. */
  recheck: string | null;
}

/** A PR to look for clashes of. */
interface Mine {
  repo: string;
  files: ChangedFile[];
  head: string;
  base: string;
}

type FilesOf = (pr: number) => Promise<ChangedFile[]>;

/** The first of `others` that is open on GitHub now and shares files with a PR, and which; or null. */
async function inTheWay(
  gh: Gh,
  { repo, files }: Files,
  others: Earlier[],
  filesOf: FilesOf,
): Promise<(Earlier & { what: string }) | null> {
  for (const { pr, number } of others) {
    const view = await forRepo(gh, repo)(["pr", "view", String(pr), "--json", "state"]);
    const { state } = JSON.parse(view) as { state: string };
    if (state === "MERGED" || state === "CLOSED") continue;
    const what = common(files, await filesOf(pr), MOST_FILES);
    if (what !== null) return { pr, number, what };
  }
  return null;
}

/**
 * Reads, from GitHub now, what clashes with a PR; `filesOf` lists a PR's files. With none in its way,
 * always also what its base gained: the user merges by hand too, which no ticket here may know of.
 */
export async function clashOf(
  gh: Gh,
  mine: Mine,
  { earlier, left }: { earlier: Earlier[]; left: Earlier[] },
  filesOf: FilesOf,
): Promise<Clash> {
  const { waits, left: stays } = await standing(gh, mine, { earlier, left }, filesOf);
  return { waits, left: stays, recheck: waits || stays ? null : await behind(gh, mine) };
}

type Files = Pick<Mine, "repo" | "files">;

/** Which of the PRs opened before one is still open and changes the same files, in plain words. */
async function standing(
  gh: Gh,
  mine: Files,
  { earlier, left }: { earlier: Earlier[]; left: Earlier[] },
  filesOf: FilesOf,
): Promise<Pick<Clash, "waits" | "left">> {
  const named = (one: Earlier) => `PR #${one.pr} (ticket #${one.number})`;
  const first = await inTheWay(gh, mine, earlier, filesOf);
  if (first) {
    const waits = `${named(first)} was opened first and changes ${first.what}, ${FIRST}`;
    return { waits, left: null };
  }
  const stays = await inTheWay(gh, mine, left, filesOf);
  const says = stays && `${named(stays)} is still open and changes ${stays.what}, ${LEFT}`;
  return { waits: null, left: says };
}

/** Where iStack still works on a ticket's PR by itself, so that it won't hold others up for long. */
const GOING: readonly TicketState[] = ["in_review", "approved", "running"];

/**
 * Why the clash of a ticket's PR isn't settled yet, in plain words; null when it is its turn. The oldest
 * PR goes first: while iStack works on one opened before that clashes too, or changes the same files,
 * settling this one could have to be done again. So it could while the user hasn't closed or merged one
 * that nobody works on any more.
 */
export async function clashWaits(
  store: TicketStore,
  gh: Gh,
  ticket: TicketKey,
  pr: number,
): Promise<string | null> {
  const { repo } = ticket;
  const going = (one: Earlier) => {
    const state = store.ticket(repo, one.number)?.state;
    return state !== undefined && GOING.includes(state) && !lacksRoom(store, { repo, ...one });
  };
  const earlier = earlierThan(store, ticket, pr).filter(going);
  const left = leftBefore(store, ticket, pr);
  for (const one of earlier) {
    const { state, mergeable } = await viewPr(gh, repo, one.pr);
    if (state !== "OPEN" || mergeable === "MERGEABLE") continue;
    const what =
      mergeable === "CONFLICTING"
        ? "clashes too"
        : "GitHub is still working out whether it clashes";
    return `PR #${one.pr} (ticket #${one.number}) was opened first and ${what}, so it waits for that one`;
  }
  if (!earlier.length && !left.length) return null;
  const filesOf = (of: number) => listed<ChangedFile>(gh, `repos/${repo}/pulls/${of}/files`);
  const others = { earlier, left };
  const by = await standing(gh, { repo, files: await filesOf(pr) }, others, filesOf);
  return by.waits ?? by.left;
}

/** Why a PR's checks don't count for its base as it is now: that gained changes to the same files. */
async function behind(gh: Gh, { repo, files, head, base }: Mine): Promise<string | null> {
  const gained = JSON.parse(await gh(["api", `repos/${repo}/compare/${head}...${base}`])) as {
    files?: ChangedFile[];
  };
  if (!gained.files) throw new Error(`GitHub didn't say what ${base} gained`);
  const what = common(files, gained.files, MOST_COMPARED);
  return what && `since it was checked, ${base} gained changes to ${what}, ${AGAIN}`;
}
