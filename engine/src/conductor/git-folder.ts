// Whether a run's copy still has just the git folder that git and iStack made: unsaved.ts reads no other,
// and one with anything else in it is asked about, as nobody can tell what that is. An agent wrote it, so
// nothing here runs git in it or follows a link. See docs/architecture.md, "Cleaning up".
import { lstat, readdir, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { filesBelow, isMissing, shutBelow } from "./fingerprint.ts";
import { checkGitFiles, readOutboxFile } from "./isolation.ts";

/** The copy isn't as git and iStack left it: why what is in it can't be told. */
export class Odd extends Error {}

/** What a clone's git config holds as git and isolatedClone make it. With anything else, it isn't read. */
const OWN_CONFIG =
  /^(?:\[core\]|\t(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|hookspath) = [\w/]+|)$/i;

/** What git makes in the git folder of a work tree, the copy's own or one made from it. */
const OF_A_TREE = [
  "HEAD|(?:ORIG|FETCH|CHERRY_PICK|REVERT|REBASE)_HEAD|MERGE_(?:HEAD|MODE|MSG|RR|AUTOSTASH)|AUTO_MERGE",
  "BISECT_(?:LOG|NAMES|START|TERMS|EXPECTED_REV|ANCESTORS_OK|FIRST_PARENT|RUN|HEAD)",
  "(?:COMMIT|TAG|NOTES)_EDITMSG|SQUASH_MSG|index|sharedindex\\.[0-9a-f]+",
  "(?:logs|refs|modules|rebase-merge|rebase-apply|sequencer)/.+",
].join("|");
/**
 * Every file that git makes in a git folder, by its path there, and the pack iStack puts there of a cloud
 * run's work (`pack-cloud`, cloud-run.ts). Not `.lock`, of a git that was killed: it
 * may be all that names a commit. What of these may be someone's work, unsaved.ts reads.
 */
const MADE_BY_GIT = new RegExp(
  `^(?:${[
    OF_A_TREE,
    `worktrees/[^/]+/(?:commondir|gitdir|locked|${OF_A_TREE})`,
    "config|description|packed-refs|gc\\.(?:log|pid)|info/(?:exclude|refs)|hooks/[^/]+\\.sample",
    "objects/(?:[0-9a-f]{2}/(?:[0-9a-f]{38}|[0-9a-f]{62}|tmp_obj_\\w+)|info/(?:packs|commit-graph)|info/commit-graphs/[\\w.-]+)",
    "objects/pack/(?:pack-(?:[0-9a-f]+|cloud)\\.[a-z]+|multi-pack-index[\\w.-]*|\\.?tmp[\\w.-]*)",
  ].join("|")})$`,
);
/** The folders of those: anything else is named by the first folder it is in. */
const FOLDERS = /^(?:worktrees|info|hooks|objects|logs|refs|modules)\//;

const IS_REF = /^(?:worktrees\/[^/]+\/)?refs\//;
const REF = /^(?:ref: refs\/\S+|[0-9a-f]{40}|[0-9a-f]{64})\n?$/;

/** Of these files of a git folder, the ones git didn't make: by their names, or for what a ref's file says. */
export async function notGits(gitDir: string, files: string[]): Promise<string[]> {
  const isGits = async (path: string) => {
    if (basename(path) === ".DS_Store") return true; // Finder's
    if (!MADE_BY_GIT.test(path)) return false;
    if (!IS_REF.test(path)) return true;
    const text = await readOutboxFile(join(gitDir, path), 4096).catch(() => "");
    return text === null || REF.test(text);
  };
  const theirs = await Promise.all(files.map(isGits));
  const odd = files.filter((_, i) => !theirs[i]);
  return [
    ...new Set(odd.map((path) => (FOLDERS.test(path) ? path : (path.split("/")[0] ?? path)))),
  ];
}

/** What is at `path`; null only when nothing is. */
export const there = (path: string) =>
  lstat(path).catch((error) => {
    if (isMissing(error)) return null;
    throw new Odd("not all of it can be read");
  });

/** The names in a folder; none only when it isn't there. */
export const inside = (path: string): Promise<string[]> =>
  readdir(path).catch((error) => {
    if (isMissing(error)) return [];
    throw new Odd("not all of it can be read");
  });

/** Refuses a copy whose git folder git may not read, or holds what git didn't make; `Odd` says why. */
export async function checkFolder(copy: string, named: (paths: string[]) => string): Promise<void> {
  // First, or what is there would be taken for gone or changed.
  if ((await shutBelow(copy, () => false)).length) throw new Odd("it can't be opened");
  const gitDir = join(copy, ".git");
  if (!(await there(gitDir))?.isDirectory()) throw new Odd("its git folder is gone");
  // git would take what it can't read there for something it doesn't have.
  const shut = await shutBelow(gitDir, () => true, true);
  if (shut.includes(".")) throw new Odd("its git folder can't be opened");
  if (shut.length) throw new Odd("not all of its git folder can be read");
  const config = await readOutboxFile(join(gitDir, "config"), 64 * 1024).catch(() => null);
  const own = config?.split("\n").every((line) => OWN_CONFIG.test(line));
  if (!own) throw new Odd("its git settings were changed");
  await checkGitFiles(gitDir).catch(() => {
    throw new Odd("its git folder was changed");
  });
  const odd = await notGits(gitDir, await filesBelow(gitDir, ".", () => true));
  if (!odd.length) return;
  const paths = odd.toSorted().map((path) => join(".git", path));
  throw new Odd(`its git folder holds what git didn't put there (${named(paths)})`);
}

/** A work tree made from the copy (`git worktree add`), which without the copy is no repository any more. */
export interface Tree {
  /** What git keeps of it, by its path in the git folder: `worktrees/<name>`. */
  kept: string;
  /** Where git says it is, as it says it. */
  said: string;
  /** Where it is, if it is still there or is locked, as one on a disk that is away: in the copy by its path in it. */
  at: string | null;
  /** It is in the copy, so it goes with it. */
  inside: boolean;
}

/** Whether the work tree git keeps by this name is at `path`. */
export async function isTree(path: string, name: string): Promise<boolean> {
  const text = await readOutboxFile(join(path, ".git"), 4096).catch(() => null);
  return text?.trim().endsWith(`/worktrees/${name}`) === true;
}

/** Where a work tree is: one in the copy moved with it, when that got another name. */
async function whereIs(
  copy: string,
  name: string,
  said: string,
): Promise<Pick<Tree, "at" | "inside">> {
  const folder = join(copy, ".git", "worktrees", name);
  const at = dirname(resolve(folder, said));
  const inside = at.startsWith(`${copy}${sep}`);
  // Also one that can't be looked at.
  if (await there(at).catch(() => true))
    return { at: inside ? at.slice(copy.length + 1) : at, inside };
  const parts = at.split(sep);
  for (let from = 1; from < parts.length; from += 1) {
    const path = parts.slice(from).join(sep);
    if (await isTree(join(copy, path), name)) return { at: path, inside: true };
  }
  return { at: (await there(join(folder, "locked"))) ? at : null, inside: false };
}

/** The work trees git keeps something of, also ones that were deleted without its knowing. */
export async function treesOf(copy: string): Promise<Tree[]> {
  const folder = join(copy, ".git", "worktrees");
  for (const one of [join(copy, ".git"), folder]) if (!(await there(one))?.isDirectory()) return []; // through a link it would be someone else's
  const names = (await inside(folder)).toSorted();
  const real = await realpath(copy); // as git says it: on a Mac /tmp is a link
  const kept = await Promise.all(names.map((name) => there(join(folder, name))));
  const trees = names
    .filter((_, i) => kept[i]?.isDirectory())
    .map(async (name): Promise<Tree> => {
      const kept = join("worktrees", name);
      const text = await readOutboxFile(join(folder, name, "gitdir"), 4096).catch(() => null);
      const said = text?.trim() ?? "";
      // One that says nothing of where it is may be anywhere.
      if (!said) return { kept, said, at: "a place git doesn't say", inside: false };
      return { kept, said, ...(await whereIs(real, name, said)) };
    });
  return Promise.all(trees);
}
