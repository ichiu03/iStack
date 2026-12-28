// What a run's copy holds that is nowhere else (unsaved.ts), on real git: a copy is only deleted when
// this finds nothing, so it is tried with every way work can be left in one, and with what an agent
// could do to its git folder to hide work or to have the engine run something.
import { existsSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { chmod, mkdir, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LATER } from "../../test-support/cleanup-world.ts";
import { deepFolders } from "../../test-support/deep.ts";
import { commitFiles, gitIn, type RunClone, runClone } from "../../test-support/run-clone.ts";
import { withoutMentions } from "../src/conductor/commit-words.ts";
import { removeAll } from "../src/conductor/delete.ts";
import { harvest, pushIncoming, saveWork } from "../src/conductor/isolation.ts";
import { makeRoom, unsavedIn, unsavedInMirror } from "../src/conductor/unsaved.ts";

const HEAVY = { timeout: 30_000 };
let run: RunClone;
let mirrorsDir: string;
/** The ticket's pull request. */
const PR = 12;

beforeEach(async () => {
  run = await runClone("owner/repo", "istack/7/claude-code/1");
  mirrorsDir = join(run.dir, "mirrors");
}, 30_000);
afterEach(() => run.close());

const places = () => ({ mirrorsDir, remote: () => run.origin });
const held = (saved = false) =>
  unsavedIn({ places: places(), attempt: run.attempt, env: process.env, prs: [PR], saved });
const look = async (saved = false) => (await held(saved))?.what ?? null;
/** What names exactly that: a yes is only to this. */
const print = async () => (await held())?.print ?? null;
/** Has GitHub have a commit of the copy, under this ref only. */
const onGithub = (commit: string, ref: string) =>
  gitIn(run.origin, "fetch", "-q", run.clone.dir, `+${commit}:${ref}`);
const put = (name: string, text = "new\n") => writeFile(join(run.clone.dir, name), text);
const git = (...args: string[]) => gitIn(run.clone.dir, ...args);

/** What a question says of a work tree made from the copy. */
const needs = (at: string) =>
  `1 work tree that stops working without it (${at.replace(run.dir, realpathSync(run.dir))})`;
/** And of one in the copy. */
const within = (at: string) => `1 work tree inside it, which is deleted with it (${at})`;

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
    onGithub(tip, `refs/pull/${PR}/head`);
    expect(await look()).toBe("1 commit");
    onGithub(other, "refs/heads/by-hand");
    expect(await look()).toBeNull();
  });

  it("holds commits whose branch was deleted on GitHub, though the mirror still has it", async () => {
    const tip = await commitFiles(run.clone.dir, [["a.md", "a\n"]]);
    await push();
    gitIn(run.clone.mirror, "fetch", "-q", run.origin, "+refs/heads/*:refs/heads/*");
    expect(await look()).toBeNull();
    gitIn(run.origin, "update-ref", "-d", `refs/heads/${run.attempt.branch}`);
    expect(gitIn(run.clone.mirror, "rev-parse", `refs/heads/${run.attempt.branch}`)).toBe(tip);
    expect(await look()).toBe("1 commit");
    // Nor does it count that some other pull request had it: only the ticket's own are looked at.
    onGithub(tip, `refs/pull/${PR + 1}/head`);
    expect(await look()).toBe("1 commit");
  });

  it("holds no commit that GitHub has with a mention taken out of its message", async () => {
    await commitFiles(run.clone.dir, [["a.md", "a\n"]]);
    for (const [name, message] of [
      ["b.md", "Ask @octocat"],
      ["c.md", "And go on"],
    ] as const) {
      await put(name);
      git("add", name);
      git("commit", "-qm", message);
    }
    const made = await harvest(run.clone, run.attempt, process.env);
    const tip = await withoutMentions(run.clone, made, process.env);
    expect(tip).not.toBe(made);
    expect(await look()).toBe("3 commits"); // those are only in the mirror
    await pushIncoming(run.clone, run.attempt, tip, process.env);
    expect(await look()).toBeNull();
    git("commit", "-q", "--amend", "-m", "And go on, @octocat, with more");
    expect(await look()).toBe("1 commit"); // in other words than that
  });

  it("holds commits on no branch, and work that was stashed", async () => {
    git("switch", "-q", "--detach");
    await commitFiles(run.clone.dir, [["a.md", "a\n"]]);
    expect(await look()).toBe("1 commit");
    git("switch", "-q", run.attempt.branch);
    expect(await look()).toBe("1 commit"); // only git's own log of where HEAD was names it now
    await push();
    for (const text of ["one\n", "two\n"]) {
      await put("README.md", text);
      git("stash", "-u");
    }
    expect(await look()).toBe("1 commit and 2 stashes");
    git("stash", "drop", "-q");
    git("stash", "drop", "-q");
    git("reflog", "expire", "--expire=now", "--all");
    expect(await look()).toBeNull(); // nothing in it names any of them
  });

  it("holds commits a reset, a rebase or a deleted branch left only in git's history", async () => {
    await commitFiles(run.clone.dir, [["a.md", "a\n"]]);
    git("reset", "-q", "--hard", "HEAD~1");
    expect(await look()).toBe("1 commit");
    git("worktree", "add", "-q", "--detach", join(run.dir, "beside"));
    await commitFiles(join(run.dir, "beside"), [["b.md", "b\n"]]);
    gitIn(join(run.dir, "beside"), "reset", "-q", "--hard", "HEAD~1");
    expect(await look()).toBe(`2 commits and ${needs(join(run.dir, "beside"))}`);
    // It was deleted, and git still keeps the log of what was there.
    await rm(join(run.dir, "beside"), { recursive: true });
    expect(await look()).toBe("2 commits");
  });

  it("holds the git folder of a work tree made from it, wherever that is, and what only that has", async () => {
    const beside = join(run.dir, "beside");
    git("worktree", "add", "-q", "--detach", beside);
    expect(await look()).toBe(needs(beside));
    await writeFile(join(beside, "staged.md"), "staged\n");
    gitIn(beside, "add", "staged.md");
    await rm(join(beside, "staged.md"));
    const staged = `1 changed or new file (staged.md) and ${needs(beside)}`;
    expect(await look()).toBe(staged);
    const before = await print();
    await writeFile(join(beside, "staged.md"), "other\n");
    gitIn(beside, "add", "staged.md");
    expect([await look(), (await print()) === before]).toEqual([staged, false]);
    gitIn(beside, "commit", "-qm", "On no branch");
    await rm(join(run.clone.dir, ".git/worktrees/beside/logs"), { recursive: true });
    expect(await look()).toBe(`1 commit and ${needs(beside)}`);
    await rm(beside, { recursive: true });
    expect(await look()).toBe("1 commit"); // which only its HEAD names
    git("worktree", "prune");
    expect(await look()).toBeNull();
  });

  it("holds a work tree in it once, by the same print when it was given another name", async () => {
    git("worktree", "add", "-q", "--detach", join(run.clone.dir, "node_modules/one"));
    git("worktree", "add", "-q", "--detach", join(run.clone.dir, "trees/two"));
    expect(await look()).toBeNull(); // with nothing in them
    for (const tree of ["node_modules/one", "trees/two"]) await put(`${tree}/new.md`);
    const what =
      "2 changed or new files (node_modules/one/new.md, trees/two/new.md) and " +
      "2 work trees inside it, which are deleted with it (node_modules/one, trees/two)";
    const before = await print();
    expect(await look()).toBe(what);
    const at = (worktree: string) => {
      const attempt = { ...run.attempt, worktree };
      return unsavedIn({ places: places(), attempt, env: process.env, prs: [PR], saved: false });
    };
    // Where /tmp is a link, as on a Mac, git says where they really are.
    await symlink(join(run.dir, "work"), join(run.dir, "linked"));
    expect(await at(join(run.dir, "linked", "run"))).toEqual({ what, print: before });
    const aside = join(run.dir, "work", "aside");
    await rename(run.clone.dir, aside);
    expect(await at(aside)).toEqual({ what, print: before });
    await rename(aside, run.clone.dir);
  });

  it("holds a locked work tree whose folder is away, as on another disk, but none that was moved", async () => {
    const beside = join(run.dir, "beside");
    git("worktree", "add", "-q", "--detach", beside);
    git("worktree", "lock", beside);
    await rename(beside, join(run.dir, "away"));
    expect(await look()).toBe(needs(beside));
    git("worktree", "unlock", beside);
    expect(await look()).toBeNull();
  });

  it("holds what only a ref of a work tree that is gone names", async () => {
    const beside = join(run.dir, "beside");
    const tip = await commitFiles(run.clone.dir, [["a.md", "a\n"]]);
    git("worktree", "add", "-q", "--detach", beside, "HEAD~1");
    gitIn(beside, "update-ref", "refs/worktree/x", tip);
    git("reset", "-q", "--hard", "HEAD~1");
    git("reflog", "expire", "--expire=now", "--all");
    await rm(join(run.clone.dir, ".git/ORIG_HEAD"));
    await rm(beside, { recursive: true });
    expect(await look()).toBe("1 commit");
  });

  it("has another print once a work tree was made from it, so a yes from before is to less", async () => {
    await put("a.md");
    const before = await print();
    git("worktree", "add", "-q", "--detach", join(run.dir, "beside"));
    expect(await print()).not.toBe(before);
  });

  it("holds changed, deleted, staged and new files, but none that is made again", async () => {
    await commitFiles(run.clone.dir, [
      [".gitignore", "build/\n*.log\n.env\nresults/\n.next/\n*.tsbuildinfo\n"],
      ["a.md", "a\n"],
      ["b.md", "b\n"],
    ]);
    await push();
    await mkdir(join(run.clone.dir, "build"));
    await mkdir(join(run.clone.dir, "node_modules/x"), { recursive: true });
    await mkdir(join(run.clone.dir, "app/.next"), { recursive: true });
    const again = ["build/out.js", "a.tsbuildinfo", "node_modules/x/index.js", "app/.next/x.js"];
    for (const name of again) await put(name);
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

  it("holds files made by hand that the repo ignores, wherever they are", async () => {
    await commitFiles(run.clone.dir, [
      [".gitignore", ".env\nresults/\nbuild/\n"],
      ["app/a.md", "a\n"],
    ]);
    await push();
    await mkdir(join(run.clone.dir, "results/node_modules"), { recursive: true });
    for (const name of [".env", "app/.env", "results/one.csv", "results/node_modules/x"])
      await put(name);
    expect(await look()).toBe("3 changed or new files (.env, app/.env, results/one.csv)");
    // Nor can an ignore list of its own hide one.
    await put(".git/info/exclude", "plan.md\n");
    await put("plan.md");
    expect(await look()).toMatch(/^4 changed .* and 1 more\)$/);
  });

  it("holds a repository made inside it, also one the repo ignores or in a folder of new files", async () => {
    await commitFiles(run.clone.dir, [[".gitignore", "build/\n"]]);
    await push();
    for (const name of ["inner", "build/deep/one"]) {
      await mkdir(join(run.clone.dir, name), { recursive: true });
      git("init", "-q", name);
      await put(`${name}/work.md`);
    }
    expect(await look()).toBe("2 other repositories (build/deep/one, inner)");
    const before = await print();
    await put("inner/work.md", "more\n");
    expect(await print()).not.toBe(before);
    // One that a package came with is made again with it.
    for (const name of ["inner", "build"]) await rm(join(run.clone.dir, name), { recursive: true });
    await mkdir(join(run.clone.dir, "node_modules/x"), { recursive: true });
    git("init", "-q", "node_modules/x");
    expect(await look()).toBeNull();
  });

  it("holds what is in a submodule's folder, which git says nothing of", async () => {
    const commit = git("rev-parse", "HEAD");
    for (const path of ["lib/one", "two"])
      git("update-index", "--add", "--cacheinfo", `160000,${commit},${path}`);
    git("commit", "-qm", "Two submodules");
    await push();
    for (const path of ["lib/one", "two"])
      await mkdir(join(run.clone.dir, path), { recursive: true });
    expect(await look()).toBeNull(); // empty, as a clone makes them
    await put("lib/one/work.md");
    expect(await look()).toBe("1 other repository (lib/one)");
    const before = await print();
    await put("lib/one/work.md", "more\n");
    expect(await print()).not.toBe(before);
    git("init", "-q", "two");
    expect(await look()).toBe("2 other repositories (lib/one, two)");
  });

  it("holds what git keeps of a submodule that was taken out, whose commits may be nowhere else", async () => {
    const lib = join(run.dir, "lib");
    git("init", "-q", lib);
    await commitFiles(lib, [["a.md", "a\n"]]);
    git("-c", "protocol.file.allow=always", "submodule", "--quiet", "add", lib, "vendor/lib");
    await commitFiles(join(run.clone.dir, "vendor/lib"), [["mine.md", "mine\n"]]);
    git("rm", "-qf", "--cached", "vendor/lib", ".gitmodules");
    for (const one of ["vendor", ".gitmodules"])
      await rm(join(run.clone.dir, one), { recursive: true });
    git("config", "--remove-section", "submodule.vendor/lib");
    expect(await look()).toBe("1 other repository (.git/modules/vendor)");
    const before = await print();
    await put(".git/modules/vendor/lib/refs/heads/more", `${git("rev-parse", "HEAD")}\n`);
    expect(await print()).not.toBe(before);
  });

  it.each(["300", "100", "400", "000"])(
    "holds a folder nobody can look into, which git passes over (mode %s)",
    async (rights) => {
      const mode = Number.parseInt(rights, 8);
      const [notes, packages] = [join(run.clone.dir, "docs/notes"), "node_modules/one"];
      await mkdir(notes, { recursive: true });
      await mkdir(join(run.clone.dir, packages), { recursive: true });
      await put("docs/notes/plan.md");
      await put("later.md");
      const before = await print();
      await rm(join(run.clone.dir, "later.md"));
      await chmod(join(run.clone.dir, packages), mode); // an install makes it again
      await chmod(notes, mode);
      expect(await look()).toBe(`1 folder iStack can't open (docs/notes; ${LATER})`);
      const seen = new Set([before, await print()]);
      expect(seen.size).toBe(2);
      await chmod(notes, 0o700);
      await put("docs/notes/more.md");
      await chmod(notes, mode);
      expect(seen).not.toContain(await print()); // more in it than there was
      await chmod(notes, 0o700);
      expect(await look()).toBe("2 changed or new files (docs/notes/more.md, docs/notes/plan.md)");
      await chmod(join(run.clone.dir, packages), 0o700);
    },
  );

  it("holds a folder whose path is too long to look into, which git passes over", async () => {
    await deepFolders(run.clone.dir, 45, 120);
    const said = await look();
    await removeAll(join(run.clone.dir, "d".repeat(120)), { in: run.clone.dir }); // rm can't
    expect(said).toMatch(/^1 folder iStack can't open \(d+…; deleting it also deletes/);
  });

  it.skipIf(process.platform === "darwin")(
    "is kept when git couldn't look into a folder that iStack can't even name",
    async () => {
      const [folder, odd] = ["a", "caf\xe9"].map((name) =>
        Buffer.from(join(run.clone.dir, name), "latin1"),
      ) as [Buffer, Buffer];
      await mkdir(folder);
      await deepFolders(String(folder), 45, 120);
      await rename(folder, odd);
      const said = await look();
      await rename(odd, folder);
      await removeAll(String(folder), { in: run.clone.dir });
      expect(said).toBe("work iStack can't list, because git can't read all of it");
    },
  );

  it("holds nothing for an ignore list that git won't read, as it is a link", async () => {
    await writeFile(join(run.clone.dir, "rules"), "*.log\n");
    await symlink("rules", join(run.clone.dir, ".gitignore"));
    git("add", ".");
    git("commit", "-qm", "Rules");
    await push();
    expect(await look()).toBeNull();
    await put("a.log");
    expect(await look()).toBe("1 changed or new file (a.log)");
  });

  it("holds a file called as packages are", async () => {
    await put("node_modules", "mine\n");
    expect(await look()).toBe("1 changed or new file (node_modules)");
  });

  it("holds a tag GitHub doesn't have, for its message or for the file it is on", async () => {
    git("tag", "just-a-name");
    expect(await look()).toBeNull(); // as a branch is
    git("tag", "-am", "What I found out", "found");
    await put("only.md", "in no commit\n");
    git("tag", "a-file", git("hash-object", "-w", "only.md"));
    await rm(join(run.clone.dir, "only.md"));
    expect(await look()).toBe("2 tags");
    const first = await print();
    git("tag", "-fam", "What I found out since", "found");
    expect(await look()).toBe("2 tags");
    expect(await print()).not.toBe(first);
    for (const tag of ["found", "a-file"]) onGithub(`refs/tags/${tag}`, `refs/tags/${tag}`);
    expect(await look()).toBeNull();
  });

  it("holds commits that only a fetch brought in", async () => {
    const beside = join(run.dir, "beside");
    gitIn(run.dir, "clone", "-q", run.clone.dir, beside);
    await commitFiles(beside, [["b.md", "b\n"]]);
    git("fetch", "-q", beside, "HEAD");
    expect(await look()).toBe("1 commit");
    // A tag's message, on a commit GitHub has.
    gitIn(beside, "tag", "-am", "What I found out", "found", run.clone.base);
    git("fetch", "-q", "--no-tags", beside, "refs/tags/found");
    expect(await look()).toBe("1 tag");
  });

  it("holds the changes an unfinished rebase or merge set aside, and is asked about for itself", async () => {
    await commitFiles(run.clone.dir, [["a.md", "a\n"]]);
    await push();
    const beside = join(run.dir, "beside");
    git("worktree", "add", "-q", "--detach", beside);
    for (const [dir, stashes] of [
      [run.clone.dir, "1 stash"],
      [beside, "2 stashes"],
    ] as const) {
      await writeFile(join(dir, "a.md"), `changed in ${stashes}\n`);
      const stops = 'sequence.editor=f() { echo break >"$1"; }; f';
      gitIn(dir, "-c", stops, "rebase", "-q", "-i", "--autostash", "HEAD~1");
      expect(gitIn(dir, "status", "--porcelain")).toBe("");
      const tree = needs(beside);
      expect(await look()).toBe(`${stashes}, an unfinished rebase and ${tree}`);
    }
    git("rebase", "--abort");
    gitIn(beside, "rebase", "--abort");
    for (const dir of [run.clone.dir, beside]) gitIn(dir, "checkout", "-q", "a.md");
    git("reflog", "expire", "--expire=now", "--all");
    git("worktree", "remove", beside);
    expect(await look()).toBeNull();
    git("bisect", "start");
    expect(await look()).toBe("an unfinished bisect");
  });

  it("is asked about while a merge, a revert or a cherry-pick in it isn't finished", async () => {
    const tip = git("rev-parse", "HEAD");
    for (const [name, what] of [
      ["MERGE_HEAD", "merge"],
      ["CHERRY_PICK_HEAD", "cherry-pick"],
      ["REVERT_HEAD", "revert"],
    ] as const) {
      await put(`.git/${name}`, `${tip}\n`);
      expect(await look()).toBe(`an unfinished ${what}`);
      await rm(join(run.clone.dir, ".git", name));
    }
    await put("AGENTS.md", "changed\n");
    await put(".git/MERGE_AUTOSTASH", `${git("stash", "create")}\n`);
    git("checkout", "-q", "AGENTS.md");
    await put(".git/MERGE_HEAD", `${tip}\n`);
    expect(await look()).toBe("1 stash and an unfinished merge");
    // One of several that was picked, and more to go.
    await rm(join(run.clone.dir, ".git/MERGE_AUTOSTASH"));
    await rm(join(run.clone.dir, ".git/MERGE_HEAD"));
    await mkdir(join(run.clone.dir, ".git/sequencer"));
    await put(".git/sequencer/todo", `pick ${tip} One more\n`);
    expect(await look()).toBe("an unfinished cherry-pick");
    const before = await print();
    await put(".git/sequencer/todo", `drop ${tip} One more\n`);
    expect(await print()).not.toBe(before);
    await rm(join(run.clone.dir, ".git/sequencer"), { recursive: true });
    // The commit one began from may be named by nothing else.
    const lost = await commitFiles(run.clone.dir, [["a.md", "a\n"]]);
    git("reset", "-q", "--hard", "HEAD~1");
    git("reflog", "expire", "--expire=now", "--all");
    await put(".git/ORIG_HEAD", `${lost}\n`);
    expect(await look()).toBe("1 commit");
  });

  it("of an agent that worked on another machine holds none of its own files as changed", async () => {
    await writeFile(join(run.clone.dir, "gone.md"), "x\n");
    git("add", "gone.md");
    git("commit", "-qm", "One more");
    await push();
    // As the engine takes in what came back: the branch moves on, and the files stay.
    const blob = git("hash-object", "-w", "AGENTS.md");
    git("update-index", "--cacheinfo", `100644,${blob},gone.md`);
    const tree = git("write-tree");
    git("update-index", "--cacheinfo", `100644,${git("hash-object", "gone.md")},gone.md`);
    const there = git("commit-tree", tree, "-p", "HEAD", "-m", "Work done there");
    git("update-ref", `refs/heads/${run.attempt.branch}`, there);
    const away = async () => {
      const check = { places: places(), attempt: run.attempt, env: process.env, prs: [PR] };
      return (await unsavedIn({ ...check, saved: false, elsewhere: true }))?.what ?? null;
    };
    expect(await look()).toBe("1 commit and 1 changed or new file (gone.md)");
    expect(await away()).toBe("1 commit");
    onGithub(there, `refs/pull/${PR}/head`);
    expect(await away()).toBeNull();
    await put("gone.md", "by hand\n");
    await put("mine.md");
    expect(await away()).toBe("2 changed or new files (gone.md, mine.md)");
    // Put in the index by hand, it may be in no file any more.
    git("add", "mine.md");
    expect(await away()).toBe("2 changed or new files (gone.md, mine.md)");
    await rm(join(run.clone.dir, "mine.md"));
    expect(await away()).toMatch(/mine\.md/);
  });

  it("has another print as soon as anything it holds is another, in the same words", async () => {
    await commitFiles(run.clone.dir, [["a.md", "a\n"]]);
    await put("a.md", "one\n");
    await mkdir(join(run.clone.dir, "notes"));
    await put("notes/x.md");
    const what = "1 commit and 2 changed or new files (a.md, notes/x.md)";
    const first = await held();
    expect(first?.what).toBe(what);
    expect(await held()).toEqual(first);
    const seen = new Set([first?.print]);
    const changes: (() => Promise<unknown>)[] = [
      () => put("a.md", "two\n"), // as long as it was
      () => put("notes/x.md", "NEW\n"),
      async () => git("commit", "-q", "--amend", "-m", "Another title"),
      () => rm(join(run.clone.dir, "a.md")),
      () => symlink("/etc/hostname", join(run.clone.dir, "a.md")),
    ];
    for (const change of changes) {
      await change();
      const now = await held();
      expect(now?.what).toMatch(/^\d commits? and 2 changed or new files \(a\.md, notes\/x\.md\)$/);
      expect(seen).not.toContain(now?.print);
      seen.add(now?.print);
    }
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
    await rename(run.origin, `${run.origin}.away`);
    await expect(look()).rejects.toThrow(/fetch/);
    await rename(`${run.origin}.away`, run.origin);
    expect(await look()).toBe("1 commit");
  });

  it("goes without its mirror too: then only GitHub can say", async () => {
    await rm(mirrorsDir, { recursive: true });
    expect(await look()).toBeNull();
    await commitFiles(run.clone.dir, [["a.md", "a\n"]]);
    expect(await look()).toBe("1 commit");
  });

  it("shows a file's name as plain text", async () => {
    await put("a\u202eb\n.md");
    expect(await look()).toBe("1 changed or new file (a b .md)");
  });
});

describe("a copy an agent tampered with", HEAVY, () => {
  const inGit = (name: string) => join(run.clone.dir, ".git", name);
  const odd = (why: string) => `work iStack can't list, because ${why}`;
  const theirs = (path: string) => odd(`its git folder holds what git didn't put there (${path})`);

  it("is kept for anything in its git folder that git didn't put there", async () => {
    git("init", "-q", "--bare", inGit("moved"));
    expect(await look()).toBe(theirs(".git/moved"));
    const before = await print();
    await writeFile(inGit("moved/notes"), "x\n");
    expect(await print()).not.toBe(before);
    await rm(inGit("moved"), { recursive: true });
    for (const path of [
      ...["notes.md", "hooks/pre-commit", "info/plan.md", "objects/work.md", "worktrees/plan.md"],
      ...["refs/plan.md", "refs/heads/plan.md", "HEAD.lock", "refs/heads/mine.lock"],
    ]) {
      await mkdir(dirname(inGit(path)), { recursive: true });
      await writeFile(inGit(path), "mine\n");
      expect(await look()).toBe(theirs(`.git/${path}`));
      await rm(inGit(path));
    }
    await writeFile(inGit("logs/plan.md"), "mine\n");
    expect(await look()).toBe(odd("its history was changed"));
    await rm(inGit("logs/plan.md"));
    expect(await look()).toBeNull();
  });

  it("is kept for a work tree made in its git folder, and one beside it is named too", async () => {
    git("worktree", "add", "-q", "-b", "wt", inGit("my-tree"));
    expect(await look()).toBe(`${theirs(".git/my-tree")}, and ${within(".git/my-tree")}`);
    git("worktree", "remove", inGit("my-tree"));
    git("branch", "-qD", "wt");
    const beside = join(run.dir, "beside");
    git("worktree", "add", "-q", "--detach", beside);
    git("config", "user.name", "Me");
    expect(await look()).toBe(`${odd("its git settings were changed")}, and ${needs(beside)}`);
  });

  it("holds nothing with all that git itself puts there", async () => {
    await commitFiles(run.clone.dir, [
      ["a.md", "a\n"],
      ["b.md", "b\n"],
    ]);
    git("commit", "-q", "--amend", "-m", "Both");
    git("tag", "one");
    for (const name of ["b", "c"]) git("branch", name);
    await push();
    onGithub(git("rev-parse", "HEAD@{1}"), "refs/heads/amended");
    git("notes", "add", "-m", "x");
    onGithub("refs/notes/commits", "refs/heads/notes");
    git("fetch", "-q", run.origin, "HEAD");
    git("switch", "-q", "b");
    git("merge", "-q", "--no-ff", "-m", "Merge", "HEAD~1");
    git("rebase", "-q", "--force-rebase", "HEAD~1");
    git("reset", "-q", "--hard", "c");
    git("commit-graph", "write", "--reachable");
    git("gc", "-q");
    git("multi-pack-index", "write");
    git("worktree", "add", "-q", join(run.dir, "beside"), "c");
    await rm(join(run.dir, "beside"), { recursive: true });
    git("log", "-g", "--format=%H", "b")
      .split("\n")
      .forEach((one, i) => {
        onGithub(one, `refs/heads/was-${i}`);
      });
    expect(await look()).toBeNull();
  });

  it("is told apart as one that can't be opened, itself or its git folder", async () => {
    await chmod(inGit(""), 0);
    const shut = `1 folder iStack can't open (.git; ${LATER})`;
    expect(await look()).toBe(`${odd("its git folder can't be opened")}, and ${shut}`);
    await chmod(inGit(""), 0o700);
    await chmod(run.clone.dir, 0);
    expect(await look()).toBe(`${odd("it can't be opened")}, and ${LATER}`);
    await chmod(run.clone.dir, 0o700);
    expect(await look()).toBeNull();
  });

  it("says that a yes to one it can't list covers a folder it can't open", async () => {
    await mkdir(join(run.clone.dir, "notes"));
    await put("notes/plan.md");
    git("config", "user.name", "Me");
    await chmod(join(run.clone.dir, "notes"), 0o300);
    const shut = `1 folder iStack can't open (notes; ${LATER})`;
    expect(await look()).toBe(`${odd("its git settings were changed")}, and ${shut}`);
    await chmod(join(run.clone.dir, "notes"), 0o700);
  });

  it("is kept when one of its refs is on a commit that can't be read", async () => {
    const tip = await commitFiles(run.clone.dir, [["a.md", "a\n"]]);
    git("branch", "mine");
    git("reset", "-q", "--hard", "HEAD~1");
    git("reflog", "expire", "--expire=now", "--all");
    await rm(inGit("ORIG_HEAD"));
    expect(await look()).toBe("1 commit");
    const object = inGit(`objects/${tip.slice(0, 2)}/${tip.slice(2)}`);
    await rm(object);
    expect(await look()).toBe(odd("its commits can't be read"));
  });

  it("is kept when only a ref with a bad name, which git passes over, names a commit", async () => {
    const tip = await commitFiles(run.clone.dir, [["a.md", "a\n"]]);
    git("reset", "-q", "--hard", "HEAD~1");
    git("reflog", "expire", "--expire=now", "--all");
    await rm(inGit("ORIG_HEAD"));
    expect(await look()).toBeNull();
    await writeFile(inGit("refs/heads/a..b"), `${tip}\n`);
    expect(await look()).toBe(odd("not all of its commits can be read"));
  });

  // root may look into it, so for root git says nothing.
  it.skipIf(process.getuid?.() === 0)(
    "is kept when git passes over a folder whose name it says so that iStack can't tell which",
    async () => {
      const folder = join(run.clone.dir, "it's 'x'\ny");
      await mkdir(folder);
      await chmod(folder, 0);
      expect(await look()).toMatch(
        /^work iStack can't list, because git can't read all of it, and 1 folder/,
      );
      await chmod(folder, 0o700);
    },
  );

  it("runs nothing of its own, and is kept", async () => {
    const ran = join(run.dir, "ran");
    const config = `[core]\n\tfsmonitor = "touch ${ran}"\n[alias]\n\tx = "!touch ${ran}"\n`;
    await writeFile(inGit("config"), config);
    expect(await look()).toBe(odd("its git settings were changed"));
    expect(existsSync(ran)).toBe(false);
    const before = await print();
    expect(await print()).toBe(before);
    await put("README.md", "changed\n");
    expect(await print()).not.toBe(before);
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

  it("is kept when git may not read all of its git folder, and would say nothing of it", async () => {
    await commitFiles(run.clone.dir, [["a.md", "a\n"]]);
    const object = git("rev-parse", "HEAD");
    const shut = `, and 1 folder iStack can't open (.git/logs; ${LATER})`;
    const parts = [
      ["logs", 0o700, shut],
      [`objects/${object.slice(0, 2)}/${object.slice(2)}`, 0o400, ""],
    ] as const;
    git("reset", "-q", "--hard", "HEAD~");
    for (const [name, mode, more] of parts) {
      await chmod(join(run.clone.dir, ".git", name), 0);
      expect(await look()).toBe(`${odd("not all of its git folder can be read")}${more}`);
      await chmod(join(run.clone.dir, ".git", name), mode);
    }
    expect(await look()).toBe("1 commit");
  });

  it("in whose place is a link holds nothing: the link goes, what it names stays", async () => {
    await rm(run.clone.dir, { recursive: true });
    await symlink(run.machine, run.clone.dir);
    expect(await look()).toBeNull();
  });
});

describe("the work a ticket's tries saved", HEAVY, () => {
  const saved = () =>
    unsavedInMirror({ places: places(), attempt: run.attempt, env: process.env, prs: [PR] });

  it("is only in the mirror until GitHub has it", async () => {
    expect(await saved()).toBeNull();
    await commitFiles(run.clone.dir, [["a.md", "a\n"]]);
    await put("rest.md");
    await saveWork(run.clone, run.attempt, process.env);
    const first = await saved();
    expect(first?.what).toBe("2 commits");
    expect(await saved()).toEqual(first);
    const ref = "refs/istack/saved/7-1";
    gitIn(run.origin, "fetch", "-q", run.clone.mirror, `+${ref}:refs/pull/${PR}/head`);
    expect(await saved()).toBeNull();
  });
});

describe("what is at a new run's path", HEAVY, () => {
  const room = () =>
    makeRoom(
      { ...places(), workDir: join(run.dir, "work") },
      { ...run.attempt, fix_pr: null },
      process.env,
    );
  const names = () => readdir(join(run.dir, "work"));

  it("goes when it holds nothing, or is a link", async () => {
    expect(await room()).toBeNull();
    expect(await names()).toEqual([]);
    expect(await room()).toBeNull();
    await symlink(run.machine, run.clone.dir);
    expect(await room()).toBeNull();
    expect(await names()).toEqual([]);
    expect(existsSync(run.machine)).toBe(true);
  });

  it("is moved aside, whole, when it holds something, or iStack can't tell", async () => {
    await put("plan.md");
    expect(await room()).toMatch(
      /holds 1 changed or new file \(plan\.md\)\. It is kept: \/.*\/run\./,
    );
    const [kept = ""] = await names();
    expect(kept).toMatch(/^run\.kept-[0-9a-f-]{36}$/);
    expect(existsSync(join(run.dir, "work", kept, "plan.md"))).toBe(true);
    await rename(join(run.dir, "work", kept), run.clone.dir);
    await rm(join(run.clone.dir, "plan.md"));
    await rename(run.origin, `${run.origin}.away`);
    expect(await room()).toMatch(/holds what iStack couldn't check/);
    expect(await names()).toHaveLength(1);
  });

  it("is looked at once more under another name, and kept when something was saved in it since", async () => {
    let looks = 0;
    const work = join(run.dir, "work");
    const remote = () => {
      looks += 1;
      // A file that was saved after the first look had listed them, and before the copy had another name.
      if (looks === 2) writeFileSync(join(work, readdirSync(work)[0] ?? "", "late.md"), "mine\n");
      return run.origin;
    };
    const said = await makeRoom(
      { ...places(), remote, workDir: work },
      { ...run.attempt, fix_pr: null },
      process.env,
    );
    expect(said).toMatch(/holds something that was only just put in it\. It is kept: /);
    const [kept = "", ...more] = await names();
    expect([kept, more]).toEqual([expect.stringMatching(/^run\.kept-/), []]);
    expect(existsSync(join(work, kept, "late.md"))).toBe(true);
  });

  it("stays where it is while iStack can't tell, for a run that is taken over and tried again", async () => {
    await rename(run.origin, `${run.origin}.away`);
    const { attempt } = run;
    const again = () =>
      makeRoom({ ...places(), workDir: join(run.dir, "work") }, attempt, process.env, true);
    await expect(again()).rejects.toThrow();
    expect(await names()).toEqual(["run"]);
    await rename(`${run.origin}.away`, run.origin);
    expect([await again(), await names()]).toEqual([null, []]);
  });

  const takenOver = () =>
    makeRoom({ ...places(), workDir: join(run.dir, "work") }, run.attempt, process.env, true);
  /** Has the copy be a clone whose engine was killed: it has what git keeps, and no file yet. */
  async function halfMade() {
    await rm(run.clone.dir, { recursive: true });
    const how = ["clone", "--quiet", "--no-local", "--no-checkout", "--single-branch"];
    gitIn(run.dir, ...how, run.clone.mirror, run.clone.dir);
    await put(".git/index.lock", "");
  }

  it("goes when the engine that made it was killed before it was whole, and that run is taken over", async () => {
    await halfMade();
    expect(await takenOver()).toBeNull();
    expect(await names()).toEqual([]);
    await mkdir(run.clone.dir); // before git had even begun
    expect(await takenOver()).toBeNull();
    expect(await names()).toEqual([]);
  });

  const lose = (name: string) => rm(join(run.clone.dir, name), { recursive: true });
  it.each<[string, () => unknown]>([
    ["a file of the user's", () => put("by-hand.md")],
    ["the user's commit", () => git("commit", "--allow-empty", "-qm", "Mine")],
    [
      "the user's commit, which git then packed",
      () => {
        git("commit", "--allow-empty", "-qm", "Mine");
        git("gc", "--quiet");
      },
    ],
    [
      "a commit that only its id tells of",
      async () => {
        git("commit-tree", "-m", "Mine", "HEAD^{tree}");
        await lose(".git/logs");
      },
    ],
    [
      "a commit that only a pack has",
      async () => {
        const mine = git("commit-tree", "-m", "Mine", "HEAD^{tree}");
        git("repack", "-qadk");
        expect(git("cat-file", "-t", mine)).toBe("commit");
        await writeFile(join(run.clone.dir, ".git/config"), "");
        await lose(".git/HEAD");
      },
    ],
    ["a hook", () => put(".git/hooks/pre-push", "mine\n")],
    ["a git folder not all of which can be read", () => chmod(join(run.clone.dir, ".git/refs"), 0)],
    [
      "a link for a git folder",
      async () => {
        await rename(join(run.clone.dir, ".git"), join(run.dir, "elsewhere"));
        await symlink(join(run.dir, "elsewhere"), join(run.clone.dir, ".git"));
      },
    ],
  ])("stays when it was half made and then got %s", async (_, change) => {
    await halfMade();
    await lose(".git/index.lock");
    await change();
    expect(await takenOver()).toContain("which holds work iStack can't list");
    const [aside = "", ...more] = await names();
    expect([aside, more]).toEqual([expect.stringMatching(/^run\.kept-/), []]);
    await chmod(join(run.dir, "work", aside, ".git/refs"), 0o700).catch(() => {}); // for afterEach
  });

  it.each<[string, () => unknown]>([
    ["its git settings were changed", () => git("config", "user.name", "Me")],
    ["not all of its git folder can be read", () => chmod(join(run.clone.dir, ".git/info"), 0)],
    ["its git folder was changed", () => put(".git/shallow", `${run.clone.base}\n`)],
  ])("stays when someone worked in it and %s, and that run is taken over", async (why, change) => {
    await put("by-hand.md");
    await change();
    expect(await takenOver()).toContain(`which holds work iStack can't list, because ${why}`);
    const [aside = ""] = await names();
    await chmod(join(run.dir, "work", aside, ".git/info"), 0o700);
    expect(existsSync(join(run.dir, "work", aside, "by-hand.md"))).toBe(true);
  });
});
