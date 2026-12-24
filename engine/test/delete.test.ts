// Deleting a copy (delete.ts): only in iStack's own folders, after every link is followed; a link as a
// link; and, in the packaged app's engine, also a copy that holds an `.asar` file, which the Node inside
// Electron takes for a folder. That last one runs under the real Electron, as the packaged engine does.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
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
import { lock } from "../../test-support/cleanup-world.ts";
import { GONE, remove, removeCopy } from "../src/conductor/delete.ts";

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
    setTimeout(() => unlock(), 50);
    await remove(copy, place());
    expect(existsSync(copy)).toBe(false);
  });

  it("says why, and leaves no half copy that looks whole", async () => {
    const copy = await copyAt(join(own, "issue-7-1"));
    const unlock = lock(join(copy, "src"));
    const deleted = removeCopy(copy, place());
    await expect(deleted).rejects.toThrow(/^couldn't delete .*(?:not permitted|denied)/);
    const [left = "", ...more] = await readdir(own);
    unlock(join(own, left, "src"));
    expect([GONE.exec(left)?.[1], more]).toEqual(["issue-7-1", []]);
    await remove(join(own, left), place());
    expect(await readdir(own)).toEqual([]);
  });
});

for (const [name, deletes] of Object.entries({ remove, removeCopy })) {
  describe(name, () => {
    it("deletes a folder of iStack's with all it holds, and says nothing of one that is gone", async () => {
      const copy = await copyAt(join(own, "o", "r", "issue-7-1"));
      await deletes(copy, { in: own });
      expect(await readdir(dirname(copy))).toEqual([]);
      await deletes(copy, { in: own });
      await deletes(join(own, "never", "was"), { in: own });
    });

    it("refuses what isn't below the folder, and the folder itself", async () => {
      for (const path of [theirs, join(own, "..", "..", "projects", "app"), own, `${own}2`]) {
        await mkdir(path, { recursive: true });
        await expect(deletes(path, { in: own })).rejects.toThrow("isn't deleted");
        expect(existsSync(path)).toBe(true);
      }
      await expect(deletes("issue-7-1", { in: own })).rejects.toThrow("odd path");
      await expect(deletes(`${own}/a/..`, { in: own })).rejects.toThrow("odd path");
      expect(await mine()).toBe("mine");
    });

    it("refuses a path that a link above it leads out of the folder", async () => {
      await symlink(dirname(theirs), join(own, "o"));
      await expect(deletes(join(own, "o", "app"), { in: own })).rejects.toThrow("isn't deleted");
      expect(await mine()).toBe("mine");
    });

    it("removes a link as a link, and one inside a copy too", async () => {
      const link = join(own, "issue-7-1");
      await symlink(theirs, link);
      await deletes(link, { in: own });
      const copy = await copyAt(join(own, "issue-7-2"));
      await symlink(theirs, join(copy, "src", "out"));
      await deletes(copy, { in: own });
      expect(await readdir(own)).toEqual([]);
      expect(await mine()).toBe("mine");
    });

    it("follows the user's own link to where iStack's folder is", async () => {
      const moved = join(dir, "moved");
      await symlink(own, moved);
      const copy = await copyAt(join(own, "issue-7-1"));
      await deletes(join(moved, "issue-7-1"), { in: moved });
      expect(existsSync(copy)).toBe(false);
    });
  });
}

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

// Root may delete anything, so nothing fails for it.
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
import { removeCopy } from ${helper};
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
    return copy;
  };

  it("deletes a copy that holds an .asar, and leaves the engine reading its own", async () => {
    const copy = await withAsar();
    const said = await inElectron(copy, `await removeCopy(copy, { in: ${JSON.stringify(own)} });`);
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
