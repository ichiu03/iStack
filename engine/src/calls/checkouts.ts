// Which folders on this Mac a call saves its drafts in. The engine can't know the user's copy of the
// repo: it works from mirrors of its own, and the packaged app has no copy at all. So each call notes
// the copy it is in, in a one-line file beside the settings (the skill's typed-answers.sh writes it,
// the engine only reads it), and a call opened from a git worktree of that copy is found too.
import { readdir } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { callFile } from "../alfred/call-file.ts";
import { kindOf, readPlain } from "./files.ts";

export interface Checkouts {
  dirs: string[];
  /** Why the noted copy can't be used, one plain sentence; null when it can, or none is noted yet. */
  problem: string | null;
}

/** Whose calls: the repo's, and iStack's own when that is another. */
export interface CallsOf {
  settingsFile: string;
  repo: string;
  own?: string;
}

/** The file that names it: `call-checkout`, where the scripts find a repo's call files (call-file.ts). */
const checkoutFile = (of: CallsOf) => callFile("call-checkout", of);

const textOf = async (path: string) => {
  const read = await readPlain(path);
  return read && "text" in read ? read.text.trim() : null;
};

/** Whether a git config's remotes include GitHub's `owner/name`, however its address is written. */
function isCopyOf(config: string, repo: string): boolean {
  const urls = [...config.matchAll(/^\s*url\s*=\s*(\S+?)(?:\.git)?\/?\s*$/gim)];
  return urls.some(([, url = ""]) => {
    const address = url.toLowerCase();
    return [`/${repo}`, `:${repo}`].some((end) => address.endsWith(end.toLowerCase()));
  });
}

/** The worktrees git keeps a note of in the copy at `main` (git-worktree's `gitdir` files). */
async function worktrees(main: string): Promise<string[]> {
  const notes = join(main, ".git", "worktrees");
  const names = await readdir(notes).catch(() => []);
  const dirs = await Promise.all(names.map((name) => textOf(join(notes, name, "gitdir"))));
  return dirs.filter((dir) => dir !== null && isAbsolute(dir)).map((dir) => dirname(dir as string));
}

/** The copy of `repo` the last call was in, and its worktrees; none before the first call. */
export async function checkouts({ repo, ...of }: CallsOf): Promise<Checkouts> {
  const main = await textOf(checkoutFile({ repo, ...of }));
  if (!main) return { dirs: [], problem: null };
  const git = join(main, ".git");
  if (!isAbsolute(main) || (await kindOf(git)) !== "folder") {
    const problem = "The copy of the repo your last call was in isn't there any more.";
    return { dirs: [], problem };
  }
  const config = await readPlain(join(git, "config"));
  if (config && "why" in config) {
    const problem = `The copy of the repo your last call was in can't be read: its config ${config.why}.`;
    return { dirs: [], problem };
  }
  if (!isCopyOf(config?.text ?? "", repo)) {
    return { dirs: [], problem: `Your last call was in a copy of another repo, not ${repo}.` };
  }
  return { dirs: [main, ...(await worktrees(main))], problem: null };
}
