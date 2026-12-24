// Whether what was found of a change still stands on the default branch's newest commit, asked right
// before it merges. It is judged from git in the engine's own mirror (affects.ts), for one head and one
// commit of that branch, both named. See docs/architecture.md, "Checked against the newest code".
import type { Gh } from "../gh.ts";
import { affects, type Side, type Touched } from "./affects.ts";
import { toolEnv } from "./claude-worker.ts";
import {
  freshMirror,
  gitBytes,
  hardened,
  type IsolationPlaces,
  mirrorOf,
  SAFE,
  serial,
} from "./isolation.ts";
import type { SeenTip } from "./retest-rows.ts";

/** Where the engine has the repo's git objects. */
export interface CodePlace {
  isolation: IsolationPlaces;
  env: NodeJS.ProcessEnv;
}

/** Git, or the disk under it, failed on this Mac: nothing GitHub said. */
export class CompareFailed extends Error {}

/** Whether a verdict on a head still stands on the default branch as it is now. */
export interface Standing {
  /** That branch's newest commit, which this is about. */
  tip: string;
  /** What it gained that could affect the change, in words that go on from "it gained "; else null. */
  moved: string | null;
  /** How many files it gained changes to that the change doesn't have yet. */
  gained: number;
  /**
   * That branch was taken back: it lacks the commit it was at when the head was checked, or one the head
   * still has from it. Merging would bring what was dropped in again.
   */
  takenBack: boolean;
}

type Run = (args: string[], input?: string) => Promise<Buffer>;

/** Git on the repo's mirror, which is fetched first when it lacks one of the commits. */
async function withCommits(
  { isolation, env }: CodePlace,
  repo: string,
  commits: string[],
): Promise<Run> {
  const tools = toolEnv(env);
  const mirror = mirrorOf(isolation, repo);
  const run: Run = (args, input) =>
    gitBytes(["-C", mirror, ...SAFE, ...args], hardened(tools), 60_000, input);
  const missing = async () => {
    for (const one of commits)
      if (
        !(await run(["cat-file", "-e", `${one}^{commit}`]).then(
          () => true,
          () => false,
        ))
      )
        return one;
    return null;
  };
  if (await missing()) await serial(mirror, () => freshMirror(isolation, repo, tools));
  const still = await missing();
  if (still) throw new Error(`GitHub doesn't show commit ${still}`);
  return run;
}

const PLAIN_FILE = /^100(?:644|755)$/;

/** What changed between two commits, a rename as both its names. */
async function touched(run: Run, from: string, to: string): Promise<Touched[]> {
  const tree = ["diff-tree", "-r", "-z", "--raw", "--no-abbrev", "--no-renames"];
  const [...parts] = (await run([...tree, "--ignore-submodules=none", from, to]))
    .toString("utf8")
    .split("\0");
  const files: Touched[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [before = "", after = "", , , status = ""] = (parts[i] ?? "").slice(1).split(" ");
    const odd = !PLAIN_FILE.test(status === "D" ? before : after);
    files.push({ path: parts[i + 1] ?? "", status, odd });
  }
  return files;
}

/** The most bytes of files read from git in one go: a file larger than that isn't read at all. */
const MOST_READ = 16 * 1024 * 1024;

interface Blob {
  path: string;
  id: string;
  size: number;
}

/** Splits files into lots that git can be asked for at once. */
function lots(blobs: Blob[]): Blob[][] {
  const all: Blob[][] = [];
  let room = 0;
  for (const one of blobs) {
    room -= one.size;
    if (room < 0 || !all.length) {
      all.push([]);
      room = MOST_READ - one.size;
    }
    all.at(-1)?.push(one);
  }
  return all;
}

/** A commit's files, and how to read their texts from git. */
async function sideOf(run: Run, commit: string, changed: Touched[]): Promise<Side> {
  const listed = (await run(["ls-tree", "-r", "-l", "-z", commit])).toString("utf8").split("\0");
  const blobs = new Map(
    listed.filter(Boolean).map((line) => {
      const [what = "", path = ""] = line.split(/\t(.*)/s);
      const [mode = "", , id = "", size] = what.split(/ +/);
      return [path, { path, id, size: PLAIN_FILE.test(mode) ? Number(size) : Infinity }];
    }),
  );
  const read = async (paths: string[]) => {
    const asked = paths.flatMap((path) => blobs.get(path) ?? []);
    const found = new Map<string, string | null>(asked.map(({ path }) => [path, null]));
    for (const lot of lots(asked.filter(({ size }) => size <= MOST_READ))) {
      const ids = lot.map(({ id }) => id).join("\n");
      const texts = lot.length ? textsIn(await run(["cat-file", "--batch"], ids)) : [];
      for (const [i, { path }] of lot.entries()) found.set(path, texts[i] ?? null);
    }
    return found;
  };
  return { touched: changed, files: [...blobs.keys()], read };
}

/** The texts in what `cat-file --batch` answered, in order; null for what isn't text. */
function textsIn(out: Buffer): (string | null)[] {
  const texts: (string | null)[] = [];
  for (let at = 0; at < out.length; ) {
    const end = out.indexOf(10, at);
    const [, type, size] = out.subarray(at, end).toString("utf8").split(" ");
    if (type !== "blob") throw new Error("git lacks a file of its own");
    const text = out.subarray(end + 1, end + 1 + Number(size));
    texts.push(text.includes(0) ? null : text.toString("utf8"));
    at = end + 1 + Number(size) + 1;
  }
  return texts;
}

/** What `git merge-base` says; null for no, or when git has no such commit any more. */
const mergeBase = (run: Run, ...args: string[]) =>
  run(["merge-base", ...args]).then(
    (out) => out.toString("utf8").split("\n").filter(Boolean),
    (error: Error) => {
      if (error.message.startsWith("git merge-base failed")) return null;
      throw error;
    },
  );

/** Whether `tip` lacks a commit the branch was at before: one `head` was checked with, or still has. */
async function isTakenBack(run: Run, { head, seen }: Checked, tip: string): Promise<boolean> {
  const lacks = async (commit: string) =>
    (await mergeBase(run, "--is-ancestor", commit, tip)) === null;
  const dropped = async (one: SeenTip) => {
    if (!(await lacks(one.tip))) return false;
    if (one.head === head) return true;
    const shared = (await mergeBase(run, "--all", head, one.tip)) ?? [];
    return (await Promise.all(shared.map(lacks))).includes(true);
  };
  for (const one of seen) if (await dropped(one)) return true;
  return false;
}

interface Checked {
  repo: string;
  head: string;
  base: string;
  /** Where the branch was each time the PR was checked, and at which of its commits. */
  seen: SeenTip[];
}

/**
 * Whether what was found of `head` still stands for the branch `base` as GitHub has it now: the one place
 * that says so. It does when all that branch gained since `head` last had it can't affect the change.
 */
export async function stillStands(gh: Gh, place: CodePlace, checked: Checked): Promise<Standing> {
  const { repo, head, base, seen } = checked;
  const root = `repos/${repo}`;
  const branch = encodeURIComponent(base);
  // Most often it has gained nothing, which takes no git to know.
  const { ahead_by, merge_base_commit } = JSON.parse(
    await gh(["api", `${root}/compare/${head}...${branch}`]),
  ) as { ahead_by?: number; merge_base_commit?: { sha: string } };
  const at = ahead_by === 0 ? merge_base_commit?.sha : undefined;
  if (at && seen.every(({ tip }) => tip === at))
    return { tip: at, moved: null, gained: 0, takenBack: false };
  const tip = (await gh(["api", `${root}/commits/${branch}`, "--jq", ".sha"])).trim();
  if (!/^[0-9a-f]{40,64}$/.test(tip)) throw new Error(`GitHub didn't say where ${base} is`);
  const run = await withCommits(place, repo, [head, tip]);
  try {
    if (await isTakenBack(run, checked, tip))
      return { tip, moved: null, gained: 0, takenBack: true };
    const from = (await run(["merge-base", head, tip])).toString("utf8").trim();
    const [ours, theirs] = [await touched(run, from, head), await touched(run, from, tip)];
    const [mine, gained] = [await sideOf(run, head, ours), await sideOf(run, tip, theirs)];
    return { tip, moved: await affects(mine, gained), gained: theirs.length, takenBack: false };
  } catch (error) {
    throw new CompareFailed((error as Error).message);
  }
}
