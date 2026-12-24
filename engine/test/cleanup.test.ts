// The watch that clears this Mac of what iStack made (cleanup.ts), over real runs with real git and a
// pretend `claude` and GitHub: what of a ticket goes once it is over, what stays and is asked about, and
// that a failure, a second engine, a restart or a run that starts meanwhile does no harm.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type CleanupWorld,
  cleanupWorld,
  HOLDS,
  KEY,
  lock,
  REFUSED,
} from "../../test-support/cleanup-world.ts";
import type { GithubStatus, Ticket } from "../src/api.ts";
import { CLOSED_MS, Cleanups } from "../src/conductor/cleanup.ts";

const RUNS = { timeout: 60_000 };
let w: CleanupWorld;
let x: CleanupWorld["x"];
let cleanups: Cleanups;
let logged: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
  w = await cleanupWorld();
  x = w.x;
  cleanups = newCleanups();
});
afterEach(async () => {
  logged.mockRestore();
  await x.close();
});

const newCleanups = () => new Cleanups({ runner: x.runner, temp: w.temp });
const look = () => cleanups.look();
/** Whether the first run's copy has gone, and nothing is asked about it. */
const gone = () => !existsSync(w.copyOf()) && w.kept().length === 0;
const failure = () => x.read((store) => store.cleanupFailure(KEY));
const setGithub = (github: GithubStatus) =>
  x.read((store) => {
    const { state, created_at, updated_at, ...facts } = store.ticket(KEY.repo, 7) as Ticket;
    store.upsert({ ...facts, github }, new Date());
  });
/** Closes the issue on GitHub, this long ago, and has the ticket synced. */
function closed(ago = CLOSED_MS) {
  const closedAt = new Date(Date.now() - ago - 1000).toISOString();
  Object.assign(x.github.issue, { state: "CLOSED", closedAt });
  setGithub("closed");
}
describe("a ticket whose PR has merged", RUNS, () => {
  it("leaves nothing on this Mac, whatever a stopped engine left half done", async () => {
    await w.twoRuns();
    await w.leaveMore();
    expect(w.left()).toEqual(
      expect.arrayContaining(["issue-7-1.log", "issue-7-2.log", "issue-7-2.pr-body.md"]),
    );
    expect(w.refs()).toEqual(["refs/istack/incoming/7-1", "refs/istack/saved/7-1"]);
    w.merged();
    await look();
    expect(w.left()).toEqual([]);
    expect(x.read((store) => store.savedBy({ ...KEY, attempt: 1 }))).toBeUndefined();
    expect([failure(), w.kept(), logged.mock.calls]).toEqual([undefined, [], []]);
  });

  it("loses nothing before that: not its saved work, nor its logs", async () => {
    await w.twoRuns();
    const before = w.left();
    await look();
    expect(w.left()).toEqual(before);
    expect(before).toContain("refs/istack/saved/7-1");
  });

  it("takes nothing of another ticket's, or of the user's, with it", async () => {
    await w.twoRuns();
    const theirs = [
      ...["issue-70-1.log", "issue-7-1-notes.txt", "notes.txt"].map((name) =>
        join(dirname(w.logOf()), name),
      ),
      ...[
        join(dirname(w.copyOf()), "mine/file.txt"),
        join(w.copyOf(9), "file.txt"),
        x.file("work/x.txt"),
      ],
    ];
    for (const path of theirs) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, "mine\n");
    }
    x.inMirror("update-ref", "refs/istack/saved/70-1", "refs/heads/main");
    w.merged();
    await look();
    expect(theirs.filter((path) => !existsSync(path))).toEqual([]);
    expect(w.refs()).toEqual(["refs/istack/saved/70-1"]);
    expect(existsSync(w.logOf())).toBe(false);
  });
});

describe("a ticket whose issue is closed", RUNS, () => {
  beforeEach(() => w.outOfMoney());
  const saved = () => w.refs().includes("refs/istack/saved/7-1");

  it("keeps all it has for a day, then it goes", async () => {
    await x.run("exit 1\n");
    closed(CLOSED_MS - 60_000);
    await look();
    expect(saved()).toBe(true);
    closed();
    await look(); // GitHub was asked just now
    expect(saved()).toBe(true);
    await newCleanups().look();
    expect(w.left()).toEqual([]);
  });

  it("isn't over when it was reopened, only lost its label, or GitHub can't be asked", async () => {
    closed();
    Object.assign(x.github.issue, { state: "OPEN" });
    await look();
    setGithub("unlabelled");
    await newCleanups().look();
    closed();
    x.github.fails = async () => Promise.reject(new Error("error connecting to api.github.com"));
    await newCleanups().look();
    expect(saved()).toBe(true);
  });

  it("is over at once when it was deleted", async () => {
    setGithub("gone");
    x.github.fails = async (args) => {
      if (args[1] === "view") throw new Error("GraphQL: Could not resolve to an issue");
    };
    await look();
    expect(w.left()).toEqual([]);
  });

  it("keeps the log that its ticket still shows", async () => {
    await x.run("exit 1\n");
    await x.run("exit 1\n");
    await x.run("exit 1\n");
    const shown = (await x.shown()).last_try?.log as string;
    expect(shown).toMatch(/issue-7-\d\.log$/);
    closed();
    await look();
    expect(w.left()).toEqual([shown.split("/").at(-1)]);
    const calls = x.calls.length;
    await look();
    expect(x.calls.length).toBe(calls); // and nothing is left to ask GitHub about
  });

  it("keeps its saved work for a run that starts while GitHub is asked", async () => {
    closed();
    x.github.fails = async () => {
      Object.assign(x.github.issue, { state: "OPEN" });
      setGithub("open");
      Object.assign(x.github.issue, { state: "CLOSED" });
    };
    await look();
    expect(saved()).toBe(true);
    expect(x.read((store) => store.savedBy({ ...KEY, attempt: 1 }))).toBeDefined();
  });
});

describe("a copy that holds something nowhere else", RUNS, () => {
  const one = { attempt: 1, what: HOLDS, choice: null };
  beforeEach(async () => {
    expect((await x.run(REFUSED)).outcome).toBe("failed");
    expect(existsSync(w.copyOf())).toBe(true);
  });

  it("is asked about once, as its run ends, and stays through the merge", async () => {
    expect(w.kept()).toEqual([one]);
    await look();
    merged7();
    await look();
    await newCleanups().look();
    expect(w.kept()).toEqual([one]);
    expect(await readFile(join(w.copyOf(), "leak.txt"), "utf8")).toMatch(/^token/);
    expect(existsSync(w.logOf())).toBe(false); // all else went
  });

  it("stays for good when the user keeps it, and isn't asked about again", async () => {
    expect(w.answer("keep")).toBe(true);
    merged7();
    await writeFile(join(w.copyOf(), "more.txt"), "more\n");
    await look();
    expect(w.kept()).toEqual([{ ...one, choice: "keep" }]);
    await rm(join(w.copyOf(), "more.txt"));
    x.read((store) => store.askAboutCopy({ ...KEY, attempt: 1 }, "2 commits")); // as they answered
    expect(w.kept()).toEqual([{ ...one, choice: "keep" }]);
    onGithub();
    await newCleanups().look();
    expect(existsSync(w.copyOf())).toBe(true); // also once it holds nothing
    expect(w.answer("delete")).toBe(false);
  });

  it("goes when the user gives it up", async () => {
    expect(w.answer("delete")).toBe(true);
    await look();
    expect(gone()).toBe(true);
  });

  it("is asked about again when it isn't what the user gave up any more", async () => {
    expect(w.answer("delete", "2 commits")).toBe(false); // what the window showed was out of date
    w.answer("delete");
    await writeFile(join(w.copyOf(), "more.txt"), "more\n");
    await look();
    expect(existsSync(w.copyOf())).toBe(true);
    const what = "1 commit and 1 changed or new file (more.txt)";
    expect(w.kept()).toEqual([{ ...one, what }]);
    w.answer("delete", what);
    await look();
    expect(existsSync(w.copyOf())).toBe(false);
  });

  it("goes by itself, unasked, once GitHub has it and its ticket is over", async () => {
    onGithub();
    merged7();
    await look();
    expect(gone()).toBe(true);
  });

  it("holds an earlier try's saved work too, before and after that goes, so a yes stands", async () => {
    await w.outOfMoney();
    expect((await x.run(REFUSED)).outcome).toBe("failed");
    const what = "3 commits";
    expect(w.kept()).toEqual([one, { ...one, attempt: 3, what }]);
    merged7();
    await look();
    expect(w.refs()).toEqual([]);
    x.read((store) => store.answerCopy({ ...KEY, attempt: 3 }, what, "delete"));
    await look();
    expect(existsSync(w.copyOf(3))).toBe(false);
  });

  it("that can't be deleted is told on the ticket, while the rest of the ticket's goes", async () => {
    await x.run(REFUSED);
    w.answer("delete");
    merged7();
    const unlock = lock(join(w.copyOf(), ".git"));
    await look();
    const [gone = ""] = readdirSync(dirname(w.copyOf()));
    unlock(join(dirname(w.copyOf()), gone, ".git"));
    expect(failure()).toMatch(/^couldn't delete .*issue-7-1/);
    expect(existsSync(w.logOf())).toBe(false);
  });

  it("is forgotten once the user deleted it by hand", async () => {
    await rm(w.copyOf(), { recursive: true });
    await look();
    expect(w.kept()).toEqual([]);
  });

  /** The user pushed what the copy holds themselves. */
  function onGithub() {
    execFileSync("git", ["-C", w.copyOf(), "push", "-q", x.w.origin, "HEAD:refs/heads/by-hand"]);
    x.inMirror("fetch", "-q", x.w.origin, "+refs/heads/by-hand:refs/heads/by-hand");
  }

  /** Merged as by the user's own hand: its state goes there from wherever it is. */
  function merged7() {
    x.read((store) => {
      store.setState(
        KEY.repo,
        7,
        store.ticket(KEY.repo, 7)?.state === "approved" ? "awaiting_approval" : "needs_user",
        new Date(),
      );
      store.setState(KEY.repo, 7, "in_review", new Date());
    });
    w.merged();
  }
});

describe("a copy an ended run left", RUNS, () => {
  /** The copy of a run that ended well, back as if the engine had been killed before it deleted it. */
  async function leftCopy(attempt = 1) {
    execFileSync("git", ["clone", "-q", x.w.origin, w.copyOf(attempt)]);
    execFileSync("git", ["-C", w.copyOf(attempt), "remote", "remove", "origin"]);
    const config = join(w.copyOf(attempt), ".git/config");
    await writeFile(config, "[core]\n\tbare = false\n");
  }

  it("goes at once when it holds nothing, also while its ticket goes on", async () => {
    await w.twoRuns();
    await leftCopy();
    await look();
    expect(gone()).toBe(true);
  });

  it("stays, unasked, while GitHub can't be asked", async () => {
    await w.twoRuns();
    await leftCopy();
    await rm(x.mirror, { recursive: true });
    x.github.fails = async () => Promise.reject(new Error("error connecting to api.github.com"));
    await look();
    expect(existsSync(w.copyOf())).toBe(true);
    expect(w.kept()).toEqual([]);
    expect(logged.mock.calls.join()).toMatch(/couldn't check .*issue-7-1, so it stays/);
  });

  it("goes as a link when an agent put one in its place, and what that names stays", async () => {
    await w.twoRuns();
    await mkdir(x.file("theirs"));
    await writeFile(x.file("theirs/file.txt"), "mine\n");
    await symlink(x.file("theirs"), w.copyOf());
    w.merged();
    await look();
    expect(existsSync(w.copyOf())).toBe(false);
    expect(await readdir(x.file("theirs"))).toEqual(["file.txt"]);
  });

  it("stays while its run goes on, whatever its ticket is", async () => {
    await w.twoRuns();
    await leftCopy();
    const db = new DatabaseSync(x.file("conductor.db"));
    db.exec("UPDATE attempts SET ended_at = NULL WHERE attempt = 1");
    db.close();
    w.merged();
    await look();
    expect(existsSync(w.copyOf())).toBe(true);
    expect(existsSync(w.logOf(2))).toBe(true); // nor does anything else of the ticket go
  });
});

describe("a delete that fails", RUNS, () => {
  it("is told on the ticket and doesn't stop the rest, and is tried again an hour later", async () => {
    await w.twoRuns();
    await w.leaveMore();
    w.merged();
    const stuck = w.logOf().replace(/log$/, "tmp");
    const unlock = lock(stuck);
    try {
      await look();
      expect(existsSync(stuck)).toBe(true);
      expect(w.refs()).toEqual([]);
      expect(existsSync(w.logOf(2))).toBe(false);
      expect(failure()).toMatch(/^couldn't delete .*issue-7-1\.tmp: /);
    } finally {
      unlock();
    }
    await look();
    expect(existsSync(stuck)).toBe(true); // not yet
    vi.spyOn(x.runner, "now").mockReturnValue(new Date(Date.now() + 61 * 60_000));
    await look();
    expect([existsSync(stuck), failure()]).toEqual([false, undefined]);
  });
});

describe("two engines", RUNS, () => {
  it("clean up at once without a failure, or a question about what the other deleted", async () => {
    await w.twoRuns();
    await w.leaveMore();
    w.merged();
    await Promise.all([look(), newCleanups().look(), newCleanups().look()]);
    expect(w.left()).toEqual([]);
    expect([failure(), w.kept(), logged.mock.calls]).toEqual([undefined, [], []]);
  });

  it("delete nothing once stopped", async () => {
    await w.twoRuns();
    w.merged();
    await cleanups.stop();
    await look();
    expect(existsSync(w.logOf())).toBe(true);
  });
});
