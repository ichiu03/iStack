// The default branch breaks after iStack merged something (engine/src/conductor/undo.ts): who is
// blamed, what is held, the undo's PR and when it goes in. Over a real store, real git and a pretend
// GitHub (test-support/undo-world.ts).
import { afterEach, describe, expect, it, vi } from "vitest";
import { MINUTE } from "../../test-support/merge-world.ts";
import { answer } from "../../test-support/review-world.ts";
import { TASTE } from "../../test-support/taste-file.ts";
import { type Check, type UndoWorld, undoWorld } from "../../test-support/undo-world.ts";
import { pickTaste } from "../src/conductor/taste.ts";

const FLOW = { timeout: 60_000 };

let u: UndoWorld;

afterEach(async () => {
  vi.restoreAllMocks();
  await u.close();
});

/** Ticket #9's merge broke main, and its undo's PR is open, its own checks still running. */
const undoOpen = async () => {
  u = await undoWorld();
  return u.withUndo();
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
      "Main fails its checks since pull request #107, but iStack doesn't blame it: they failed before it too, so repair main yourself. iStack merges nothing else by itself until main passes again.";
    expect((await u.board()).main).toEqual({ broken: true, says });
    nothingUndone();
  });

  it.each<[Check, string]>([
    ["cancelled", '"check" was cancelled'],
    ["timed_out", '"check" ran out of time'],
    // GitHub says "failure" of the check that gathers the others.
    ["part cancelled", '"windows (2)" was cancelled'],
    ["part timed_out", '"windows (2)" ran out of time'],
    ["skipped", '"check" was skipped'],
    // GitHub had no minutes left for it, or for one it gathers.
    ["unstarted", '"check" was never started by GitHub'],
    ["part unstarted", '"windows (2)" was never started by GitHub'],
  ])("isn't known when its check was %s: it says so and blames nothing", async (check, why) => {
    u = await undoWorld();
    await u.merge107(check);
    await u.look(2);
    expect(u.row()).toMatchObject({ state: "watching", red: false });
    const says = `iStack can't tell whether pull request #107 broke main: ${why}, so run its checks again on GitHub. It undoes nothing.`;
    expect((await u.board()).main).toEqual({ broken: false, says });
    expect(await u.held()).toBeNull();
    // Someone runs it again: it counts for what it comes to.
    u.github.main.set(u.tip(), "success");
    await u.look(2);
    expect(u.row()).toMatchObject({ state: "fine", why: null });
    nothingUndone();
  });

  it.each<Check>(["cancelled", "timed_out", "part cancelled", "skipped", "neutral"])(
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

  it("is red all the same when another check really failed beside one that never started", async () => {
    u = await undoWorld();
    await u.merge107("unstarted, part failure");
    await u.look(2);
    expect(u.row()).toMatchObject({ state: "broke", red: true });
  });

  it("isn't known while GitHub doesn't answer: it says so, and goes on once it does", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    u = await undoWorld();
    await u.merge107();
    await u.lookOffline(2);
    expect(u.row()).toMatchObject({ state: "watching", red: false });
    expect(u.row()?.why).toBeTruthy();
    expect((await u.board()).main?.broken).toBe(false);
    nothingUndone();
    await u.look();
    expect(u.row()?.state).toBe("broke");
  });

  it("waits while a check runs or hasn't started, on it or on the commit before it", async () => {
    u = await undoWorld();
    const commit = await u.merge107("none");
    const before = u.git("rev-parse", `${commit}^1`);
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

  it("gives up when a look made after a day still gets no answer, and says so", async () => {
    u = await undoWorld();
    await u.merge107("cancelled");
    await u.look();
    u.pass(25 * 60 * MINUTE);
    await u.look();
    const why = '"check" was cancelled, so look at main yourself';
    expect(u.row()).toMatchObject({ state: "unsure", why });
    expect((await u.board()).main?.says).toContain(why);
    u.github.main.set(u.tip(), "failure");
    await u.settle();
    expect(u.row()?.state).toBe("unsure");
    nothingUndone();
  });

  it("is still found after the Mac slept for more than a day", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    u = await undoWorld();
    await u.merge107();
    u.pass(25 * 60 * MINUTE);
    // Nothing else goes in before it was looked at, and no network yet is no answer.
    expect(await u.held()).toContain("hasn't been able to look at main since it merged");
    await u.lookOffline();
    expect(await u.held()).toContain("hasn't been able to look at main since it merged");
    await u.look();
    expect(u.row()).toMatchObject({ state: "broke", red: true });
  });

  it("is never asked of a merge the engine didn't make", async () => {
    u = await undoWorld();
    await u.w.review();
    u.m.w.github.merge(); // the user merges it
    u.github.main.set(u.tip(), "failure");
    await u.settle();
    expect(u.row()).toBeUndefined();
    nothingUndone();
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
    await u.catchesUp(merges);
    expect(asked()).toBe(2);
    expect(u.state()).toBe("merged");
  });

  it("nor is work changed to an answer the user picked, though they just asked for that", async () => {
    // Its run's work, what the pick changed, and that again on the main that was undone.
    u = await undoWorld({ answers: ["ship", "ship", "ship"].map(() => answer("ship")) });
    await u.w.review();
    u.merged(9, { "nine.txt": "9" });
    u.github.onUndo = "running";
    await u.look(2);
    u.w.inStore((store) => {
      store.keepTastes({ ...u.w.key, attempt: 1 }, [TASTE]);
      pickTaste(store, u.w.key, { attempt: 1, place: 0, choice: 1 }, u.m.now());
    });
    await u.w.run();
    await u.w.review(); // of what the pick changed
    const merges = u.m.newMerges({ gh: u.gh });
    await merges.poll();
    expect(u.w.inStore((store) => store.tastes(u.w.key.repo, u.w.key.number))).toMatchObject([
      { current: 1, went: null },
    ]);
    expect(u.state()).toBe("in_review");
    expect(u.w.inStore((store) => store.latestReview(u.w.key.repo, 7))?.verdict).toBe("ship");
    expect(u.github.calls.filter(([, verb]) => verb === "merge")).toEqual([]);

    u.github.onUndo = "success";
    await u.look(4);
    await u.catchesUp(merges);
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

describe("once main passed with the merge still in, and fails for something newer", FLOW, () => {
  const NEWER =
    "Main fails its checks for something newer than pull request #109, after which it had passed them, so repair main yourself.";
  /** The merge stays, with its undo closed, and nothing else goes in until main passes. */
  const stays = async () => {
    u.github.onUndo = "success";
    await u.settle();
    expect([u.undo()?.state, u.state(9)]).toEqual(["CLOSED", "merged"]);
    expect(u.files()).toMatchObject({ "nine.txt": "9", "newer.txt": "n" });
    expect(u.writes()).toEqual(["pr create --base", "pr close 201"]);
    expect(u.row(109)).toMatchObject({ state: "red", red: true });
    expect(await u.held()).toContain(NEWER);
    expect((await u.board()).main).toMatchObject({ broken: true });
    u.onMain({ "newer.txt": "fixed" });
    await u.settle();
    expect([await u.held(), u.state(9), u.row(109)?.red]).toEqual([null, "merged", false]);
  };

  it("its undo is closed, when the repair's checks ended after the next commit was pushed", async () => {
    await undoOpen();
    const repair = u.onMain({ "fix.txt": "fixed" }, "running");
    await u.look();
    const newer = u.onMain({ "newer.txt": "n" }, "running");
    await u.look();
    u.github.main.set(repair, "success").set(newer, "failure");
    await stays();
  });

  it("its undo is closed, when the Mac slept through the repair", async () => {
    await undoOpen();
    u.onMain({ "fix.txt": "fixed" });
    u.onMain({ "newer.txt": "n" }, "failure");
    u.pass(10 * 60 * MINUTE);
    await stays();
  });

  it("no undo is made, when nobody had looked at main before that", async () => {
    u = await undoWorld();
    u.merged(9, { "nine.txt": "9" });
    u.onMain({ "fix.txt": "fixed" });
    u.onMain({ "newer.txt": "n" }, "failure");
    await u.settle();
    expect(await u.held()).toContain(NEWER);
    expect(u.state(9)).toBe("merged");
    nothingUndone();
  });

  it("its undo is closed once merging is on again, though main still fails", async () => {
    await undoOpen();
    await u.m.set("off");
    u.onMain({ "fix.txt": "fixed" });
    u.onMain({ "newer.txt": "n" }, "failure");
    await u.settle();
    expect(u.undo()?.state).toBe("OPEN");
    await u.m.set("on");
    await stays();
  });

  it("its ticket goes back when it was taken out by hand in between", async () => {
    const commit = await undoOpen();
    u.revertByHand(commit);
    u.onMain({ "newer.txt": "n" }, "failure");
    await u.settle();
    expect(u.undo()?.state).toBe("CLOSED");
    expect(u.row(109)).toMatchObject({ state: "returned", red: true });
    expect(u.state(9)).not.toBe("merged");
  });

  it.each<[Check, string]>([
    ["cancelled", '"check" was cancelled, so run its checks again on GitHub'],
    ["none", "no check ran, so repair main yourself"],
    ["running", "the checks haven't finished"],
  ])("isn't known while a commit after it came to: %s; then its undo waits", async (came, why) => {
    u = await undoWorld();
    u.merged(9, { "nine.txt": "9" });
    const between = u.onMain({ "between.txt": "b" }, came);
    u.onMain({ "newer.txt": "n" }, "failure");
    await u.settle();
    nothingUndone();
    expect((await u.board()).main?.says).toContain(`on ${between.slice(0, 7)}, ${why}`);
    u.github.main.set(between, "failure"); // it failed all along
    await u.settle();
    expect(u.undo()?.state).toBe("MERGED");
  });
});

describe("the undo", FLOW, () => {
  it("is a PR of its own, merged once its checks pass, and the ticket goes on", async () => {
    u = await undoWorld();
    const commit = await u.merge107();
    const before = u.files(`${commit}^1`);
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
    expect((await u.board()).main?.says).toContain("so look at it and merge it yourself");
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
    expect((await u.board()).main?.says).toContain('"check" failed, so repair main yourself');
  });

  it("isn't opened again once the user closed it, but goes on if they do", async () => {
    await undoOpen();
    const undo = u.undo() as { state: string };
    undo.state = "CLOSED";
    u.github.onUndo = "success";
    await u.settle();
    expect(u.github.pulls).toHaveLength(1);
    expect((await u.board()).main?.says).toContain("you closed it, so repair main yourself");
    expect(u.state(9)).toBe("merged");
    undo.state = "OPEN";
    await u.settle();
    expect(undo.state).toBe("MERGED");
    expect(u.state(9)).not.toBe("merged");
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
      says: "Pull request #109 broke main, and pull request #201 undid it, but main still fails its checks, so repair main yourself. iStack merges nothing else by itself until main passes again.",
    });
    expect(u.github.pulls).toHaveLength(1);
    u.github.main.set(commit, "success");
    await u.look();
    expect(await u.held()).toBeNull();
  });
});

describe("when the user was faster", FLOW, () => {
  it.each<[string, (commit: string) => void, boolean]>([
    ["reverted it", (commit) => u.revertByHand(commit), true],
    ["fixed it", () => u.onMain({ "nine.txt": "fine now" }), false],
  ])("nothing is opened: they %s before the undo was", async (_, act, goesBack) => {
    u = await undoWorld();
    const commit = u.merged(9, { "nine.txt": "9" });
    await u.look();
    act(commit);
    await u.settle();
    expect(u.row(109)).toMatchObject({ red: false });
    expect(await u.held()).toBeNull();
    // Its ticket goes on only when the merge is out.
    expect(u.state(9) !== "merged").toBe(goesBack);
    expect(u.writes()).toEqual(goesBack ? ["issue reopen 9"] : []);
    expect(u.pushes()).toEqual([]);
  });

  it("the undo's PR is closed with why, and the ticket goes back, since they took the merge out", async () => {
    const commit = await undoOpen();
    u.revertByHand(commit);
    u.github.onUndo = "success";
    await u.settle();
    expect(u.undo()?.state).toBe("CLOSED");
    expect(u.writes()).toEqual(["pr create --base", "pr close 201", "issue reopen 9"]);
    expect(u.state(9)).not.toBe("merged");
    const route = u.w.inStore((store) => store.routedTicket("owner/repo", 9)?.route);
    expect(route?.reason).toContain(
      "main broke after pull request #109 was merged, so it was taken out again",
    );
  });

  it("the undo's PR is closed when they reverted it and main fails for another reason", async () => {
    const commit = await undoOpen();
    u.revertByHand(commit, "failure");
    await u.settle();
    expect(u.undo()?.state).toBe("CLOSED");
    expect((await u.board()).main?.says).toBe(
      "Pull request #109 broke main, and it was taken out again, but main still fails its checks, so repair main yourself. iStack merges nothing else by itself until main passes again.",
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
