// The rules of a save (saveWork, isolation.ts; left-out.ts) and of going on from it, one by one: what stands,
// what goes, what is left out and how that is said. The real adapter on real git, with a `claude` that does
// what each test says.
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ASKS,
  type CantDoWorld,
  COMMITS,
  cantDoWorld,
  ends,
  HANGS,
  KEY,
  OUT_OF_MONEY,
  WORK,
} from "../../test-support/cant-do-world.ts";
import { faultyGit } from "../../test-support/faulty-git.ts";

const TOKEN = `ghp_${"c".repeat(36)}`; // GitHub's shape, made up
const wait = { timeout: 10_000, interval: 20 };
/** Shell that waits for the test to make the file `go`. */
const UNTIL = `echo > "$here/waits"; while [ ! -e "$here/go" ]; do sleep 0.02; done\n`;

let x: CantDoWorld;
beforeEach(async () => {
  x = await cantDoWorld();
});
afterEach(() => x.close());

const savedBy = (attempt = 1) => x.read((store) => store.savedBy({ ...KEY, attempt }));
const refs = () => x.inMirror("for-each-ref", "--format=%(refname)", "refs/istack/saved");
const log = async (attempt = 1) => readFile(x.attempts()[attempt - 1]?.log as string, "utf8");
const there = (name: string) => expect.poll(() => existsSync(x.file(name)), wait).toBe(true);
/** The next run, and what it finds: its files but git's, what isn't committed, and its commits. */
async function finds() {
  await x.run(`{ git ls-files -co --exclude-standard; echo --; git status --porcelain -uall; echo --
git log --format=%s; } > "$here/seen"\n${ends()}`);
  const [files, open, commits] = (await readFile(x.file("seen"), "utf8")).split("--\n");
  return { files: files?.split("\n") ?? [], open, commits: commits?.match(/Its work/g)?.length };
}
/** All the user and the next run are told, with everything written down of the runs so far. */
const everythingSaid = async () => {
  const runs = x.attempts().map(({ attempt }) => log(attempt));
  const db = await readFile(x.file("conductor.db"), "latin1");
  const why = (await x.shown()).again?.why ?? "";
  return { why, all: [why, db, ...(await Promise.all(runs))].join("\n") };
};

describe("what was saved of a run while it worked", () => {
  /** A run with its first commit saved, which then does `script`. */
  const savedThen = async (script: string) => {
    await x.start(`${WORK}${UNTIL}${script}`);
    await there("waits");
    const saved = await x.runner.saveNow(KEY);
    expect(saved?.saved).toBeTruthy();
    await writeFile(x.file("go"), "");
    await x.runner.idle();
    return saved;
  };

  it("stands when its last save is refused, and the next run goes on from it", async () => {
    const saved = await savedThen(`git config foo.bar x\n${OUT_OF_MONEY}`);
    const lost = "its clone's git config was changed";
    expect(savedBy()).toMatchObject({ saved: saved?.saved, further: true, lost });
    expect((await x.shown()).again?.why).toContain(
      "What it had committed is saved for the next try. The rest couldn't be saved",
    );
    const { files, commits } = await finds();
    expect([files.includes("committed.txt"), commits]).toEqual([true, 1]);
  });

  it("goes once the run hands its work in", async () => {
    await savedThen(`${ASKS}${ends()}`);
    expect(x.attempts()[0]?.outcome).toBe("pr");
    expect([savedBy(), refs()]).toEqual([undefined, ""]);
  });

  it("is nothing when its git folder was changed as it was read", async () => {
    await x.start(`${WORK}${HANGS}`);
    await there("hanging");
    const config = `${x.attempts()[0]?.worktree}/.git/config`;
    faultyGit(x.w.bin).after("saving-7-1 .*incoming/7-1", `echo '[a]' >> '${config}'`);
    expect(await x.runner.saveNow(KEY)).toBeNull();
    expect(refs()).toBe("");
    expect(await log()).toContain("while it goes on: its clone's git config was changed");
  });

  it("is never less than what the run went on from, though it did nothing yet", async () => {
    await x.run(`${WORK}${OUT_OF_MONEY}`);
    await x.start(HANGS);
    await there("hanging");
    expect(await x.runner.saveNow(KEY)).toBeNull();
    await rm(x.attempts()[1]?.worktree as string, { recursive: true });
    await x.runner.stopRun(KEY);
    await x.runner.idle();
    expect((await finds()).open).toBe("?? uncommitted.txt\n");
  });
});

describe("the run after one that added nothing of its own", () => {
  it.each([
    ["committed what it found", COMMITS, ["committed.txt", "uncommitted.txt"], "", 2],
    [
      "took all of it back",
      "git reset -q --hard HEAD~1; rm -f uncommitted.txt\n",
      [],
      "",
      undefined,
    ],
  ])("goes on from how that left it: it %s", async (_how, does, has, open, commits) => {
    await x.run(`${WORK}${OUT_OF_MONEY}`);
    await x.run(`${does}${OUT_OF_MONEY}`);
    expect(savedBy(2)).toMatchObject({ further: false, wentOn: true });
    const found = await finds();
    expect(found.files.filter((name) => /committed/.test(name))).toEqual(has);
    expect([found.open, found.commits]).toEqual([open, commits]);
  });
});

describe("work whose ticket's text changed", () => {
  const SAYS = "this work was made for the earlier one";

  it("is still said to be for the earlier one after a run that died in between", async () => {
    await x.run(`${WORK}${OUT_OF_MONEY}`);
    x.github.issue = { ...x.github.issue, body: "Another thing altogether." };
    await expect(x.run(ends())).rejects.toThrow("the issue changed since you approved it");
    await x.run(`echo more > more.txt\nkill -KILL $$\n`);
    await x.run(OUT_OF_MONEY);
    expect((await x.brief()).replace(/\s+/g, " ")).toContain(SAYS);
  });
});

describe("work that can only be given as a tag", () => {
  it("is to be done again by hand when the branch has moved on since, and no file taken whole", async () => {
    await x.run(`${WORK}ln -s committed.txt way\n${COMMITS}${OUT_OF_MONEY}`);
    await x.run(OUT_OF_MONEY);
    const TAKE = "`git restore --source=saved-work -- <path>` takes a file from it.";
    const told = async () => (await x.brief()).replace(/\s+/g, " ");
    expect(await told()).toContain("It is the tag `saved-work`");
    expect(await told()).toContain(TAKE);
    x.merges("AGENTS.md", "# AGENTS.md\nNew rules.\n");
    await x.run(OUT_OF_MONEY);
    expect(await told()).toContain(
      "Its files are older than this branch, which has moved on since: make only the changes that diff shows, by hand, and never take a whole file from the tag",
    );
    expect(await told()).not.toContain(TAKE);
  });
});

describe("a name that holds what looks like a secret", () => {
  it.each([
    ["a file's", `echo a > ${TOKEN}.txt\n`, "but for a file (it holds something that looks like"],
    ["a file's, that git's own folder could have", `mkdir ${TOKEN}; echo a > ${TOKEN}/git~1\n`, ""],
    ["a folder's with a repository in it", `git init -q ${TOKEN}; echo a > ${TOKEN}/a.txt\n`, ""],
  ])("is never written down: %s", async (_whose, does, words) => {
    await x.run(`${WORK}${does}${OUT_OF_MONEY}`);
    expect(x.saved()).toContain("uncommitted.txt");
    expect(savedBy()?.left).toMatchObject([{ path: null }]);
    const { why, all } = await everythingSaid();
    expect(why).toContain(words);
    expect(all).not.toContain(TOKEN);
    await finds();
    expect(await x.brief()).not.toContain(TOKEN);
  });

  it("isn't either as a package's folder that the branch has", async () => {
    await x.run(`mkdir -p node_modules/${TOKEN}; echo a > node_modules/${TOKEN}/a.js; ls
git add -f . && git -c user.name=w -c user.email=w@example.com commit -qm 'Its work'
echo b > node_modules/${TOKEN}/a.js\n${OUT_OF_MONEY}`);
    expect((await everythingSaid()).all).not.toContain(TOKEN);
  });
});

describe("what a save leaves out", () => {
  it("is a file behind a folder that is a link now, which went, and never what the link leads to", async () => {
    x.merges("page.txt", "at first\n");
    await x.run(`mkdir docs && mv page.txt docs/page.txt\n${COMMITS}mv docs real && ln -s real docs
echo changed > real/page.txt; echo rest > uncommitted.txt\n${OUT_OF_MONEY}`);
    expect(savedBy()).toMatchObject({ lost: null, left: [{ path: "docs", why: "link" }] });
    expect(x.saved()).toEqual(expect.arrayContaining(["real/page.txt", "uncommitted.txt"]));
    expect(x.saved()).not.toContain("docs/page.txt");
  });

  it.each([
    [".gitattributes", `{ head -c 5000 /dev/zero | tr '\\0' a; echo ' text'; } > .gitattributes\n`],
    [".gitmodules", `printf '[submodule "x"]\\n\\tpath = x\\n\\turl = -u./x\\n' > .gitmodules\n`],
  ])("is a %s that git refuses, and all else is saved", async (path, does) => {
    await x.run(`${WORK}${does}${OUT_OF_MONEY}`);
    expect(savedBy()).toMatchObject({ lost: null, left: [{ path, why: "rules" }] });
    expect(savedBy()?.kept).toBeUndefined();
    expect(x.saved()).toContain("uncommitted.txt");
    expect((await x.shown()).again?.why).toContain(`but for ${path} (git refuses it as it is)`);
  });

  it("is no rule file of git's for a failure that has nothing to do with it", async () => {
    faultyGit(x.w.bin).failsOnce("commit-tree");
    await x.run(`${WORK}echo '* text=auto' > .gitattributes\n${OUT_OF_MONEY}`);
    expect(savedBy()).toMatchObject({ kept: true });
    await x.runner.recover();
    expect(savedBy()).toMatchObject({ lost: null });
    expect(x.saved()).toContain(".gitattributes");
  });

  it("is named whole, however many there are", async () => {
    // Of odd and even lengths, so that some of the pieces that what `find` says comes in end in half an é.
    const inner = `i=400; while [ $i -lt 1600 ]; do echo "$i${"é".repeat(120)}/.git"; i=$((i+1)); done |
xargs mkdir -p\n`;
    await x.run(`${WORK}${inner}${OUT_OF_MONEY}`);
    const names = savedBy()?.left?.map(({ path }) => path) ?? [];
    expect(names).toHaveLength(1200);
    expect(names.filter((name) => !/^\d+é{120}$/.test(name ?? ""))).toEqual([]);
  });

  it("is a file the repo ignores, though one that went had its name in another case", async () => {
    x.merges("notes.txt", "at first\n");
    x.merges(".gitignore", "NOTES.txt\n");
    await x.run(`rm notes.txt; echo private > NOTES.txt; echo rest > rest.txt\n${OUT_OF_MONEY}`);
    expect(x.saved().filter((name) => /notes/i.test(name))).toEqual([]);
    expect(x.saved()).toContain("rest.txt");
  });
});
