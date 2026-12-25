// What iStack's runs leave on this Mac, by where it is: their copies, and by ticket everything else in the
// engine's own folders. Read from the folders, not from the store, so what an engine that was stopped
// half way left is found too. See docs/architecture.md, "Cleaning up".
import { lstat, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Attempt, TicketKey } from "../api.ts";
import { claudeTemp } from "./claude-worker.ts";
import { ASIDE, GONE, isFolder, nameOf, orNull, remove } from "./delete.ts";
import {
  CLAUDE_TEMP,
  dropSavedRef,
  git,
  handedRef,
  hardened,
  type IsolationPlaces,
  mirrorOf,
  runsDirOf,
  SAFE,
  savedRef,
  serial,
  UNNAMED,
  unname,
} from "./isolation.ts";
import { dropAdds } from "./package-desk.ts";
import { dropDesk } from "./proof-desk.ts";

type RunKey = TicketKey & { attempt: number };

/** Whether anything is at `path`; throws when that can't be told. */
export const isThere = async (path: string) => (await lstat(path).catch(orNull)) !== null;

/** What is in a folder; nothing when there is no such folder. A link isn't followed. */
const listed = async (dir: string): Promise<string[]> =>
  (await isFolder(dir)) ? await readdir(dir) : [];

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
  /** Its delete had begun when an engine stopped (GONE). */
  gone: boolean;
  /** A later run came to its path, and it was moved out of the way (ASIDE). */
  aside: boolean;
}

export async function copiesIn({ workDir }: IsolationPlaces): Promise<CopyFound[]> {
  return (await byRepo(workDir)).map(({ repo, dir, name }) => {
    const was = nameOf(name);
    const run = runOf(repo, ASIDE.exec(was)?.[1] ?? was, COPY);
    return { path: join(dir, name), run, gone: GONE.test(name), aside: ASIDE.test(was) };
  });
}

/** Temp files beside a run's log; the rest there is its record. */
const RUN_TEMP = /\.(?:tmp|playbooks|desk|adds)$/;
/** What the app was opened in for a run on a Mac, and its packages added in: something may still run there, and is ended first. */
const RAN: [RegExp, (log: string) => Promise<void>][] = [
  [/\.desk$/, dropDesk],
  [/\.adds$/, dropAdds],
];

/**
 * Something else a run left, and how it goes: `temp` is of no use once the run has ended, `record` (its log,
 * brief and outbox, with a proof that is still in it) and `saved` (its work and its small pull requests, in the mirror) until its ticket is over.
 */
export interface Trace {
  run: RunKey;
  kind: "temp" | "record" | "saved";
  /** For what is a file or a folder. */
  path?: string;
  readonly remove: () => Promise<void>;
}

/** What is beside the runs' logs. */
async function besideLogs(places: IsolationPlaces): Promise<Trace[]> {
  const place = { in: runsDirOf(places) };
  return (await byRepo(place.in)).flatMap(({ repo, dir, name }) => {
    const run = runOf(repo, name, OF_RUN);
    if (!run) return [];
    const path = join(dir, name);
    const kind = RUN_TEMP.test(nameOf(name)) ? "temp" : "record";
    const ran = RAN.find(([end]) => end.test(name));
    const drop = ran ? () => ran[1](path.replace(ran[0], ".log")) : () => remove(path, place);
    return [{ run, kind, path, remove: drop }];
  });
}

/** Claude Code's temp folders of these runs, by their conversations: others' may be another iStack's. */
async function claudeTemps(runs: Attempt[]): Promise<Trace[]> {
  const of = new Map(runs.map((run) => [basename(claudeTemp(run.session)), run]));
  // On a Mac /tmp is a link.
  const temp = await realpath(CLAUDE_TEMP.in).catch(() => CLAUDE_TEMP.in);
  return (await listed(temp)).flatMap((name) => {
    const run = of.get(nameOf(name));
    const path = join(temp, name);
    return run ? [{ run, kind: "temp", path, remove: () => remove(path, CLAUDE_TEMP) }] : [];
  });
}

/** What the mirror of a repo holds of its runs: `refs/istack/…`, and folders work was being saved in. */
async function inMirror(
  places: IsolationPlaces,
  repo: string,
  env: NodeJS.ProcessEnv,
): Promise<Trace[]> {
  const mirror = mirrorOf(places, repo);
  if (!(await isThere(join(mirror, "HEAD")))) return [];
  const g = (...args: string[]) => git(["-C", mirror, ...SAFE, ...args], hardened(env));
  const saving = (await listed(mirror)).flatMap((name): Trace[] => {
    const run = runOf(repo, nameOf(name), /^saving-(\d+)-(\d+)$/);
    const path = join(mirror, name);
    return run ? [{ run, kind: "temp", path, remove: () => remove(path, { in: mirror }) }] : [];
  });
  const refs = (await g("for-each-ref", "--format=%(refname)", "refs/istack")).split("\n");
  const named = refs.flatMap((ref): Trace[] => {
    const run = runOf(repo, ref, /^refs\/istack\/\w+\/(\d+)-(\d+)$/);
    if (!run) return [];
    // What it handed in as small pull requests may wait there for days to land, and may be nowhere else.
    if (ref === savedRef(run) || ref === handedRef(run))
      return [{ run, kind: "saved", remove: () => dropSavedRef(places, run, env, ref) }];
    return [{ run, kind: "temp", remove: () => unname(mirror, ref, env) }];
  });
  return [...saving, ...named];
}

/** Everything but their copies that these runs left on this Mac. */
export async function tracesOf(
  places: IsolationPlaces,
  runs: Attempt[],
  env: NodeJS.ProcessEnv,
): Promise<Trace[]> {
  const repos = [...new Set(runs.map(({ repo }) => repo))];
  const all = [
    ...(await besideLogs(places)),
    ...(await claudeTemps(runs)),
    ...(await Promise.all(repos.map((repo) => inMirror(places, repo, env)))).flat(),
  ];
  const known = new Set(runs.map(idOfRun));
  return all.filter(({ run }) => known.has(idOfRun(run)));
}

const idOfRun = ({ repo, number, attempt }: RunKey) => `${repo}#${number}/${attempt}`;

/** What isn't named for this long goes: a fetch or a push that has yet to name what it brought is spared. */
const PRUNE_MS = 60 * 60_000;

/**
 * Frees the room of the work whose refs went over an hour ago, in the repo's mirror. Kept in a file, so an
 * engine that starts later does it too.
 */
export async function pruneMirror(
  places: IsolationPlaces,
  repo: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const mirror = mirrorOf(places, repo);
  const since = await lstat(join(mirror, UNNAMED)).catch(() => null);
  if (!since || Date.now() - since.mtimeMs <= PRUNE_MS) return;
  await serial(mirror, async () => {
    const args = ["gc", "--quiet", `--prune=${PRUNE_MS / 1000}.seconds.ago`];
    await rm(join(mirror, UNNAMED), { force: true });
    await git(["-C", mirror, ...SAFE, ...args], hardened(env), 30 * 60_000).catch(async (error) => {
      await writeFile(join(mirror, UNNAMED), ""); // an hour from now
      throw error;
    });
  });
}
