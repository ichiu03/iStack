// Deleting a copy (delete.ts): only in iStack's own folders, after every link is followed; a link as a
// link; and, in the packaged app's engine, also a copy that holds an `.asar` file, which the Node inside
// Electron takes for a folder. That last one runs under the real Electron, as the packaged engine does.
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, linkSync, readdirSync, statSync, writeFileSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lock } from "../../test-support/lock.ts";
import { ASIDE, GONE, remove, removeIf } from "../src/conductor/delete.ts";

let dir: string;
let own: string;
let theirs: string;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "delete-")));
  own = join(dir, "istack", "work");
  theirs = join(dir, "projects", "app");
  for (const one of [own, theirs]) await mkdir(one, { recursive: true });
  await writeFile(join(theirs, "mine.txt"), "mine");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const copyAt = async (path: string) => {
  await mkdir(join(path, "src"), { recursive: true });
  await writeFile(join(path, "src", "a.ts"), "a");
  return path;
};
const mine = () => readFile(join(theirs, "mine.txt"), "utf8");

describe("a delete that can't finish", () => {
  const place = () => ({ in: own });

  it("is tried again, as what was just stopped may still be writing there", async () => {
    const copy = await copyAt(join(own, "issue-7-1"));
    const unlock = lock(join(copy, "src"));
    setTimeout(() => unlock(join(own, readdirSync(own)[0] ?? "", "src")), 300);
    await remove(copy, place());
    expect(existsSync(copy)).toBe(false);
  });

  it("says why, and leaves no half copy that looks whole", async () => {
    const copy = await copyAt(join(own, "issue-7-1"));
    const unlock = lock(join(copy, "src"));
    const deleted = remove(copy, place());
    await expect(deleted).rejects.toThrow(
      /^couldn't delete .*issue-7-1: issue-7-1\.gone-[\w-]+\/src(?:\/a\.ts)?: .*(?:not permitted|denied)$/,
    );
    const [left = "", ...more] = await readdir(own);
    unlock(join(own, left, "src"));
    expect([GONE.exec(left)?.[1], more]).toEqual(["issue-7-1", []]);
    await remove(join(own, left), place());
    expect(await readdir(own)).toEqual([]);
  });
});

describe("a folder that its owner has no right to change", () => {
  afterEach(() => void execFileSync("chmod", ["-R", "u+rwX", dir]));

  /** Deletes a copy with folders of these rights; as root without what lets it pass over them. */
  const deleted = (parent: string, name: string, ...first: string[]) => {
    const child = join(import.meta.dirname, "../src/conductor/delete-child.ts");
    const run = [process.execPath, ...first, child, parent, name];
    const limits = ["--bounding-set", "-dac_override,-dac_read_search"];
    const [file = "", ...args] = process.getuid?.() === 0 ? ["setpriv", ...limits, ...run] : run;
    return execFileSync(file, args, { stdio: "pipe", encoding: "utf8" });
  };

  it("goes all the same, and its rights are the only ones that change", async () => {
    const copy = await copyAt(join(own, "issue-7-1"));
    for (const [name, mode] of [
      ["no-write", 0o500],
      ["only-read", 0o400],
      ["only-enter", 0o100],
      ["nothing", 0],
    ] as const) {
      const at = await copyAt(join(copy, name));
      chmodSync(join(at, "src"), mode);
      chmodSync(at, mode);
    }
    await symlink(theirs, join(copy, "link"));
    chmodSync(theirs, 0o500);
    chmodSync(copy, 0o500);
    deleted(own, "issue-7-1");
    expect(existsSync(copy)).toBe(false);
    expect([statSync(theirs).mode & 0o777, await mine()]).toEqual([0o500, "mine"]);
    chmodSync(theirs, 0o700);
  });

  /**
   * Has the child do as on a Mac, on which these names can't be deleted before they are freed. What a Mac
   * refuses and its two tools are played here, and each use of them is said; no Mac runs this for real.
   */
  const played = (names: string[]) => {
    const code = `import child from "node:child_process";
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      Object.defineProperty(process, "platform", { value: "darwin" });
      const kept = new Set(${JSON.stringify(names)});
      for (const name of ["unlinkSync", "rmdirSync"]) {
        const real = fs[name];
        fs[name] = (path) => {
          if (kept.has(path)) throw Object.assign(new Error("EPERM: no, x"), { code: "EPERM" });
          return real(path);
        };
      }
      child.spawnSync = (tool, args) => {
        console.log([tool, ...args].join(" "));
        const [how, what, ...names] = args;
        if (what === "700") return fs.chmodSync(names[0], 0o700);
        if (what === "-N") for (const name of names) kept.delete(name.slice(2));
      };
      syncBuiltinESMExports();`;
    return ["--import", `data:text/javascript,${encodeURIComponent(code)}`];
  };
  const freed = (...names: string[]) => [
    `/usr/bin/chflags -h nouchg,nouappnd ${names.join(" ")}`,
    `/bin/chmod -h -N ${names.join(" ")}`,
  ];

  it("on a Mac loses the flags and access lists that keep it, none through a link", async () => {
    const copy = await copyAt(join(own, "issue-7-1"));
    chmodSync(join(copy, "src"), 0);
    await symlink(theirs, join(copy, "link"));
    const said = deleted(own, "issue-7-1", ...played(["a.ts", "src", "link"]))
      .trim()
      .split("\n");
    const each = ["a.ts", "src", "link"].flatMap((name) => freed(".", `./${name}`));
    expect(said.sort()).toEqual(["/bin/chmod -h 700 ./src", ...each].sort());
    expect([await readdir(own), await mine()]).toEqual([[], "mine"]);
  });

  it("on a Mac loses them itself, and never the folder it is in", async () => {
    await copyAt(join(own, "issue-7-1"));
    const said = deleted(own, "issue-7-1", ...played(["issue-7-1"]))
      .trim()
      .split("\n");
    expect(said).toEqual(freed("./issue-7-1"));
    expect(await readdir(own)).toEqual([]);
  });

  it("on a Mac keeps those of a file that has another name elsewhere, and says it couldn't go", async () => {
    const copy = await copyAt(join(own, "issue-7-1"));
    linkSync(join(theirs, "mine.txt"), join(copy, "src", "same.txt"));
    let failed: unknown;
    try {
      deleted(own, "issue-7-1", ...played(["same.txt"]));
    } catch (error) {
      failed = error;
    }
    expect(failed).toMatchObject({
      stdout: `${freed(".").join("\n")}\n`,
      stderr: "issue-7-1/src/same.txt: no\n",
    });
    expect([await readdir(join(copy, "src")), await mine()]).toEqual([["same.txt"], "mine"]);
  });

  /** What is done with src as the child is about to go into it, or to open it to give it the rights. */
  const swaps = {
    "a link to a folder of the user's": 'rename("src", "moved"); symlinkSync(THEIRS, "src");',
    "that folder itself":
      'rename("src", "moved"); chmodSync(THEIRS, 0o700); rename(THEIRS, "src"); chmodSync("src", 0o500);',
    "a link to where it was moved":
      'chmodSync("src", 0o700); rename("src", MOVED); chmodSync(MOVED, MODE); symlinkSync(MOVED, "src");',
  };
  /** On another system, has the child do as on a Mac, whose chmod is played: it changes a link itself. */
  const MAC = `if (process.platform !== "darwin") {
      Object.defineProperty(process, "platform", { value: "darwin" });
      child.spawnSync = (_, [how, mode, name]) => {
        const passes = how === "-h" && lstatSync(name).isSymbolicLink();
        if (mode === "700" && !passes) chmodSync(name, 0o700);
      };
    }`;
  /** Has the child do this with src, once, at a call of this: the first with it, or the second look at it. */
  const swapping = (step: string, swap: string, what: [string, string, number]) => {
    const atSecond = step === "lstatSync";
    return `import child from "node:child_process";
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      const { chmodSync, lstatSync, renameSync: rename, symlinkSync } = fs;
      const [THEIRS, MOVED, MODE] = ${JSON.stringify(what)};
      const from = "${step}" === "chdir" ? process : fs;
      const real = from.${step};
      let left = ${atSecond ? 2 : 1};
      ${atSecond ? MAC : ""}
      from.${step} = (path, ...more) => {
        if (path === "src" && --left === 0) {
          console.log("swapped");
          ${swap}
        }
        return real(path, ...more);
      };
      syncBuiltinESMExports();`;
  };
  const cases = [
    ["chdir", "500", "a link to a folder of the user's", "theirs"],
    ["chdir", "500", "that folder itself", "src"],
    ["openSync", "400", "a link to a folder of the user's", "theirs"],
    ["openSync", "400", "that folder itself", "src"],
    ["openSync", "400", "a link to where it was moved", "moved"],
    ["openSync", "000", "a link to a folder of the user's", "theirs"],
    ["openSync", "000", "that folder itself", "src"],
    ["openSync", "000", "a link to where it was moved", "moved"],
    // A Mac can't open that one: it is looked at again, and then gets the rights by its name.
    ["lstatSync", "000", "a link to a folder of the user's", "theirs"],
    ["lstatSync", "000", "that folder itself", "src"],
    ["lstatSync", "000", "a link to where it was moved", "moved"],
  ] as const;
  const onMac = process.platform === "darwin";
  it.each(cases.filter(([step, rights]) => !(onMac && step === "openSync" && rights === "000")))(
    "gets no rights when at %s it isn't that folder any more (mode %s): it is %s",
    async (step, rights, swap, where) => {
      const mode = Number.parseInt(rights, 8);
      const copy = await copyAt(join(own, "issue-7-1"));
      const moved = join(dirname(theirs), "moved");
      chmodSync(join(copy, "src"), mode);
      chmodSync(theirs, 0o500);
      const code = swapping(step, swaps[swap], [theirs, moved, mode]);
      const first = `data:text/javascript,${encodeURIComponent(code)}`;
      try {
        // From a link it goes on, and deletes that as a link.
        expect(deleted(own, "issue-7-1", "--import", first)).toBe("swapped\n");
      } catch (error) {
        expect(error).toMatchObject({ stdout: "swapped\n" });
        expect(String(error)).toMatch(/issue-7-1\/src: it changed while it was being deleted/);
      }
      const at = { theirs, moved, src: join(copy, "src") }[where];
      expect(statSync(at).mode & 0o777).toBe(where === "moved" ? mode : 0o500);
      chmodSync(at, 0o700);
      expect(readdirSync(at)).toEqual([where === "moved" ? "a.ts" : "mine.txt"]);
    },
  );
});

/** Mounts a disk in a folder with one file on it, if this machine lets a test do that; answers what undoes it. */
function mount(at: string): (() => void) | null {
  const run = (file: string, ...args: string[]) => execFileSync(file, args, { stdio: "ignore" });
  try {
    if (process.platform === "darwin") {
      const image = join(dir, "disk.dmg");
      run("hdiutil", "create", "-size", "1m", "-fs", "HFS+", "-volname", "x", image);
      run("hdiutil", "attach", image, "-nobrowse", "-mountpoint", at);
    } else run("mount", "-t", "tmpfs", "none", at);
  } catch {
    return null;
  }
  writeFileSync(join(at, "mine.txt"), "mine");
  return process.platform === "darwin"
    ? () => run("hdiutil", "detach", at, "-force")
    : () => run("umount", at);
}

describe("what else could be reached from a copy", () => {
  it("is left alone when a folder is swapped for a link to it while the copy is deleted", async () => {
    const copy = await copyAt(join(own, "issue-7-1"));
    // As the child is about to go into src: the moment an agent's program would have to hit.
    const swap = `import { renameSync, symlinkSync } from "node:fs";
      const { chdir } = process;
      let times = 0;
      process.chdir = (to) => {
        if (to === "src" && ++times === TIMES) {
          renameSync("src", "moved");
          symlinkSync(${JSON.stringify(theirs)}, "src");
        }
        chdir(to);
      };`;
    const child = join(import.meta.dirname, "../src/conductor/delete-child.ts");
    for (const times of [1, 2]) {
      const code = swap.replace("TIMES", String(times));
      const args = ["--import", `data:text/javascript,${encodeURIComponent(code)}`, child];
      const ran = promisify(execFile)(process.execPath, [...args, own, "issue-7-1"]);
      await expect(ran).rejects.toThrow("issue-7-1/src: it changed while it was being deleted");
      expect(await mine()).toBe("mine");
      await rm(copy, { recursive: true });
      await copyAt(copy);
    }
  });

  it("is left alone when the folder the child is in is moved there, with files of the same names", async () => {
    const copy = await copyAt(join(own, "issue-7-1"));
    // Whichever way the rest of the copy is gone through, one of these comes after src.
    const names = ["0.txt", "z.txt"];
    for (const folder of [copy, theirs])
      for (const name of names) await writeFile(join(folder, name), folder);
    const move = `import fs, { renameSync } from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      const { unlinkSync } = fs;
      fs.unlinkSync = (path) => {
        unlinkSync(path);
        if (path === "a.ts") renameSync(...${JSON.stringify([join(copy, "src"), join(theirs, "src")])});
      };
      syncBuiltinESMExports();`;
    const child = join(import.meta.dirname, "../src/conductor/delete-child.ts");
    const first = `data:text/javascript,${encodeURIComponent(move)}`;
    const ran = promisify(execFile)(process.execPath, ["--import", first, child, own, "issue-7-1"]);
    await expect(ran).rejects.toThrow("issue-7-1/src: it changed while it was being deleted");
    expect(await readdir(theirs)).toEqual(["0.txt", "mine.txt", "src", "z.txt"]);
    for (const name of names) expect(await readFile(join(theirs, name), "utf8")).toBe(theirs);
  });

  it("is left alone by a real program that keeps swapping it, and the copy goes", {
    timeout: 30_000,
  }, async () => {
    for (let round = 0; round < 3; round++) {
      const copy = await copyAt(join(own, `issue-7-${round}`));
      const swaps = `const { mkdirSync, renameSync, symlinkSync, unlinkSync, writeFileSync } = require("node:fs");
        const end = Date.now() + 400;
        console.log("on");
        while (Date.now() < end) try {
          mkdirSync("src", { recursive: true });
          for (let i = 0; i < 20; i++) writeFileSync("src/" + i, "x");
          renameSync("src", "aside" + Math.random());
          symlinkSync(${JSON.stringify(theirs)}, "src");
          unlinkSync("src");
        } catch {}`;
      const program = spawn(process.execPath, ["-e", swaps], { cwd: copy, stdio: "pipe" });
      const ended = once(program, "exit");
      await once(program.stdout, "data");
      await remove(copy, { in: own }).catch(() => {}); // it may write faster than that deletes
      await ended;
      expect(await readdir(theirs)).toEqual(["mine.txt"]);
      for (const left of await readdir(own)) await remove(join(own, left), { in: own });
      expect(await readdir(own)).toEqual([]);
    }
  });

  it("is left alone when it is a disk mounted in the copy, and so is the copy", async (test) => {
    const copy = await copyAt(join(own, "issue-7-1"));
    await mkdir(join(copy, "z"));
    const undo = mount(join(copy, "z"));
    if (!undo) return test.skip();
    try {
      await expect(remove(copy, { in: own })).rejects.toThrow(
        /^couldn't delete .*issue-7-1.*\/z: another disk is mounted there$/,
      );
      expect(await readFile(join(copy, "z", "mine.txt"), "utf8")).toBe("mine");
      expect(await readFile(join(copy, "src", "a.ts"), "utf8")).toBe("a");
    } finally {
      undo();
    }
    await remove(copy, { in: own });
    expect(await readdir(own)).toEqual([]);
  });
});

/** Has a program do as on a Mac on which a folder can't get another name before this tool freed it. */
const keptBy = (code: string, tool: string) => `import child from "node:child_process";
  import fs from "node:fs/promises";
  import { syncBuiltinESMExports } from "node:module";
  Object.defineProperty(process, "platform", { value: "darwin" });
  const { rename } = fs;
  const { execFile } = child;
  let kept = true;
  fs.rename = (from, to) =>
    kept ? Promise.reject(Object.assign(new Error("${code}: no, x"), { code: "${code}" })) : rename(from, to);
  child.execFile = (file, args, ...more) => {
    if (!file.startsWith("/")  || file === process.execPath) return execFile(file, args, ...more);
    console.log([file, ...args].join(" "));
    if (file === "${tool}") kept = false;
    more.at(-1)(null, "");
  };
  syncBuiltinESMExports();`;

/** Has such a program do this with delete.ts; answers what it printed: the tools it called, by line. */
async function onMac(code: string, tool: string, work: string): Promise<string> {
  const file = join(import.meta.dirname, "../src/conductor/delete.ts");
  const run = `const { remove, moveAway } = await import(${JSON.stringify(file)});\n${work}`;
  const first = `data:text/javascript,${encodeURIComponent(keptBy(code, tool))}`;
  const args = ["--import", first, "--input-type=module", "-e", run];
  return (await promisify(execFile)(process.execPath, args)).stdout.trim();
}

describe("a delete", () => {
  it.each([
    ["EPERM", "/usr/bin/chflags"],
    ["EACCES", "/bin/chmod"],
  ])(
    "on a Mac frees the folder itself, which can't get another name (%s, by %s)",
    async (code, tool) => {
      const copy = await copyAt(join(own, "issue-7-1"));
      const work = `await remove(${JSON.stringify(copy)}, { in: ${JSON.stringify(own)} });`;
      expect((await onMac(code, tool, work)).split("\n")).toEqual([
        `/usr/bin/chflags -h nouchg,nouappnd ${copy}`,
        `/bin/chmod -N ${copy}`,
      ]);
      expect(await readdir(own)).toEqual([]);
    },
  );

  it("on a Mac takes no rights off what a link names, when the link can't get another name", async () => {
    const link = join(own, "issue-7-1");
    await symlink(theirs, link);
    const work = `await moveAway(${JSON.stringify(link)}, ${JSON.stringify(`${link}.gone`)})
      .catch((error) => console.log(error.message));`;
    expect(await onMac("EPERM", "/bin/chmod", work)).toBe("EPERM: no, x");
    expect(await readdir(own)).toEqual(["issue-7-1"]);
  });

  it("deletes a folder of iStack's with all it holds, and says nothing of one that is gone", async () => {
    const copy = await copyAt(join(own, "o", "r", "issue-7-1"));
    await remove(copy, { in: own });
    expect(await readdir(dirname(copy))).toEqual([]);
    await remove(copy, { in: own });
    await remove(join(own, "never", "was"), { in: own });
  });

  it("refuses what isn't below the folder, and the folder itself", async () => {
    for (const path of [theirs, join(own, "..", "..", "projects", "app"), own, `${own}2`]) {
      await mkdir(path, { recursive: true });
      await expect(remove(path, { in: own })).rejects.toThrow("isn't deleted");
      expect(existsSync(path)).toBe(true);
    }
    await expect(remove("issue-7-1", { in: own })).rejects.toThrow("odd path");
    await expect(remove(`${own}/a/..`, { in: own })).rejects.toThrow("odd path");
    expect(await mine()).toBe("mine");
  });

  it("refuses a path that a link above it leads out of the folder", async () => {
    await symlink(dirname(theirs), join(own, "o"));
    await expect(remove(join(own, "o", "app"), { in: own })).rejects.toThrow("isn't deleted");
    expect(await mine()).toBe("mine");
  });

  it("removes a link as a link, and one inside a copy too", async () => {
    const link = join(own, "issue-7-1");
    await symlink(theirs, link);
    await remove(link, { in: own });
    const copy = await copyAt(join(own, "issue-7-2"));
    await symlink(theirs, join(copy, "src", "out"));
    await remove(copy, { in: own });
    expect(await readdir(own)).toEqual([]);
    expect(await mine()).toBe("mine");
  });

  it("follows the user's own link to where iStack's folder is", async () => {
    const moved = join(dir, "moved");
    await symlink(own, moved);
    const copy = await copyAt(join(own, "issue-7-1"));
    await remove(join(moved, "issue-7-1"), { in: moved });
    expect(existsSync(copy)).toBe(false);
  });
});

describe("a copy that is looked at once more before it goes", () => {
  const copied = () => copyAt(join(own, "issue-7-1"));

  it("has one such name, also when it had another", async () => {
    const [id, other] = [`.kept-${"0".repeat(36)}`, /^issue-7-1\.kept-[0-9a-f-]{36}$/];
    const copy = await copyAt(join(own, `issue-7-1${id}`));
    let looked = "";
    const still = async (at: string) => {
      looked = basename(at);
      return false;
    };
    expect(await removeIf(copy, { in: own }, still)).toBe(false);
    expect(looked).toMatch(other);
    expect([looked === basename(copy), await readdir(own)]).toEqual([false, [basename(copy)]]);
  });

  it("goes when it is what it was, looked at under a name nothing deletes by itself", async () => {
    const copy = await copied();
    const looked: string[] = [];
    const gone = await removeIf(copy, { in: own }, async (at) => {
      looked.push(ASIDE.exec(at)?.[1] ?? at);
      return existsSync(join(at, "src/a.ts")) && !existsSync(copy);
    });
    expect([gone, looked, await readdir(own)]).toEqual([true, [copy], []]);
  });

  it("stays by its own name when it isn't, or when that can't be told", async () => {
    const copy = await copied();
    expect(await removeIf(copy, { in: own }, async () => false)).toBe(false);
    const unsure = removeIf(copy, { in: own }, () => Promise.reject(new Error("offline")));
    await expect(unsure).rejects.toThrow("offline");
    expect([await readdir(own), await readdir(join(copy, "src"))]).toEqual([
      ["issue-7-1"],
      ["a.ts"],
    ]);
  });

  it("stays by the other name when something came to its own meanwhile, and that stays too", async () => {
    const copy = await copied();
    const still = async () => {
      await mkdir(copy);
      await writeFile(join(copy, "new.md"), "new");
      return false;
    };
    expect(await removeIf(copy, { in: own }, still)).toBe(false);
    const [first, aside = ""] = (await readdir(own)).toSorted();
    expect([first, ASIDE.exec(aside)?.[1]]).toEqual(["issue-7-1", "issue-7-1"]);
    expect([await readdir(copy), await readdir(join(own, aside, "src"))]).toEqual([
      ["new.md"],
      ["a.ts"],
    ]);
  });

  it("goes without a look when half of it had gone, or it is a link", async () => {
    const half = await copyAt(join(own, `issue-7-1.gone-${"0".repeat(36)}`));
    await symlink(theirs, join(own, "issue-7-2"));
    for (const path of [half, join(own, "issue-7-2"), join(own, "issue-7-3")])
      expect(await removeIf(path, { in: own }, async () => false)).toBe(true);
    expect([await readdir(own), await mine()]).toEqual([[], "mine"]);
  });
});

it("in a shared folder, deletes only what has iStack's name for it", async () => {
  const place = { in: dir, named: /^ist-[0-9a-f]{8}$/ };
  for (const name of ["ist-0123abcd", "ist-0123abcd-x", "other"]) await copyAt(join(dir, name));
  await remove(join(dir, "ist-0123abcd"), place);
  await expect(remove(join(dir, "other"), place)).rejects.toThrow("isn't deleted");
  await expect(remove(join(dir, "ist-0123abcd-x"), place)).rejects.toThrow("isn't deleted");
  await copyAt(join(own, "ist-0123abcd"));
  await expect(remove(join(own, "ist-0123abcd"), place)).rejects.toThrow("isn't deleted");
  expect(existsSync(join(dir, "ist-0123abcd"))).toBe(false);
});

describe("in the packaged app's engine, which runs on Electron's Node", () => {
  const electron = createRequire(import.meta.url)("electron") as unknown as string;
  const asar = join(dirname(electron), ...(process.platform === "darwin" ? [".."] : []));
  const real = ["resources", "Resources"]
    .map((name) => join(asar, name, "default_app.asar"))
    .find((path) => existsSync(path)) as string;

  /** Runs `code` there, with `copy` the path of a copy that holds a real `.asar` file. */
  async function inElectron(copy: string, code: string) {
    const script = join(dir, "script.mts");
    const helper = JSON.stringify(join(import.meta.dirname, "../src/conductor/delete.ts"));
    await writeFile(
      script,
      `import { rm } from "node:fs/promises";
import { remove } from ${helper};
const copy = ${JSON.stringify(copy)};
try { ${code} } catch (error) { console.log(error.code ?? error.message); }
console.log(process.versions.electron, process.noAsar);`,
    );
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
    return (await promisify(execFile)(electron, [script], { env, timeout: 30_000 })).stdout;
  }

  const withAsar = async () => {
    const copy = await copyAt(join(own, "issue-7-1"));
    const packages = join(copy, "node_modules", "electron", "dist", "resources");
    await mkdir(packages, { recursive: true });
    await copyFile(real, join(packages, "default_app.asar"));
    await mkdir(join(packages, "a-folder.asar"));
    await writeFile(join(packages, "a-folder.asar", "file.txt"), "x");
    return copy;
  };

  it("deletes a copy that holds an .asar, and leaves the engine reading its own", async () => {
    const copy = await withAsar();
    const said = await inElectron(copy, `await remove(copy, { in: ${JSON.stringify(own)} });`);
    expect(said).toMatch(/^45\.\S+ undefined\n$/);
    expect(await readdir(own)).toEqual([]);
  });

  it("which Node's own rm can't there", async () => {
    const copy = await withAsar();
    expect(await inElectron(copy, "await rm(copy, { recursive: true, force: true });")).toMatch(
      /^ENOTEMPTY\n/,
    );
    expect(existsSync(copy)).toBe(true);
  });
});

it("is the only way the engine deletes a folder that an agent could write in", async () => {
  const src = join(import.meta.dirname, "../src");
  const files = (await readdir(src, { recursive: true })).filter(
    // Not the benchmark, which is run by hand, nor the job that runs on GitHub's machine.
    (name) => /^(?!bench\b|conductor\/cloud-job).*\.ts$/.test(name),
  );
  const own: string[] = [];
  for (const name of files) {
    const text = await readFile(join(src, name), "utf8");
    if (/\b(?:rm|rmSync|rmdir)\([^;]*?recursive|["']-rf["']/.test(text)) own.push(name);
  }
  // Kept conversations, rough versions, the browser and the pstacks iStack took are in folders of the engine's
  // own that no agent may write in; what check-alone.ts and prove/ hold runs in the sandbox of the code it
  // cleans up after, not in the engine; add-package.ts is a program of its own behind a lock that lets it
  // write in the run's clone alone; copies.ts is one that a run's own agents start, in the run's sandbox.
  expect(own.sort()).toEqual([
    ...["conductor/browser.ts", "conductor/conversations.ts", "copies/copies.ts", "prove/proof.ts"],
    ...["pstack/copy.ts", "pstack/newest.ts"],
    ...["review/check-alone.ts", "rough/kept.ts", "try/add-package.ts"],
  ]);
});
