// What the undo of a merge that broke main won't do, and what it says instead (engine/src/conductor/
// undo.ts): a check that fails for no reason of the merge's, a merge it can't make out, settings that are
// off, a main that can't pass by itself. Over real git and a pretend GitHub (test-support/undo-world.ts).
import { readFile, writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { MINUTE } from "../../test-support/merge-world.ts";
import { switchReviews, TICKET } from "../../test-support/review-world.ts";
import { type Check, type UndoWorld, undoWorld } from "../../test-support/undo-world.ts";
import { mirrorOf, serial } from "../src/conductor/isolation.ts";

const FLOW = { timeout: 60_000 };
const DAY = 24 * 60 * MINUTE;

let u: UndoWorld;
afterEach(async () => {
  vi.restoreAllMocks();
  await u.close();
});

const says = async () => (await u.board()).main?.says;
type Undo = NonNullable<ReturnType<UndoWorld["undo"]>>;
const undo = () => u.undo() as Undo;

/** Ticket #9's merge broke main, and its undo's PR is open, its own checks still running. */
async function undoOpen(files?: Record<string, string | null>) {
  u = await undoWorld();
  return u.withUndo(files);
}

/** #109's checks failed while those of the commit before it still run. */
async function failedAfterRunning() {
  u = await undoWorld();
  const commit = u.merged(9, { "nine.txt": "9" });
  u.github.main.set(u.git("rev-parse", `${commit}^1`), "running");
  await u.look();
  return commit;
}

/** The undo's checks pass from now on, and the engine has its time to go on. */
async function undoPasses() {
  u.github.onUndo = "success";
  await u.settle();
}

describe("nobody is blamed", FLOW, () => {
  it("when the very same files had passed on the merge's own pull request", async () => {
    u = await undoWorld();
    u.merged(9, { "nine.txt": "9" }, "failure", { alone: true });
    await u.settle();
    expect(u.row(109)).toMatchObject({ state: "red", red: true, broke: null });
    expect(await says()).toBe(
      "Main fails its checks since pull request #109, but iStack doesn't blame it: the same files had passed on that pull request, so run its checks again on GitHub. iStack merges nothing else by itself until main passes again.",
    );
    expect(u.writes()).toEqual([]);
    u.github.main.set(u.tip(), "success"); // they did
    await u.settle();
    expect(await u.held()).toBeNull();
    expect(u.state(9)).toBe("merged");
  });

  it("when GitHub squashed the pull request, which leaves no merge to undo", async () => {
    u = await undoWorld();
    u.merged(9, { "nine.txt": "9" });
    const squashed = u.onMain({ "squashed.txt": "s" }, "failure");
    u.github.merged.set(109, squashed);
    await u.settle();
    expect(u.row(109)).toMatchObject({ state: "red", red: true });
    expect(await says()).toContain("GitHub didn't make a merge commit of it");
    expect(u.writes()).toEqual([]);
  });

  it("and what GitHub fails to say later doesn't take the reason's place", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    u = await undoWorld();
    u.onMain({ "x.txt": "x" }, "failure");
    u.merged(9, { "nine.txt": "9" });
    await u.look();
    await u.lookOffline();
    expect(await says()).toContain("they failed before it too");
  });
});

describe("a merge whose checks failed is let go", FLOW, () => {
  it("when no check ever ran on the commit before it, once main passes again", async () => {
    u = await undoWorld();
    u.onMain({ "skip.txt": "s" }, "none", "Docs [skip ci]");
    const commit = u.merged(9, { "nine.txt": "9" });
    u.github.main.set(u.git("rev-parse", `${commit}^1`), "none");
    await u.look();
    expect(u.row(109)).toMatchObject({ state: "watching", red: true });
    await u.look(3);
    expect(u.row(109)).toMatchObject({ state: "red", red: true });
    expect(await says()).toContain(
      "no check ran on the commit before it, so repair main yourself. iStack merges nothing else",
    );
    u.onMain({ "fix.txt": "fixed" });
    await u.look();
    expect([await u.held(), u.state(9), u.writes()]).toEqual([null, "merged", []]);
  });

  it("when the checks on the commit before it never finish, a day later", async () => {
    await failedAfterRunning();
    u.pass(DAY);
    await u.look();
    expect(u.row(109)?.state).toBe("red");
    expect(await says()).toContain("the checks never finished on the commit before it");
  });

  it.each<[string, "running" | "success"]>([
    ["when they are run again", "running"],
    ["when they pass, run again", "success"],
  ])("%s, before anybody was blamed", async (_, again) => {
    const commit = await failedAfterRunning();
    expect(await u.held()).toContain("the commit before it haven't finished");
    u.github.main.set(commit, again);
    await u.look();
    expect([await u.held(), (await u.board()).main]).toEqual([null, undefined]);
  });
});

describe("a merge blamed for a flake", FLOW, () => {
  it.each<[Check, string]>([
    ["success", "is let go: its undo is closed"],
    ["running", "waits for them: its undo isn't merged"],
    ["cancelled", "waits: its undo isn't merged"],
  ])("whose own checks are run again to %s %s, though newer work fails", async (again) => {
    const commit = await undoOpen();
    u.github.main.set(commit, again);
    u.onMain({ "newer.txt": "n" }, "failure");
    u.github.onUndo = "success";
    await u.settle();
    expect(undo().state).toBe(again === "success" ? "CLOSED" : "OPEN");
    expect([u.state(9), Object.keys(u.files())]).toEqual([
      "merged",
      expect.arrayContaining(["nine.txt", "newer.txt"]),
    ]);
  });
});

describe("the undo waits", FLOW, () => {
  it("when it would push what looks like a secret, which isn't put on GitHub", async () => {
    u = await undoWorld();
    const secret = ["gh", "p_", "a1B2".repeat(9)].join("");
    u.onMain({ "keys.txt": `${secret}\n` });
    u.merged(9, { "keys.txt": "none\n" });
    await u.look(2);
    expect(await says()).toMatch(
      /^Pull request #109 broke main\. Its undo waits: it would push what looks like a secret \(.+\), so repair main yourself\./,
    );
    expect(await says()).not.toContain(secret);
    expect(u.pushes()).toEqual([]);
    // It is asked of git again only after a while, 5 minutes.
    const { next_at } = u.row(109) ?? {};
    expect(Date.parse(next_at ?? "") - u.m.now().getTime()).toBeGreaterThan(-MINUTE);
  });

  it("when git fails on this Mac, which isn't told as GitHub's doing", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    u = await undoWorld();
    u.merged(9, { "nine.txt": "9" });
    await u.look();
    vi.stubEnv("TMPDIR", "/nowhere/at/all");
    await u.look();
    vi.unstubAllEnvs();
    expect(errors).toHaveBeenCalled();
    expect(await says()).toContain("Its undo waits: git failed on this Mac");
    await u.settle();
    expect(u.undo()?.state).toBe("MERGED");
  });

  it.each<[string, () => void, string]>([
    ["is a draft", () => Object.assign(undo(), { draft: true }), "so mark it ready on GitHub"],
    [
      "goes into another branch",
      () => Object.assign(undo(), { base: "other" }),
      "it no longer goes into main, so set that back on GitHub",
    ],
  ])("when it %s, by the user's hand", async (_, change, why) => {
    await undoOpen();
    change();
    await undoPasses();
    expect(undo().state).toBe("OPEN");
    expect(await says()).toContain(why);
    expect(u.writes()).toEqual(["pr create --base"]);
  });

  it("for the user when it is in .github, unless the guard says they approved it", async () => {
    await undoOpen({ ".github/CODEOWNERS": "* @someone\n" });
    await undoPasses();
    expect(undo().state).toBe("OPEN");
    expect(await says()).toContain("add the tests-approved label to pull request #201 to undo it");
    // Also when a guard from before it knew of all of .github lets it through.
    u.github.guard = { state: "success", description: "No existing tests changed." };
    await u.settle();
    expect(undo().state).toBe("OPEN");
    expect(await says()).toContain("it changes files in .github, so look at it and merge it");
    const description = `Approved by the user at ${undo().head}.`;
    u.github.guard = { state: "success", description };
    await u.settle();
    expect(undo().state).toBe("MERGED");
  });

  it("for the user when others' changes clash with it, and is never an agent's to settle", async () => {
    await undoOpen();
    const [theirs = ""] = u.git("diff", "--name-only", `main...${u.w.github.head}`).split("\n");
    u.onMain({ "nine.txt": "someone's nine\n", [theirs]: "someone's too\n" }, "failure");
    u.w.github.pr.mergeable = "CONFLICTING";
    await undoPasses();
    const runs = () => u.w.inStore((store) => [TICKET, 9].map((n) => store.attempts(FAKE_REPO, n)));
    const before = JSON.stringify(runs());
    for (let i = 0; i < 3; i++) {
      await u.w.review();
      await u.look();
    }
    const { mergeable } = JSON.parse(
      await u.gh(["pr", "view", String(undo().number), "-R", FAKE_REPO, "--json", "mergeable"]),
    );
    expect([mergeable, undo().state]).toEqual(["CONFLICTING", "OPEN"]);
    expect(await says()).toContain(
      "what others changed since clashes with it, so repair main yourself",
    );
    expect([JSON.stringify(runs()), u.state(9)]).toEqual([before, "merged"]);
    const { tickets } = await u.board();
    expect(tickets.filter((one) => one.again || one.state === "approved")).toEqual([]);
    expect(u.writes()).toEqual(["pr create --base"]);
    // The ticket's own is its agent's, once main is whole again.
    expect(u.w.inStore((store) => store.reviewWait(FAKE_REPO, TICKET))).toBe(
      "main has to pass its checks first",
    );
  });

  it("while the guard hasn't said anything yet", async () => {
    await undoOpen();
    u.github.guard = { state: "pending", description: "Checking." };
    await undoPasses();
    expect(undo().state).toBe("OPEN");
    expect(await says()).toContain("`test-guard` is still looking at it");
    u.github.guard = null;
    await u.settle();
    expect(undo().state).toBe("MERGED");
  });

  it("and a fork's pull request of the same branch name is never taken for it", async () => {
    u = await undoWorld();
    u.merged(9, { "nine.txt": "9" });
    const theirs = { number: 200, branch: "istack/undo-109", title: "", body: "", base: "main" };
    const head = u.git("rev-parse", "main~2");
    const plain = { labelled: false, draft: false, fork: true, head };
    u.github.pulls.push({ ...theirs, ...plain, state: "MERGED" });
    await u.settle();
    expect(u.github.pulls.map(({ number, state }) => [number, state])).toEqual([
      [200, "MERGED"],
      [202, "MERGED"],
    ]);
    expect(u.row(109)?.undo_pr).toBe(202);
  });

  it("two minutes before GitHub is asked to merge it again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await undoOpen();
    u.github.onUndo = "success";
    let asked = 0;
    // GitHub took it, but the answer was lost, and it doesn't show it yet.
    u.github.before = async ([, verb]) => {
      if (verb !== "merge") return;
      asked += 1;
      throw new Error("dial tcp: i/o timeout");
    };
    const poll = async (ms: number) => {
      u.pass(ms);
      await u.newUndos().poll();
    };
    await poll(0);
    expect(asked).toBe(1);
    await poll(MINUTE + 1000);
    expect(asked).toBe(1);
    await poll(MINUTE);
    expect(asked).toBe(2);
  });
});

describe("a merge that is taken out another way", FLOW, () => {
  it("has it back when a merge nobody blamed is reverted by hand", async () => {
    u = await undoWorld();
    const commit = u.merged(9, { "nine.txt": "9" }, "failure", { alone: true });
    await u.look(2);
    u.revertByHand(commit);
    await u.settle();
    expect(u.row(109)).toMatchObject({ state: "returned", red: false });
    expect(u.state(9)).not.toBe("merged");
  });

  it("isn't looked at any more once main was repaired with it in, and its undo is closed", async () => {
    await undoOpen();
    u.onMain({ "fix.txt": "fixed" }); // main passes with the merge still in
    await u.settle();
    expect([undo().state, await u.held(), u.state(9)]).toEqual(["CLOSED", null, "merged"]);
    const asked = u.github.calls.length;
    u.pass(DAY);
    await u.settle();
    expect(u.github.calls).toHaveLength(asked);
  });

  it.each<[string, (commit: string) => void, string]>([
    ["repaired", () => u.onMain({ "fix.txt": "fixed" }), "merged"],
    ["undone by hand", (commit) => u.revertByHand(commit), "awaiting_approval"],
  ])(
    "has its undo closed once merging is on again, when main was %s while it was off",
    async (_, mend, then) => {
      const commit = await undoOpen();
      await u.m.set("off");
      mend(commit);
      await u.settle();
      expect([undo().state, u.row(109)?.red]).toEqual(["OPEN", false]);
      await u.m.set("on");
      await u.settle();
      expect([undo().state, u.state(9)]).toEqual(["CLOSED", then]);
      const asked = u.github.calls.length;
      await u.settle();
      expect(u.github.calls).toHaveLength(asked);
    },
  );

  it("has its ticket back when the user merges the undo that merging being off left open", async () => {
    await undoOpen();
    await u.m.set("off");
    u.onMain({ "fix.txt": "fixed" });
    await u.settle();
    u.mergeUndo();
    await u.settle();
    expect(u.row(109)).toMatchObject({ state: "undone", undo_pr: 201 });
    await u.m.set("on");
    await u.settle();
    expect([u.row(109)?.state, u.state(9)]).toEqual(["returned", "awaiting_approval"]);
  });

  it("whose undo has others' commits keeps that pull request open", async () => {
    const commit = await undoOpen();
    u.addToUndo(109);
    u.revertByHand(commit);
    await u.settle();
    expect(undo().state).toBe("OPEN");
    expect(u.writes()).toEqual(["pr create --base", "issue reopen 9"]);
  });
});

describe("the settings", FLOW, () => {
  it("off: it looks, says what it would do, and does nothing on GitHub until it is on", async () => {
    u = await undoWorld();
    u.merged(9, { "nine.txt": "9" });
    await u.m.set("off");
    await u.settle();
    expect(u.row(109)).toMatchObject({ state: "broke", red: true });
    expect(await says()).toBe(
      "Pull request #109 broke main. Merging by itself is off, so turn that on and iStack undoes it.",
    );
    expect(u.writes()).toEqual([]);
    expect(u.pushes()).toEqual([]);
    await u.m.set("on");
    await u.settle();
    expect(u.undo()?.state).toBe("MERGED");
  });

  it("off with the undo open: the user is told to merge it, and the ticket waits once they did", async () => {
    await undoOpen();
    await u.m.set("off");
    await undoPasses();
    expect(await says()).toBe(
      "Pull request #109 broke main. Merging by itself is off, so merge its undo, pull request #201, yourself.",
    );
    u.mergeUndo();
    const issue = u.github.issues.get(9);
    if (issue) issue.state = "OPEN"; // by the user, so that nothing on GitHub keeps the ticket back
    await u.settle();
    expect(u.state(9)).toBe("merged");
    expect(await says()).toContain("goes on only once you turn merging by itself on");
    await u.m.set("on");
    await u.settle();
    expect(u.state(9)).not.toBe("merged");
  });

  it("off while the undo's push waits its turn: nothing is pushed", async () => {
    u = await undoWorld();
    u.merged(9, { "nine.txt": "9" });
    await vi.waitFor(async () => {
      await u.look();
      expect(u.row(109)?.undo_head).toBeTruthy();
    }, FLOW);
    // Other work on the mirror comes first; the user turns it off while that goes on.
    const { runner } = u.w;
    let free = () => {};
    const busy = serial(mirrorOf(runner.deps.isolation, FAKE_REPO), () => {
      return new Promise<void>((done) => {
        free = done;
      });
    });
    const looks = u.look();
    const last = () => u.github.calls.at(-1)?.slice(0, 2);
    await vi.waitFor(() => expect(last()).toEqual(["pr", "list"]), FLOW);
    await u.m.set("off");
    free();
    await Promise.all([busy, looks]);
    expect([u.pushes(), u.writes()]).toEqual([[], []]);
    await u.m.set("on");
    await u.settle();
    expect(undo().state).toBe("MERGED");
  });

  it("reviews off don't stop it: an undo needs none", async () => {
    u = await undoWorld();
    u.merged(9, { "nine.txt": "9" });
    const file = u.w.file("agents.yaml");
    await writeFile(file, switchReviews(await readFile(file, "utf8"), false));
    await u.settle();
    expect(u.undo()?.state).toBe("MERGED");
  });
});

describe("a main that can't pass by itself", FLOW, () => {
  it("is told of once no check started on its newest commit, with what ends it", async () => {
    await undoOpen();
    const tip = u.onMain({ "x.txt": "x" }, "none");
    u.github.made.set(tip, u.m.now().toISOString());
    await u.look();
    expect(await says()).toContain("main's newest commit is still being checked");
    await u.look(3);
    expect(await says()).toBe(
      "Pull request #109 broke main. Its undo is pull request #201, not merged yet: main can't pass by itself: no check ran on its newest commit, so push one that starts them. iStack merges nothing else by itself until main passes again.",
    );
    u.onMain({ "x.txt": "y" });
    await u.settle();
    expect(await u.held()).toBeNull();
  });

  it("is told of when GitHub no longer requires a check, after the undo too", async () => {
    await undoOpen();
    u.mergeUndo("failure");
    await u.settle();
    u.github.required = [];
    await u.settle();
    expect(await says()).toBe(
      "Pull request #109 broke main, and pull request #201 undid it, but main can't pass by itself: GitHub requires no checks on main, so have GitHub require them again. iStack merges nothing else by itself until main passes again.",
    );
  });
});

it("an engine whose undo another one has made again doesn't write over it", FLOW, async () => {
  const commit = await undoOpen();
  let made = false;
  // While it reads whether its undo is still right, the other finds main moved on, and notes a new one.
  u.github.after = async (args) => {
    if (made || !args.some((arg) => arg.includes("event=pull_request"))) return;
    made = true;
    u.w.inStore((store) => {
      const row = store.mainWatch("owner/repo", 109);
      if (row) store.putWatch({ ...row, undo_head: commit, why: "theirs" });
    });
  };
  await u.look();
  expect(made).toBe(true);
  expect(u.row(109)).toMatchObject({ undo_head: commit, why: "theirs" });
});

it("the user's yes to a ticket goes once its merge is there to stay", FLOW, async () => {
  u = await undoWorld();
  const commit = await u.merge107();
  const yes = () => u.w.inStore((store) => store.yes("owner/repo", 7));
  await u.look();
  expect(yes()).toBeDefined();
  u.onMain({ "fix.txt": "fixed" });
  await u.settle();
  expect(u.row()).toMatchObject({ state: "red", red: false, merge_commit: commit });
  expect(yes()).toBeUndefined();
});
