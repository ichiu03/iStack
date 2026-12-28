// The way back of a run's saved work (saveWork, isolation.ts): into the clone of its ticket's next run, at
// the commit it began from, its commits as commits and the rest uncommitted again. Read from the mirror
// alone, where all of it passed what a push must; it writes ordinary files only, by git, which goes
// through no link and never into `.git`. See docs/architecture.md, "Saved work".
import { copyFile, utimes } from "node:fs/promises";
import { join } from "node:path";
import type { TicketKey } from "../api.ts";
import {
  type Clone,
  changedBy,
  git,
  hardened,
  type IsolationPlaces,
  isIn,
  mirrorOf,
  SAFE,
  savedRef,
} from "./isolation.ts";
import type { SavePoint } from "./worker.ts";

type InRepo = (...args: string[]) => Promise<string>;

/** Whether one of the lines of `git diff --raw -z` leaves a link or another repository there. */
const LEADS_AWAY = /(?:^|\0):\d+ (?:120000|160000) /;

/**
 * Why a run can't go on from an earlier run's saved work, whose row says `point`; null when it can. The
 * ref of that very run must hold what the row says, by commits in that order. A link is refused, for the
 * run's files would be written beside what it leads to.
 */
export async function cantGoOn(
  places: IsolationPlaces,
  run: TicketKey & { attempt: number },
  point: SavePoint,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const mirror = mirrorOf(places, run.repo);
  const g: InRepo = (...args) => git(["-C", mirror, ...SAFE, ...args], hardened(env));
  const { base, tip, commit } = point;
  for (const [one, other] of [
    [commit, savedRef(run)],
    [tip, commit],
    [base, tip],
  ] as const) {
    if (!(await isIn(g, one, other))) return "it isn't as it was noted";
  }
  for (const one of new Set([tip, commit])) {
    const changed = await changedBy(mirror, { ...point, commit: one }, env);
    if (LEADS_AWAY.test(changed)) return "it holds a link or another repository";
  }
  return null;
}

/**
 * Puts saved work, whose commits the clone has by its tag (bringSaved), back in a clone that starts where it
 * began. `begin` starts the merge it was settling again, and answers the tree of the files then. What
 * was staged isn't known, so nothing is. Throws, with the clone as it was, when it can't.
 */
export async function putBack(
  clone: Clone,
  { tip, commit, merged }: SavePoint,
  env: NodeJS.ProcessEnv,
  begin: () => Promise<string>,
): Promise<void> {
  const g = (vars: NodeJS.ProcessEnv, ...args: string[]) =>
    git(["-C", clone.dir, ...SAFE, ...args], { ...hardened(env), ...vars });
  const plain: InRepo = (...args) => g({}, ...args);
  try {
    await plain("reset", "--quiet", "--hard", tip);
    let now = tip;
    if (merged && !(await isIn(plain, merged, tip))) {
      now = await begin();
      clone.begun = now;
    }
    if (now !== commit) await overlay(g, clone, now, commit);
    clone.wentOn = true;
  } catch (error) {
    clone.begun = undefined;
    await plain("reset", "--quiet", "--hard", clone.base);
    // The packages are the engine's own, installed before this, but for what the work itself put in there.
    const added = [
      "diff",
      "--name-only",
      "-z",
      "--no-renames",
      "--diff-filter=A",
      clone.base,
      commit,
    ];
    const its = await plain(...added, "--", ":(glob)**/node_modules/**").catch(() => "");
    for (const path of its.split("\0").filter(Boolean))
      await plain("clean", "-ffdxq", "--", `:(literal)${path}`);
    await plain("clean", "-ffdxq", "-e", "node_modules");
    throw error;
  }
}

/**
 * Makes the clone's files, which are those of `now`, those of `commit`, byte for byte (commitRest saved
 * them so). By an index of its own: the clone's stays at the last commit.
 */
async function overlay(
  g: (vars: NodeJS.ProcessEnv, ...args: string[]) => Promise<string>,
  clone: Clone,
  now: string,
  commit: string,
): Promise<void> {
  const index = join(clone.tmp, "put-back.index");
  const own = { GIT_INDEX_FILE: index };
  await copyFile(join(clone.gitDir, "index"), index);
  await g(own, "read-tree", "--reset", now);
  await g(own, "update-index", "--refresh");
  // Git looks again into a file as new as its index, and by the bytes alone one checked out by the repo's
  // own rules, such as its line ends, would then seem changed.
  const later = new Date(Date.now() + 60_000);
  await utimes(index, later, later);
  const nothing = (await g(own, "hash-object", "-t", "tree", "/dev/null")).trim();
  const safe = ["-c", "core.protectHFS=true", "-c", "core.protectNTFS=true"];
  await g({ ...own, GIT_ATTR_SOURCE: nothing }, ...safe, "read-tree", "-m", "-u", now, commit);
}
