// The program that deletes a folder for the engine (`remove`, delete.ts): `<this file> <parent> <name>`.
// It goes into each folder and then checks that it is in the one it looked at, so a folder that is
// swapped for a link meanwhile is never followed out: from there on it names files by where it is, not by
// a path. A folder its owner has no right to change, as an agent or a package can leave one, gets the rights
// first; on a Mac, what a flag or an access list keeps loses that. It crosses into no other disk, and deletes nothing when one is mounted in there. It is a
// process of its own because it changes folder. In the packaged app it runs on Electron's Node, which
// takes an `.asar` file for a folder when asked by its path: here only what readdir lists as a folder is
// taken for one (delete.test.ts, under the real Electron).
import { spawnSync } from "node:child_process";
import {
  type BigIntStats,
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  rmdirSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";

/** How it ends when a disk is mounted in the folder; delete.ts knows it. */
const MOUNTED = 3;

/** The owner's rights to a folder: with all three, what is in it can be listed and deleted. */
const [ENTER, READ, RIGHTS] = [0o100n, 0o400n, 0o700n];
/** Linux's O_PATH, which Node has no name for: opens what its owner may neither read nor enter. */
const O_PATH = 0o10000000;
const MAC = process.platform === "darwin";

/** Ends the program: where it is isn't what it thought, so nothing more can be deleted safely. */
class Stop extends Error {
  readonly code: number;
  constructor(message: string, code = 1) {
    super(message);
    this.code = code;
  }
}

/** What on a Mac can keep a file's owner from changing or deleting it, and never on a link's other end (`-h`). */
const FREES = [
  ["/usr/bin/chflags", "-h", "nouchg,nouappnd"],
  ["/bin/chmod", "-h", "-N"],
] as const;

/** A file with another name elsewhere, which may be the user's: what is freed here is so there too. */
const isShared = (name: string) => {
  const it = lstatSync(name);
  return !it.isDirectory() && it.nlink > 1;
};

/**
 * Does `work` in the folder this is in. When a Mac refuses that, it is done once more without the flags and
 * access lists of `names` there, which keep a file or folder, or what is in one, from being deleted.
 */
function forced<T>(names: string[], work: () => T): T {
  try {
    return work();
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (!MAC || (code !== "EPERM" && code !== "EACCES")) throw error;
    const free = names.filter((name) => !isShared(name));
    if (!free.length) throw error;
    for (const [tool, ...args] of FREES) spawnSync(tool, [...args, ...free]);
    return work();
  }
}

/**
 * What may be freed for what is called `name` here and `path` in all: it, and the folder it is in, but not
 * the one that what is deleted is in, which stays.
 */
const freed = (name: string, path: string) => [...(path === name ? [] : ["."]), `./${name}`];

const look = (path: string) => lstatSync(path, { bigint: true });
const same = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino;

class Walk {
  /** False while it only looks for a disk. */
  readonly #deletes: boolean;
  /** Why something couldn't be deleted, the first first. */
  readonly failed: string[] = [];

  constructor(deletes: boolean) {
    this.#deletes = deletes;
  }

  /** Does `work` on what is at `path`; what fails is noted, and the rest goes on. */
  #try(path: string, work: () => void): void {
    try {
      work();
    } catch (error) {
      if (error instanceof Stop) throw error;
      const { code, message } = error as NodeJS.ErrnoException;
      if (code === "ENOENT") return; // another engine had it
      this.failed.push(`${path}: ${/^\w+: ([^,]+),/.exec(message)?.[1] ?? message}`);
    }
  }

  /** What is called `name` in the folder this is in, which is `here`. */
  folder(name: string, here: BigIntStats, path: string): void {
    this.#try(path, () => {
      const it = look(name);
      if (it.isDirectory()) this.#inside(name, it, here, path);
      else if (this.#deletes) forced(freed(name, path), () => unlinkSync(name));
    });
  }

  #inside(name: string, it: BigIntStats, here: BigIntStats, path: string): void {
    if (it.dev !== here.dev) throw new Stop(`${path}: another disk is mounted there`, MOUNTED);
    const lacks = (it.mode & RIGHTS) !== RIGHTS;
    const its = freed(name, path);
    if (lacks) forced(its, () => this.#open(name, it));
    forced(its, () => process.chdir(name));
    this.#expect(it, path);
    if (lacks) forced(["."], () => chmodSync(".", 0o700));
    const before = this.failed.length;
    this.#try(path, () => {
      for (const one of forced(["."], () => readdirSync(".", { withFileTypes: true }))) {
        const at = join(path, one.name);
        if (one.isDirectory()) this.folder(one.name, it, at);
        else if (this.#deletes)
          this.#try(at, () => forced(freed(one.name, at), () => unlinkSync(one.name)));
      }
    });
    process.chdir("..");
    this.#expect(here, path);
    if (this.#deletes && this.failed.length === before) forced(its, () => rmdirSync(name));
  }

  /** Gives its owner the rights to a folder that may not be entered, once that is the one looked at. */
  #open(name: string, it: BigIntStats): void {
    if (it.mode & ENTER) return;
    const shut = !(it.mode & READ);
    if (shut && MAC) {
      // Nothing opens it there. By its name, so should another folder have come there, that gets them.
      if (same(look(name), it)) spawnSync("/bin/chmod", ["-h", "700", `./${name}`]);
      return;
    }
    const how = shut ? O_PATH : constants.O_RDONLY;
    const folder = openSync(name, how | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      if (!same(fstatSync(folder, { bigint: true }), it)) return;
      if (shut) chmodSync(`/proc/self/fd/${folder}`, 0o700);
      else fchmodSync(folder, 0o700);
    } finally {
      closeSync(folder);
    }
  }

  #expect(it: BigIntStats, path: string): void {
    if (!same(statSync(".", { bigint: true }), it)) {
      throw new Stop(`${path}: it changed while it was being deleted`);
    }
  }
}

function main([parent = "", name = ""]: string[]): void {
  process.chdir(parent);
  const here = statSync(".", { bigint: true });
  try {
    new Walk(false).folder(name, here, name);
    const walk = new Walk(true);
    walk.folder(name, here, name);
    if (walk.failed[0]) throw new Stop(walk.failed[0]);
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    console.error(error.message);
    process.exitCode = error.code;
  }
}

if (import.meta.main) main(process.argv.slice(2));
