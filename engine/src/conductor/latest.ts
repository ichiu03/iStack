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

/** A commit's files, and their texts read from git in one go. */
async function sideOf(run: Run, commit: string, changed: Touched[]): Promise<Side> {
  const listed = (await run(["ls-tree", "-r", "-z", commit])).toString("utf8").split("\0");
  const blobs = new Map(
    listed.filter(Boolean).map((line) => {
      const [what = "", path = ""] = line.split(/\t(.*)/s);
      return [path, what.split(" ")[2] ?? ""];
    }),
  );
  const read = async (paths: string[]) => {
    const asked = paths.flatMap((path) => blobs.get(path) ?? []);
    const texts = asked.length ? textsIn(await run(["cat-file", "--batch"], asked.join("\n"))) : [];
    return new Map(
      paths.filter((path) => blobs.has(path)).map((path, i) => [path, texts[i] ?? null]),
    );
  };
  return { touched: changed, files: [...blobs.keys()], read };
}

/** The texts in what `cat-file --batch` answered, in order; null for what isn't text. */
function textsIn(out: Buffer): (string | null)[] {
  const texts: (string | null)[] = [];
  for (let at = 0; at < out.length; ) {
    const end = out.indexOf(10, at);
    const [, type, size] = out.subarray(at, end).toString("utf8").split(" ");
    if (type !== "blob") {
      texts.push(null); // another repo's commit, say
      at = end + 1 + (type === "missing" ? 0 : Number(size) + 1);
      continue;
    }
    const text = out.subarray(end + 1, end + 1 + Number(size));
    texts.push(text.includes(0) ? null : text.toString("utf8"));
    at = end + 1 + Number(size) + 1;
  }
  return texts;
}

/**
 * Whether what was found of `head` still stands for the branch `base` as GitHub has it now: the one place
 * that says so. It does when all that branch gained since `head` last had it can't affect the change.
 */
export async function stillStands(
  gh: Gh,
  place: CodePlace,
  { repo, head, base }: { repo: string; head: string; base: string },
): Promise<Standing> {
  const root = `repos/${repo}`;
  const branch = encodeURIComponent(base);
  // Most often it has gained nothing, which takes no git to know.
  const { ahead_by, merge_base_commit } = JSON.parse(
    await gh(["api", `${root}/compare/${head}...${branch}`]),
  ) as { ahead_by?: number; merge_base_commit?: { sha: string } };
  if (ahead_by === 0 && merge_base_commit)
    return { tip: merge_base_commit.sha, moved: null, gained: 0 };
  const tip = (await gh(["api", `${root}/commits/${branch}`, "--jq", ".sha"])).trim();
  if (!/^[0-9a-f]{40,64}$/.test(tip)) throw new Error(`GitHub didn't say where ${base} is`);
  const run = await withCommits(place, repo, [head, tip]);
  try {
    const from = (await run(["merge-base", head, tip])).toString("utf8").trim();
    const [ours, theirs] = [await touched(run, from, head), await touched(run, from, tip)];
    const [mine, gained] = [await sideOf(run, head, ours), await sideOf(run, tip, theirs)];
    return { tip, moved: await affects(mine, gained), gained: theirs.length };
  } catch (error) {
    throw new CompareFailed((error as Error).message);
  }
}
