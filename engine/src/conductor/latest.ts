// Whether what was found of a change still stands on the newest code of the branch it goes into: the one
// place that says so, asked right before it merges. It stands while that branch has no file that differs from
// where the change last had it; what kind of file is no matter. See docs/architecture.md, "Checked against
// the newest code".
import type { Gh } from "../gh.ts";
import { plain } from "../review/plain.ts";
import { shared } from "./clashes.ts";
import type { SeenTip } from "./retest-rows.ts";
import type { ChangedFile } from "./risk.ts";

/** What the branch `base` has now, against a change's newest commit `head` and what that was checked with. */
export interface Standing {
  /** The branch's newest commit, which this is about. */
  tip: string;
  /** Whether it has commits that `head` lacks, which GitHub can bring the change's branch up to date with. */
  ahead: boolean;
  /** What the branch did since, in words that go on from "since it was checked, "; null when it all stands. */
  moved: string | null;
  /**
   * Whether the branch was taken back since the change was checked: `kept` when `head` still has some of what
   * was dropped, so that merging would bring it in again, or `checked` when it was only checked with it.
   */
  dropped: "kept" | "checked" | null;
}

/** A change's newest commit, the branch it goes into, and where that was each time the change was checked. */
export interface Checked {
  repo: string;
  head: string;
  base: string;
  seen: SeenTip[];
  /** What it changes, which only the words go by. */
  files: ChangedFile[];
}

interface Commit {
  sha: string;
  commit: { tree: { sha: string } };
}

/** GitHub's answer to how many commits `to` has that `from` lacks (`ahead_by`), and the other way round. */
interface Compared {
  ahead_by: number;
  behind_by: number;
  merge_base_commit: Commit;
  files?: ChangedFile[];
}

const ask = async <T>(gh: Gh, path: string): Promise<T> => JSON.parse(await gh(["api", path]));

export async function stillStands(gh: Gh, checked: Checked): Promise<Standing> {
  const { repo, head } = checked;
  const base = encodeURIComponent(checked.base);
  const now = await ask<Compared>(gh, `repos/${repo}/compare/${head}...${base}`);
  const had = now.merge_base_commit;
  const ahead = now.ahead_by !== 0;
  const newest = ahead ? await ask<Commit>(gh, `repos/${repo}/commits/${base}`) : had;
  // By git's own name for all the files together, which misses none however many there are.
  const same = !ahead || newest.commit.tree.sha === had.commit.tree.sha;
  const dropped = await droppedOf(gh, { ...checked, base }, newest.sha);
  let moved = same ? null : `${checked.base} gained ${changes(checked.files, now.files ?? [])}`;
  if (dropped === "kept" || (dropped && same))
    moved = `${checked.base} was taken back to before what it was checked with`;
  return { tip: newest.sha, ahead, moved, dropped };
}

/** Changes to `gained`, in words: the file that both changed is what the user wants to hear of. */
function changes(files: ChangedFile[], gained: ChangedFile[]): string {
  const both = shared(files, gained);
  if (both) return `changes to ${plain(both, 120)} too`;
  const [one] = gained;
  return `changes to ${one && gained.length === 1 ? plain(one.filename, 120) : "other files"}`;
}

/** Whether `base`, at `tip` now, lacks a commit it had when the change was checked, and `head` has it. */
async function droppedOf(
  gh: Gh,
  { repo, head, base, seen }: Checked,
  tip: string,
): Promise<Standing["dropped"]> {
  /** Null when GitHub has no such commit any more, so no branch of a pull request has it either. */
  const compare = (from: string, to: string) =>
    ask<Compared>(gh, `repos/${repo}/compare/${from}...${to}`).catch((error) => {
      if (/HTTP 404/.test(error.stderr || error.message)) return null;
      throw error;
    });
  const lacks = async (commit: string) => (await compare(commit, base))?.behind_by !== 0;
  let dropped: Standing["dropped"] = null;
  for (const one of seen) {
    if (one.tip === tip || !(await lacks(one.tip))) continue;
    const shared = (await compare(one.tip, head))?.merge_base_commit.sha;
    if (shared && (await lacks(shared))) return "kept";
    if (one.head === head) dropped = "checked";
  }
  return dropped;
}
