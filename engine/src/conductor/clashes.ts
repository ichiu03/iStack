// Clashes between iStack's own open PRs, by the files each really changed: of two that changed the
// same file, the one opened later waits for the first, and is then checked again with its changes
// (latest.ts), so they go in one at a time.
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

const FIRST = "so it waits for that one to merge";
const AGAIN = "so iStack updates its branch and checks it again";

/** Whether what is said of why a PR isn't merged is a clash, which the user has nothing to do about. */
export const settlesItself = (said: string) => said.includes(FIRST) || said.includes(AGAIN);

/** Why a PR's review can't start: it clashed before its checks ran, and GitHub runs none until it doesn't. */
export const NO_CHECKS = "the PR has conflicts, so CI won't run on it until its branch is updated";

/**
 * Why a PR waits that only GitHub finds conflicts in, as with a file the repo's .gitattributes has git merge by
 * a way of its own: there is nothing for an agent to settle.
 */
export const ONLY_GITHUB =
  "GitHub says the PR has conflicts, and iStack finds none to settle, so its branch has to be updated there";

/** What GitHub says of a PR that can't go into its branch as it is: nothing passes, until someone settles it. */
export const CONFLICTS = "it has conflicts with the branch it goes into";

const LEFT = "though nobody works on it any more, so close or merge it first";
const LEFT_OPEN = new RegExp(
  `^PR #(\\d+) \\(ticket #(\\d+)\\) is still open and changes (.+), ${LEFT}$`,
);

/** How often a run's work is checked again by itself, however often the default branch moves. */
const MOST_RETESTS = 3;
/** From this many on it goes before all others, so that merges can't keep it from going in. */
const RETESTS_TO_GO_FIRST = 2;
/** For how long it does, so that one whose check never ends holds nothing up for good. */
const FIRST_MS = 2 * 60 * 60_000;

/** Why a PR whose verdict no longer stands isn't merged, and whether iStack has it checked again itself. */
export interface Recheck {
  why: string;
  again: boolean;
}

/**
 * What to do about a PR at `head`, since `base` gained what could affect it (`moved`). Its branch is brought
 * up to date only on top of a commit of iStack's: on one the user pushed, the next step is theirs.
 */
export function recheckOf(
  store: TicketStore,
  { repo, number, pr, head, attempt }: TicketKey & { pr: number; head: string; attempt: number },
  { base, moved }: { base: string; moved: string },
): Recheck {
  const what = `since it was checked, ${base} gained ${moved}`;
  if (!store.isOwnCommit({ repo, number }, head)) {
    const why = `${what}, and you pushed to its branch, which iStack then leaves alone. Update it on GitHub to have it checked again, so it waits for you`;
    return { why, again: false };
  }
  const had = store.retests(repo, pr).filter((one) => one.attempt === attempt);
  // One GitHub was asked for and hasn't made yet is asked for again: it is no new round.
  if (had.length < MOST_RETESTS || had.some((one) => one.head === head))
    return { why: `${what}, ${AGAIN}`, again: true };
  const why = `${what}, and iStack has checked it again ${MOST_RETESTS} times already. Update its branch on GitHub to have it checked once more, so it waits for you`;
  return { why, again: false };
}

/**
 * Why another PR goes in before this one: `main` kept moving under it. Null when none does, or when going
 * first won't help it: it waits for the user, or for another, which would wait for it in turn (`held`).
 */
export function goesFirst(store: TicketStore, repo: string, pr: number, now: Date): string | null {
  const since = new Date(now.getTime() - FIRST_MS).toISOString();
  const first = store.lastRetests(repo, since).find((one) => {
    const times = store.retests(repo, one.pr).filter(({ attempt }) => attempt === one.attempt);
    if (one.theirs || times.length < RETESTS_TO_GO_FIRST) return false;
    const ticket = store.ticket(repo, one.number);
    const goes = ticket?.state === "in_review" && ticket.github === "open";
    return goes && !store.merge(repo, one.pr)?.held;
  });
  if (!first || first.pr === pr) return null;
  return `PR #${first.pr} (ticket #${first.number}) had to be checked again more than once because others went in before it, ${FIRST}`;
}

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
  const by = await clashOf(gh, { repo, files: await filesOf(pr) }, others, filesOf);
  return by.waits ?? by.left;
}
