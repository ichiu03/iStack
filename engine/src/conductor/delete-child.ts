// The program that deletes a folder for the engine (`remove`, delete.ts): `<this file> <parent> <name>`.
// It goes into each folder and then checks that it is in the one it looked at, so a folder that is
// swapped for a link meanwhile is never followed out: from there on it names files by where it is, not by
// a path. It crosses into no other disk, and deletes nothing when one is mounted in there. It is a
// process of its own because it changes folder. In the packaged app it runs on Electron's Node, which
// takes an `.asar` file for a folder when asked by its path: here only what readdir lists as a folder is
// taken for one (delete.test.ts, under the real Electron).
import { type BigIntStats, lstatSync, readdirSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";

/** How it ends when a disk is mounted in the folder; delete.ts knows it. */
const MOUNTED = 3;

/** Ends the program: where it is isn't what it thought, so nothing more can be deleted safely. */
class Stop extends Error {
  readonly code: number;
  constructor(message: string, code = 1) {
    super(message);
    this.code = code;
  }
}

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
      else if (this.#deletes) unlinkSync(name);
    });
  }

  #inside(name: string, it: BigIntStats, here: BigIntStats, path: string): void {
    if (it.dev !== here.dev) throw new Stop(`${path}: another disk is mounted there`, MOUNTED);
    process.chdir(name);
    this.#expect(it, path);
    const before = this.failed.length;
    this.#try(path, () => {
      for (const one of readdirSync(".", { withFileTypes: true })) {
        const at = join(path, one.name);
        if (one.isDirectory()) this.folder(one.name, it, at);
        else if (this.#deletes) this.#try(at, () => unlinkSync(one.name));
      }
    });
    process.chdir("..");
    this.#expect(here, path);
    if (this.#deletes && this.failed.length === before) rmdirSync(name);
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
