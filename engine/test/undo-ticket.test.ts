// What becomes of the ticket whose merge broke the default branch: the same agent goes on with it, told
// what broke, within its tries; a second break is the user's. And one undo, never two, whatever engine
// stops or runs beside another.

import { rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { MARKER } from "../../test-support/fake-resuming-claude.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { MINUTE } from "../../test-support/merge-world.ts";
import { oneOwnerWorld } from "../../test-support/one-owner-world.ts";
import { PR, switchReviews, TICKET } from "../../test-support/review-world.ts";
import { type UndoWorld, undoWorld } from "../../test-support/undo-world.ts";
import { REGISTRY } from "../../test-support/worker-fake.ts";
import type { RoutedTicket } from "../src/api.ts";
import { sendBack } from "../src/conductor/approval.ts";
import { triesOf } from "../src/conductor/last-try.ts";
import { routingInput } from "../src/conductor/route.ts";
import { Runner } from "../src/conductor/run.ts";
import { Undos } from "../src/conductor/undo.ts";
import { applyVerdict } from "../src/conductor/verdict.ts";
import type { ReviewResult } from "../src/review/result.ts";

const FLOW = { timeout: 90_000 };

let u: UndoWorld | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await u?.close();
  u = undefined;
});
const world = async () => {
  u = await undoWorld();
  return u;
};

/** The ticket's next run is over, and its PR in review. */
const ranAgain = ({ w, m }: UndoWorld) =>
  w.inStore((store) => {
    for (const state of ["running", "in_review"] as const)
      store.setState(FAKE_REPO, TICKET, state, m.now());
  });

/** The ticket has one failed try, which is that its merge broke main. */
const triedOnce = ({ w }: UndoWorld) => {
  expect(w.inStore((store) => store.failedTries(FAKE_REPO, TICKET))).toBe(1);
  expect(w.inStore((store) => triesOf(store, w.key))).toEqual([
    "Main broke after its pull request #107 was merged, so that was undone.",
  ]);
};

describe("the ticket", FLOW, () => {
  it("goes on with its agent, told what broke, and its tries count the merge", async () => {
    const w = await world();
    const commit = await w.merge107();
    await w.settle();
    expect(w.state()).toBe("approved");
    triedOnce(w);
    const shown = (await w.board()).tickets.find((one) => one.number === TICKET);
    expect(shown?.again).toMatchObject({
      try: 2,
      why: "Main broke after its pull request #107 was merged, so that was undone.",
    });
    await w.w.dispatch();
    await w.w.runner.idle();
    expect(w.w.runs).toHaveLength(2);
    expect(w.w.runs[1]?.undone).toMatchObject({ pr: PR, undo: 201, commit });
    expect(w.w.runs[1]?.undone?.broke).toContain("expected 1 page, got 2");
    expect(w.w.runs[1]?.fix).toBeUndefined(); // new work on a new branch, not a fix of the old PR
  });

  it("has what it does next taken for iStack's own work, so a fix of that needs no yes", async () => {
    const w = await world();
    await w.merge107();
    await w.settle();
    await w.w.dispatch();
    await w.w.runner.idle();
    const { registryFile, settingsFile } = w.w.runner.deps;
    const input = await routingInput(registryFile, settingsFile, w.w.runner.agents);
    const review = {
      pr: PR,
      result: { verdict: "fix", findings: [], criteria: [] } as unknown as ReviewResult,
    };
    const terms = { input, most: 2, tries: 3, held: null, now: w.m.now() };
    const judged = (head: string) =>
      w.w.inStore((store) => {
        const ticket = store.routedTicket(FAKE_REPO, TICKET) as RoutedTicket;
        applyVerdict(store, ticket, { ...review, head }, terms);
        return store.ticket(FAKE_REPO, TICKET)?.state;
      });
    expect(w.state()).toBe("in_review");
    expect(judged(w.w.github.head)).toBe("approved");
    ranAgain(w);
    // Only on top of somebody else's commit does it wait.
    expect(judged(w.undo()?.head ?? "")).toBe("awaiting_approval");
  });

  it("never has its undo reviewed, sent back or held as somebody's work on the ticket", async () => {
    const w = await world();
    await w.merge107();
    await w.look(3);
    await w.w.review();
    await w.settle();
    expect(w.undo()?.state).toBe("MERGED");
    const { pr, head } = w.w.inStore((store) => store.latestReview(FAKE_REPO, TICKET)) ?? {};
    expect(pr).toBe(PR);
    expect(head).not.toBe(w.undo()?.head);
  });

  it("has one failed try for a run, though what it made both failed and broke main", async () => {
    const w = await world();
    await w.merge107();
    await w.settle();
    const db = new DatabaseSync(w.w.file("conductor.db"));
    db.prepare("UPDATE attempts SET outcome = 'failed', reason = 'its checks failed'").run();
    db.close();
    expect(w.w.inStore((store) => store.failedAttempts(FAKE_REPO, TICKET))).toBe(1);
    triedOnce(w);
  });

  it("isn't told of as merged by iStack once that was undone", async () => {
    const w = await world();
    await w.merge107();
    expect((await w.m.catchUp()).merged.map((one) => one.number)).toEqual([TICKET]);
    await w.settle();
    const { merged, shipped } = await w.m.catchUp();
    expect([merged, shipped]).toEqual([[], []]);
  });

  it("stays with the user after a second break, or sent back, though GitHub says its pull request merged", async () => {
    const w = await world();
    const looksLater = async () => {
      w.pass(10 * MINUTE);
      await w.w.review();
      return w.state();
    };
    await w.merge107();
    await w.settle();
    w.w.inStore((store) => {
      store.setState(FAKE_REPO, TICKET, "awaiting_approval", w.m.now());
      sendBack(store, w.w.key, w.m.now());
    });
    expect(await looksLater()).toBe("needs_user");
    w.w.inStore((store) => {
      store.setState(FAKE_REPO, TICKET, "awaiting_approval", w.m.now());
      store.setState(FAKE_REPO, TICKET, "approved", w.m.now());
    });
    ranAgain(w);
    w.merged(TICKET, { "again.txt": "x" }, "failure", { pr: 307 });
    await w.settle();
    expect([w.state(), await looksLater()]).toEqual(["needs_user", "needs_user"]);
    const { waiting, merged } = await w.m.catchUp();
    expect(waiting.map((one) => one.number)).toContain(TICKET);
    expect(merged.map((one) => one.number)).not.toContain(TICKET);
  });

  it("goes to the user when what it did next breaks main too, and isn't tried again", async () => {
    const w = await world();
    await w.merge107();
    await w.settle();
    ranAgain(w);
    w.merged(TICKET, { "again.txt": "x" }, "failure", { pr: 307 });
    await w.settle();
    expect(w.undo()).toMatchObject({ branch: "istack/undo-307", state: "MERGED" });
    expect(w.state()).toBe("needs_user");
    expect(w.w.ticket().route?.reason).toContain(
      "main broke after pull request #307 was merged, so pull request #202 undid it. That happened with its pull request #107 too",
    );
    const writes = w.writes();
    await w.settle();
    expect(w.writes()).toEqual(writes);
    expect(w.w.inStore((store) => store.yes(FAKE_REPO, TICKET))).toBeUndefined();
  });

  it("goes to the user when its tries are used up", async () => {
    const w = await world();
    const file = w.w.file("agents.yaml");
    const text = await readFile(file, "utf8");
    const once = text.replace(/max_failed_attempts: \d+/, "max_failed_attempts: 1");
    expect(once).not.toBe(text);
    await writeFile(file, once);
    await w.merge107();
    await w.settle();
    // One last look, which changes nothing, as after any last failed try.
    expect(w.w.inStore((store) => store.lastLook(FAKE_REPO, TICKET)?.why)).toContain(
      "1 failed attempts",
    );
  });

  it("goes to the user when its issue is gone, and that holds no other merge", async () => {
    const w = await world();
    w.merged(9, { "nine.txt": "9" });
    w.github.before = async (args) => {
      if (args[0] === "issue")
        throw new Error("GraphQL: Could not resolve to an issue or pull request with number 9.");
    };
    await w.settle();
    expect(w.state(9)).toBe("needs_user");
    expect(await w.held()).toBeNull();
  });

  it("says so while GitHub won't open its issue again, and holds no other merge for it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const w = await world();
    await w.merge107();
    w.github.before = async (args) => {
      if (args[1] === "reopen") throw new Error("HTTP 502: Bad Gateway");
    };
    await w.settle();
    expect(w.state()).toBe("merged");
    expect(await w.held()).toBeNull();
    expect((await w.board()).main).toMatchObject({ broken: false });
    expect((await w.board()).main?.says).toContain("ticket #7 can't go on yet");
    w.github.before = async () => undefined;
    await w.settle();
    expect(w.state()).toBe("approved");
  });
});

describe("its conversation", FLOW, () => {
  /** The ticket's first PR merged by the engine at `now`, which then came to `state`. */
  const afterMerge = async (state: "undone" | "fine") => {
    const w = await oneOwnerWorld("pr", "pr");
    await w.approve();
    await w.go();
    const registryFile = w.file("agents.yaml");
    await writeFile(registryFile, switchReviews(await readFile(REGISTRY, "utf8"), true));
    await writeFile(w.file("settings"), "auto_merge=on\n");
    const at = w.clock.now.toISOString();
    const row = { ...KEY, pr: 107, head: "a".repeat(40), state: "merged" as const, why: null };
    w.read((store) => {
      store.putMerge({ ...row, tries: 0, next_at: at, claimed_at: at, proof: null });
      store.watchMerge(row, w.clock.now);
      store.setState(KEY.repo, KEY.number, "merged", w.clock.now);
    });
    w.github.issue = { ...w.github.issue, state: "CLOSED" };
    // The copy it worked in, and its log, may be long gone by the time main's checks end.
    rmSync(w.file("work"), { recursive: true, force: true });
    await w.go();
    const change = { state, undo_pr: 201, merge_commit: "b".repeat(40), broke: "expected 1 page" };
    w.read((store) => {
      const watched = store.mainWatch(KEY.repo, 107);
      if (watched) store.putWatch({ ...watched, ...change });
      if (state === "fine") store.dropYes(KEY);
    });
    return { w, registryFile };
  };

  it("is still there when its merge is undone, and its agent goes on with it", async () => {
    const { w, registryFile } = await afterMerge("undone");
    try {
      expect(w.conversations()).not.toEqual([]);
      w.github.issue = { ...w.github.issue, state: "OPEN" };
      const runner = new Runner({ ...w.runner.deps, registryFile });
      await new Undos({ runner, repo: KEY.repo }).poll();
      expect(w.state()).toBe("approved");
      await w.go();
      const [, second] = await w.calls();
      expect(second?.args).toContain("--resume");
      expect(second?.before).toContain(MARKER);
      expect(second?.brief).toContain("## What broke, and what this run does");
      expect(second?.brief).toContain("merged as pull request #107");
      expect(second?.brief).toContain("so pull request #201 undid it");
      expect(second?.brief).toContain("> expected 1 page");
      expect(w.attempts()[1]).toMatchObject({ agent: w.attempts()[0]?.agent, fix_pr: null });
      expect(w.attempts()[1]?.branch).toBe("istack/7/claude-code/2");
    } finally {
      await w.close();
    }
  });

  it("goes once the merge turned out fine", async () => {
    const { w } = await afterMerge("fine");
    try {
      w.pass(MINUTE);
      await w.go();
      expect(w.conversations()).toEqual([]);
    } finally {
      await w.close();
    }
  });
});

describe("one undo, never two", FLOW, () => {
  /** What one break comes to, whatever happened on the way. */
  const onceOnly = (w: UndoWorld) => {
    expect(w.github.pulls).toHaveLength(1);
    expect(w.undo()?.state).toBe("MERGED");
    expect(w.w.github.issue.state).toBe("OPEN");
    expect(w.pushes()).toHaveLength(1);
    expect(w.row()).toMatchObject({ state: "returned", red: false });
    expect(w.state()).toBe("approved");
    expect(w.w.inStore((store) => store.failedTries(FAKE_REPO, TICKET))).toBe(1);
  };

  it("two engines at once, at every step, come to one undo", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const w = await world();
    await w.merge107();
    const [one, other] = [w.newUndos(), w.newUndos()];
    for (let i = 0; i < 12; i++) {
      await Promise.all([one.poll(), other.poll()]);
      w.pass(5 * MINUTE);
    }
    onceOnly(w);
  });

  it("an engine held up in its first look changes nothing once another has done it all", async () => {
    const w = await world();
    await w.merge107();
    const held = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    let first = true;
    // What broke, read last: its look is about to say that the merge is to be undone.
    w.github.after = async (args) => {
      if (!first || !args.at(-1)?.endsWith("/logs")) return;
      first = false;
      reached.resolve();
      await held.promise;
    };
    const slow = w.newUndos().poll();
    await reached.promise;
    await w.settle();
    onceOnly(w);
    held.resolve();
    await slow;
    onceOnly(w);
    await w.settle();
    onceOnly(w);
  });

  // Every write GitHub does: the engine dies right after it was done, or right before.
  const steps = ["create", "merge", "reopen"] as const;
  const cases = steps.flatMap((step) => [
    { step, when: "after" as const },
    { step, when: "before" as const },
  ]);
  it.each(cases)("an engine that dies right $when GitHub's $step goes on", async (at) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const w = await world();
    await w.merge107();
    let died = false;
    w.github[at.when] = async ([, verb, number]) => {
      if (died || verb !== at.step || number === String(PR)) return;
      died = true;
      throw new Error("signal: killed");
    };
    for (let i = 0; i < 8 && !died; i++) await w.look();
    expect(died).toBe(true);
    w.restart();
    await w.settle();
    onceOnly(w);
  });

  it("an engine restarted between any two looks goes on", async () => {
    const w = await world();
    await w.merge107();
    for (let i = 0; i < 10; i++) {
      w.restart();
      await w.look();
    }
    onceOnly(w);
  });

  it("an undo whose push GitHub took, but whose PR was never asked for, is opened once", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const w = await world();
    await w.merge107();
    w.github.before = async ([, verb]) => {
      if (verb === "create") throw new Error("dial tcp: no route to host");
    };
    await w.look(4);
    expect(w.pushes()).toHaveLength(1);
    expect(w.github.pulls).toEqual([]);
    // The mirror is gone too, as with a new machine's store: the pushed branch is all there is.
    rmSync(w.w.file("mirrors"), { recursive: true, force: true });
    w.github.before = async () => undefined;
    w.restart();
    await w.settle();
    onceOnly(w);
  });

  it.each([
    ["pr list", []],
    ["issue view", ["pr create --base", "pr merge 201"]],
  ])("the setting switched off at `%s` leaves GitHub alone from then on", async (at, writes) => {
    const w = await world();
    await w.merge107();
    let off = false;
    w.github.before = async (args) => {
      // The review-world's own reads of the issue are over by now.
      if (off || args.slice(0, 2).join(" ") !== at) return;
      off = true;
      await w.m.set("off");
    };
    await w.settle();
    expect(off).toBe(true);
    expect(w.writes()).toEqual(writes);
    w.github.before = async () => undefined;
    await w.m.set("on");
    await w.settle();
    onceOnly(w);
  });
});
