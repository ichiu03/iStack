// Clashes between iStack's own open PRs, by the files each really changed: of two that changed the
// same file, the one opened later waits for the first, and is then checked again with its changes.
// See docs/architecture.md, "Merging by itself".
import type { TicketKey } from "../api.ts";
import { forRepo, type Gh } from "../gh.ts";
import { plain } from "../review/plain.ts";
import { prOf } from "./approval.ts";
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

/**
 * Reads, from GitHub now, what clashes with a PR; `filesOf` lists a PR's files. With none in its way,
 * always also what its base gained: the user merges by hand too, which no ticket here may know of.
 */
export async function clashOf(
  gh: Gh,
  { repo, files, head, base }: Mine,
  earlier: Earlier[],
  filesOf: (pr: number) => Promise<ChangedFile[]>,
): Promise<Clash> {
  for (const { pr, number } of earlier) {
    const view = await forRepo(gh, repo)(["pr", "view", String(pr), "--json", "state"]);
    const { state } = JSON.parse(view) as { state: string };
    if (state === "MERGED" || state === "CLOSED") continue;
    const what = common(files, await filesOf(pr), MOST_FILES);
    if (what === null) continue;
    const waits = `PR #${pr} (ticket #${number}) was opened first and changes ${what}, ${FIRST}`;
    return { waits, recheck: null };
  }
  return { waits: null, recheck: await behind(gh, { repo, files, head, base }) };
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
