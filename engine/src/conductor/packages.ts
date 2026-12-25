// The folders called `node_modules`: what an install makes again, but for one that a file the repo tracks is
// in, such as a test's fixture. What is new in that one is someone's work, like anything else that is new.
import { basename } from "node:path";

const NAME = "node_modules";

/** The folders a path is in, the outermost first; one that ends with `/` is itself a folder. */
export const foldersOf = (path: string): string[] => {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
};

/** The `node_modules` that any of these files the repo tracks is in. */
export const trackedPackages = (tracked: string[]): Set<string> =>
  new Set(tracked.flatMap(foldersOf).filter((folder) => basename(folder) === NAME));

/** Whether an install makes this folder. */
export const isPackages = (folder: string, tracked: ReadonlySet<string> = new Set()) =>
  basename(folder) === NAME && !tracked.has(folder);

/** Whether an install makes what is at this path. */
export const inPackages = (path: string, tracked: ReadonlySet<string>) =>
  foldersOf(path).some((folder) => isPackages(folder, tracked));

/** For `find` with `dir` as its first word: the folders that an install makes. */
export const findPackages = (dir: string, tracked: ReadonlySet<string>): string[] => [
  ...["-type", "d", "-name", NAME],
  ...[...tracked].flatMap((one) => ["!", "-path", `${dir}/${one}`.replace(/[*?[\]\\]/g, "\\$&")]),
];
