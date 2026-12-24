// Merging by itself while `main` moves: what passed is checked again on the newest `main` when what that
// gained could affect it, and only then; never for ever, and with why where the user sees it. Over a real
// store and git, with a fake gh (test-support/merge-world.ts) that updates a branch by a real merge.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import type { MergeWorld } from "../../test-support/merge-world.ts";
import { MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import { seedInReview } from "../../test-support/review-seed.ts";
import { answer, PR, PR_BODY, TICKET } from "../../test-support/review-world.ts";
import { type Board, ROUTES, type Ticket } from "../src/api.ts";
import type { MergeRow } from "../src/conductor/merge-rows.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 }); // real git, on a Mac that may be busy

const AGAIN = "so iStack updates its branch and checks it again";
const USED = "changes to src/used.ts, which src/work.ts here uses";
const WAITS = `since it was checked, main gained ${USED}, ${AGAIN}`;
const used = (n: number) => ({ "src/used.ts": `export const used = ${n};\n` });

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
  m.w.github.gain({ ...used(0), "src/other.ts": "export const other = 0;\n" });
  m.w.github.update();
  await m.w.push({ "src/work.ts": 'export { used } from "./used.ts";\n' });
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
    expect(m.w.github.git("show", `${both}:src/used.ts`)).toContain("= 1");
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
    m.w.github.gain({ "src/other.ts": "export const other = 1;\n", "docs/more.md": "more\n" });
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
    m.w.github.gain({ "src/other.ts": "export const other = 1;\n" });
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
    m.w.github.gain(used(4));
    const why = await look();
    expect(why).toBe(
      `since it was checked, main gained ${USED}, and iStack has checked it again 3 times already. Update its branch on GitHub to have it checked once more, so it waits for you`,
    );
    await look();
    expect([updates, m.asked()]).toEqual([3, []]);
    expect(await inReport()).toMatchObject({ recommended: { pick: null } });

    await updated(); // by the user
  });
});

describe("bringing a branch up to date", () => {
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
      throw Object.assign(new Error("Command failed"), { stderr: "gh: Server Error (HTTP 502)" });
    };
    m.w.github.gain(used(1));
    for (const times of [1, 2, 3, 4]) {
      expect(await look()).toMatch(/, so its branch isn't up to date yet$/);
      expect([updates, retests().length, m.asked().length]).toEqual([times, 0, 0]);
    }
  });

  it("isn't asked for when the two conflict: it says so, and waits", async () => {
    m.github.view = Object.assign(m.github.view, { mergeStateStatus: "DIRTY" });
    m.w.github.pr.mergeable = "CONFLICTING";
    m.w.github.gain({ "src/work.ts": "export const used = 9;\n" });
    expect(await look()).toBe("it has conflicts with the branch it goes into");
    expect([updates, m.asked()]).toEqual([0, []]);
  });
});

describe("one at a time", () => {
  it("another engine's merge between the look at main and this one's holds it for a new look", async () => {
    let once = true;
    m.github.before = async (args) => {
      if (!once || !args.some((one) => one.includes("/compare/"))) return;
      once = false;
      m.w.github.gain(used(1)); // after what this look sees, as GitHub answers with what came before
      m.github.answer = async () => ({ ahead_by: 0, merge_base_commit: { sha: "b".repeat(40) } });
      m.pass(1);
      other();
    };
    const answers = m.github.answer;
    await look();
    expect([once, m.row(), m.asked()]).toEqual([false, undefined, []]);
    m.github.answer = answers;
    expect(await look()).toBe(WAITS);
    expect(m.asked()).toEqual([]);
  });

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
    [
      "is still open and nobody works on",
      "PR #105 (ticket #5) is still open and changes a.md too, though nobody works on it any more, so close or merge it first",
      {},
    ],
    ["has conflicts only they can settle", "it has conflicts with the branch it goes into", {}],
    ["whose issue they closed", "its issue isn't open for work on GitHub", { github: "closed" }],
  ] as const)("nor does one held up by what %s", async (_, why, facts) => {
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
    other({ state: "waiting", why });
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

describe("behind an older pull request nobody works on any more", () => {
  const LEFT =
    "PR #105 (ticket #5) is still open and changes src/work.ts too, though nobody works on it any more, so close or merge it first";
  /** #105 of ticket #5, put away with its issue closed, changes `src/work.ts` as #7's does. */
  function leftOver() {
    const older = { state: "OPEN" };
    const updating = m.github.answer;
    m.github.answer = async (args) => {
      if (args.join(" ").startsWith("pr view 105 ")) return older;
      if (args.some((one) => one.includes("/pulls/105/files")))
        return [[{ filename: "src/work.ts", status: "added" }]];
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
  m.github.files = [{ filename: "src/work.ts", status: "added" }];
  m.w.github.git("update-ref", "refs/heads/main", alone);
  m.github.answer = async (args) =>
    args.some((one) => one.includes("/compare/")) ? { ahead_by: 1 } : undefined;
  expect(await look()).toBe("git on this Mac couldn't compare it with the newest code");
  expect([m.asked(), updates]).toEqual([[], 0]);
});
