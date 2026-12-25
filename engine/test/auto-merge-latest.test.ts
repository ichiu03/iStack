// Merging by itself while `main` moves: what passed is checked again on the newest `main` when any file of
// that changed since, and only then; never for ever, and with why where the user sees it. Over a real store
// and git, with a fake gh (test-support/merge-world.ts) that updates a branch by a real merge.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import type { MergeWorld } from "../../test-support/merge-world.ts";
import { MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import { sqlOn } from "../../test-support/one-owner-world.ts";
import { seedInReview } from "../../test-support/review-seed.ts";
import { answer, PR, PR_BODY, TICKET } from "../../test-support/review-world.ts";
import { type Board, ROUTES, type Ticket } from "../src/api.ts";
import type { MergeRow } from "../src/conductor/merge-rows.ts";
import { withLock } from "../src/settings.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 }); // real git, on a Mac that may be busy

const AGAIN = "so iStack updates its branch and checks it again";
const USED = "since it was checked, main gained changes to engine/src/used.ts";
const WAITS = `${USED}, ${AGAIN}`;
const used = (n: number) => ({ "engine/src/used.ts": `export const used = ${n};\n` });

let m: MergeWorld;
/** What GitHub does when asked to bring the PR's branch up to date, and how often it was. */
let update: () => unknown;
let updates: number;

beforeEach(async () => {
  m = await mergeWorld(Array.from({ length: 6 }, () => answer("ship")));
  updates = 0;
  update = () => m.w.github.update();
  m.github.answer = async (args) => {
    if (!args.some((one) => one.endsWith(`/pulls/${PR}/update-branch`))) return undefined;
    updates += 1;
    update();
    return {};
  };
  m.w.github.gain({ ...used(0), "engine/src/other.ts": "export const other = 0;\n" });
  m.w.github.update();
  await m.w.push({ "engine/src/work.ts": 'export { used } from "./used.ts";\n' });
  m.w.inStore((store) => store.keepOwnCommit(m.w.key, m.w.github.head, 1));
  await m.w.review();
  await m.set("on");
});
afterEach(() => m.close());

async function look() {
  m.pass(5 * MINUTE);
  await m.merges.poll();
  return m.row()?.why ?? null;
}
/** Its branch is brought up to date, passes there, and goes in. */
async function updated() {
  m.w.github.update();
  await passesAgain();
}
/** It is reviewed on what its branch has now, and goes in. */
async function passesAgain() {
  await m.w.review();
  expect(await look()).toBeNull();
  expect(m.state()).toBe("merged");
}
/** Until when it isn't looked at again is a minute at most. */
const soon = () =>
  expect(Date.parse(m.row()?.next_at ?? "") - m.now().getTime()).toBeLessThanOrEqual(MINUTE);
const notes = async () => (await m.catchUp()).merged[0]?.notes ?? [];
const inReport = async () => {
  const { waiting, ready } = await m.catchUp();
  return [...waiting, ...ready].find((one) => one.number === TICKET);
};
const retests = () => m.w.inStore((store) => store.retests(FAKE_REPO, PR));
/** `main` is taken back to before its last commit, as by a forced push. */
const takeBack = () => m.w.github.git("update-ref", "refs/heads/main", "main~1");
/** Another ticket's PR, #120 of ticket #20, as an engine last left its merge. */
const other = (row: Partial<MergeRow> = {}) =>
  m.w.inStore((store) => {
    const at = m.now().toISOString();
    if (!store.ticket(FAKE_REPO, 20)) seedInReview(store, FAKE_REPO, m.w.dir, 20, "Another");
    store.putMerge({
      ...{ repo: FAKE_REPO, number: 20, pr: 120, head: "b".repeat(40), state: "merged", why: null },
      ...{ proof: null, tries: 0, claimed_at: at, next_at: at, ...row },
    } as MergeRow);
  });

describe("main moved after a PR passed", () => {
  it("by a file: it is checked again on the newest main, and only then merged", async () => {
    m.w.github.gain(used(1));
    const old = m.w.github.head;
    m.github.view.mergeStateStatus = "BEHIND"; // where the branch's rules ask for that too
    expect(await look()).toBe(WAITS);
    m.github.view.mergeStateStatus = "CLEAN";
    expect((await m.w.board()).tickets.find(({ number }) => number === TICKET)?.run).toMatchObject({
      merge_wait: WAITS,
    });
    expect(updates).toBe(1);
    const both = m.w.github.head;
    expect(both).not.toBe(old);
    expect(m.w.github.git("show", `${both}:engine/src/used.ts`)).toContain("= 1");
    await look(); // nobody has checked the two together yet
    expect(m.asked()).toEqual([]);

    await m.w.review();
    expect(m.seen.at(-1)?.pr.head).toBe(both);
    expect(await look()).toBeNull();
    expect([m.asked().length, m.state(), updates]).toEqual([1, "merged", 1]);
    expect(m.asked()[0]).toContain(both);
    expect(await notes()).toContain(`It was checked again before it went in: ${USED}.`);
  });

  it("by a file, once its ticket changed too: another check of it isn't paid for", async () => {
    m.w.github.issue.body += "\nAnd what nobody has built.";
    m.w.github.gain(used(1));
    expect(await look()).toMatch(/^its ticket changed since you said yes, so it waits: /);
    expect([updates, m.asked().length]).toEqual([0, 0]);
  });

  it.each<[string, Record<string, string | null>[], string]>([
    [
      "one file it has nothing to do with",
      [{ "engine/src/other.ts": "other\n" }],
      "changes to engine/src/other.ts",
    ],
    ["a document only", [{ "docs/more.md": "more\n" }], "changes to docs/more.md"],
    ["one file less", [{ "engine/src/other.ts": null }], "changes to engine/src/other.ts"],
    ["several", [{ "a.txt": "a\n", "b.txt": "b\n" }], "changes to other files"],
    // CI may have passed it together with the first.
    [
      "a commit that is undone by the next",
      [used(1), used(0)],
      "commits that leave its files as they were",
    ],
    ["commits that change no file", [{}, {}], "commits that leave its files as they were"],
  ])("by %s: that is enough, whatever it is", async (_, gains, said) => {
    for (const files of gains) m.w.github.gain(files);
    expect(await look()).toBe(`since it was checked, main gained ${said}, ${AGAIN}`);
    expect([updates, m.asked()]).toEqual([1, []]);
    await passesAgain();
    expect(m.seen).toHaveLength(2);
  });

  it("while something else holds it: it is checked again only once nothing does", async () => {
    m.w.github.gain(used(1));
    m.github.switches.required = ["check"];
    expect(await look()).toMatch(/^a check is switched off on GitHub/);
    expect(await look()).toMatch(/^a check is switched off on GitHub/);
    m.github.switches.required.push("test-guard");
    m.wantLabel();
    expect(await look()).toMatch(/tests-approved label$/);
    m.github.guard = { state: "success", description: "Fine." };
    m.github.view.mergeStateStatus = "UNSTABLE";
    expect(await look()).toBe("a check on it failed or is still running");
    expect([updates, retests()]).toEqual([0, []]);
    m.github.view.mergeStateStatus = "BEHIND"; // which the check on the newest main settles
    expect(await look()).toBe(WAITS);
    expect(updates).toBe(1);
  });

  it("while something of it isn't proven: that is the user's, and no check is spent on it", async () => {
    m.w.github.gain(used(1));
    m.w.github.pr.body = PR_BODY.replace(/^- C1 .*/m, "- C1 `test/none.test.ts` covers it.");
    await look();
    expect([updates, m.asked(), m.state()]).toEqual([0, [], "needs_user"]);
    expect(m.row()?.ready).toBe(false); // so no turn is kept for it
    expect(m.w.ticket().route?.reason).toContain("isn't all proven: C1 is unproven");
  });

  it("while merging by itself is off: the page compares them for itself, and says so", async () => {
    await m.set("off");
    m.w.github.gain(used(1));
    const page = async () => ((await m.ask("GET", ROUTES.conductorBoard)).body as Board).waiting;
    await expect
      .poll(async () => JSON.stringify(await page()), { timeout: 15_000 })
      .toContain(USED);
    expect(updates).toBe(0);
  });

  it("by hand while it was being checked again: once more, for what that brought", async () => {
    m.w.github.gain(used(1));
    await look();
    m.w.github.gain(used(2)); // during the check
    await m.w.review();
    expect(await look()).toBe(WAITS);
    expect([updates, m.asked().length]).toEqual([2, 0]);
    await m.w.review();
    expect(await look()).toBeNull();
    expect([updates, m.asked().length]).toEqual([2, 1]);
    expect(await notes()).toHaveLength(2);
  });

  it("and the check on both fails: it goes to its ticket's own agent, on the branch with both", async () => {
    m.w.github.gain(used(1));
    await look();
    m.w.github.ci = "red";
    await m.w.review();
    await look();
    expect([m.asked(), m.state()]).toEqual([[], "approved"]);
    expect(m.w.ticket().attempts.at(-1)?.agent).toBe(m.w.ticket().route?.agent);
    expect(m.w.github.git("merge-base", "--is-ancestor", "main", m.w.github.head)).toBe("");
  });

  it("again and again: after three checks it waits for the user, with what to do", async () => {
    for (const n of [1, 2, 3]) {
      m.w.github.gain(used(n));
      expect(await look()).toBe(WAITS);
      await m.w.review();
    }
    expect(m.row()?.held).toBe(false);
    m.w.github.gain(used(4));
    const why = await look();
    expect(why).toBe(
      `${USED}, and iStack has checked it again 3 times already. Update its branch on GitHub to have it checked once more, so it waits for you`,
    );
    await look();
    expect([updates, m.asked(), m.row()?.held]).toEqual([3, [], true]);
    expect(await inReport()).toMatchObject({ recommended: { pick: null } });

    await updated(); // by the user
  });
});

/** Three checks of the PR's, of a run's work. */
const threeChecks = (attempt: number, heads = ["1", "2", "3"]) =>
  m.w.inStore((store) => {
    for (const head of heads)
      store.keepRetest({
        ...{ repo: FAKE_REPO, pr: PR, number: TICKET, attempt, head, tip: "t", why: "changes" },
        at: "2026-12-18T12:00:00.000Z",
      });
  });

describe("the most checks", () => {
  it("are counted for one run's work: a later run's has its own", async () => {
    threeChecks(9);
    m.w.github.gain(used(1));
    expect(await look()).toBe(WAITS);
    expect(updates).toBe(1);
  });

  it("don't stop the last one from being asked for again, while GitHub has yet to do it", async () => {
    threeChecks(1, ["1", "2"]);
    update = () => {};
    m.w.github.gain(used(1));
    for (const times of [1, 2, 3]) {
      expect(await look()).toBe(WAITS);
      expect([updates, retests().length]).toEqual([times, 3]);
    }
  });
});

describe("a branch the user pushed to", () => {
  const PUSHED = `${USED}, and you pushed to its branch, which iStack then leaves alone. Update it on GitHub to have it checked again, so it waits for you`;

  it("isn't updated: it waits and says so, and goes in once they have updated it", async () => {
    await m.w.push({ "engine/src/mine.ts": "export const mine = 1;\n" });
    await m.w.review();
    m.w.github.gain(used(1));
    expect(await look()).toBe(PUSHED);
    expect([updates, retests(), m.asked(), m.row()?.held]).toEqual([0, [], [], true]);
    m.wantLabel();
    expect(await look()).toBe(PUSHED); // first: the label is for the commit they move it to
    m.github.guard = { state: "success", description: "Fine." };
    await updated();
  });

  it.each<[string, () => string, string]>([
    [
      "main themselves, with edits of their own",
      () => {
        const tip = m.w.github.git("rev-parse", "main");
        m.w.github.update();
        return tip;
      },
      "t",
    ],
    [
      "work of their own by GitHub's button",
      () => {
        m.w.github.commit({ "engine/src/more.ts": "export const more = 1;\n" });
        return m.w.github.head;
      },
      "web-flow",
    ],
  ])("stays theirs when they merge %s, though an update was asked for", async (_, theirs, by) => {
    const { github } = m.w;
    update = () => {
      throw Object.assign(new Error("Command failed"), { killed: true });
    };
    github.gain(used(1));
    await look();
    const ran = github.head;
    const second = theirs();
    github.commit({ "engine/src/mine.ts": "export const mine = 1;\n" });
    const who = ["-c", `user.name=${by}`, "-c", "user.email=t@example.com"];
    const both = [`${github.head}^{tree}`, "-m", "Mine", "-p", ran, "-p", second];
    const made = github.git(...who, "commit-tree", ...both);
    github.git("update-ref", `refs/heads/istack/${TICKET}/claude-code/1`, made);
    await m.w.review();
    github.gain(used(2));
    expect(await look()).toBe(PUSHED);
    expect(updates).toBe(1);
  });

  it("is iStack's own again after an update of its own on top of its own", async () => {
    m.w.github.gain(used(1));
    await look();
    await m.w.review();
    // As when the engine died before it noted that the commit GitHub made is its own.
    sqlOn(m.w.file("conductor.db"), "DELETE FROM own_commits WHERE updated = 0");
    m.w.github.gain(used(2));
    expect(await look()).toBe(WAITS);
    expect(updates).toBe(2);
  });
});

describe("main taken back to before what a PR was checked with", () => {
  const BACK =
    "since it was checked, main was taken back to before what it was checked with, and its branch still has what was dropped, which merging it would bring in again, so it waits for you";
  /** Though it passes a review again. */
  const staysHeld = async () => {
    await m.w.review();
    expect(await look()).toBe(BACK);
    expect(m.asked()).toEqual([]);
  };

  it("holds the PR for the user when its branch has what was dropped, until main has it again", async () => {
    const had = m.w.github.git("rev-parse", "main");
    takeBack();
    expect(await look()).toBe(BACK);
    m.w.github.gain({ "engine/src/new.ts": "export const more = 1;\n" }); // which changes nothing about that
    expect(await look()).toBe(BACK);
    expect([updates, m.asked(), m.row()?.held]).toEqual([0, [], true]);
    m.w.github.git("update-ref", "refs/heads/main", had);
    expect(await look()).toBeNull();
    expect(m.state()).toBe("merged");
  });

  it("holds it though a second answer of GitHub's is older than the first", async () => {
    const root = `repos/${FAKE_REPO}/compare/`;
    const old = await m.gh(["api", `${root}${m.w.github.git("rev-parse", "main")}...main`]);
    takeBack();
    const reads = m.github.answer;
    m.github.answer = async (args) => {
      const path = args.at(-1) ?? "";
      const isSecond = path.startsWith(root) && !path.includes(m.w.github.head);
      return isSecond && path.endsWith("...main") ? JSON.parse(old) : reads(args);
    };
    expect(await look()).toBe(BACK);
    expect(m.asked()).toEqual([]);
  });

  it("holds it after another update too: its branch still has what was dropped", async () => {
    takeBack();
    m.w.github.update({ "engine/src/new.ts": "export const more = 2;\n" });
    await staysHeld();
  });

  it("holds it when what was dropped came in after its review, and only its update brought it", async () => {
    m.w.github.gain(used(1));
    await look();
    takeBack(); // before the review of the two together
    await staysHeld();
  });

  it("doesn't when a look saw it, but its branch never got it and nobody checked it with that", async () => {
    update = () => {}; // GitHub took it, and has yet to do it
    m.w.github.gain(used(1));
    expect(await look()).toBe(WAITS);
    takeBack();
    expect(await look()).toBeNull();
    expect(m.state()).toBe("merged");
  });

  /** The PR's newest work, a run's, passes while `main` has what its branch never gets. */
  async function checkedWith() {
    m.w.github.gain(used(1));
    m.w.github.commit({ "engine/src/fix.ts": "export const fix = 1;\n" });
    m.w.inStore((store) => store.keepOwnCommit(m.w.key, m.w.github.head, 1));
    await m.w.review();
    takeBack();
  }

  it("has it checked again on what main is now when it was only checked with that", async () => {
    await checkedWith();
    m.w.github.gain({}); // the newest, with the very files its branch last had
    expect(await look()).toMatch(/^since it was checked, main gained commits that leave its files/);
    expect(updates).toBe(1);
    await passesAgain();
  });

  it("does so once main has something its branch lacks: until then GitHub has nothing to update", async () => {
    await checkedWith();
    expect(await look()).toBe(
      "since it was checked, main was taken back to before what it was checked with, and main has nothing newer to check it with yet. iStack checks it again once it has, or merge it yourself",
    );
    expect([updates, m.asked(), m.row()?.held]).toEqual([0, [], true]);
    m.w.github.gain({ "docs/more.md": "more\n" });
    expect(await look()).toMatch(/docs\/more\.md, so iStack updates its branch/);
    await passesAgain();
    expect(updates).toBe(1);
  });
});

describe("bringing a branch up to date", () => {
  it("is written down before GitHub is asked, so an engine that dies on it has counted it", async () => {
    let counted = -1;
    update = () => {
      counted = retests().length;
    };
    m.w.github.gain(used(1));
    await look();
    expect(counted).toBe(1);
  });

  it("counts though gh ran out of time: three times GitHub did it, then it waits for the user", async () => {
    update = () => {
      m.w.github.update();
      throw Object.assign(new Error("Command failed"), { killed: true });
    };
    for (const n of [1, 2, 3]) {
      m.w.github.gain(used(n));
      expect(await look()).toBe("GitHub didn't answer in time, so its branch isn't up to date yet");
      expect(retests()).toHaveLength(n);
      await m.w.review();
    }
    m.w.github.gain(used(4));
    expect(await look()).toContain("iStack has checked it again 3 times already");
    expect(updates).toBe(3);
  });

  it("late: nothing merges meanwhile, and asking again is no new round", async () => {
    update = () => {}; // GitHub took it, and has yet to do it
    m.w.github.gain(used(1));
    for (const times of [1, 2, 3, 4, 5]) {
      expect(await look()).toBe(WAITS);
      expect([updates, retests().length]).toEqual([times, 1]);
    }
    expect(m.asked()).toEqual([]);
    await updated();
  });

  it("refused: it waits with what GitHub said, is asked for again, and counts as no round", async () => {
    update = () => {
      throw Object.assign(new Error("Command failed"), { stderr: "gh: Forbidden (HTTP 403)" });
    };
    m.w.github.gain(used(1));
    const own = () => m.w.inStore((store) => store.updatedCommits(m.w.key));
    for (const times of [1, 2, 3, 4]) {
      expect(own()).toEqual([]);
      expect(await look()).toMatch(/, so its branch isn't up to date yet$/);
      expect([updates, retests().length, m.asked().length]).toEqual([times, 0, 0]);
    }
  });

  /** What gh throws when GitHub turns an update down since the branch isn't at that commit any more. */
  const moved = () =>
    Object.assign(new Error("Command failed"), {
      stderr: "gh: expected head sha didn’t match current head ref. (HTTP 422)",
    });

  it("refused since another engine's request did it first: that is this round, and iStack's commit", async () => {
    update = () => {
      m.w.github.update();
      throw moved();
    };
    m.w.github.gain(used(1));
    const head = m.w.github.head;
    await look();
    expect(retests()).toMatchObject([{ head }]);
    update = () => m.w.github.update();
    await m.w.review();
    m.w.github.gain(used(2));
    expect(await look()).toBe(WAITS);
    expect([updates, retests().length]).toEqual([2, 2]);
  });

  it("refused since the user pushed to it: that was no round", async () => {
    update = () => {
      m.w.github.commit({ "engine/src/mine.ts": "export const mine = 1;\n" });
      throw moved();
    };
    m.w.github.gain(used(1));
    await look();
    expect([updates, retests()]).toEqual([1, []]);
  });

  it("refused, and nobody can tell where its branch is: it counts, as GitHub may have done it", async () => {
    update = () => {
      m.w.github.update();
      m.offline();
      throw moved();
    };
    m.w.github.gain(used(1));
    await look();
    expect(retests()).toHaveLength(1);
  });

  it("late the first time and refused the next: one round, and what GitHub then does is iStack's own", async () => {
    const fails = [{ killed: true }, { stderr: "gh: Forbidden (HTTP 403)" }];
    update = () => {
      throw Object.assign(new Error("Command failed"), fails[updates - 1]);
    };
    m.w.github.gain(used(1));
    await look();
    expect(await look()).toMatch(/^this login may not do it, so its branch isn't up to date yet$/);
    expect([updates, retests().length]).toEqual([2, 1]);
    m.w.github.update(); // the first request, late
    await m.w.review();
    m.w.github.gain(used(2));
    update = () => m.w.github.update();
    expect(await look()).toBe(WAITS);
    expect(retests()).toHaveLength(2);
  });

  it("isn't asked for when the two conflict: it says so, and waits", async () => {
    m.github.view = Object.assign(m.github.view, { mergeStateStatus: "DIRTY" });
    m.w.github.pr.mergeable = "CONFLICTING";
    m.w.github.gain({ "engine/src/work.ts": "export const used = 9;\n" });
    expect(await look()).toBe("it has conflicts with the branch it goes into");
    expect([updates, m.asked()]).toEqual([0, []]);
    m.github.view.mergeStateStatus = "CLEAN";
    m.w.github.pr.mergeable = "MERGEABLE";
    takeBack();
    m.w.github.gain(used(1));
    expect(await look()).toBe(WAITS);
  });
});

describe("one at a time", () => {
  /** This engine's look, with `then` right after it has read where `main` is. */
  async function lookThen(then: () => unknown) {
    let done = false;
    const first = m.newMerges({
      gh: async (args) => {
        const said = await m.gh(args);
        if (!done && args.some((one) => one.includes("/compare/"))) {
          done = true;
          m.pass(1);
          await then();
        }
        return said;
      },
    });
    m.pass(5 * MINUTE);
    await first.poll();
    expect(done).toBe(true);
  }

  const GOING_IN = "another pull request is going in, so it waits for that one to merge";

  it("another engine's merge between the look at main and this one's holds it for a new look", async () => {
    await lookThen(() => other());
    expect(m.row()).toMatchObject({ state: "waiting", why: GOING_IN, claimed_at: null });
    soon();
    expect(await inReport()).toMatchObject({
      next: expect.stringContaining(`Not merged: ${GOING_IN}.`),
    });
    m.w.github.gain(used(1)); // which GitHub shows by then
    expect(await look()).toBe(WAITS);
    expect(m.asked()).toEqual([]);
  });

  it("another engine's after the clock was set back, which dates it before the look at main, does too", async () => {
    await lookThen(() => {
      m.pass(-MINUTE);
      other();
    });
    expect([m.asked(), m.row()?.why]).toEqual([
      [],
      "GitHub is still working out whether it can merge",
    ]);
    soon();
  });

  it("another engine's asked for before the look at main holds it while GitHub hasn't answered", async () => {
    let asked = false;
    const first = m.newMerges({
      gh: (args) => {
        if (!asked) other({ state: "merging" });
        asked = true;
        m.pass(1);
        return m.gh(args);
      },
    });
    m.pass(5 * MINUTE);
    await first.poll();
    expect([asked, m.row()?.why, m.asked()]).toEqual([true, GOING_IN, []]);
  });

  it.each([
    ["as it asked", true, "merged"],
    ["by the user, at another commit", false, undefined],
  ])(
    "another engine's asked for before the look at main and landing after it does too, %s",
    async (_, asAsked, ended) => {
      m.w.github.gain(used(1));
      const theirs = m.w.github.git("rev-parse", "main");
      takeBack();
      const headRefOid = asAsked ? theirs : "c".repeat(40);
      const second = m.newMerges();
      await second.stop(); // it only settles what it asked for
      const reads = m.github.answer;
      const landed = { state: "OPEN", headRefOid, mergedAt: null as string | null };
      m.github.answer = async (args) =>
        args.join(" ").startsWith("pr view 120 ") ? landed : reads(args);
      let [claimed, compared] = [false, false];
      const first = m.newMerges({
        gh: async (args) => {
          if (!claimed) other({ state: "merging", head: theirs });
          claimed = true;
          m.pass(1);
          const said = await m.gh(args);
          if (compared || !args.some((one) => one.includes("/compare/"))) return said;
          compared = true;
          m.w.github.git("update-ref", "refs/heads/main", theirs);
          Object.assign(landed, { state: "MERGED", mergedAt: m.now().toISOString() });
          await second.poll();
          return said;
        },
      });
      m.pass(5 * MINUTE);
      await first.poll();
      const [state] = m.w.inStore((store) => [store.merge(FAKE_REPO, 120)?.state]);
      expect([compared, state, m.asked()]).toEqual([true, ended, []]);
      expect(await look()).toBe(WAITS);
    },
  );

  /** Not looked at again for as long as anything waits. */
  const inAnHour = () => ({ next_at: new Date(m.now().getTime() + 60 * MINUTE).toISOString() });

  it("nothing merges while GitHub hasn't said what became of another merge", async () => {
    other({ state: "merging", ...inAnHour() });
    await look();
    expect(m.asked()).toEqual([]);
    other();
    expect(await look()).toBeNull();
    expect(m.asked()).toHaveLength(1);
  });

  it("nor is anything checked again then, on code that is about to move", async () => {
    m.w.github.gain(used(1));
    other({ state: "merging", ...inAnHour() });
    await look();
    expect([updates, retests()]).toEqual([0, []]);
    other();
    await look();
    expect(updates).toBe(1);
  });

  /** PR #120 is being checked again since now. */
  const itsTurn = () => {
    other({ state: "waiting", why: "it is being checked again", claimed_at: null });
    m.w.inStore((store) =>
      store.keepRetest({
        ...{
          repo: FAKE_REPO,
          pr: 120,
          number: 20,
          attempt: 1,
          head: "1",
          tip: "t",
          why: "it moved",
        },
        at: m.now().toISOString(),
      }),
    );
  };

  it("while another is checked again even one whose check still counts waits, for two hours at most", async () => {
    itsTurn();
    expect(await look()).toBe(
      "it goes in after #120 (ticket #20), whose turn it is, so it waits for that one to merge",
    );
    expect([m.asked(), m.row()?.held]).toEqual([[], false]);
    m.pass(120 * MINUTE);
    expect(await look()).toBeNull();
    expect(m.state()).toBe("merged");
  });

  it("turns are for what iStack merges: with that off, the user may merge the one whose check counts", async () => {
    itsTurn();
    await look();
    const next = expect.stringMatching(/^Not merged: it goes in after #120 /);
    expect(await inReport()).toMatchObject({ next });
    await m.set("off");
    expect(await inReport()).toMatchObject({
      recommended: { pick: "Merge it." },
      not_merged: "Merging by itself is off, so it waits for you to merge it.",
    });
    m.w.github.gain(used(1));
    expect(await inReport()).toMatchObject({
      recommended: {
        pick: "Don't merge it yet.",
        why: `${USED.replace("since", "Since")}. Update its branch on GitHub first, so that it is checked on the newest code.`,
      },
      not_merged: `Merging by itself is off, so it waits for you to merge it. Look closely: ${USED}.`,
    });
  });

  it("nor does it go in when that began after its own last look", async () => {
    // It holds nothing against the merge, and has yet to ask for it: that takes the settings' lock.
    let looked: Promise<void> | undefined;
    await withLock(m.w.file("settings"), async () => {
      await new Promise<void>((done) => {
        looked = lookThen(() => void setImmediate(done));
      });
      itsTurn();
    });
    await looked;
    expect([m.row()?.why, m.asked()]).toEqual([
      expect.stringMatching(/^it goes in after #120 /),
      [],
    ]);
  });

  /**
   * Another's merge at `main`'s newest commit has just been made, which the next look sees, and GitHub still
   * compares as it did before that. This Mac's clock is so many seconds ahead of GitHub's.
   */
  async function answersAsBefore(fast = 0) {
    const { github } = m.w;
    const path = `repos/${FAKE_REPO}/compare/${github.head}...main`;
    const before = await m.gh(["api", path]);
    github.gain(used(1));
    const headRefOid = github.git("rev-parse", "main");
    other({ state: "merging", head: headRefOid });
    const mergedAt = new Date(m.now().getTime() - fast * 1000).toISOString();
    const reads = m.github.answer;
    m.github.answer = async (args) => {
      if (args.join(" ").startsWith("pr view 120 "))
        return { state: "MERGED", headRefOid, mergedAt };
      return args.at(-1) === path ? JSON.parse(before) : reads(args);
    };
    return () => {
      m.github.answer = reads;
    };
  }

  it.each([
    ["", 0, "merged"],
    [
      ", nor when this Mac's clock is 6 seconds fast and that one is taken for the user's",
      6,
      undefined,
    ],
  ])("an answer of GitHub's from before the last merge says nothing%s", async (_, fast, state) => {
    const goesOn = await answersAsBefore(fast);
    expect(await look()).toBe("GitHub is still working out whether it can merge");
    expect([m.asked(), updates]).toEqual([[], 0]);
    expect(m.w.inStore((store) => store.merge(FAKE_REPO, 120)?.state)).toBe(state);
    soon();
    goesOn();
    expect(await look()).toBe(WAITS);
  });

  it("a main that still lacks it ten minutes later was taken back, and holds nothing up", async () => {
    await answersAsBefore(6);
    await look();
    expect(m.asked()).toEqual([]);
    m.pass(6 * MINUTE);
    expect(await look()).toBeNull();
    expect(m.state()).toBe("merged");
  });

  it("a merge and a turn from a clock that was set back since hold nothing up", async () => {
    m.pass(300 * MINUTE);
    itsTurn();
    const at = m.now().toISOString();
    other({ claimed_at: at });
    m.w.inStore((store) => store.endMerge(FAKE_REPO, 120, at, "e".repeat(40)));
    m.pass(-300 * MINUTE);
    expect(await look()).toBeNull();
    expect(m.state()).toBe("merged");
  });

  it("nor does what they had to wait for by that clock: each is looked at now", async () => {
    m.wantLabel();
    m.pass(300 * MINUTE);
    expect(await look()).toMatch(/tests-approved label$/);
    m.pass(-300 * MINUTE);
    m.github.guard = { state: "success", description: "Fine." };
    expect(await look()).toBeNull();
    expect(m.state()).toBe("merged");
  });

  it("a merge asked for by that clock, which GitHub never made, is given up two minutes after it is seen", async () => {
    m.pass(300 * MINUTE);
    const at = m.now().toISOString();
    other({ state: "merging", claimed_at: at, next_at: at });
    m.pass(-300 * MINUTE);
    const reads = m.github.answer;
    m.github.answer = async (args) =>
      args.join(" ").startsWith("pr view 120 ") ? { state: "OPEN" } : reads(args);
    await look();
    expect(m.asked()).toEqual([]);
    expect(await look()).toBeNull();
    expect(m.state()).toBe("merged");
  });

  it("one that the user has sent back to its agent has no turn any more", async () => {
    itsTurn();
    m.w.inStore((store) => {
      const [run] = store.attempts(FAKE_REPO, 20);
      if (run) store.startAttempt({ ...run, attempt: 2 });
    });
    expect(await look()).toBeNull();
    expect(m.state()).toBe("merged");
  });
});

describe("what holds up no other is kept as such", () => {
  it("for one that waits for an earlier PR, for its conflicts, or for the user", async () => {
    m.w.inStore((store) => seedInReview(store, FAKE_REPO, m.w.dir, 5, "The older"));
    const reads = m.github.answer;
    m.github.answer = async (args) => {
      if (args.join(" ").startsWith("pr view 105 ")) return { state: "OPEN" };
      if (args.some((one) => one.includes("/pulls/105/files")))
        return [[{ filename: "engine/src/work.ts", status: "added" }]];
      return reads(args);
    };
    expect(await look()).toContain("so it waits for that one to merge");
    expect(m.row()?.held).toBe(true);
    m.github.answer = reads;
    m.w.inStore((store) => {
      for (const to of ["needs_user", "new"] as const) store.setState(FAKE_REPO, 5, to, m.now());
    });
    m.github.answer = async (args) =>
      args.join(" ").startsWith("pr view 105 ") ? { state: "CLOSED" } : reads(args);
    m.w.github.pr.mergeable = "CONFLICTING";
    expect(await look()).toBe("it has conflicts with the branch it goes into");
    expect(m.row()?.held).toBe(true);
    m.w.github.pr.mergeable = "MERGEABLE";
    m.github.view.mergeStateStatus = "UNSTABLE";
    expect(await look()).toBe("a check on it failed or is still running");
    expect(m.row()?.held).toBe(false); // that may pass by itself
    const { issue } = m.w.github;
    const { labels } = issue;
    issue.labels = labels.map((one) => (one.startsWith("risk:") ? "risk:high" : one));
    m.github.view.mergeStateStatus = "CLEAN";
    expect(await look()).toBe("it is high risk, so it waits for you");
    expect(m.row()?.held).toBe(true);
    issue.labels = labels;
    m.wantLabel();
    await look();
    expect(m.row()?.held).toBe(true);
  });

  it("still, after a look that failed, which says nothing of it", async () => {
    m.wantLabel();
    await look();
    const reads = m.github.answer;
    m.github.answer = async () => {
      throw Object.assign(new Error("Command failed"), { killed: true });
    };
    expect(await look()).toContain("GitHub didn't answer in time");
    expect(m.row()?.held).toBe(true);
    m.github.answer = reads;
  });
});

describe("behind an older pull request nobody works on any more", () => {
  const LEFT =
    "PR #105 (ticket #5) is still open and changes engine/src/work.ts too, though nobody works on it any more, so close or merge it first";
  /** #105 of ticket #5, put away with its issue closed, changes `engine/src/work.ts` as #7's does. */
  function leftOver() {
    const older = { state: "OPEN" };
    const updating = m.github.answer;
    m.github.answer = async (args) => {
      if (args.join(" ").startsWith("pr view 105 ")) return older;
      if (args.some((one) => one.includes("/pulls/105/files")))
        return [[{ filename: "engine/src/work.ts", status: "added" }]];
      return updating(args);
    };
    m.w.inStore((store) => {
      seedInReview(store, FAKE_REPO, m.w.dir, 5, "The older");
      const {
        state: _,
        created_at: __,
        updated_at: ___,
        ...had
      } = store.ticket(FAKE_REPO, 5) as Ticket;
      store.upsert({ ...had, github: "closed" }, m.now());
      for (const state of ["needs_user", "new"] as const)
        store.setState(FAKE_REPO, 5, state, m.now());
    });
    return older;
  }

  it("it waits, and is checked on the newest main only once the user has merged that one", async () => {
    const older = leftOver();
    m.w.github.gain(used(1));
    expect(await look()).toBe(LEFT);
    expect([updates, retests()]).toEqual([0, []]); // each check would be for nothing until then
    older.state = "MERGED";
    expect(await look()).toBe(WAITS);
    expect(updates).toBe(1);
    await updated();
  });

  it("it goes in as it passed once the user has closed that one", async () => {
    const older = leftOver();
    expect(await look()).toBe(LEFT);
    expect(m.row()?.held).toBe(true);
    older.state = "CLOSED";
    expect(await look()).toBeNull();
    expect([updates, m.state()]).toEqual([0, "merged"]);
  });
});

it("a PR is never merged, nor updated, until GitHub can say what main has", async () => {
  const { before } = m.github;
  m.w.github.gain(used(1));
  m.github.before = async (args) => {
    if (args.some((one) => one.includes("/compare/")))
      throw new Error("dial tcp: no route to host");
  };
  expect(await look()).toMatch(/^GitHub couldn't be reached/);
  expect([m.asked(), updates]).toEqual([[], 0]);
  m.github.before = before;
  expect(await look()).toBe(WAITS);
  expect([m.asked(), updates]).toEqual([[], 1]);
});
