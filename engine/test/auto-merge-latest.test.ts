// Merging by itself while `main` moves: what passed is checked again on the newest `main` when what that
// gained could affect it, and only then; never for ever, and with why where the user sees it. Over a real
// store and git, with a fake gh (test-support/merge-world.ts) that updates a branch by a real merge.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import type { MergeWorld } from "../../test-support/merge-world.ts";
import { MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import { sqlOn } from "../../test-support/one-owner-world.ts";
import { seedInReview } from "../../test-support/review-seed.ts";
import { answer, PR, PR_BODY, TICKET } from "../../test-support/review-world.ts";
import { type Board, ROUTES, type Ticket } from "../src/api.ts";
import type { MergeRow } from "../src/conductor/merge-rows.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 }); // real git, on a Mac that may be busy

const AGAIN = "so iStack updates its branch and checks it again";
const USED = "changes to engine/src/used.ts, which engine/src/work.ts here uses";
const WAITS = `since it was checked, main gained ${USED}, ${AGAIN}`;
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
  await m.w.review();
  expect(await look()).toBeNull();
  expect(m.state()).toBe("merged");
}
const notes = async () => (await m.catchUp()).merged[0]?.notes ?? [];
const inReport = async () => {
  const { waiting, ready } = await m.catchUp();
  return [...waiting, ...ready].find((one) => one.number === TICKET);
};
const retests = () => m.w.inStore((store) => store.retests(FAKE_REPO, PR));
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
  it("in what it uses: it is checked again on the newest main, and only then merged", async () => {
    m.w.github.gain(used(1));
    const old = m.w.github.head;
    expect(await look()).toBe(WAITS);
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
    expect(await notes()).toContain(
      `It was checked again before it went in: main had gained ${USED}.`,
    );
  });

  it("in what it doesn't: it goes in as it passed, and the report says why", async () => {
    m.w.github.gain({
      "engine/src/other.ts": "export const other = 1;\n",
      "docs/more.md": "more\n",
    });
    const tip = m.w.github.git("rev-parse", "--short=7", "main");
    expect(await look()).toBeNull();
    expect([m.asked().length, m.state(), updates, m.seen.length]).toEqual([1, "merged", 0, 1]);
    expect(await notes()).toContain(
      `It wasn't checked again: main gained 2 changed files (up to ${tip}), none of which it uses or is used by.`,
    );
  });

  it("in what it uses, while something of it isn't proven: checked again first, then the user's", async () => {
    m.w.github.gain(used(1));
    m.w.github.pr.body = PR_BODY.replace(/^- C1 .*/m, "- C1 `test/none.test.ts` covers it.");
    expect(await look()).toBe(WAITS);
    expect([updates, m.state()]).toEqual([1, "in_review"]);
    await m.w.review();
    await look();
    expect([updates, m.asked(), m.state()]).toEqual([1, [], "needs_user"]);
    expect(m.w.ticket().route?.reason).toContain("isn't all proven: C1 is unproven");
  });

  it("while merging by itself is off: the page compares them for itself, and says so", async () => {
    await m.set("off");
    m.w.github.gain(used(1));
    const page = async () => ((await m.ask("GET", ROUTES.conductorBoard)).body as Board).waiting;
    await expect
      .poll(async () => JSON.stringify(await page()), { timeout: 60_000 })
      .toContain(`main gained ${USED}`);
    expect(updates).toBe(0);
  });

  it("while it was being checked again: once more for what it uses, not for the rest", async () => {
    m.w.github.gain(used(1));
    await look();
    m.w.github.gain(used(2)); // during the check
    await m.w.review();
    expect(await look()).toBe(WAITS);
    expect([updates, m.asked().length]).toEqual([2, 0]);
    m.w.github.gain({ "engine/src/other.ts": "export const other = 1;\n" });
    await m.w.review();
    expect(await look()).toBeNull();
    expect([updates, m.asked().length]).toEqual([2, 1]);
    expect(await notes()).toHaveLength(3);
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
      `since it was checked, main gained ${USED}, and iStack has checked it again 3 times already. Update its branch on GitHub to have it checked once more, so it waits for you`,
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
        ...{ theirs: false, at: m.now().toISOString() },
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
  const PUSHED = `since it was checked, main gained ${USED}, and you pushed to its branch, which iStack then leaves alone. Update it on GitHub to have it checked again, so it waits for you`;

  it("isn't updated: it waits and says so, and goes in once they have updated it", async () => {
    await m.w.push({ "engine/src/mine.ts": "export const mine = 1;\n" });
    await m.w.review();
    m.w.github.gain(used(1));
    expect(await look()).toBe(PUSHED);
    expect([updates, retests(), m.asked(), m.row()?.held]).toEqual([0, [], [], true]);
    await updated();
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
    "main was taken back to before the code this was checked with, and merging this would bring in again what was dropped, so it waits for you";

  it("holds the PR for the user, though GitHub says main has nothing it lacks", async () => {
    m.w.github.git("update-ref", "refs/heads/main", "main~1");
    expect(await look()).toBe(BACK);
    expect([updates, m.asked(), m.row()?.held]).toEqual([0, [], true]);
  });

  it("holds it after another update too: its branch still has what was dropped", async () => {
    m.w.github.git("update-ref", "refs/heads/main", "main~1");
    m.w.github.update({ "engine/src/new.ts": "export const more = 2;\n" });
    await m.w.review();
    expect(await look()).toBe(BACK);
    expect(m.asked()).toEqual([]);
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

  it("isn't asked for when the two conflict: it says so, and waits", async () => {
    m.github.view = Object.assign(m.github.view, { mergeStateStatus: "DIRTY" });
    m.w.github.pr.mergeable = "CONFLICTING";
    m.w.github.gain({ "engine/src/work.ts": "export const used = 9;\n" });
    expect(await look()).toBe("it has conflicts with the branch it goes into");
    expect([updates, m.asked()]).toEqual([0, []]);
  });
});

describe("one at a time", () => {
  it("another engine's merge between the look at main and this one's holds it for a new look", async () => {
    let once = true;
    const answers = m.github.answer;
    m.github.before = async (args) => {
      if (!once || !args.some((one) => one.includes("/compare/"))) return;
      once = false;
      const sha = m.w.github.git("rev-parse", "main");
      m.w.github.gain(used(1)); // after what this look sees, as GitHub answers with what came before
      m.github.answer = async (asked) =>
        asked === args ? { ahead_by: 0, merge_base_commit: { sha } } : answers(asked);
      m.pass(1);
      other();
    };
    await look();
    expect([once, m.row(), m.asked()]).toEqual([false, undefined, []]);
    m.github.answer = answers;
    expect(await look()).toBe(WAITS);
    expect(m.asked()).toEqual([]);
  });

  it.each([
    ["as it asked", "b", "merged"],
    ["by the user, at another commit", "c", undefined],
  ])(
    "another engine's asked for before the look at main and landing after it does too, %s",
    async (_, at, ended) => {
      const second = m.newMerges();
      await second.stop(); // it only settles what it asked for
      const reads = m.github.answer;
      const landed = { state: "OPEN", headRefOid: at.repeat(40), mergedAt: null as string | null };
      m.github.answer = async (args) =>
        args.join(" ").startsWith("pr view 120 ") ? landed : reads(args);
      let [claimed, compared] = [false, false];
      const first = m.newMerges({
        gh: async (args) => {
          if (!claimed) other({ state: "merging" });
          claimed = true;
          m.pass(1);
          const said = await m.gh(args);
          if (compared || !args.some((one) => one.includes("/compare/"))) return said;
          compared = true;
          m.w.github.gain(used(1));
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

  it("nothing merges while GitHub hasn't said what became of another merge", async () => {
    other({ state: "merging", next_at: "2999-01-01T00:00:00.000Z" });
    await look();
    expect(m.asked()).toEqual([]);
    other();
    expect(await look()).toBeNull();
    expect(m.asked()).toHaveLength(1);
  });

  it("nor is anything checked again then, on code that is about to move", async () => {
    m.w.github.gain(used(1));
    other({ state: "merging", next_at: "2999-01-01T00:00:00.000Z" });
    await look();
    expect([updates, retests()]).toEqual([0, []]);
    other();
    await look();
    expect(updates).toBe(1);
  });

  /** PR #120, checked again twice; `theirs`: only the user can merge it. */
  const overtaken = (theirs: boolean) =>
    m.w.inStore((store) => {
      seedInReview(store, FAKE_REPO, m.w.dir, 20, "The overtaken");
      for (const head of ["1", "2"])
        store.keepRetest({
          ...{ repo: FAKE_REPO, pr: 120, number: 20, attempt: 1, head, tip: "t", why: "changes" },
          ...{ theirs, at: m.now().toISOString() },
        });
    });

  it("one that waits for the user holds nothing up, however often it was checked again", async () => {
    overtaken(true);
    expect(await look()).toBeNull();
    expect(m.asked()).toHaveLength(1);
  });

  it.each([
    ["that waits for the user or another PR", true, {}],
    ["whose issue they closed", false, { github: "closed" }],
  ] as const)("nor does one %s", async (_, held, facts) => {
    overtaken(false);
    m.w.inStore((store) => {
      const {
        state: _,
        created_at: __,
        updated_at: ___,
        ...had
      } = store.ticket(FAKE_REPO, 20) as Ticket;
      store.upsert({ ...had, ...facts }, m.now());
    });
    other({ state: "waiting", why: "whatever it says", held });
    expect(await look()).toBeNull();
    expect(m.state()).toBe("merged");
  });

  it("one that others kept overtaking goes first, for two hours at most", async () => {
    overtaken(false);
    expect(await look()).toBe(
      "PR #120 (ticket #20) had to be checked again more than once because others went in before it, so it waits for that one to merge",
    );
    expect(m.asked()).toEqual([]);
    m.pass(120 * MINUTE);
    expect(await look()).toBeNull();
    expect(m.state()).toBe("merged");
  });
});

describe("what going first won't help is kept as such", () => {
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

  it("and with the check it needs: whether the user has to merge it anyway", async () => {
    m.w.github.gain(used(1));
    await look();
    await m.w.review();
    m.wantLabel();
    m.w.github.gain(used(2));
    await look();
    expect(retests().map(({ theirs }) => theirs)).toEqual([false, true]);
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
    older.state = "CLOSED";
    expect(await look()).toBeNull();
    expect([updates, m.state()]).toEqual([0, "merged"]);
  });
});

it("a PR is never merged when git can't compare it, and the user is told it is this Mac's git", async () => {
  const alone = m.w.github.git(
    ...["-c", "user.name=t", "-c", "user.email=t@example.com"],
    ...["commit-tree", "main^{tree}", "-m", "Shares no past with the PR"],
  );
  m.github.files = [{ filename: "engine/src/work.ts", status: "added" }];
  sqlOn(m.w.file("conductor.db"), "DELETE FROM seen_tips"); // its review is from before they were kept
  m.w.github.git("update-ref", "refs/heads/main", alone);
  m.github.answer = async (args) =>
    args.some((one) => one.includes("/compare/")) ? { ahead_by: 1 } : undefined;
  expect(await look()).toBe("git on this Mac couldn't compare it with the newest code");
  expect([m.asked(), updates]).toEqual([[], 0]);
});
