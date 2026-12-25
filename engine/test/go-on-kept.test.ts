// A save that fails for a reason that isn't in the work, a full disk or what a power loss left, costs nothing:
// the run's clone is kept, the user is told where, and iStack tries again until it is saved. The real adapter
// on real git, which goes wrong when a test says so.
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { cloudWorld } from "../../test-support/cloud-world.ts";
import { faultyGit } from "../../test-support/faulty-git.ts";
import { asLeftByADeadEngine, sqlOn } from "../../test-support/one-owner-world.ts";
import type { Attempt } from "../src/api.ts";
import { Cleanups } from "../src/conductor/cleanup.ts";
import { cleanLeftovers, findLeftovers } from "../src/conductor/leftovers.ts";
import { Runner } from "../src/conductor/run.ts";

const wait = { timeout: 10_000, interval: 20 };
/** Each of these is several whole runs, or hundreds of commits. */
const FLOW = { timeout: 60_000 };
const RUN = { ...KEY, attempt: 1 };
/** What git does to make a commit of a run's uncommitted files, and to give a save its name. */
const [REST, NAME] = ["commit-tree", "refs/istack/saved/7-1:"];
const GONE = `owner_pid = ${2 ** 30}, owner_started = 'long ago'`;

let x: CantDoWorld;
let git: ReturnType<typeof faultyGit>;
beforeEach(async () => {
  x = await cantDoWorld();
  git = faultyGit(x.w.bin);
});
afterEach(() => {
  vi.restoreAllMocks();
  return x.close();
});

const first = () => x.attempts()[0] as Attempt;
const saved = () => x.read((store) => store.savedBy(RUN));
const said = async () => (await x.shown()).again?.why ?? "";
const log = () => readFile(first().log, "utf8");
const sql = (text: string) => sqlOn(x.file("conductor.db"), text);
const hanging = async (script: string) => {
  await x.start(`${script}${HANGS}`);
  await expect.poll(() => existsSync(x.file("hanging")), wait).toBe(true);
};

/** The clean-up's look at everything, with a temp folder of the test's own. */
async function cleanUp() {
  const temp = x.file("temp");
  await mkdir(temp, { recursive: true });
  await new Cleanups({ runner: x.runner, temp }).look();
  return temp;
}
const MERGED = "UPDATE tickets SET state = 'merged', github = 'closed'";

/** The first run over, with nothing of its work saved. */
async function kept() {
  git.fails(NAME);
  await x.run(`${WORK}${OUT_OF_MONEY}`);
  expect(saved()).toMatchObject({ saved: null, kept: true });
  return first();
}
const isSaved = () => {
  expect(x.saved()).toEqual(expect.arrayContaining(["committed.txt", "uncommitted.txt"]));
  expect(saved()).toMatchObject({ lost: null, further: true });
  expect(saved()?.kept).toBeUndefined();
  expect(existsSync(first().worktree)).toBe(false);
};

/** Its folder is all there is of what was refused: that is the user's to say, not iStack's to delete. */
const isAsked = () => {
  expect(existsSync(first().worktree)).toBe(true);
  expect(x.read((store) => store.keptCopies(KEY))).toMatchObject([{ attempt: 1, choice: null }]);
};

it.each([
  ["", true],
  [", also when that save is to go", false],
])("clears the lock a power loss left on the save's own ref%s", async (_when, more) => {
  await x.start(
    `${WORK}echo > "$here/hanging"\nwhile [ ! -e "$here/go" ]; do sleep 0.02; done\n${more ? "" : ASKS}${ends()}`,
  );
  await expect.poll(() => existsSync(x.file("hanging")), wait).toBe(true);
  await x.runner.saveNow(KEY);
  const lock = join(x.mirror, "refs/istack/saved/7-1.lock");
  await mkdir(dirname(lock), { recursive: true });
  await writeFile(lock, "");
  await writeFile(x.file("go"), "");
  await x.runner.idle();
  if (more) return isSaved();
  expect(first().outcome).toBe("pr");
  expect(x.inMirror("for-each-ref", "refs/istack/saved")).toBe("");
});

describe("a run whose work couldn't be saved", FLOW, () => {
  it("has its clone kept, which the ticket and the log say, with where, and is saved at the next look", async () => {
    const { worktree } = await kept();
    expect(await readFile(join(worktree, "uncommitted.txt"), "utf8")).toBe("rest\n");
    expect(await said()).toContain(
      `What it had done isn't saved yet: something went wrong on this Mac. Nothing is lost: its folder is kept, ${worktree}, and iStack tries again by itself.`,
    );
    expect(await log()).toContain(`its clone is kept, and iStack tries again: ${worktree}`);
    git.works();
    await x.runner.recover();
    isSaved();
    expect(await said()).toContain("What it had done is saved for the next try.");
    expect(x.failures()).toBe(0);
  });

  it("is tried again less and less often while that still fails, and nothing goes", async () => {
    const { worktree } = await kept();
    const tries = async () => (await log()).match(/its clone is kept/g)?.length;
    await x.runner.recover();
    expect(await tries()).toBe(2);
    await x.runner.recover(); // not due yet
    expect(await tries()).toBe(2);
    expect(existsSync(join(worktree, "uncommitted.txt"))).toBe(true);
  });

  it("waits twice as long after each such try, up to an hour", { timeout: 30_000 }, async () => {
    await kept();
    const start = Date.now();
    let at = 0;
    vi.spyOn(Date, "now").mockImplementation(() => start + at);
    /** Whether it is tried at the engine's look this many seconds after the last. */
    const triedAfter = async (seconds: number) => {
      at += seconds * 1000;
      const before = (await log()).length;
      await x.runner.recover();
      return (await log()).length > before;
    };
    const looks = [0, 59, 1, 119, 1, 239, 1, 480, 960, 1920, 3599, 1, 3599, 1];
    const tried: boolean[] = [];
    for (const seconds of looks) tried.push(await triedAfter(seconds));
    expect(tried).toEqual(
      [1, 0, 1, 0, 1, 0, 1, 1, 1, 1, 0, 1, 0, 1].map((one) => one === 1), // the waits, in order
    );
  });

  it("is saved as its ticket's next run starts, however short the time, which goes on from it", async () => {
    await kept();
    await x.runner.recover(); // in vain, so it wouldn't be due
    git.works();
    await x.run(`cat committed.txt uncommitted.txt > "$here/seen"\n${ends()}`);
    expect(await readFile(x.file("seen"), "utf8")).toBe("half\nrest\n");
    isSaved();
  });

  it("has what it had committed saved all the same, and the rest once it can be", async () => {
    git.fails(REST);
    await x.run(`${WORK}${OUT_OF_MONEY}`);
    expect(x.saved()).not.toContain("uncommitted.txt");
    expect(await said()).toContain("Only what it had committed is saved for the next try so far");
    git.works();
    await x.runner.recover();
    isSaved();
  });

  it("keeps what was saved of it while it worked until then", async () => {
    await hanging(WORK);
    const before = await x.runner.saveNow(KEY);
    git.fails(NAME);
    await x.runner.stopRun(KEY);
    await x.runner.idle();
    expect(saved()).toMatchObject({ saved: before?.saved, further: true, kept: true });
    git.works();
    await x.runner.recover();
    isSaved();
  });

  it("stays kept when its folder can't be looked at, which isn't one that is gone", async () => {
    const { worktree } = await kept();
    git.works();
    const work = join(worktree, "../../..");
    await rename(work, x.file("aside"));
    await writeFile(work, ""); // any look below it fails now
    await x.runner.recover();
    expect(saved()).toMatchObject({ saved: null, kept: true });
    await rm(work);
    await rename(x.file("aside"), work);
    await new Runner(x.runner.deps).recover(); // to which it is due at once
    isSaved();
  });

  it("is let go of when its folder is gone by hand", async () => {
    const { worktree } = await kept();
    await rm(worktree, { recursive: true });
    git.works();
    await x.runner.recover();
    expect(x.read((store) => store.keptClones())).toEqual([]);
    expect(await said()).toContain("What it had done couldn't be saved");
  });

  it("keeps its commits as they are when they couldn't be looked at", async () => {
    git.failsOnce("rev-list --count");
    await x.run(`${WORK}${OUT_OF_MONEY}`);
    expect(saved()).toMatchObject({ saved: null, kept: true });
    await x.runner.recover();
    isSaved();
    expect(x.inMirror("log", "--format=%s", "refs/istack/saved/7-1^").split("\n")[0]).toBe(
      "Its work",
    );
  });

  /** Shell that makes a commit of `tree` alone, git's folder object. */
  const OF_TREE = "git update-ref HEAD $(git commit-tree -p HEAD -m Folders $tree)\n";
  const FILE = `tree=$(printf '100644 blob %s\\tf\\n' $(git hash-object -w AGENTS.md) | git mktree)\n`;
  const deeper = (times: number, folder: string) =>
    `i=0; while [ $i -lt ${times} ]; do tree=$(${folder} | git mktree); i=$((i+1)); done\n`;
  const TEN = `for n in 0 1 2 3 4 5 6 7 8 9; do printf '040000 tree %s\\t%s\\n' $tree $n; done`;

  // Its clone isn't as git made it, so nothing is read there.
  it.each([
    ["its config changed", "git config foo.bar x", "its clone's git config was changed"],
    ["another git folder", "cp -r .git a; rm -rf .git; mv a .git", "its clone's .git was replaced"],
    ["a file git obeys", "echo > .git/shallow", "its clone has .git/shallow"],
    ["a link in it", "ln -s HEAD .git/way", "holds a link or special file"],
  ])("isn't kept when it is refused for good: %s", async (_what, does, lost) => {
    await x.run(`${WORK}${does}\n${OUT_OF_MONEY}`);
    expect(saved()).toMatchObject({ saved: null, lost: expect.stringContaining(lost) });
    expect(saved()?.kept).toBeUndefined();
    isAsked();
  });

  it.each([
    [
      "a submodule",
      `git update-index --add --cacheinfo 160000,$(git rev-parse HEAD),sub
git commit -qm Sub`,
    ],
    ["rules that aren't a file", "mkfifo .gitignore"],
  ])("isn't when what is uncommitted can't be told: %s", async (_what, does) => {
    const me = "export GIT_AUTHOR_NAME=w GIT_AUTHOR_EMAIL=w@example.com";
    const too = "export GIT_COMMITTER_NAME=w GIT_COMMITTER_EMAIL=w@example.com";
    await x.run(`${WORK}${me}\n${too}\n${does}\n${OUT_OF_MONEY}`);
    expect(saved()?.lost).toBeTruthy();
    expect(saved()?.kept).toBeUndefined();
    expect(x.saved()).toContain("committed.txt");
    isAsked();
  });

  it.each([
    ["a secret", `echo 'key = "ghp_${"e".repeat(36)}"' > a.txt; git add -A; git commit -qm Key`],
    ["what GitHub runs", "mkdir .github; echo a > .github/a.yml; git add -A; git commit -qm Runs"],
    [
      "a merge",
      `git switch -qc side HEAD~1; git commit -qm Side --allow-empty; git switch -q -
git merge -q --no-ff -m Merge side`,
    ],
    ["another start", `git update-ref HEAD $(git commit-tree -m Alone HEAD^{tree})`],
    [
      "too many of them",
      `i=0; while [ $i -lt 101 ]; do i=$((i+1))
git update-ref HEAD $(git commit-tree -p HEAD -m "$i" HEAD^{tree}); done`,
    ],
    [
      "more than git can say",
      `head -c 70000000 /dev/zero > big.bin; git add -A; git commit -qm Big`,
    ],
    [
      "too deep a folder",
      `${FILE}${deeper(202, "printf '040000 tree %s\\tf\\n' $tree")}${OF_TREE}`,
    ],
    ["too many paths", `${FILE}${deeper(6, TEN)}${OF_TREE}`],
  ])("isn't when its last commits are refused, and the rest is saved: %s", async (_what, does) => {
    const me = "export GIT_AUTHOR_NAME=w GIT_AUTHOR_EMAIL=w@example.com";
    const too = "export GIT_COMMITTER_NAME=w GIT_COMMITTER_EMAIL=w@example.com";
    await x.run(`${WORK}${me}\n${too}\n${does}\n${OUT_OF_MONEY}`);
    expect(saved()).toMatchObject({
      ...{ lost: null, further: true },
      left: expect.arrayContaining([expect.objectContaining({ commits: expect.any(Number) })]),
    });
    expect(saved()?.kept).toBeUndefined();
    expect(x.saved()).toContain("uncommitted.txt");
    isAsked();
  });

  it("isn't when its branch is back before where it began", async () => {
    x.merges("page.txt", "at first\n");
    await x.run(`echo rest > uncommitted.txt; git reset -q --hard HEAD~1\n${OUT_OF_MONEY}`);
    expect(saved()).toMatchObject({ lost: null, further: true });
    expect(saved()?.kept).toBeUndefined();
    expect(x.saved()).toContain("uncommitted.txt");
  });

  it("isn't when its commits add too much", async () => {
    const big = "head -c 22000000 /dev/urandom > big.bin; git add -A";
    await x.run(`${WORK}${big}\n${COMMITS}${OUT_OF_MONEY}`);
    expect(saved()?.kept).toBeUndefined();
    isAsked();
  });

  it("isn't when git's own check refuses its commits", async () => {
    const rules = "{ head -c 5000 /dev/zero | tr '\\0' a; echo ' text'; } > .gitattributes\n";
    await x.run(`${WORK}${rules}${COMMITS}${OUT_OF_MONEY}`);
    expect(saved()).toMatchObject({ saved: null, lost: expect.stringContaining("fsck error") });
    expect(saved()?.kept).toBeUndefined();
    isAsked();
  });

  it("stays while a clean-up is due, unasked, and goes with all of its work once that is saved", async () => {
    git.fails(REST); // so the work it had committed is saved, and the rest is only in its folder
    await x.run(`${WORK}${OUT_OF_MONEY}`);
    const { worktree, log: logged } = first();
    const asked = () => x.read((store) => [store.keptCopies(KEY), store.keptSaved(KEY)]);
    const refs = () => x.inMirror("for-each-ref", "refs/istack/saved");
    sql(MERGED); // so all that is left of the ticket is due
    const temp = await cleanUp();
    const deps = { runner: x.runner, temp };
    const { items } = await findLeftovers(deps);
    expect(items).toEqual([]);
    await cleanLeftovers(deps, { shown: [], yes: [] });
    expect(await readFile(join(worktree, "uncommitted.txt"), "utf8")).toBe("rest\n");
    expect([asked(), saved()?.kept, refs() !== ""]).toEqual([[[], undefined], true, true]);
    expect(existsSync(logged)).toBe(true); // beside it is what the save goes by
    git.works();
    await x.runner.recover();
    isSaved();
    await cleanUp();
    expect([asked(), saved(), refs()]).toEqual([[[], undefined], undefined, ""]);
    const db = new DatabaseSync(x.file("conductor.db"));
    expect(db.prepare("SELECT * FROM save_points").all()).toEqual([]);
    db.close();
    expect(x.read((store) => store.keptClones())).toEqual([]);
  });
});

describe("a clone another engine kept", () => {
  it("is left to it while it runs, also once the work is merged", async () => {
    const { worktree } = await kept();
    git.works();
    sql(`UPDATE attempts SET owner_pid = ${process.ppid}, owner_started = ''`);
    await x.runner.recover();
    sql(MERGED);
    await cleanUp();
    expect(existsSync(worktree)).toBe(true);
    expect(saved()?.kept).toBe(true);
  });

  it("is saved once that is gone, and its ticket moves on all the same", async () => {
    await kept();
    git.works();
    // As one that died with the run's end recorded and its ticket not moved on.
    sql(`UPDATE attempts SET ${GONE}; UPDATE tickets SET state = 'running'; DELETE FROM starts`);
    await new Runner(x.runner.deps).recover();
    isSaved();
    expect((await x.shown()).state).toBe("approved");
  });

  it("is one engine's alone, and none's while the run hasn't ended", async () => {
    const run = await kept();
    const takes = (pid: number) => x.read((s) => s.takeKept(run, { pid, started: "then" }));
    expect([takes(11), takes(12)]).toEqual([true, false]);
    sql("UPDATE attempts SET ended_at = NULL");
    expect(x.read((store) => store.keptClones())).toEqual([]);
  });
});

describe("a run an engine took over and couldn't finish with", () => {
  /** An engine about to find the run going on, its clone there and its own engine gone. */
  const taken = async () => {
    await kept();
    git.works();
    asLeftByADeadEngine(x.file("conductor.db"), 1);
    return new Runner(x.runner.deps);
  };

  it("is still its own to end", async () => {
    const next = await taken();
    await rename(x.file("runs"), x.file("aside"));
    await writeFile(x.file("runs"), "");
    await expect(next.recover()).rejects.toThrow();
    await rm(x.file("runs"));
    await rename(x.file("aside"), x.file("runs"));
    expect(await next.recover()).toBe(1);
    expect(first().outcome).toBe("orphaned");
    isSaved();
  });

  it("is still its own to move the ticket on for", async () => {
    const next = await taken();
    sql(`CREATE TRIGGER full BEFORE UPDATE ON tickets BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
    await expect(next.recover()).rejects.toThrow("disk full");
    expect([first().outcome, (await x.shown()).state]).toEqual(["orphaned", "running"]);
    sql("DROP TRIGGER full");
    await next.recover();
    expect((await x.shown()).state).toBe("approved");
  });
});

it("is kept here, too, for a run in the cloud, whose work came back as commits", async () => {
  const result = JSON.stringify({ type: "result", subtype: "success", is_error: false });
  const script = `echo half > committed.txt; commit 'Half'; echo rest > uncommitted.txt
echo 'The page is not there.' > "$box/ticket-problem.md"; echo '${result}'`;
  const world = await cloudWorld({ script });
  try {
    const its = faultyGit(world.w.bin);
    its.fails(NAME);
    await world.approve();
    await world.go();
    expect(world.runs()).toHaveLength(1); // it ran there
    const savedThere = () => world.read((store) => store.savedBy(RUN));
    expect(savedThere()).toMatchObject({ saved: null, kept: true });
    its.works();
    await world.runner.recover();
    expect(savedThere()).toMatchObject({ lost: null, further: true });
    const files = ["ls-tree", "-r", "--name-only", "refs/istack/saved/7-1"];
    const mirror = world.file(`mirrors/${KEY.repo}.git`);
    expect(world.git("-C", mirror, ...files).split("\n")).toEqual([
      ...["AGENTS.md", "committed.txt", "package.json", "uncommitted.txt"],
    ]);
    expect(existsSync(world.attempts()[0]?.worktree ?? "")).toBe(false);
  } finally {
    await world.close();
  }
}, 60_000);
