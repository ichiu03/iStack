// What iStack's runs leave on this Mac, by where it is: their copies, and by ticket everything else in the
// engine's own folders. Read from the folders, not from the store, so what an engine that was stopped
// half way left is found too. See docs/architecture.md, "Cleaning up".
import { lstat, readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Attempt, TicketKey } from "../api.ts";
import { claudeTemp } from "./claude-worker.ts";
import { GONE, remove } from "./delete.ts";
import {
  CLAUDE_TEMP,
  git,
  hardened,
  type IsolationPlaces,
  incomingRef,
  mirrorOf,
  quarantineOf,
  runsDirOf,
  SAFE,
  savedRef,
  serial,
} from "./isolation.ts";

type RunKey = TicketKey & { attempt: number };

export const isThere = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

/** What is in a folder; nothing when there is no such folder. A link isn't followed. */
const listed = async (dir: string): Promise<string[]> =>
  (await lstat(dir).catch(() => null))?.isDirectory() ? await readdir(dir) : [];

/** What is in the folder of each repo under `dir` (`<dir>/<owner>/<name>/`). */
async function byRepo(dir: string): Promise<{ repo: string; dir: string; name: string }[]> {
  const found = [];
  for (const owner of await listed(dir)) {
    for (const name of await listed(join(dir, owner))) {
      const at = join(dir, owner, name);
      for (const one of await listed(at)) {
        found.push({ repo: `${owner}/${name}`, dir: at, name: one });
      }
    }
  }
  return found;
}

const COPY = /^issue-(\d+)-(\d+)$/;
const OF_RUN = /^issue-(\d+)-(\d+)\.[\w.-]+$/;

const runOf = (repo: string, name: string, pattern: RegExp): RunKey | null => {
  const [, number, attempt] = pattern.exec(name) ?? [];
  return number && attempt ? { repo, number: Number(number), attempt: Number(attempt) } : null;
};

/** A folder where the runs' copies are: a copy, or what is left of one that was being deleted. */
export interface CopyFound {
  path: string;
  /** The run it is of; null for a name no run's copy has. */
  run: RunKey | null;
  /** It was being deleted when an engine stopped (removeCopy). */
  gone: boolean;
}

export async function copiesIn({ workDir }: IsolationPlaces): Promise<CopyFound[]> {
  return (await byRepo(workDir)).map(({ repo, dir, name }) => {
    const was = GONE.exec(name)?.[1];
    const run = runOf(repo, was ?? name, COPY);
    return { path: join(dir, name), run, gone: was !== undefined };
  });
}

/** The runs with a file or a folder beside their log. */
export async function runsWithFiles(
  places: IsolationPlaces,
): Promise<(RunKey & { path: string })[]> {
  return (await byRepo(runsDirOf(places))).flatMap(({ repo, dir, name }) => {
    const run = runOf(repo, name, OF_RUN);
    return run ? [{ ...run, path: join(dir, name) }] : [];
  });
}

/**
 * Deletes everything of a ticket's ended runs but their copies: temp folders, the files beside their logs,
 * the logs but `shown`, and in the mirror their refs, saved work included, and quarantines. Goes on after
 * a failure; answers what couldn't be deleted, and why.
 */
export async function removeTraces(
  places: IsolationPlaces,
  runs: Attempt[],
  shown: string | undefined,
  env: NodeJS.ProcessEnv,
): Promise<string[]> {
  const failed: string[] = [];
  const each = async (work: () => Promise<unknown>) => {
    await work().catch((error: Error) => failed.push(error.message));
  };
  for (const run of runs) {
    const dir = dirname(run.log);
    const files = (await listed(dir)).filter((name) => name.startsWith(basename(run.log, "log")));
    for (const path of files.map((name) => join(dir, name))) {
      if (path !== shown) await each(() => remove(path, { in: runsDirOf(places) }));
    }
    await each(() => remove(claudeTemp(run.session), CLAUDE_TEMP));
  }
  await each(() => clearMirror(places, runs, env));
  return failed;
}

/** What the mirror holds of the runs: `refs/istack/…` and quarantines. */
async function clearMirror(
  places: IsolationPlaces,
  runs: Attempt[],
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const [first] = runs;
  if (!first) return;
  const mirror = mirrorOf(places, first.repo);
  if (!(await isThere(join(mirror, "HEAD")))) return;
  for (const run of runs) {
    for (const ref of [incomingRef(run), savedRef(run)]) {
      const drop = ["-C", mirror, ...SAFE, "update-ref", "-d", ref];
      await serial(mirror, () => git(drop, hardened(env)));
    }
    await remove(quarantineOf(mirror, run), { in: mirror });
  }
}

/** A run with something in the mirror: `quarantine` when that is a folder its work was being saved in. */
type Mirrored = RunKey & { quarantine?: string };

/** The runs whose work is saved in the mirror of a repo, or was being saved. */
export async function runsInMirror(
  places: IsolationPlaces,
  repo: string,
  env: NodeJS.ProcessEnv,
): Promise<Mirrored[]> {
  const mirror = mirrorOf(places, repo);
  if (!(await isThere(join(mirror, "HEAD")))) return [];
  const list = ["for-each-ref", "--format=%(refname)", "refs/istack"];
  const refs = (await git(["-C", mirror, ...SAFE, ...list], hardened(env))).split("\n");
  const saving = (await listed(mirror)).flatMap((name) => {
    const run = runOf(repo, name, /^saving-(\d+)-(\d+)$/);
    return run ? [{ ...run, quarantine: join(mirror, name) }] : [];
  });
  const saved = refs.flatMap((ref) => runOf(repo, ref, /^refs\/istack\/\w+\/(\d+)-(\d+)$/) ?? []);
  return [...saving, ...saved];
}
