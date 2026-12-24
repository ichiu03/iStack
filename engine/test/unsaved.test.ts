// What a run's copy holds that is nowhere else (unsaved.ts), on real git: a copy is only deleted when
// this finds nothing, so it is tried with every way work can be left in one, and with what an agent
// could do to its git folder to hide work or to have the engine run something.
import { existsSync } from "node:fs";
import { mkdir, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { commitFiles, gitIn, type RunClone, runClone } from "../../test-support/run-clone.ts";
import { harvest, pushIncoming, saveWork } from "../src/conductor/isolation.ts";
import { unsavedIn } from "../src/conductor/unsaved.ts";
import type { Gh } from "../src/gh.ts";

const HEAVY = { timeout: 30_000 };
let run: RunClone;
let mirrorsDir: string;
/** The commits GitHub has, besides its branches; or why it can't be asked. */
let github: Set<string> | Error;
let asked: string[];

beforeEach(async () => {
  run = await runClone("owner/repo", "istack/7/claude-code/1");
  mirrorsDir = join(run.dir, "mirrors");
  github = new Set();
  asked = [];
}, 30_000);
afterEach(() => run.close());

const gh: Gh = async (args) => {
  const commit = args[1]?.split("/").at(-1) ?? "";
  asked.push(commit);
  if (github instanceof Error) throw github;
  if (!github.has(commit)) throw new Error("gh: No commit found for SHA (HTTP 422)");
  return `${commit}\n`;
};
const look = (saved = false) =>
  unsavedIn({ places: { mirrorsDir }, attempt: run.attempt, env: process.env, gh, saved });
const put = (name: string, text = "new\n") => writeFile(join(run.clone.dir, name), text);
const git = (...args: string[]) => gitIn(run.clone.dir, ...args);

/** Pushes the run's branch, as the engine does. */
async function push() {
  const tip = await harvest(run.clone, run.attempt, process.env);
  await pushIncoming(run.clone, run.attempt, tip, process.env);
}

describe("a copy", HEAVY, () => {
  it("holds nothing as it was made, once its work is pushed, or when there is none", async () => {
    expect(await look()).toBeNull();
    await commitFiles(run.clone.dir, [["a.md", "a\n"]]);
    await push();
    expect(await look()).toBeNull();
    expect(asked).toEqual([]);
    await rm(run.clone.dir, { recursive: true });
    expect(await look()).toBeNull();
    expect((await readdir(mirrorsDir)).filter((name) => name.startsWith("."))).toEqual([]);
  });

  it("holds its commits until GitHub has them, on whatever branch", async () => {
    const tip = await commitFiles(run.clone.dir, [["a.md", "a\n"]]);
    expect(await look()).toBe("1 commit");
    git("switch", "-qc", "aside");
    const other = await commitFiles(run.clone.dir, [["b.md", "b\n"]]);
    git("switch", "-q", run.attempt.branch);
    expect(await look()).toBe("2 commits");
    // Merged by squashing, its branch deleted: GitHub still has the pull request's commits.
    github = new Set([tip]);
    expect(await look()).toBe("1 commit");
    github = new Set([tip, other]);
    expect(await look()).toBeNull();
  });

  it("holds commits on no branch, and work that was stashed", async () => {
    git("switch", "-q", "--detach");
    await commitFiles(run.clone.dir, [["a.md", "a\n"]]);
    expect(await look()).toBe("1 commit");
    git("switch", "-q", run.attempt.branch);
    expect(await look()).toBeNull(); // left behind by the agent itself, on nothing
    await put("README.md", "changed\n");
    git("stash", "-u");
    expect(await look()).toMatch(/^\d commits$/);
  });

  it("holds changed, deleted, staged and new files, but none that the repo ignores", async () => {
    await commitFiles(run.clone.dir, [
      [".gitignore", "build/\n*.log\n"],
      ["a.md", "a\n"],
      ["b.md", "b\n"],
    ]);
    await push();
    await mkdir(join(run.clone.dir, "build"));
    await mkdir(join(run.clone.dir, "node_modules/x"), { recursive: true });
    for (const name of ["build/out.js", "x.log", "node_modules/x/index.js"]) await put(name);
    expect(await look()).toBeNull();
    await put("a.md", "changed\n");
    expect(await look()).toBe("1 changed or new file (a.md)");
    await rm(join(run.clone.dir, "b.md"));
    await mkdir(join(run.clone.dir, "notes"));
    for (const name of ["new.md", "notes/one.md"]) await put(name);
    expect(await look()).toBe("4 changed or new files (a.md, b.md, new.md and 1 more)");
    git("add", "new.md");
    git("restore", "a.md", "b.md");
    for (const name of ["new.md", "notes"])
      await rm(join(run.clone.dir, name), { recursive: true });
    expect(await look()).toBe("1 changed or new file (new.md)"); // only in git's index now
  });

  it("holds a repository made inside it, and a file that an ignore list of its own would hide", async () => {
    await mkdir(join(run.clone.dir, "inner"));
    git("init", "-q", "inner");
    await put("inner/work.md");
    await put(".gitignore", "secret-plan.md\n");
    await put("secret-plan.md");
    expect(await look()).toBe("2 changed or new files (.gitignore, inner/)");
  });

  it("is safe to delete with its work saved in the mirror, while that stays", async () => {
    await commitFiles(run.clone.dir, [["a.md", "a\n"]]);
    await put("rest.md");
    const saved = await saveWork(run.clone, run.attempt, process.env);
    expect(saved).toMatchObject({ lost: null });
    expect(await look(true)).toBeNull();
    expect(await look(false)).toBe("1 commit and 1 changed or new file (rest.md)");
    await put("later.md");
    expect(await look(true)).toBe("1 changed or new file (later.md)");
  });

  it("isn't judged while GitHub can't be asked: that throws, so it stays", async () => {
    await commitFiles(run.clone.dir, [["a.md", "a\n"]]);
    github = new Error("error connecting to api.github.com");
    await expect(look()).rejects.toThrow("error connecting");
  });

  it("goes without its mirror too: then only GitHub can say", async () => {
    const tip = git("rev-parse", "HEAD");
    await rm(mirrorsDir, { recursive: true });
    expect(await look()).toMatch(/^\d+ commits?$/);
    github = new Set([tip]);
    expect(await look()).toBeNull();
  });

  it("shows a file's name as plain text", async () => {
    await put("a\u202eb\n.md");
    expect(await look()).toBe("1 changed or new file (a b .md)");
  });
});

describe("a copy an agent tampered with", HEAVY, () => {
  const inGit = (name: string) => join(run.clone.dir, ".git", name);
  const odd = (why: string) => `work iStack can't list, because ${why}`;

  it("runs nothing of its own, and is kept", async () => {
    const ran = join(run.dir, "ran");
    const config = `[core]\n\tfsmonitor = "touch ${ran}"\n[alias]\n\tx = "!touch ${ran}"\n`;
    await writeFile(inGit("config"), config);
    expect(await look()).toBe(odd("its git settings were changed"));
    expect(existsSync(ran)).toBe(false);
  });

  it("is kept when its git folder is gone, a link, or points elsewhere", async () => {
    await writeFile(inGit("shallow"), "");
    expect(await look()).toBe(odd("its git folder was changed"));
    await rm(inGit("shallow"));
    await symlink("/etc", inGit("refs/out"));
    expect(await look()).toBe(odd("its git folder was changed"));
    await rm(inGit(""), { recursive: true });
    expect(await look()).toBe(odd("its git folder is gone"));
    await symlink(run.machine, join(run.clone.dir, ".git"));
    expect(await look()).toBe(odd("its git folder is gone"));
  });

  it("is kept when its commits can't be read, or its index", async () => {
    await commitFiles(run.clone.dir, [["a.md", "a\n"]]);
    await writeFile(inGit("index"), "nonsense");
    expect(await look()).toBe(odd("its git folder was changed"));
    await rm(inGit("objects"), { recursive: true });
    await mkdir(inGit("objects"));
    expect(await look()).toBe(odd("its commits can't be read"));
  });

  it("in whose place is a link holds nothing: the link goes, what it names stays", async () => {
    await rm(run.clone.dir, { recursive: true });
    await symlink(run.machine, run.clone.dir);
    expect(await look()).toBeNull();
  });
});
