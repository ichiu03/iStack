// The default branch breaks after iStack merged something (engine/src/conductor/undo.ts): who is
// blamed, what is held, the undo's PR and when it goes in. Over a real store, real git and a pretend
// GitHub (test-support/undo-world.ts).
import { afterEach, describe, expect, it, vi } from "vitest";
import { MINUTE } from "../../test-support/merge-world.ts";
import { type Check, type UndoWorld, undoWorld } from "../../test-support/undo-world.ts";

const FLOW = { timeout: 60_000 };

let u: UndoWorld;

afterEach(async () => {
  vi.restoreAllMocks();
  // Whatever happened: nothing is pushed but the undo's own branch, never by force, and no label is
  // put on a pull request.
  for (const [ref, old, tip] of u.pushes()) {
    expect(ref).toMatch(/^refs\/heads\/istack\/undo-\d+$/);
    if (!/^0+$/.test(old)) u.git("merge-base", "--is-ancestor", old, tip);
  }
  const calls = u.github.calls;
  expect(calls.flat().filter((arg) => /^--(admin|auto|force)$/.test(arg))).toEqual([]);
  expect(calls.filter(([noun, verb]) => noun === "pr" && verb === "edit")).toEqual([]);
  expect(calls.filter((args) => args[0] === "api" && args.includes("-X"))).toEqual([]);
  await u.close();
});

/** Ticket #9's merge broke main, and its undo's PR is open, its own checks still running. */
const undoOpen = async () => {
  u = await undoWorld();
  const commit = u.merged(9, { "nine.txt": "9" });
  u.github.onUndo = "running";
  await u.look(4);
  return commit;
};

const nothingUndone = () => {
  expect(u.writes()).toEqual([]);
  expect(u.pushes()).toEqual([]);
};

describe("who broke it", FLOW, () => {
  it("is the merge whose checks failed when they passed on the commit before", async () => {
    u = await undoWorld();
    const commit = await u.merge107();
    expect(u.row()).toMatchObject({ state: "watching", red: false });
    await u.look();
    expect(u.row()).toMatchObject({ state: "broke", red: true, merge_commit: commit });
    expect(u.row()?.broke).toContain('The check "check" failed, at "Run pnpm test"');
    expect(u.row()?.broke).toContain("expected 1 page, got 2");
    expect(await u.held()).toMatch(/^Pull request #107 broke main\. .* merges nothing else/);
  });

  it("is the merge too when what failed is a job its check gathers, whose output is kept", async () => {
    u = await undoWorld();
    await u.merge107("part failure");
    await u.look();
    expect(u.row()?.state).toBe("broke");
    expect(u.row()?.broke).toContain('The check "windows (2)" failed, at "Run pnpm e2e"');
  });

  it("is nobody when it passes: the ticket stays merged and nothing is said", async () => {
    u = await undoWorld();
    await u.merge107("success");
    await u.settle();
    expect(u.row()).toMatchObject({ state: "fine", red: false, why: null });
    expect(await u.held()).toBeNull();
    expect(await u.board()).not.toHaveProperty("main");
    nothingUndone();
  });

  it("isn't a merge into a branch that failed before it too, but nothing else is merged", async () => {
    u = await undoWorld();
    u.onMain({ "x.txt": "x" }, "failure");
    await u.merge107();
    await u.settle();
    expect(u.row()).toMatchObject({ state: "red", red: true });
    const says =
      "Main fails its checks since pull request #107, but iStack doesn't blame it: they failed before it too. iStack merges nothing else by itself until main passes again.";
    expect((await u.board()).main).toEqual({ broken: true, says });
    nothingUndone();
  });

  it.each<[Check, string]>([
    ["cancelled", '"check" was cancelled'],
    ["timed_out", '"check" ran out of time'],
    // GitHub says "failure" of the check that gathers the others.
    ["part cancelled", '"windows (2)" was cancelled'],
    ["part timed_out", '"windows (2)" ran out of time'],
  ])("isn't known when its check was %s: it says so and blames nothing", async (check, why) => {
    u = await undoWorld();
    await u.merge107(check);
    await u.look(2);
    expect(u.row()).toMatchObject({ state: "watching", red: false, why });
    const says = `iStack can't tell whether pull request #107 broke main: ${why}. It undoes nothing.`;
    expect((await u.board()).main).toEqual({ broken: false, says });
    expect(await u.held()).toBeNull();
    // Someone runs it again: it counts for what it comes to.
    u.github.main.set(u.tip(), "success");
    await u.look(2);
    expect(u.row()).toMatchObject({ state: "fine", why: null });
    nothingUndone();
  });

  it.each<Check>(["cancelled", "timed_out", "part cancelled"])(
    "isn't known when the check on the commit before it was %s",
    async (check) => {
      u = await undoWorld();
      u.onMain({ "x.txt": "x" }, check);
      await u.merge107();
      await u.settle();
      expect(u.row()).toMatchObject({ state: "red", red: true });
      expect(u.row()?.why).toContain("on the commit before it,");
      nothingUndone();
    },
  );

  it("isn't known while GitHub doesn't answer: it says so, and goes on once it does", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    u = await undoWorld();
    await u.merge107();
    u.github.before = async () => {
      throw new Error("dial tcp: no route to host");
    };
    await u.look(2);
    expect(u.row()).toMatchObject({ state: "watching", red: false });
    expect(u.row()?.why).toBeTruthy();
    expect((await u.board()).main?.broken).toBe(false);
    nothingUndone();
    u.github.before = async () => undefined;
    await u.look();
    expect(u.row()?.state).toBe("broke");
  });

  it("waits while a check runs or hasn't started, on it or on the commit before it", async () => {
    u = await undoWorld();
    const before = u.tip();
    const commit = await u.merge107("none");
    await u.look();
    u.github.main.set(commit, "running");
    await u.look();
    expect(u.row()).toMatchObject({ state: "watching", red: false, why: null });
    u.github.main.set(commit, "failure").set(before, "running");
    await u.look();
    // Red already, so nothing else goes in, though nobody is blamed yet.
    expect(u.row()).toMatchObject({ state: "watching", red: true });
    expect(await u.held()).toContain("the commit before it haven't finished");
    nothingUndone();
    u.github.main.set(before, "success");
    await u.look();
    expect(u.row()?.state).toBe("broke");
  });

  it("gives up after a day without an answer, and says so", async () => {
    u = await undoWorld();
    await u.merge107("cancelled");
    await u.look();
    u.pass(25 * 60 * MINUTE);
    await u.look();
    expect(u.row()).toMatchObject({ state: "unsure", why: '"check" was cancelled' });
    u.github.main.set(u.tip(), "failure");
    await u.settle();
    expect(u.row()?.state).toBe("unsure");
    nothingUndone();
  });

  it("is never asked of a merge the engine didn't make, nor while merging by itself is off", async () => {
    u = await undoWorld();
    await u.w.review();
    u.m.w.github.merge(); // the user merges it
    u.github.main.set(u.tip(), "failure");
    await u.settle();
    expect(u.row()).toBeUndefined();
    nothingUndone();

    u.merged(9, { "nine.txt": "9" });
    await u.m.set("off");
    u.github.calls.length = 0;
    await u.settle();
    expect(u.github.calls).toEqual([]);
    expect(u.row(109)?.state).toBe("watching");
  });
});

describe("while it is broken", FLOW, () => {
  it("nothing else is merged by itself until it passes again", async () => {
    u = await undoWorld();
    u.merged(9, { "nine.txt": "9" });
    u.github.onUndo = "running"; // the undo can't go in yet
    await u.look(2);
    await u.w.review(); // #7 is ready
    const merges = u.m.newMerges({ gh: u.gh });
    const asked = () => u.github.calls.filter(([, verb]) => verb === "merge").length;
    await merges.poll();
    expect(asked()).toBe(0);
    expect(u.state()).toBe("in_review");
    expect((await u.board()).main?.broken).toBe(true);

    u.github.onUndo = "success";
    await u.look(4);
    expect(asked()).toBe(1); // the undo
    expect(await u.held()).toBeNull();
    await merges.poll();
    expect(asked()).toBe(2);
    expect(u.state()).toBe("merged");
  });

  it("a merge that was about to be asked for isn't, once main is found broken", async () => {
    u = await undoWorld();
    u.merged(9, { "nine.txt": "9" });
    await u.w.review();
    let last = false;
    u.github.after = async (args) => {
      // The last thing read before a merge: what GitHub says of merging #107.
      if (last || !args.some((arg) => arg.includes("mergeStateStatus"))) return;
      last = true;
      await u.look();
    };
    await u.m.newMerges({ gh: u.gh }).poll();
    expect(last).toBe(true);
    expect(u.row(109)?.red).toBe(true);
    expect(u.github.calls.filter(([, verb]) => verb === "merge")).toEqual([]);
    expect(u.state()).toBe("in_review");
  });
});

describe("the undo", FLOW, () => {
  it("is a PR of its own, merged once its checks pass, and the ticket goes on", async () => {
    u = await undoWorld();
    const before = u.files();
    const commit = await u.merge107();
    expect(u.files()).not.toEqual(before);
    u.github.onUndo = "running";
    await u.look(4);
    expect(u.undo()).toMatchObject({ number: 201, state: "OPEN", base: "main" });
    expect(u.undo()?.branch).toBe("istack/undo-107");
    expect(u.undo()?.title).toBe("Undo #107: main fails its checks since it was merged");
    expect(u.undo()?.body).toContain(`git revert -m 1 ${commit}`);
    // No keyword that would close the ticket's issue when it merges.
    expect(u.undo()?.body).not.toMatch(/\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\b/i);
    expect((await u.board()).main?.says).toBe(
      "Pull request #107 broke main. Its undo is pull request #201, which goes in once its own checks pass. iStack merges nothing else by itself until main passes again.",
    );
    expect(u.state()).toBe("merged");

    u.github.onUndo = "success";
    await u.settle();
    expect(u.undo()?.state).toBe("MERGED");
    expect(u.files()).toEqual(before);
    expect(u.row()).toMatchObject({ state: "returned", red: false });
    expect(await u.held()).toBeNull();
    expect(u.state()).toBe("approved");
    expect(u.w.github.issue.state).toBe("OPEN");
    const once = ["pr create --base", "pr merge 201", "issue reopen 7"];
    expect(u.writes()).toEqual(once);
  });

  it("goes in by itself though it takes that merge's own tests out, once the user's label is on", async () => {
    u = await undoWorld();
    u.merged(9, { "engine/test/nine.test.ts": "it('works')\n", "nine.txt": "9" });
    await u.settle();
    // The guard is red, as on any PR that removes a test, and iStack leaves that to the user.
    expect(u.undo()?.state).toBe("OPEN");
    expect(u.writes()).toEqual(["pr create --base"]);
    expect((await u.board()).main?.says).toBe(
      "Pull request #109 broke main: add the tests-approved label to pull request #201 to undo it. iStack merges nothing else by itself until main passes again.",
    );
    (u.undo() as { labelled: boolean }).labelled = true;
    await u.settle();
    expect(u.undo()?.state).toBe("MERGED");
    expect(u.files()).not.toHaveProperty("engine/test/nine.test.ts");
  });

  it("goes in when others merged since, and keeps what they did", async () => {
    u = await undoWorld();
    u.merged(9, { "nine.txt": "9" });
    u.onMain({ "theirs.txt": "theirs" }, "failure");
    await u.settle();
    expect(u.undo()?.state).toBe("MERGED");
    expect(u.files()).toMatchObject({ "theirs.txt": "theirs" });
    expect(u.files()).not.toHaveProperty("nine.txt");
  });

  it("is made again when main moves on under it, on the same PR", async () => {
    await undoOpen();
    const first = u.git("rev-parse", "istack/undo-109");
    u.onMain({ "theirs.txt": "theirs" }, "failure");
    await u.look(2);
    expect(u.git("rev-parse", "istack/undo-109")).not.toBe(first);
    u.github.onUndo = "success";
    await u.settle();
    expect(u.github.pulls).toHaveLength(1);
    expect(u.undo()?.state).toBe("MERGED");
    expect(u.files()).toMatchObject({ "theirs.txt": "theirs" });
  });

  it("waits for the user when it isn't exact, and when it can't be made", async () => {
    u = await undoWorld();
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i}\n`).join("");
    u.onMain({ "a.txt": lines });
    u.merged(9, { "a.txt": lines.replace("line 20\n", "broken\n") });
    const renamed = { "a.txt": null, "b.txt": lines.replace("line 20\n", "broken\n") };
    u.onMain(renamed, "failure");
    await u.settle();
    expect(u.undo()?.state).toBe("OPEN");
    expect(u.undo()?.body).toContain("iStack doesn't merge it");
    expect((await u.board()).main?.says).toContain("so it waits for you");
    expect(u.writes()).toEqual(["pr create --base"]);
  });

  it("isn't opened when it clashes: it says so, and holds the other merges", async () => {
    u = await undoWorld();
    u.merged(9, { "nine.txt": "9\n" });
    u.onMain({ "nine.txt": "ninety\n" }, "failure");
    await u.settle();
    expect((await u.board()).main).toMatchObject({ broken: true });
    expect((await u.board()).main?.says).toContain("clashes with it");
    nothingUndone();
  });

  it("waits when someone pushed to its branch, however much its words look like the engine's", async () => {
    await undoOpen();
    u.addToUndo(109);
    u.github.onUndo = "success";
    await u.settle();
    expect(u.undo()?.state).toBe("OPEN");
    expect((await u.board()).main?.says).toContain("commits iStack didn't make");
    expect(u.writes()).toEqual(["pr create --base"]);
  });

  it("waits when its own checks fail", async () => {
    u = await undoWorld();
    u.merged(9, { "nine.txt": "9" });
    u.github.onUndo = "failure";
    await u.settle();
    expect(u.undo()?.state).toBe("OPEN");
    expect((await u.board()).main?.says).toContain('"check" failed, so it waits for you');
  });

  it("isn't opened again once the user closed it", async () => {
    await undoOpen();
    (u.undo() as { state: string }).state = "CLOSED";
    u.github.onUndo = "success";
    await u.settle();
    expect(u.github.pulls).toHaveLength(1);
    expect((await u.board()).main?.says).toContain("you closed its undo, pull request #201");
    expect(u.state(9)).toBe("merged");
  });
});

describe("after the undo", FLOW, () => {
  it("a main that still fails is said, held, and never undone again", async () => {
    await undoOpen();
    const commit = u.mergeUndo("failure");
    await u.settle();
    expect(u.state(9)).not.toBe("merged");
    expect((await u.board()).main).toEqual({
      broken: true,
      says: "Pull request #109 broke main, and pull request #201 undid it, but main still fails its checks, so look at it yourself. iStack merges nothing else by itself until main passes again.",
    });
    expect(u.github.pulls).toHaveLength(1);
    u.github.main.set(commit, "success");
    await u.look();
    expect(await u.held()).toBeNull();
  });
});

describe("when the user was faster", FLOW, () => {
  it.each<[string, (commit: string) => void]>([
    ["reverted it", (commit) => u.revertByHand(commit)],
    ["fixed it", () => u.onMain({ "nine.txt": "fine now" })],
  ])("nothing is opened: they %s before the undo was", async (_, act) => {
    u = await undoWorld();
    const commit = u.merged(9, { "nine.txt": "9" });
    await u.look();
    act(commit);
    await u.settle();
    expect(u.row(109)).toMatchObject({ red: false });
    expect(await u.held()).toBeNull();
    expect(u.state(9)).toBe("merged");
    nothingUndone();
  });

  it("the undo's PR is closed with why, since main passes again", async () => {
    const commit = await undoOpen();
    u.revertByHand(commit);
    u.github.onUndo = "success";
    await u.settle();
    expect(u.undo()?.state).toBe("CLOSED");
    expect(u.writes()).toEqual(["pr create --base", "pr close 201"]);
    expect(u.state(9)).toBe("merged");
  });

  it("the undo's PR is closed when they reverted it and main fails for another reason", async () => {
    const commit = await undoOpen();
    u.revertByHand(commit, "failure");
    await u.settle();
    expect(u.undo()?.state).toBe("CLOSED");
    expect((await u.board()).main?.says).toBe(
      "Pull request #109 broke main, and iStack won't undo it: what it brought is out of main already. iStack merges nothing else by itself until main passes again.",
    );
  });

  it("nothing is opened while their repair is still being checked", async () => {
    u = await undoWorld();
    u.merged(9, { "nine.txt": "9" });
    await u.look();
    const repair = u.onMain({ "nine.txt": "fine now" }, "running");
    await u.look(3);
    nothingUndone();
    expect((await u.board()).main?.says).toContain("newest commit is still being checked");
    u.github.main.set(repair, "failure");
    await u.look(2);
    // It didn't help, and now clashes with the undo.
    expect((await u.board()).main?.says).toContain("clashes with it");
  });

  it("their merge of the undo counts though it goes in between two reads of one look", async () => {
    await undoOpen();
    let gone = false;
    u.github.after = async ([noun, verb]) => {
      if (gone || noun !== "pr" || verb !== "list") return;
      gone = true;
      u.mergeUndo();
    };
    await u.settle();
    expect(gone).toBe(true);
    expect(u.row(109)).toMatchObject({ state: "returned", red: false });
  });

  it("their own merge of the undo counts as the engine's", async () => {
    await undoOpen();
    u.mergeUndo();
    await u.settle();
    expect(u.row(109)).toMatchObject({ state: "returned", red: false });
  });
});
