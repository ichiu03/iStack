// What files hold, by path, size and hash: how a yes to deleting them is kept to what they were when the
// user said it (unsaved.ts). No link is followed, and nothing but a regular file is opened.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, readlink } from "node:fs/promises";
import { join } from "node:path";

/** A file by its path in the copy, and what is there. */
export type Mark = [path: string, kind: string, size: number, hash: string];

const isMissing = (error: unknown) =>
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

/** One file as it is now; one that can't be read counts by when it last changed. */
async function markOf(dir: string, path: string): Promise<Mark> {
  const at = join(dir, path);
  const it = await lstat(at).catch((error) => {
    if (isMissing(error)) return null;
    throw error;
  });
  if (!it) return [path, "gone", 0, ""];
  if (it.isSymbolicLink()) return [path, "link", 0, await readlink(at)];
  if (!it.isFile()) return [path, "other", 0, ""];
  const unread = () => `unread ${it.mtimeMs} ${it.ino}`;
  return [path, `file ${it.mode & 0o111 ? "x" : ""}`, it.size, await hashOf(at).catch(unread)];
}

/** What one folder of `dir` holds: files, links and folders, by their paths in `dir`. */
async function inFolder(dir: string, path: string) {
  // One that can't be opened stands for all it holds.
  const inside = await readdir(join(dir, path), { withFileTypes: true }).catch(() => null);
  const all = (inside ?? []).map((one) => ({ at: join(path, one.name), dir: one.isDirectory() }));
  const files = all.filter((one) => !one.dir).map(({ at }) => at);
  return { files: inside ? files : [path], folders: all.filter((one) => one.dir) };
}

/** Every file and link below `path` of `dir`, in the folders `opens` says to open; itself when it is one. */
export async function filesBelow(
  dir: string,
  path: string,
  opens: (path: string) => boolean,
): Promise<string[]> {
  const it = await lstat(join(dir, path)).catch(() => null);
  if (!it?.isDirectory()) return it ? [path] : [];
  const found: string[] = [];
  const left = [path];
  for (let one = left.pop(); one !== undefined; one = left.pop()) {
    const { files, folders } = await inFolder(dir, one);
    found.push(...files);
    left.push(...folders.flatMap(({ at }) => (opens(at) ? [at] : [])));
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
