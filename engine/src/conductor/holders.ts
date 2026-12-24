// Which of this user's processes have something open in a folder, for sweep (claude-adapter.ts).
// macOS is asked with lsof. Linux never is: there lsof reads /proc/<pid>/fdinfo of every process of
// the user, which holds up a running Node program's changes to what it watches. When a child of that
// program ends at that moment, its libuv (1.52, in Node 26) takes them for done, and it aborts a
// little later without a word: any Node program of the user's, not only ours. So on Linux this reads
// the links in /proc itself, and never opens fdinfo.
import { execFile } from "node:child_process";
import { readdir, readFile, readlink, stat } from "node:fs/promises";
import { promisify } from "node:util";

/** The pids that hold something in one of `folders`; `roots` are their real paths, in that order. */
export type Holders = (folders: string[], roots: string[]) => Promise<number[]>;

/** Whether a path is one of `roots`, or below one. */
const under = (roots: string[]) => (path: string) =>
  roots.some((root) => path === root || path.startsWith(`${root}/`));

/**
 * lsof's own answer: its output on exit 0, or 1 (none, or a pid gone), never a timeout's, nor one
 * cut off past maxBuffer (a process with thousands of files open names each).
 */
const lsof = (args: string[]) =>
  promisify(execFile)("lsof", args, { timeout: 15_000, maxBuffer: 256 * 1024 * 1024 }).then(
    (out) => out.stdout,
    (error) => (error.code === 1 && !error.killed ? String(error.stdout ?? "") : ""),
  );

/**
 * By lsof: those it lists for the folders (`+D`), and then, asked again by pid, names a path in one
 * for. `+D` matches by device and inode, so it also lists a process whose own file took the inode of
 * one deleted there, or that holds a hard link to one. (macOS doesn't reuse inodes so, but its lsof
 * may name a hard-linked file by the folder's link, and that process counts.)
 */
export const lsofHolders: Holders = async (folders, roots) => {
  // One lsof for every folder, the user's own processes only, no name lookups: lsof reads
  // every process's files, which takes seconds on a busy machine.
  const user = ["-a", "-u", String(process.getuid?.() ?? "")];
  const within = folders.flatMap((dir) => ["+D", dir]);
  const listed = await lsof(["-t", "-n", "-P", "-w", ...user, ...within]);
  return named(listed.split("\n").map(Number).filter(Boolean), roots);
};

/**
 * Those of `pids` with a file or folder open at or below one of `roots`, by the path lsof names for
 * each (a deleted file keeps its path, with ` (deleted)` after it). Outside a UTF-8 locale lsof
 * writes each byte of a non-ASCII character as `\xNN`, so each folder also matches in that form
 * (lsofName). Control characters and backslashes it escapes otherwise: a folder with one in its path
 * matches nothing, so a process there is spared, never killed.
 */
async function named(pids: number[], roots: string[]): Promise<number[]> {
  if (!pids.length) return [];
  const answer = await lsof(["-n", "-P", "-w", "-F", "pn", "-p", pids.join(",")]);
  const within = under([...new Set([...roots, ...roots.map(lsofName)])]);
  const inside = new Set<number>();
  let pid = 0;
  for (const line of answer.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && within(line.slice(1))) inside.add(pid);
  }
  return pids.filter((one) => inside.has(one));
}

/** `path` as lsof names it outside a UTF-8 locale: each byte past ASCII as `\xNN`. */
const lsofName = (path: string) =>
  [...Buffer.from(path)]
    .map((byte) =>
      byte < 0x80 ? String.fromCharCode(byte) : `\\x${byte.toString(16).padStart(2, "0")}`,
    )
    .join("");

/** The sockets bound to a path below one of `roots`, as a process's own links name them. */
async function socketsIn(roots: string[]): Promise<Set<string>> {
  const table = await readFile("/proc/net/unix", "utf8").catch(() => "");
  const within = under(roots);
  return new Set(
    table.split("\n").flatMap((line) => {
      const [, inode, path] = /^(?:\S+ +){6}(\d+) (.+)$/.exec(line) ?? [];
      return path && within(path) ? [`socket:[${inode}]`] : [];
    }),
  );
}

/** What a process has open, runs in and has in its memory (its program too), by path; what can't be read is left out. */
async function pathsOf(pid: number): Promise<string[]> {
  const at = `/proc/${pid}`;
  const open = await readdir(`${at}/fd`).catch(() => []);
  const links = ["cwd", "root", "exe", ...open.map((fd) => `fd/${fd}`)];
  const linked = links.map((one) => readlink(`${at}/${one}`).catch(() => ""));
  const maps = await readFile(`${at}/maps`, "utf8").catch(() => "");
  return [...(await Promise.all(linked)), ...maps.split("\n").map((l) => l.replace(/^[^/]*/, ""))];
}

/** By Linux's /proc: its links name a deleted file by the path it had, so an inode used again fools none. */
export const procHolders: Holders = async (_folders, roots) => {
  const [within, sockets] = [under(roots), await socketsIn(roots)];
  const found: number[] = [];
  for (const pid of (await readdir("/proc")).map(Number).filter(Boolean)) {
    const owner = await stat(`/proc/${pid}`).catch(() => null);
    if (owner?.uid !== process.getuid?.()) continue;
    const paths = await pathsOf(pid);
    if (paths.some((path) => within(path) || sockets.has(path))) found.push(pid);
  }
  return found;
};

export const holders: Holders = process.platform === "linux" ? procHolders : lsofHolders;
