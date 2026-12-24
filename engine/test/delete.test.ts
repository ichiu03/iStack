// Deleting a copy (delete.ts): only in iStack's own folders, after every link is followed; a link as a
// link; and, in the packaged app's engine, also a copy that holds an `.asar` file, which the Node inside
// Electron takes for a folder. That last one runs under the real Electron, as the packaged engine does.
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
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
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lock } from "../../test-support/lock.ts";
import { GONE, remove } from "../src/conductor/delete.ts";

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
  /** Deletes a copy with folders of these rights; as root without what lets it pass over them. */
  const deleted = (parent: string, name: string) => {
    const child = join(import.meta.dirname, "../src/conductor/delete-child.ts");
    const run = [process.execPath, child, parent, name];
    const limits = ["--bounding-set", "-dac_override,-dac_read_search"];
    const [file = "", ...args] = process.getuid?.() === 0 ? ["setpriv", ...limits, ...run] : run;
    execFileSync(file, args, { stdio: "pipe" });
  };

  it("goes all the same, and its rights are the only ones that change", async () => {
    const copy = await copyAt(join(own, "issue-7-1"));
    for (const [name, mode] of [
      ["no-write", 0o500],
      ["only-read", 0o400],
      ["only-enter", 0o100],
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

describe("a delete", () => {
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
  // Kept conversations are in a folder of the engine's own that no agent may write in.
  expect(own).toEqual(["conductor/conversations.ts"]);
});
