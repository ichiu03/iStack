// Whether what was found of a change still stands on the newest code of the branch it goes into: the one
// place that says so, asked right before it merges. It stands while that branch has no commit that the change
// lacks, or only ones that change no file; what kind of file is no matter. See docs/architecture.md, "Checked
// against the newest code".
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
  /** GitHub merges nothing that lacks a commit of the branch, whatever that changes. */
  behind?: boolean;
}

interface Commit {
  sha: string;
  commit: { tree: { sha: string } };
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
  const { repo, head } = checked;
  const base = encodeURIComponent(checked.base);
  // All from one answer: a second one may be older than the first.
  const now = await ask<Compared>(gh, `repos/${repo}/compare/${head}...${base}`);
  if (await isOld(gh, checked, now)) return null;
  const { merge_base_commit: had, commits, total_commits } = now;
  const ahead = total_commits > 0;
  const tip = commits.at(-1)?.sha ?? had.sha;
  // By git's own name for all the files together, which misses none however many there are. Each commit counts,
  // not only the newest: the change may have been checked together with one that was undone since.
  const same =
    commits.length === total_commits &&
    commits.every(({ commit }) => commit.tree.sha === had.commit.tree.sha);
  const dropped = await droppedOf(gh, { ...checked, base }, tip);
  let moved = same ? null : `${checked.base} gained ${changes(checked.files, now.files ?? [])}`;
  if (same && ahead && checked.behind)
    moved = `${checked.base} gained commits that change no file, but that GitHub wants its branch to have`;
  if (dropped === "kept" || (dropped && same))
    moved = `${checked.base} was taken back to before what it was checked with`;
  return { tip, ahead, moved, dropped };
}

/** Whether an answer lacks iStack's last merge. One that lists only some commits says enough: it moved. */
async function isOld(gh: Gh, { repo, last }: Checked, now: Compared): Promise<boolean> {
  const { merge_base_commit: had, commits, total_commits } = now;
  if (!last || total_commits > commits.length) return false;
  if ([had, ...commits].some(({ sha }) => sha === last)) return false;
  // Between two commits, which no answer's age changes.
  return (await compare(gh, repo, last, had.sha))?.behind_by !== 0;
}

/** Changes to `gained`, in words: the file that both changed is what the user wants to hear of. */
function changes(files: ChangedFile[], gained: ChangedFile[]): string {
  if (!gained.length) return "changes and took them back";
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
  const lacks = async (commit: string) => (await compare(gh, repo, commit, base))?.behind_by !== 0;
  let dropped: Standing["dropped"] = null;
  for (const one of seen) {
    if (one.tip === tip || !(await lacks(one.tip))) continue;
    const shared = (await compare(gh, repo, one.tip, head))?.merge_base_commit.sha;
    if (shared && (await lacks(shared))) return "kept";
    if (one.head === head) dropped = "checked";
  }
  return dropped;
}
