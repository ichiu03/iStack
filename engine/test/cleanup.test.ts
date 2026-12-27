// The watch that clears this Mac of what iStack made (cleanup.ts), over real runs with real git and a
// pretend `claude` and GitHub: what of a ticket goes once it is over, what stays and is asked about, and
// that a failure, a second engine, a restart or a run that starts meanwhile does no harm.
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ASKS, COMMITS, ends } from "../../test-support/cant-do-world.ts";
import {
  type CleanupWorld,
  cleanupWorld,
  HOLDS,
  KEY,
  LATER,
  REFUSED,
} from "../../test-support/cleanup-world.ts";
import { lock } from "../../test-support/lock.ts";
import type { GithubStatus, Ticket } from "../src/api.ts";
import { CLOSED_MS, Cleanups } from "../src/conductor/cleanup.ts";
import { keptFiles } from "../src/conductor/evidence-kept.ts";
import { CLAUDE_TEMP } from "../src/conductor/isolation.ts";
import { placePlaybooks } from "../src/conductor/playbooks.ts";
import { inTurn } from "../src/conductor/turns.ts";
import { endLeft } from "../src/try/left.ts";

vi.mock("../src/try/left.ts", { spy: true });

const RUNS = { timeout: 60_000 };
/** How git makes a merge commit as GitHub does. */
const AS_GITHUB = {
  encoding: "utf8" as const,
  env: {
    ...process.env,
    ...{ GIT_AUTHOR_NAME: "web-flow", GIT_AUTHOR_EMAIL: "noreply@example.com" },
    ...{ GIT_COMMITTER_NAME: "web-flow", GIT_COMMITTER_EMAIL: "noreply@example.com" },
  },
};
/** All of what waitingProofs and keptProofs made is there. */
const [WAITING, KEPT] = [Array(4).fill(true), Array(5).fill(true)];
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
  vi.unstubAllEnvs();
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
/** Merged as by the user's own hand: its state goes there from wherever it is. */
function merged7() {
  x.read((store) => {
    const approved = store.ticket(KEY.repo, 7)?.state === "approved";
    store.setState(KEY.repo, 7, approved ? "awaiting_approval" : "needs_user", new Date());
    store.setState(KEY.repo, 7, "in_review", new Date());
  });
  w.merged();
}
/** Closes the issue on GitHub, this long ago, and has the ticket synced. */
function closed(ago = CLOSED_MS) {
  const closedAt = new Date(Date.now() - ago - 1000).toISOString();
  Object.assign(x.github.issue, { state: "CLOSED", closedAt });
  setGithub("closed");
}
/** In a copy, packages of its own that can't be deleted: nothing the user is asked about. */
const STUCK = "node_modules/stuck";
async function stuck() {
  const at = join(w.copyOf(), STUCK);
  await mkdir(at, { recursive: true });
  await writeFile(join(at, "index.js"), "x\n");
  return lock(at);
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

  it("leaves no copy, unasked, when its commits mention someone, which GitHub gets without", async () => {
    const mentions = COMMITS.replace("Its work", "As @octocat said");
    await x.run(`echo done > done.txt\n${mentions}${ASKS}${ends()}`);
    expect(x.attempts()).toMatchObject([{ outcome: "pr" }]);
    expect([existsSync(w.copyOf()), w.kept()]).toEqual([false, []]);
  });

  it("still has the copy it asked about, when GitHub's merge has the files its commits went back to", async () => {
    const as = "git -c user.name=w -c user.email=w@example.com";
    const tried = `echo x > tried.md\n${COMMITS}${as} revert --no-edit HEAD >&2\ngit reset -q --hard HEAD~2\n`;
    await x.run(`echo done > done.txt\n${COMMITS}${tried}${ASKS}${ends()}`);
    const asked = w.kept();
    expect(asked).toMatchObject([{ what: "2 commits", choice: null }]);
    const git = (...args: string[]) => execFileSync("git", ["-C", x.w.origin, ...args], AS_GITHUB);
    const [main, head] = ["refs/heads/main", `refs/heads/${x.attempts()[0]?.branch}`];
    const merge = ["commit-tree", `${head}^{tree}`, "-p", main, "-p", head, "-m", "Merge it"];
    git("update-ref", main, git(...merge).trim());
    merged7();
    await look();
    expect([w.kept(), existsSync(w.copyOf())]).toEqual([asked, true]);
  });

  it("loses nothing before that: not its saved work, nor its logs", async () => {
    await w.twoRuns();
    const before = w.left();
    await look();
    expect(w.left()).toEqual(before);
    expect(before).toContain("refs/istack/saved/7-1");
  });

  it("keeps the rest while its merge may still be undone, which would bring it back", async () => {
    await w.twoRuns();
    w.merged();
    const before = w.left();
    const main = (state: "watching" | "fine") =>
      x.read((store) => {
        store.watchMerge({ ...KEY, pr: 9 }, new Date());
        const row = store.mainWatch(KEY.repo, 9);
        if (row) store.putWatch({ ...row, state });
      });
    main("watching");
    await look();
    expect(w.left()).toEqual(before);
    main("fine");
    await look();
    expect(w.left()).toEqual([]);
  });

  it("loses the temp files of its ended runs before that, which are of no more use", async () => {
    await w.twoRuns();
    const before = w.left();
    await w.leaveMore();
    const pstack = w.logOf().replace(/log$/, "playbooks");
    await placePlaybooks(pstack); // all of it, as a run gets it, with what Claude Code might leave there
    await mkdir(join(pstack, ".claude-plugin/data"));
    expect(existsSync(join(pstack, "agents/comment-sicko.md"))).toBe(true);
    expect(w.left().length).toBeGreaterThan(before.length + 4);
    await look();
    expect(w.left()).toEqual(before);
  });

  it("leaves no Claude Code temp folder where the folder those are in is a link, as /tmp is on a Mac", async () => {
    const [real, link] = [x.file("private-tmp"), x.file("tmp")];
    await mkdir(real);
    await symlink(real, link);
    vi.stubEnv("ISTACK_CLAUDE_TEMP", link);
    await w.twoRuns();
    await w.leaveMore();
    await mkdir(join(real, "ist-01234567"));
    expect(readdirSync(real)).toHaveLength(2);
    w.merged();
    await look();
    expect([w.left(), readdirSync(real)]).toEqual([[], ["ist-01234567"]]);
  });

  it("leaves the rough versions Alfred made, is making or was asked for", async () => {
    await w.twoRuns();
    const roughs = await w.roughs();
    merged7();
    await look();
    expect(w.left()).not.toContain("issue-7-1");
    expect(roughs()).toEqual([true, true, true, true, true]);
  });

  it("leaves the pstacks and the browser iStack got, which it tidies as it gets the next", async () => {
    await w.twoRuns();
    const fetched = await w.fetched();
    merged7();
    await look();
    expect(w.left()).not.toContain("issue-7-1");
    expect(fetched()).toEqual(Array(6).fill(true));
  });

  it("leaves what a run showed until the ticket is over, and then what is kept of it", async () => {
    await w.twoRuns();
    const [waiting, kept] = [await w.waitingProofs(1), await w.keptProofs()];
    await look();
    // The app opened for a run is of no more use once that has ended.
    expect([waiting(), kept()]).toEqual([[true, true, true, false], KEPT]);
    merged7();
    await look();
    expect([waiting(), kept()]).toEqual([[false, false, false, false], KEPT]);
    expect([w.left(), failure()]).toEqual([[], undefined]);
  });

  it("leaves what a next look at the same commit needs: what each run showed, and what was asked before", async () => {
    await w.twoRuns();
    const { evidence } = x.runner;
    const file = { file: "end.png", kind: "picture", says: "The end" } as const;
    for (const attempt of [1, 2]) {
      const name = `list-${attempt}`;
      const shown = { v: 1 as const, name, at: "", commit: "a", changed: false, ok: true };
      const taken = [
        {
          shown: { ...shown, steps: [], files: [file] },
          bytes: new Map<string, Buffer>([[file.file, Buffer.from("x")]]),
        },
      ];
      await evidence.save({ ...KEY, attempt }, taken, [], new Date());
    }
    const db = new DatabaseSync(x.file("conductor.db"));
    db.prepare("INSERT INTO earlier_rounds VALUES (?, 7, 'a', 2, '{}', 1, '', '', 1)").run(
      KEY.repo,
    );
    const all = async () => [
      await keptFiles(evidence, KEY),
      await evidence.file({ ...KEY, attempt: 1 }, "list-1", file.file),
      db.prepare("SELECT attempt FROM earlier_rounds").all().length,
    ];
    const before = await all();
    expect(before).toEqual([["list-1/end.png", "list-2/end.png"], Buffer.from("x"), 1]);
    await look();
    expect(await all()).toEqual(before);
    merged7();
    await look(); // and no part of it goes with the rest: only age and room end it
    expect([w.left(), await all()]).toEqual([[], before]);
    db.close();
  });

  it("leaves what a run that is going on showed, whatever became of its ticket", async () => {
    await w.outOfMoney();
    await x.start("exec sleep 1000\n");
    const [waiting, kept] = [await w.waitingProofs(2), await w.keptProofs()];
    merged7();
    await look();
    expect(x.attempts().map(({ ended_at }) => ended_at === null)).toEqual([false, true]);
    expect([waiting(), kept()]).toEqual([WAITING, KEPT]);
  });

  it("ends what still runs in the app opened for a run before it deletes that", async () => {
    await w.twoRuns();
    await w.waitingProofs(1);
    const desk = w.logOf().replace(/log$/, "desk");
    await mkdir(join(desk, "in/room"), { recursive: true });
    await writeFile(join(desk, "in/mark"), ""); // as the app's opener does first
    vi.mocked(endLeft).mockResolvedValueOnce("Something of it still runs");
    await look();
    expect([existsSync(desk), failure()]).toEqual([true, "Something of it still runs"]);
    expect(vi.mocked(endLeft)).toHaveBeenCalledWith(join(desk, "in/mark"));
    await newCleanups().look();
    expect([existsSync(desk), failure()]).toEqual([false, undefined]);
  });

  it("ends what still runs of a package being added before it deletes where that was", async () => {
    await w.twoRuns();
    const adds = w.logOf().replace(/log$/, "adds");
    await mkdir(join(adds, "tree"), { recursive: true });
    vi.mocked(endLeft).mockResolvedValueOnce("Something of it still runs");
    await look();
    expect([existsSync(adds), failure()]).toEqual([true, "Something of it still runs"]);
    expect(vi.mocked(endLeft)).toHaveBeenCalledWith(join(adds, "mark"));
    await newCleanups().look();
    expect([existsSync(adds), failure()]).toEqual([false, undefined]);
  });

  it("leaves the Claude Code temp folders of other iStacks' runs, in this test run's own place for them", async () => {
    const { in: temp } = CLAUDE_TEMP;
    expect(relative(tmpdir(), temp)).toBe("claude"); // never this machine's
    const other = join(temp, `ist-${randomUUID().slice(0, 8)}`);
    await mkdir(other, { recursive: true });
    await w.twoRuns();
    await w.leaveMore();
    w.merged();
    await look();
    expect([w.left(), existsSync(other)]).toEqual([[], true]);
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

/** Sets when something was last changed. */
const agedBy = async (path: string, ms: number) => {
  const at = new Date(Date.now() - ms);
  await utimes(path, at, at);
};

describe("a ticket whose issue is closed", RUNS, () => {
  beforeEach(() => w.outOfMoney());
  const REF = "refs/istack/saved/7-1";
  const saved = () => w.refs().includes(REF);
  const asked = () => x.read((store) => store.keptSaved(KEY));
  const answer = (choice: "keep" | "delete", print = asked()?.print ?? "") =>
    x.read((store) => store.answerSaved(KEY, print, choice));
  const HELD = { what: "2 commits", print: expect.any(String), choice: null };

  it("keeps all it has for a day, then only its saved work, which it asks about", async () => {
    await x.run("exit 1\n"); // which went on from that work, and so saved it as its own too
    const ITS = [[REF, "refs/istack/saved/7-2"], { ...HELD, what: "3 commits" }];
    closed(CLOSED_MS - 60_000);
    const before = w.left();
    await look();
    expect([w.left(), asked()]).toEqual([before, undefined]);
    closed();
    await look(); // GitHub was asked just now
    expect(w.left()).toEqual(before);
    await newCleanups().look();
    expect([w.left(), asked()]).toEqual(ITS);
    await look();
    await newCleanups().look();
    expect([w.left(), asked()]).toEqual(ITS);
  });

  it("loses that work only on a yes to just that", async () => {
    closed();
    await look();
    expect(answer("delete", "another print")).toBe(false);
    expect(answer("delete")).toBe(true);
    await look();
    expect([w.left(), asked()]).toEqual([[], undefined]);
    expect(x.read((store) => store.savedBy({ ...KEY, attempt: 1 }))).toBeUndefined();
  });

  it("keeps that work for good when the user says so, for a try after it is opened again", async () => {
    closed();
    await look();
    expect(answer("keep")).toBe(true);
    await look();
    await newCleanups().look();
    expect([saved(), asked()]).toEqual([true, { ...HELD, choice: "keep" }]);
    expect(x.read((store) => store.savedBy({ ...KEY, attempt: 1 }))).toBeDefined();
  });

  it("asks nothing of work that GitHub has, or once it is opened again", async () => {
    closed();
    await look();
    setGithub("open");
    await look();
    expect([saved(), asked()]).toEqual([true, undefined]);
    execFileSync("git", ["-C", x.w.origin, "fetch", "-q", x.mirror, `${REF}:refs/heads/by-hand`]);
    closed();
    await look();
    expect([w.left(), asked()]).toEqual([[], undefined]);
  });

  it("waits a whole day again when it was opened and closed again", async () => {
    closed();
    await look();
    expect(existsSync(w.logOf())).toBe(false);
    setGithub("open");
    await look();
    await writeFile(w.logOf(), "more\n");
    closed(60_000);
    await look();
    expect(existsSync(w.logOf())).toBe(true);
  });

  it("isn't cleaned up over and over for a try the store doesn't know", async () => {
    x.inMirror("update-ref", "refs/istack/saved/7-9", "refs/heads/main");
    await writeFile(w.logOf(9), "x\n");
    await w.cleanCopy(w.copyOf(9));
    closed();
    await look();
    await look();
    const calls = x.calls.length;
    await look();
    expect(x.calls.length).toBe(calls);
    expect(w.left()).toEqual(["issue-7-9.log", "issue-7-9", REF, "refs/istack/saved/7-9"]);
  });

  it("keeps the work the user said to keep through a merge too", async () => {
    closed();
    await look();
    answer("keep");
    setGithub("open");
    merged7();
    await newCleanups().look();
    expect([saved(), asked()?.choice]).toEqual([true, "keep"]);
  });

  it("asks no more about work that has gone, as when the mirror was deleted by hand", async () => {
    closed();
    await look();
    expect(asked()).toEqual(HELD);
    await rm(x.mirror, { recursive: true });
    await look();
    expect(asked()).toBeUndefined();
  });

  /** Puts the ticket in this state with no run or review of it going on. */
  const setState = (state: string) => {
    const db = new DatabaseSync(x.file("conductor.db"));
    db.prepare("UPDATE tickets SET state = ? WHERE number = 7").run(state);
    db.close();
  };

  it.each(["running", "in_review"])("isn't over while it is %s", async (state) => {
    closed();
    setState(state);
    const before = w.left();
    await look();
    expect(w.left()).toEqual(before);
    setState("new");
    await look();
    expect(w.left()).toEqual([REF]);
  });

  it("isn't over while a review of it goes on", async () => {
    closed();
    const review = { ...KEY, head: "abc", attempt: 1, pr: 12, adapter: "fake" };
    const by = { owner_pid: process.pid, owner_started: "", started_at: new Date().toISOString() };
    x.read((store) => store.startReview({ ...review, ...by }, 0));
    const before = w.left();
    await look();
    expect(w.left()).toEqual(before);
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
    expect([w.left(), asked()]).toEqual([[REF], HELD]);
  });

  it("keeps the log that its ticket still shows", async () => {
    await x.run("exit 1\n");
    await x.run("exit 1\n");
    await x.run("exit 1\n");
    const shown = (await x.shown()).last_try?.log as string;
    expect(shown).toMatch(/issue-7-\d\.log$/);
    closed();
    await look();
    const refs = [REF, "refs/istack/saved/7-2", "refs/istack/saved/7-3"]; // each went on from the last
    expect(w.left()).toEqual([shown.split("/").at(-1), ...refs]);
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

  it("keeps the saved work the user gave up for a run that starts as that is looked at", async () => {
    closed();
    await look();
    expect(answer("delete")).toBe(true);
    const { savedOnly } = x.runner;
    vi.spyOn(x.runner, "savedOnly").mockImplementationOnce(async (ticket) => {
      const held = await savedOnly.call(x.runner, ticket);
      setGithub("open");
      return held;
    });
    await look();
    expect([saved(), vi.mocked(x.runner.savedOnly).mock.calls.length]).toEqual([true, 1]);
    expect(x.read((store) => store.savedBy({ ...KEY, attempt: 1 }))).toBeDefined();
  });
});

describe("a copy that holds something nowhere else", RUNS, () => {
  const one = { attempt: 1, what: HOLDS, print: expect.any(String), choice: null };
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

  it.each([
    ["waits for its turn to go in", "it goes in after #9 (ticket #9), whose turn it is, first"],
    ["is checked again on the newest code", null],
  ])("stays, with all else of its ticket, while its pull request %s", async (_, after) => {
    await w.twoRuns();
    const now = new Date();
    const mine = { ...KEY, pr: x.attempts().at(-1)?.pr as number, head: "abc" };
    x.read((store) => {
      const row = { ...mine, state: "waiting" as const, tries: 0, claimed_at: null, proof: null };
      const why = after ?? "it is being checked again";
      store.putMerge({ ...row, why, next_at: now.toISOString(), held: after !== null });
      if (after) return;
      store.seeTip(KEY.repo, mine.pr, "main", { head: mine.head, tip: "def" });
      const at = now.toISOString();
      store.keepRetest({ ...mine, attempt: 3, tip: "def", why: "main moved", at });
      expect(inTurn(store, KEY.repo, now, () => true)?.pr).toBe(mine.pr);
    });
    closed(); // whatever its issue is by now
    const before = [w.left(), w.kept()];
    await look();
    await newCleanups().look();
    expect([w.left(), w.kept()]).toEqual(before);
    expect(w.left()).toEqual(expect.arrayContaining(["issue-7-1", "issue-7-3.log"]));
  });

  it("stays for good when the user keeps it, and isn't asked about again", async () => {
    expect(w.answer("keep")).toBe(true);
    merged7();
    await writeFile(join(w.copyOf(), "more.txt"), "more\n");
    await look();
    expect(w.kept()).toEqual([{ ...one, choice: "keep" }]);
    await rm(join(w.copyOf(), "more.txt"));
    const held = { what: "2 commits", print: "another" };
    x.read((store) => store.askAboutCopy({ ...KEY, attempt: 1 }, held)); // as they answered
    expect(w.kept()).toEqual([{ ...one, choice: "keep" }]);
    onGithub();
    await newCleanups().look();
    expect(existsSync(w.copyOf())).toBe(true); // also once it holds nothing
    expect(w.answer("delete")).toBe(false);
  });

  it("is never moved by a look while its question is open, also once the ticket is over", async () => {
    // Giving anything in a folder another name changes when the folder was last changed.
    const moved = async () => (await stat(dirname(w.copyOf()), { bigint: true })).mtimeNs;
    const before = await moved();
    await look();
    merged7();
    await look();
    await newCleanups().look();
    expect([w.kept().length, await moved()]).toEqual([1, before]);
  });

  it("goes when the user gives it up", async () => {
    expect(w.answer("delete")).toBe(true);
    await look();
    expect(gone()).toBe(true);
  });

  it("is asked about again when it isn't what the user gave up any more", async () => {
    expect(w.answer("delete", 1, "another")).toBe(false); // what the window showed was out of date
    w.answer("delete");
    await writeFile(join(w.copyOf(), "more.txt"), "more\n");
    await look();
    expect(existsSync(w.copyOf())).toBe(true);
    const what = "1 commit and 1 changed or new file (more.txt)";
    expect(w.kept()).toEqual([{ ...one, what }]);
    // The same words again, of another file with that name.
    w.answer("delete");
    await writeFile(join(w.copyOf(), "more.txt"), "less\n");
    await look();
    expect(w.kept()).toEqual([{ ...one, what }]);
    w.answer("delete");
    await look();
    expect(existsSync(w.copyOf())).toBe(false);
  });

  it("is asked about again when a folder nobody can look into came after the yes", async () => {
    w.answer("delete");
    const notes = join(w.copyOf(), "notes");
    await mkdir(notes);
    await writeFile(join(notes, "plan.md"), "mine\n");
    await chmod(notes, 0o300);
    await look();
    expect(await readFile(join(notes, "plan.md"), "utf8")).toBe("mine\n");
    const what = `1 commit and 1 folder iStack can't open (notes; ${LATER})`;
    expect(w.kept()).toEqual([{ ...one, what }]);
    w.answer("delete");
    await look();
    expect(gone()).toBe(true);
  });

  it("isn't deleted for what the folder the store names holds: only its own counts", async () => {
    const [moved, db] = [x.file("moved"), new DatabaseSync(x.file("conductor.db"))];
    await w.cleanCopy(moved);
    db.prepare("UPDATE attempts SET worktree = ?").run(moved);
    db.exec("DELETE FROM left_copies");
    db.close();
    merged7();
    await look();
    expect(existsSync(join(w.copyOf(), "leak.txt"))).toBe(true);
    expect(existsSync(moved)).toBe(true);
  });

  it("that couldn't be deleted is tried again as soon as the user answers of another", async () => {
    expect((await x.run(REFUSED)).outcome).toBe("failed");
    w.answer("delete");
    const unlock = await stuck();
    await look();
    expect(failure()).toMatch(/issue-7-1/);
    const [half = ""] = readdirSync(dirname(w.copyOf())).filter((name) => /\.gone-/.test(name));
    unlock(join(dirname(w.copyOf()), half, STUCK));
    await look();
    expect(readdirSync(dirname(w.copyOf()))).toContain(half); // not before the hour is over
    w.answer("delete", 2);
    await look();
    expect(readdirSync(dirname(w.copyOf()))).toEqual([]);
  });

  it("leaves nothing of a review's or Alfred's folder whose delete was cut short", async () => {
    const begun = (name: string) => `${name}.gone-${randomUUID()}`;
    const [review, alfred] = [
      begun("istack-review-aB3dE6"),
      begun(`istack-alfred-${randomUUID()}`),
    ];
    const others = [begun("mine"), begun("istack.old"), "istack-review-Xy12zA"].sort();
    for (const name of [review, alfred, ...others]) {
      await mkdir(join(w.temp, name, "src"), { recursive: true });
      await writeFile(join(w.temp, name, "src", "a.ts"), "a");
    }
    const unlock = lock(join(w.temp, review, "src"));
    await look();
    expect((await readdir(w.temp)).sort()).toEqual([review, ...others].sort());
    unlock(join(w.temp, review, "src"));
    await look();
    expect(await readdir(w.temp)).toContain(review); // not before the hour is over
    await newCleanups().look();
    expect((await readdir(w.temp)).sort()).toEqual(others);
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
    w.answer("delete", 3);
    await look();
    expect(existsSync(w.copyOf(3))).toBe(false);
  });

  it("that can't be deleted is told on the ticket, while the rest of the ticket's goes", async () => {
    await x.run(REFUSED);
    w.answer("delete");
    merged7();
    const unlock = await stuck();
    await look();
    const [gone = ""] = readdirSync(dirname(w.copyOf())).filter((name) => /\.gone-/.test(name));
    unlock(join(dirname(w.copyOf()), gone, STUCK));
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
  }
});

describe("a copy an ended run left", RUNS, () => {
  it("is moved aside by a new run that comes to its path, when it holds something", async () => {
    await mkdir(dirname(w.copyOf()), { recursive: true });
    await w.cleanCopy(); // as if the engine had been killed before it deleted it
    await writeFile(join(w.copyOf(), "plan.md"), "mine\n");
    await x.run(REFUSED);
    const said = await readFile(w.logOf(), "utf8");
    const [, aside = ""] =
      /holds 1 changed or new file \(plan\.md\)\. It is kept: (\S+)/.exec(said) ?? [];
    expect(await readFile(join(aside, "plan.md"), "utf8")).toBe("mine\n");
    expect(existsSync(join(w.copyOf(), "plan.md"))).toBe(false);
    // The engine's own watch never takes it: "Clean up old leftovers" lists it.
    merged7();
    await look();
    expect(existsSync(aside)).toBe(true);
  });

  it("goes at once when it holds nothing, also while its ticket goes on", async () => {
    await w.twoRuns();
    await w.cleanCopy();
    await look();
    expect(gone()).toBe(true);
  });

  it("is asked about when its run left a folder in it that nobody can look into", async () => {
    const notes = "mkdir notes\necho plan > notes/plan.md\nchmod 300 notes\n";
    expect((await x.run(`echo done > done.txt\n${COMMITS}${notes}${ASKS}${ends()}`)).outcome).toBe(
      "pr",
    );
    expect(w.kept()).toMatchObject([{ what: `1 folder iStack can't open (notes; ${LATER})` }]);
    expect(existsSync(join(w.copyOf(), "notes/plan.md"))).toBe(true);
    await chmod(join(w.copyOf(), "notes"), 0o700);
  });

  /** Has a file saved in a copy right after a look at what it holds, before anything else is done with it. */
  const savesLate = () => {
    const { holds } = x.runner;
    vi.spyOn(x.runner, "holds").mockImplementationOnce(async (...args) => {
      const held = await holds.apply(x.runner, args);
      await writeFile(join(w.copyOf(), "late.md"), "mine\n");
      return held;
    });
  };
  const late = () => readFile(join(w.copyOf(), "late.md"), "utf8");

  it("stays, and is asked about, when a file was saved in it as it was looked at", async () => {
    await w.twoRuns();
    await w.cleanCopy();
    savesLate();
    await look();
    expect([await late(), readdirSync(dirname(w.copyOf()))]).toEqual(["mine\n", ["issue-7-1"]]);
    await look();
    expect(w.kept()).toMatchObject([{ what: "1 changed or new file (late.md)" }]);
    w.answer("delete");
    await look();
    expect(gone()).toBe(true);
  });

  it("stays when a file was saved in it as its run ended, and is asked about at the next look", async () => {
    savesLate();
    await x.run(`echo done > done.txt\n${COMMITS}${ASKS}${ends()}`);
    expect(await late()).toBe("mine\n");
    expect(await readFile(w.logOf(), "utf8")).toMatch(/copy stays, for something was only just/);
    await look();
    expect(w.kept()).toMatchObject([{ what: "1 changed or new file (late.md)" }]);
  });

  it("stays, unasked, while GitHub can't be asked", async () => {
    await w.twoRuns();
    await w.cleanCopy();
    await w.offline();
    await look();
    expect(existsSync(w.copyOf())).toBe(true);
    expect(w.kept()).toEqual([]);
    expect(logged.mock.calls.join()).toMatch(/couldn't check .*issue-7-1, so it stays/);
  });

  it("that can't be checked is said once, and on its ticket after a day", async () => {
    await w.twoRuns();
    await w.cleanCopy();
    const online = await w.offline();
    const cleanups = newCleanups();
    let at = Date.now();
    vi.spyOn(x.runner, "now").mockImplementation(() => new Date(at));
    const said = () =>
      logged.mock.calls.filter(([text]: string[]) => /couldn't check/.test(text)).length;
    for (const hours of [0, 1, 22]) {
      at += hours * 60 * 60_000;
      await cleanups.look();
      expect([said(), failure()]).toEqual([1, undefined]);
    }
    at += 60 * 60_000;
    await cleanups.look();
    const why = /^for a day iStack couldn't check .*issue-7-1, so it stays: /;
    expect([said(), failure()]).toEqual([1, expect.stringMatching(why)]);
    await online();
    at += 60 * 60_000 + 1;
    await cleanups.look();
    expect([existsSync(w.copyOf()), failure()]).toEqual([false, undefined]);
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
    await w.cleanCopy();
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
    const logs = dirname(w.logOf());
    const halves = () => readdirSync(logs).filter((name) => /^issue-7-1\.tmp\.gone-/.test(name));
    const unlock = lock(w.logOf().replace(/log$/, "tmp/pnpm"));
    try {
      await look();
      expect(halves()).toHaveLength(1);
      expect(w.refs()).toEqual([]);
      expect(existsSync(w.logOf(2))).toBe(false);
      expect(failure()).toMatch(/^couldn't delete .*issue-7-1\.tmp: /);
    } finally {
      unlock(join(logs, halves()[0] ?? "", "pnpm"));
    }
    await look();
    expect(halves()).toHaveLength(1); // not yet
    vi.spyOn(x.runner, "now").mockReturnValue(new Date(Date.now() + 61 * 60_000));
    await look();
    expect([halves(), failure()]).toEqual([[], undefined]);
  });
});

describe("the engine's own folders", RUNS, () => {
  it("lose a check's throwaway repo that was left behind, once it is old", async () => {
    await x.run("exit 1\n");
    const [stale, fresh] = ["1", "2"].map((n) => x.file(`mirrors/.checking-${n.repeat(36)}`));
    for (const dir of [stale, fresh]) await mkdir(join(dir ?? "", "objects"), { recursive: true });
    await agedBy(stale ?? "", 61 * 60_000);
    await look();
    expect([stale, fresh].map((dir) => existsSync(dir ?? ""))).toEqual([false, true]);
  });

  it("lose saved work for real an hour after it went, but nothing that has just come in", async () => {
    await w.twoRuns();
    const commit = x.inMirror("rev-parse", "refs/istack/saved/7-1");
    const has = (id: string) => {
      const args = ["-C", x.mirror, "cat-file", "-e", id];
      return spawnSync("git", args, { stdio: "ignore" }).status === 0;
    };
    w.merged();
    await look();
    expect(has(commit)).toBe(true);
    for (const one of await readdir(join(x.mirror, "objects"), { recursive: true }))
      await agedBy(join(x.mirror, "objects", one), 2 * 60 * 60_000);
    await look();
    expect(has(commit)).toBe(true); // the hour isn't over
    // What a fetch that goes on just now brought in, and has yet to name.
    await writeFile(x.file("new.txt"), "new\n");
    const coming = x.inMirror("hash-object", "-w", x.file("new.txt"));
    await agedBy(join(x.mirror, "istack-unnamed"), 61 * 60_000);
    await newCleanups().look();
    expect([has(commit), has(coming)]).toEqual([false, true]);
    expect(has("refs/heads/main")).toBe(true);
    expect(existsSync(join(x.mirror, "istack-unnamed"))).toBe(false); // and it isn't done again
    expect(logged.mock.calls).toEqual([]);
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
