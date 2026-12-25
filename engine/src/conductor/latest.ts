// Whether what was found of a change still stands on the newest code of the branch it goes into: the one
// place that says so, asked right before it merges. It stands while that branch has no commit that the change
// lacks, whatever is in it. See docs/architecture.md, "Checked against the newest code".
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
  /** The commit iStack merged into the branch last, if that was a moment ago. */
  last?: string | null;
}

interface Commit {
  sha: string;
}

/** GitHub's answer to what `to` has that `from` lacks, and how many commits it is `behind_by`. */
interface Compared {
  behind_by: number;
  merge_base_commit: Commit;
  /** How many commits it has, and the most of them that GitHub lists, the newest last. */
  total_commits: number;
  commits: Commit[];
  files?: ChangedFile[];
}

const ask = async <T>(gh: Gh, path: string): Promise<T> => JSON.parse(await gh(["api", path]));

/** Null when GitHub has no such commit any more, so no branch of a pull request has it either. */
const compare = (gh: Gh, repo: string, from: string, to: string) =>
  ask<Compared>(gh, `repos/${repo}/compare/${from}...${to}`).catch((error) => {
    if (/HTTP 404/.test(error.stderr || error.message)) return null;
    throw error;
  });

/** Null when GitHub's answer is from before iStack's last merge, so that it says nothing of the branch now. */
export async function stillStands(gh: Gh, checked: Checked): Promise<Standing | null> {
  const { repo, head, base, files, last } = checked;
  // All of the branch is from this one answer: a second one may be older.
  const path = `repos/${repo}/compare/${head}...${encodeURIComponent(base)}`;
  const {
    merge_base_commit: had,
    total_commits,
    commits,
    files: gained,
  } = await ask<Compared>(gh, path);
  const ahead = total_commits > 0;
  if (!ahead && last && (await lacks(gh, repo, had.sha, last))) return null;
  const tip = commits.at(-1)?.sha ?? had.sha;
  const dropped = await droppedOf(gh, checked, tip);
  let moved = ahead ? `${base} gained ${changes(files, gained ?? [])}` : null;
  if (dropped === "kept" || (dropped && !ahead))
    moved = `${base} was taken back to before what it was checked with`;
  return { tip, ahead, moved, dropped };
}

/** Whether the branch at `tip` lacks a commit. Between two commits, which no answer's age changes. */
const lacks = async (gh: Gh, repo: string, tip: string, commit: string) =>
  tip !== commit && (await compare(gh, repo, commit, tip))?.behind_by !== 0;

/** Changes to `gained`, in words: the file that both changed is what the user wants to hear of. */
function changes(files: ChangedFile[], gained: ChangedFile[]): string {
  if (!gained.length) return "commits that leave its files as they were";
  const both = shared(files, gained);
  if (both) return `changes to ${plain(both, 120)} too`;
  const [one] = gained;
  return `changes to ${one && gained.length === 1 ? plain(one.filename, 120) : "other files"}`;
}

/** Whether the branch, at `tip` now, lacks a commit it had when the change was checked, and `head` has it. */
async function droppedOf(
  gh: Gh,
  { repo, head, seen }: Checked,
  tip: string,
): Promise<Standing["dropped"]> {
  let dropped: Standing["dropped"] = null;
  for (const one of seen) {
    if (!(await lacks(gh, repo, tip, one.tip))) continue;
    const shared = (await compare(gh, repo, one.tip, head))?.merge_base_commit.sha;
    if (shared && (await lacks(gh, repo, tip, shared))) return "kept";
    if (one.head === head) dropped = "checked";
  }
  return dropped;
}
