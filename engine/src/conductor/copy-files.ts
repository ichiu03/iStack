// The files in a copy, or in a work tree in it, that the commit it is at doesn't have: changed ones, new ones,
// and those the repo ignores, but for what is made again. Told by git from a throwaway repo and never by what
// the folder says of itself. See unsaved.ts, which asks, and docs/architecture.md, "Cleaning up".
import { basename, dirname, join } from "node:path";
import { filesBelow, isUnseen, shutBelow } from "./fingerprint.ts";
import { Odd } from "./git-folder.ts";
import { hasOddRules, innerRepos } from "./isolation.ts";
import { foldersOf, inPackages, isPackages, Tracked, takesAnyCase } from "./packages.ts";

/** Folders that an install, a build or a test run makes again, when it is those that the repo ignores. */
const MADE_AGAIN = new Set([
  ...["node_modules", ".pnpm-store", ".venv", "venv", "Pods"],
  ...["dist", "build", "out", "target", ".next", ".nuxt", ".svelte-kit", ".vite", "DerivedData"],
  ...[".expo", ".build", ".swc", ".astro"],
  ...[".cache", ".parcel-cache", ".turbo", ".gradle", "__pycache__"],
  ...[".pytest_cache", ".mypy_cache", ".ruff_cache"],
  ...["coverage", "test-results", "playwright-report"],
]);
/** And files. */
const FILE_MADE_AGAIN = /^(?:\.DS_Store|\.eslintcache|next-env\.d\.ts|.+\.tsbuildinfo|.+\.pyc)$/;

/** Does these at the same time, and once all have ended answers theirs, or throws what the first of them did. */
export async function together<T extends unknown[]>(
  ...work: { [K in keyof T]: Promise<T[K]> }
): Promise<T> {
  const failed = (await Promise.allSettled(work)).find((one) => one.status === "rejected");
  if (failed) throw failed.reason;
  return Promise.all(work) as Promise<T>;
}

export const names = (text: string) => text.split("\0").filter(Boolean);

/** Runs git in the throwaway repo; `input` goes to its stdin. */
export type Ask = (args: string[], env: NodeJS.ProcessEnv, input?: string) => Promise<string>;

export interface Folder {
  /** Where it is. */
  dir: string;
  /** The commit its files are compared with. */
  base: string;
  /** The work trees in it, by their paths there: each is looked at by itself. */
  trees: string[];
}

/** All by their paths in the folder. */
export interface Loose {
  /** Files that no commit has as they are. */
  files: string[];
  /** The repositories inside it. */
  repos: string[];
  /** The folders that can't be looked into, or hold what can't be seen. */
  shut: string[];
  /** The `node_modules` that the repo tracks something in. */
  tracked: Tracked;
}

/** What `git ls-files -t --stage --modified --others` lists: the repo's files, changed ones, new ones, and submodules. */
function byTag(listed: string[]): Record<"tracked" | "changed" | "added" | "links", string[]> {
  const of = (starts: string) => listed.filter((one) => one.startsWith(starts));
  const path = (one: string) => one.slice(one.indexOf("\t") + 1); // "C <mode> <id> <stage>", then the path
  return {
    tracked: of("H ").map(path),
    changed: of("C ").map(path),
    added: of("? ").map((one) => one.slice(2)),
    links: of("H 160000 ").map(path),
  };
}

const isIn = (path: string, folders: string[]) =>
  folders.some((one) => `${path}/`.startsWith(`${one}/`));

/** Looks at one folder. `git` runs with an index of its own, which this fills. */
export async function looseIn(
  { dir, base, trees }: Folder,
  git: Ask,
  gitDir: string,
): Promise<Loose> {
  if (await hasOddRules(dir)) throw new Odd("its ignore rules aren't a file");
  const index = { GIT_INDEX_FILE: join(gitDir, "files.index") };
  const repo = [`--git-dir=${gitDir}`, `--work-tree=${dir}`, "-c", "core.bare=false"];
  // Not the user's own ignore list: it would hide a file from the question.
  const ignore = ["-c", "core.excludesFile=/dev/null", "-c", "core.attributesFile=/dev/null"];
  const ask = async (args: string[], input?: string) =>
    names(await git([...repo, ...ignore, ...args], index, input));
  await ask(["read-tree", base]);
  const others = ["--others", "--exclude-standard"];
  const [listed, unlisted] = await together(
    ask(["ls-files", "-z", "-t", "--stage", "--modified", ...others]),
    ask(["ls-files", "-z", ...others, "--ignored", "--directory"]),
  );
  const { changed, added, links, ...all } = byTag(listed);
  const tracked = new Tracked(all.tracked, await takesAnyCase(dir));
  const opens = (path: string) =>
    path !== ".git" && !isPackages(path, tracked) && !trees.includes(path);
  const [inner, shut] = await together(innerRepos(dir, tracked), shutBelow(dir, opens));
  const repos = [...inner, ...(await filled(dir, links))].filter((one) => !isIn(one, trees));
  // What is in one of these goes by that one. A folder's path ends with `/`.
  const apart = (path: string) =>
    inPackages(path, tracked) || isIn(path.replace(/\/$/, ""), [...repos, ...shut, ...trees]);
  const ignored = await byHand(dir, unlisted, apart, ask);
  const files = [...new Set([...changed, ...added, ...ignored])].filter((path) => !apart(path));
  return { files, repos, shut: [...shut, ...(await unseen(dir, files))], tracked };
}

/**
 * The files at or below these paths, which git lists as ignored, that nothing makes again. A folder is made
 * again when it is one of MADE_AGAIN and what the repo ignores is that folder itself, not one it is in: a
 * file by hand may be in a `build` that the repo has files in, or in one below a folder of notes.
 */
async function byHand(
  dir: string,
  listed: string[],
  apart: (path: string) => boolean,
  ask: (args: string[], input: string) => Promise<string[]>,
): Promise<string[]> {
  const found = listed.filter((path) => !path.endsWith("/"));
  /** The folders of such a name it came to, and those of them it has yet to ask about. */
  const met = new Set<string>();
  let named: string[] = [];
  const opens = (path: string) => {
    if (apart(`${path}/`) || met.has(path)) return false;
    if (!MADE_AGAIN.has(basename(path))) return true;
    met.add(path);
    named.push(path);
    return false;
  };
  let left = listed
    .flatMap((path) => (path.endsWith("/") ? [path.slice(0, -1)] : []))
    .filter(opens);
  while (left.length || named.length) {
    for (const path of left) found.push(...(await filesBelow(dir, path, opens)));
    const asked = named;
    named = [];
    const again = await outermost(asked, ask);
    left = asked.filter((path) => !again.has(path)); // looked into after all
  }
  return found.filter((path) => !FILE_MADE_AGAIN.test(basename(path)));
}

/** Of these folders, those that are themselves the outermost folder the repo ignores there. */
async function outermost(
  folders: string[],
  ask: (args: string[], input: string) => Promise<string[]>,
): Promise<Set<string>> {
  if (!folders.length) return new Set();
  const all = new Set(folders.flatMap((path) => foldersOf(`${path}/`)));
  // By its rules alone: it also ignores a folder of notes that it has one file of.
  const check = ["check-ignore", "--no-index", "-z", "--stdin"];
  const ignored = new Set(await ask(check, [...all, ""].join("\0")));
  const first = (path: string) => foldersOf(`${path}/`).find((one) => ignored.has(one));
  return new Set(folders.filter((path) => first(path) === path));
}

/** The folders of those files that git lists and this program can't see: by a path too long, or no text. */
async function unseen(dir: string, files: string[]): Promise<string[]> {
  const isIt = (path: string) => path.includes("\ufffd") || isUnseen(join(dir, path));
  const those = await Promise.all(files.map(isIt));
  return files.flatMap((path, i) => (those[i] ? [dirname(path)] : []));
}

/** Of these submodules' folders, those with something in them: git tells nothing of what that is. */
async function filled(dir: string, paths: string[]): Promise<string[]> {
  const below = (path: string) => filesBelow(dir, path, (one) => !isPackages(one));
  const those = await Promise.all(paths.map(async (path) => (await below(path)).length > 0));
  return paths.filter((_, i) => those[i]);
}
