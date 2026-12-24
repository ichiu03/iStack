// Clashes between iStack's own open PRs, by the files each really changed: of two that changed the
// same file, the one opened later waits for the first, and is then checked again with its changes
// (latest.ts), so they go in one at a time.
// See docs/architecture.md, "Merging by itself".
import type { TicketKey } from "../api.ts";
import { forRepo, type Gh } from "../gh.ts";
import { plain } from "../review/plain.ts";
import { prOf } from "./approval.ts";
import { type ChangedFile, MOST_FILES, pathsOf } from "./risk.ts";
import type { TicketStore } from "./store.ts";

const FIRST = "so it waits for that one to merge";
const AGAIN = "so iStack updates its branch and checks it again";

/** Whether what is said of why a PR isn't merged is a clash, which the user has nothing to do about. */
export const settlesItself = (said: string) => said.includes(FIRST) || said.includes(AGAIN);

/** Why a PR's review can't start: it clashed before its checks ran, and GitHub runs none until it doesn't. */
export const NO_CHECKS = "the PR has conflicts, so CI won't run on it until its branch is updated";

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

/** What to do about a PR at `head`, since `base` gained what could affect it (`moved`). */
export function recheckOf(
  store: TicketStore,
  { repo, pr, head, attempt }: { repo: string; pr: number; head: string; attempt: number },
  { base, moved }: { base: string; moved: string },
): Recheck {
  const what = `since it was checked, ${base} gained ${moved}`;
  const had = store.retests(repo, pr).filter((one) => one.attempt === attempt);
  // One GitHub was asked for and hasn't made yet is asked for again: it is no new round.
  if (had.length < MOST_RETESTS || had.some((one) => one.head === head))
    return { why: `${what}, ${AGAIN}`, again: true };
  const why = `${what}, and iStack has checked it again ${MOST_RETESTS} times already. Update its branch on GitHub to have it checked once more, so it waits for you`;
  return { why, again: false };
}

/** Why another PR goes in before this one: `main` kept moving under it. Null when none does. */
export function goesFirst(store: TicketStore, repo: string, pr: number, now: Date): string | null {
  const since = new Date(now.getTime() - FIRST_MS).toISOString();
  const first = store.lastRetests(repo, since).find((one) => {
    const times = store.retests(repo, one.pr).filter(({ attempt }) => attempt === one.attempt);
    if (one.theirs || times.length < RETESTS_TO_GO_FIRST) return false;
    // One that itself waits for another would wait for ever if that one waited for it.
    const behind = store.merge(repo, one.pr)?.why?.includes(FIRST);
    return store.ticket(repo, one.number)?.state === "in_review" && !behind;
  });
  if (!first || first.pr === pr) return null;
  return `PR #${first.pr} (ticket #${first.number}) had to be checked again more than once because others went in before it, ${FIRST}`;
}

/** A ticket's PR that another could clash with. */
export interface Earlier {
  pr: number;
  number: number;
}

/** The PRs opened before `pr` whose tickets haven't merged, first to last. */
export function earlierThan(store: TicketStore, { repo, number }: TicketKey, pr: number) {
  return store
    .tickets()
    .filter((one) => one.repo === repo && one.number !== number && one.state !== "merged")
    .map((one): Earlier => ({ pr: prOf(store, one) ?? pr, number: one.number }))
    .filter((one) => one.pr < pr)
    .sort((a, b) => a.pr - b.pr);
}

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

/**
 * Which PR opened before this one, and still open, changes a file it does, read from GitHub now; in
 * plain words, or null. `filesOf` lists a PR's files.
 */
export async function clashOf(
  gh: Gh,
  { repo, files }: { repo: string; files: ChangedFile[] },
  earlier: Earlier[],
  filesOf: (pr: number) => Promise<ChangedFile[]>,
): Promise<string | null> {
  for (const { pr, number } of earlier) {
    const view = await forRepo(gh, repo)(["pr", "view", String(pr), "--json", "state"]);
    const { state } = JSON.parse(view) as { state: string };
    if (state === "MERGED" || state === "CLOSED") continue;
    const what = common(files, await filesOf(pr));
    if (what === null) continue;
    return `PR #${pr} (ticket #${number}) was opened first and changes ${what}, ${FIRST}`;
  }
  return null;
}
