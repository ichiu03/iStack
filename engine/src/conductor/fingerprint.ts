// What files hold, by path, size and hash: how a yes to deleting them is kept to what they were when the
// user said it (unsaved.ts). No link is followed, and nothing but a regular file is opened.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, open, readdir, readlink } from "node:fs/promises";
import { join } from "node:path";

/** A file by its path in the copy, and what is there. */
export type Mark = [path: string, kind: string, size: number, hash: string];

/** Nothing is at that path. Any other error only says that this program can't see what is. */
export const isMissing = (error: unknown) =>
  ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

async function hashOf(path: string): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const hash = createHash("sha256");
    for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
    return hash.digest("hex");
  } finally {
    await file.close();
  }
}

/** One file as it is now; one that can't be read counts by when it last changed, or else by why it can't be seen. */
async function markOf(dir: string, path: string): Promise<Mark> {
  const at = join(dir, path);
  const it = await lstat(at).catch((error) => (isMissing(error) ? null : String(error.code)));
  if (!it) return [path, "gone", 0, ""];
  if (typeof it === "string") return [path, "unseen", 0, it];
  if (it.isSymbolicLink()) return [path, "link", 0, await readlink(at)];
  // A folder is only among these when it can't be looked into: any change to it is all there is to see.
  if (it.isDirectory()) return [path, `folder ${it.mode}`, 0, `${it.mtimeMs} ${it.ino}`];
  if (!it.isFile()) return [path, "other", 0, ""];
  const unread = () => `unread ${it.mtimeMs} ${it.ino}`;
  return [path, `file ${it.mode & 0o111 ? "x" : ""}`, it.size, await hashOf(at).catch(unread)];
}

/** What one folder of `dir` holds: files, links and folders, by their paths in `dir`. */
async function inFolder(dir: string, path: string) {
  // One that can't be opened stands for all it holds; one that has gone meanwhile holds nothing.
  const inside = await readdir(join(dir, path), { withFileTypes: true }).catch((error) =>
    isMissing(error) ? [] : null,
  );
  const all = (inside ?? []).map((one) => ({ at: join(path, one.name), dir: one.isDirectory() }));
  const files = all.filter((one) => !one.dir).map(({ at }) => at);
  return { files: inside ? files : [path], folders: all.filter((one) => one.dir), shut: !inside };
}

/** Every file and link below `path` of `dir`, in the folders `opens` says to open; itself when it is one. */
export async function filesBelow(
  dir: string,
  path: string,
  opens: (path: string) => boolean,
): Promise<string[]> {
  const it = await lstat(join(dir, path)).catch((error) => (isMissing(error) ? null : undefined));
  if (it === null) return [];
  if (!it?.isDirectory()) return [path]; // also when it can't be seen what it is
  const found: string[] = [];
  const left = [path];
  for (let one = left.pop(); one !== undefined; one = left.pop()) {
    const { files, folders } = await inFolder(dir, one);
    found.push(...files);
    left.push(...folders.flatMap(({ at }) => (opens(at) ? [at] : [])));
  }
  return found;
}

/** Whether there is something at `path` that this program can't see, such as by a path too long. */
export const isUnseen = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => false,
    (error) => !isMissing(error),
  );

/**
 * Whether its owner may not read what is at `path` (for a folder: list it and go into it), or this program
 * can't, for its rights or because its path is too long for the system.
 */
async function isShut(path: string, folder: boolean): Promise<boolean> {
  const needs = folder ? constants.R_OK | constants.X_OK : constants.R_OK;
  const it = await lstat(path).catch((error) => (isMissing(error) ? null : undefined));
  if (it === undefined) return true;
  if (!it || it.isSymbolicLink()) return false; // or it has gone meanwhile
  const may = await access(path, needs).then(
    () => true,
    () => false,
  );
  return !may || (it.mode & (needs << 6)) !== needs << 6;
}

const shutOf = async (dir: string, paths: string[], folders: boolean) => {
  const shut = await Promise.all(paths.map((path) => isShut(join(dir, path), folders)));
  return paths.filter((_, i) => shut[i]);
};

/**
 * The folders at or below `dir` that can't be looked into, by their paths in it: git passes over one with
 * no more than a warning. In the folders `opens` says to open; with `files`, the files that can't be read too.
 */
export async function shutBelow(
  dir: string,
  opens: (path: string) => boolean,
  files = false,
): Promise<string[]> {
  const found: string[] = [];
  const left = ["."];
  for (let one = left.pop(); one !== undefined; one = left.pop()) {
    const shut = await shutOf(dir, [one], true);
    const inside = shut.length ? { files: [], folders: [], shut: true } : await inFolder(dir, one);
    if (inside.shut) found.push(one);
    else if (files) found.push(...(await shutOf(dir, inside.files, false)));
    left.push(...inside.folders.map(({ at }) => at).filter(opens));
  }
  return found;
}

/** What these files of `dir` hold now. */
export async function marksOf(dir: string, paths: Iterable<string>): Promise<Mark[]> {
  const marks: Mark[] = [];
  for (const path of [...new Set(paths)].toSorted()) marks.push(await markOf(dir, path));
  return marks;
}

export const printOf = (what: unknown): string =>
  createHash("sha256").update(JSON.stringify(what)).digest("hex");
