// Keeps what a fresh agent's checks run on as the engine put it, while the change's own code runs
// beside them (check-place.ts): the packages of both versions. One the change could rewrite is one the
// next check imports. Each folder of them is locked whole: pnpm fills it with links, and a link is
// locked by what it leads to, never itself. A build still needs places to write there, such as Vite's
// `node_modules/.vite`, so those are links out of it (CACHES).
import type { Dirent } from "node:fs";
import { lstat, mkdir, readdir, symlink } from "node:fs/promises";
import { dirname, join, sep } from "node:path";

/** What Node, npm or pnpm would go by for both versions, were it put in the folder they are in. */
const ABOVE = ["node_modules", "package.json", "pnpm-workspace.yaml", ".npmrc"];
/** Where the usual tools keep what they made among a version's packages. */
const CACHES = [".cache", ".vite", ".vite-temp", ".vitest-cache"];
/**
 * Where those are, beside the packages, so that what a tool puts and runs there finds them. In a folder
 * of that name since every tool leaves one alone.
 */
const ROOM_FOR_CACHES = join(".room-caches", "node_modules");

const isThere = async (path: string) => (await lstat(path).catch(() => null)) !== null;
const isFolder = async (path: string) =>
  (await lstat(path).catch(() => null))?.isDirectory() === true;

/** Gives the folder of packages `dir` its CACHES, but for any it came with. */
async function linkCaches(dir: string): Promise<void> {
  for (const name of CACHES) {
    if (await isThere(join(dir, name))) continue;
    await mkdir(join(dirname(dir), ROOM_FOR_CACHES, name), { recursive: true, mode: 0o700 });
    await symlink(join("..", ROOM_FOR_CACHES, name), join(dir, name));
  }
}

/** Every folder of a version as it was given, itself first, but for those of packages. */
async function foldersOf(given: string): Promise<string[]> {
  const inside = await readdir(given, { recursive: true, withFileTypes: true });
  const paths = inside.filter((one: Dirent) => one.isDirectory());
  const relative = paths.map((one) => join(one.parentPath, one.name).slice(given.length + 1));
  return ["", ...relative.filter((path) => !path.split(sep).includes("node_modules"))];
}

export interface LockedPackages {
  /** For the sandbox: folders to name as its own, so none can be moved away, and those it keeps. */
  allowWrite: string[];
  denyWrite: string[];
  /** What was put where a version, or both, would take packages or settings from, by path in `work`. */
  added(): Promise<string[]>;
}

/** Locks the packages in `work`, where each version is as it was `given`, by its name there. */
export async function lockPackages(
  work: string,
  given: Record<string, string>,
): Promise<LockedPackages> {
  const locked: string[] = [];
  const open = ABOVE.map((name) => join(work, name));
  for (const [version, from] of Object.entries(given)) {
    // One of its own where it has none, so that the change can't make it.
    const own = join(work, version, "node_modules");
    if (!(await isThere(own))) await mkdir(own, { mode: 0o700 });
    const folders = (await foldersOf(from)).map((path) =>
      join(work, version, path, "node_modules"),
    );
    for (const dir of folders) ((await isFolder(dir)) ? locked : open).push(dir);
  }
  for (const dir of locked) await linkCaches(dir);
  /** The folders a path is in, up to `work`. */
  const upTo = (dir: string): string[] => {
    const parent = dirname(dir);
    return parent === work ? [] : [...upTo(parent), parent];
  };
  return {
    allowWrite: [...new Set(locked.flatMap(upTo))],
    denyWrite: locked,
    async added() {
      const more: string[] = [];
      for (const path of open) if (await isThere(path)) more.push(path);
      return more.map((path) => path.slice(work.length + 1));
    },
  };
}
