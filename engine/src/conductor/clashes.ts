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

/** The tickets a PR could clash with. */
export interface Others {
  /** The PRs opened before it whose tickets haven't merged, first to last, with those tickets. */
  earlier: { pr: number; number: number }[];
  /** Whether another ticket has merged since the run that opened it began. */
  merged: boolean;
}

export function othersOf(store: TicketStore, { repo, number }: TicketKey, pr: number): Others {
  const others = store.tickets().filter((one) => one.repo === repo && one.number !== number);
  const began = store.attempts(repo, number).find((one) => one.pr === pr)?.started_at ?? "";
  return {
    earlier: others
      .filter((one) => one.state !== "merged")
      .flatMap((one) => ({ pr: prOf(store, one) ?? pr, number: one.number }))
      .filter((one) => one.pr < pr)
      .sort((a, b) => a.pr - b.pr),
    merged: others.some((one) => one.state === "merged" && one.updated_at >= began),
  };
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

/** Reads, from GitHub now, what clashes with a PR; `filesOf` lists a PR's files. */
export async function clashOf(
  gh: Gh,
  { repo, files, head, base }: Mine,
  { earlier, merged }: Others,
  filesOf: (pr: number) => Promise<ChangedFile[]>,
): Promise<Clash> {
  let moved = merged;
  for (const { pr, number } of earlier) {
    const view = await forRepo(gh, repo)(["pr", "view", String(pr), "--json", "state"]);
    const { state } = JSON.parse(view) as { state: string };
    if (state === "MERGED") moved = true; // before the store has it
    if (state === "MERGED" || state === "CLOSED") continue;
    const what = common(files, await filesOf(pr), MOST_FILES);
    if (what === null) continue;
    const waits = `PR #${pr} (ticket #${number}) was opened first and changes ${what}, ${FIRST}`;
    return { waits, recheck: null };
  }
  return { waits: null, recheck: moved ? await behind(gh, { repo, files, head, base }) : null };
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
