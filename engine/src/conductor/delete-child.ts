// The program that deletes a folder for the engine (`remove`, delete.ts): `<this file> <parent> <name>`, or
// without those, each it is told of on a line, `["<parent>","<name>"]`, until one can't be deleted. It
// answers a line for each that went, and ends when no more can come.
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
  type Dirent,
  fchmodSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  rmdirSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { createInterface } from "node:readline";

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

/** What may be freed for `name`: it, and the folder it is in, but not the one that what is deleted is in. */
const freed = (name: string, isTop: boolean) => [...(isTop ? [] : ["."]), `./${name}`];

const look = (path: string) => lstatSync(path, { bigint: true });
const same = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino;

/** The most that is said of where something is: a tree can be deeper than any path may be long. */
const SAID = 300;

/** A folder it is in, or one of those above it. */
interface Level {
  name: string;
  /** The folder itself, and the one it is in. */
  it: BigIntStats;
  above: BigIntStats;
  /** What is in it that it has yet to come to, the last first. */
  rest: Dirent[];
  /** How much had failed when it went in: with more by the end, the folder isn't empty. */
  failures: number;
}

/** Goes through all of a folder, which may be thousands deep: so with a list of its own, not by calling itself. */
class Walk {
  /** False while it only looks for a disk. */
  readonly #deletes: boolean;
  /** The folders it is in, the outermost first. */
  readonly #in: Level[] = [];
  #failures = 0;
  /** Why the first thing that couldn't be deleted couldn't. */
  failed?: string;

  constructor(deletes: boolean) {
    this.#deletes = deletes;
  }

  /** Where `name`, in the folder this is in, is. */
  #path(name: string): string {
    const path = [...this.#in.map((level) => level.name), name].join("/").replace(/\/\.$/, "");
    return path.length > SAID ? `${path.slice(0, SAID)}…` : path;
  }

  /** Does `work` on `name`; what fails is noted, and the rest goes on. */
  #try(name: string, work: () => void): void {
    try {
      work();
    } catch (error) {
      if (error instanceof Stop) throw error;
      const { code, message } = error as NodeJS.ErrnoException;
      if (code === "ENOENT") return; // another engine had it
      this.#failures += 1;
      this.failed ??= `${this.#path(name)}: ${/^\w+: ([^,]+),/.exec(message)?.[1] ?? message}`;
    }
  }

  /** What is called `name` in the folder this is in, which is `here`. */
  all(name: string, here: BigIntStats): void {
    this.#try(name, () => this.#one(name, here));
    for (let level = this.#in.at(-1); level; level = this.#in.at(-1)) {
      const { it, rest } = level;
      const next = rest.pop();
      if (!next) this.#leave(level);
      else if (next.isDirectory()) this.#try(next.name, () => this.#one(next.name, it));
      else if (this.#deletes) this.#try(next.name, () => this.#unlink(next.name));
    }
  }

  #one(name: string, here: BigIntStats): void {
    const it = look(name);
    if (it.isDirectory()) this.#enter(name, it, here);
    else if (this.#deletes) this.#unlink(name);
  }

  #unlink(name: string): void {
    forced(freed(name, !this.#in.length), () => unlinkSync(name));
  }

  #enter(name: string, it: BigIntStats, above: BigIntStats): void {
    if (it.dev !== above.dev)
      throw new Stop(`${this.#path(name)}: another disk is mounted there`, MOUNTED);
    const lacks = (it.mode & RIGHTS) !== RIGHTS;
    const its = freed(name, !this.#in.length);
    if (lacks) forced(its, () => this.#open(name, it));
    forced(its, () => process.chdir(name));
    this.#expect(it, name);
    // It is in there now, so whatever fails from here on, it has to come out again.
    const level: Level = { name, it, above, rest: [], failures: this.#failures };
    this.#in.push(level);
    this.#try(".", () => {
      if (lacks) forced(["."], () => chmodSync(".", 0o700));
      level.rest = forced(["."], () => readdirSync(".", { withFileTypes: true })).reverse();
    });
  }

  /** Comes out of a folder, and deletes it when all in it went. */
  #leave({ name, above, failures }: Level): void {
    this.#in.pop();
    this.#try(name, () => process.chdir(".."));
    this.#expect(above, name);
    if (!this.#deletes || this.#failures !== failures) return;
    this.#try(name, () => forced(freed(name, !this.#in.length), () => rmdirSync(name)));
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

  #expect(it: BigIntStats, name: string): void {
    const at = statSync(".", { bigint: true, throwIfNoEntry: false });
    if (!at || !same(at, it)) {
      throw new Stop(`${this.#path(name)}: it changed while it was being deleted`);
    }
  }
}

/** Deletes what is called `name` in the folder at `parent`; whether it all went. Says why it didn't. */
function deleted(parent: string, name: string): boolean {
  process.chdir(parent);
  const here = statSync(".", { bigint: true });
  try {
    new Walk(false).all(name, here);
    const walk = new Walk(true);
    walk.all(name, here);
    if (walk.failed) throw new Stop(walk.failed);
    return true;
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    console.error(error.message);
    process.exitCode = error.code;
    return false;
  }
}

/** One it couldn't delete is its last: it may be somewhere it never meant to go. */
async function main([parent, name]: string[]): Promise<void> {
  if (parent && name) return void deleted(parent, name);
  for await (const line of createInterface({ input: process.stdin })) {
    const [parent, name] = JSON.parse(line) as [string, string];
    if (!deleted(parent, name)) break;
    process.chdir("/"); // so it is in nobody's way
    process.stdout.write("\n");
  }
  process.stdin.destroy();
}

if (import.meta.main) await main(process.argv.slice(2));
