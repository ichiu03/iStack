// Where rough versions stay on this Mac: a folder each, beside the settings (`~/.istack/rough/<id>/`),
// with what Alfred wrote in `files/` and, for one to look at, the page to open. Never in the repo, and
// never sent anywhere.
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { Shown } from "../alfred/words.ts";
import { holding } from "./page.ts";
import { PAGE } from "./prompt.ts";
import type { Rough } from "./rows.ts";

/** The most kept of one. */
const MOST = { files: 40, bytes: 2 * 1024 * 1024 };

export const roughHome = (settingsFile: string) => join(dirname(settingsFile), "rough");
/** The files Alfred wrote for it. */
export const filesOf = (home: string, id: string) => join(home, id, "files");
/** The page the user opens. */
export const pageOf = (home: string, id: string) => join(home, id, "open.html");

/** A file he wrote, by its path in his folder. */
export type RoughFile = readonly [path: string, text: Buffer];

/** The plain files in `dir`: no link is followed, and what starts with a dot is left out. */
export async function filesIn(dir: string): Promise<RoughFile[]> {
  const all = await readdir(dir, { recursive: true, withFileTypes: true });
  const paths = all
    .filter((one) => one.isFile())
    .map((one) => relative(dir, join(one.parentPath, one.name)))
    .filter((path) => !path.split(sep).some((part) => part.startsWith(".")))
    .sort();
  let bytes = 0;
  for (const path of paths) bytes += (await lstat(join(dir, path))).size;
  if (bytes > MOST.bytes || paths.length > MOST.files)
    throw new Shown("what he made is too big to keep.");
  return Promise.all(paths.map(async (path) => [path, await readFile(join(dir, path))] as const));
}

/** Writes files under `dir`, which only the user can read. */
export async function writeFiles(dir: string, files: RoughFile[], mode = 0o600): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const [path, text] of files) {
    await mkdir(dirname(join(dir, path)), { recursive: true, mode: 0o700 });
    await writeFile(join(dir, path), text, { mode });
  }
}

/** Keeps what he made for `rough`, whole or not at all. */
export async function keepFiles(
  home: string,
  { id, title }: Pick<Rough, "id" | "title">,
  files: RoughFile[],
): Promise<void> {
  const made = join(home, `.${id}`);
  await removeTemp(made);
  await writeFiles(join(made, "files"), files);
  const page = files.find(([path]) => path === PAGE)?.[1];
  if (page) await writeFiles(made, [["open.html", Buffer.from(holding(title, `${page}`))]]);
  await letGo(home, id);
  await rename(made, join(home, id));
}

/** Removes a folder and all in it, if it is there. */
export const removeTemp = (dir: string) => rm(dir, { recursive: true, force: true });

export const letGo = (home: string, id: string) => removeTemp(join(home, id));
