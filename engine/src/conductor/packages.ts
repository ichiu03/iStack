// The folders called `node_modules`: what an install makes again, but for one that a file the repo tracks is
// in, such as a test's fixture. What is new in that one is someone's work, like anything else that is new.
import { lstat } from "node:fs/promises";
import { basename, join } from "node:path";

const NAME = "node_modules";

/** The folders a path is in, the outermost first; one that ends with `/` is itself a folder. */
export const foldersOf = (path: string): string[] => {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
};

/**
 * The `node_modules` that any file the repo tracks is in. On a disk that takes `Fix` and `fix` for one folder,
 * as a Mac's does, in `anyCase`: git goes on by the name it knows, and the folder may have the other.
 */
export class Tracked {
  readonly folders: ReadonlySet<string>;
  readonly anyCase: boolean;

  constructor(files: readonly string[] = [], anyCase = false) {
    this.anyCase = anyCase;
    const all = files.flatMap((path) => foldersOf(this.#same(path)));
    this.folders = new Set(all.filter((folder) => basename(folder) === NAME));
  }

  readonly #same = (path: string) => (this.anyCase ? path.toLowerCase() : path);

  has(folder: string): boolean {
    return this.folders.has(this.#same(folder));
  }
}

/** Whether the disk a clone or work tree is on takes a name in any case, by the `.git` that is always there. */
export const takesAnyCase = (dir: string): Promise<boolean> =>
  lstat(join(dir, ".GIT")).then(
    () => true,
    () => false,
  );

/** Whether an install makes this folder. */
export const isPackages = (folder: string, tracked = new Tracked()) =>
  basename(folder) === NAME && !tracked.has(folder);

/** Whether an install makes what is at this path. */
export const inPackages = (path: string, tracked: Tracked) =>
  foldersOf(path).some((folder) => isPackages(folder, tracked));

/** For `find` with `dir` as its first word: the folders that an install makes. */
export const findPackages = (dir: string, { folders, anyCase }: Tracked): string[] => [
  ...["-type", "d", "-name", NAME],
  ...[...folders].flatMap((one) => [
    ...["!", anyCase ? "-ipath" : "-path"],
    `${dir}/${one}`.replace(/[*?[\]\\]/g, "\\$&"),
  ]),
];
