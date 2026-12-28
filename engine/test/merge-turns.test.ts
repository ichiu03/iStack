// Several finished PRs at once (engine/src/conductor/turns.ts): every merge makes the others' checks old, so
// one at a time is checked again on the newest `main` and goes in, and one that is held is passed over. Over
// a real store, real git and the engine's own review watch, with a pretend GitHub (queue-world.ts).
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { MINUTE } from "../../test-support/merge-world.ts";
import { type QueueWorld, queueWorld } from "../../test-support/queue-world.ts";
import type { Ticket } from "../src/api.ts";
import { later } from "../src/conductor/merges.ts";
import { withLock } from "../src/settings.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 }); // real git, on a Mac that may be busy

let q: QueueWorld;
afterEach(async () => {
  vi.restoreAllMocks();
  await q.close();
});

const AGAIN = /so iStack updates its branch and checks it again$/;
const behind = (pr: number) =>
  `it goes in after #${pr} (ticket #${pr - 100}), whose turn it is, so it waits for that one to merge`;
const merged = () => q.merged.map(({ pr }) => pr);

/** #107 has gone in, so that the others, all finished before that, are to be checked again. */
async function started(numbers: number[]) {
  q = await queueWorld(numbers);
  await q.review();
  await q.look();
  expect(merged()).toEqual([107]);
}
/** The checks that can end do, and then all that is due is looked at. */
async function goesOn() {
  await q.review();
  await q.look();
}
const isDraft = (number: number, now = true) => q.hooks.view.set(number, { isDraft: now });
const close = (number: number) =>
  q.w.inStore((store) => {
    const had = store.ticket(FAKE_REPO, number) as Ticket;
    const { state: _, created_at: __, updated_at: ___, ...kept } = had;
    store.upsert({ ...kept, github: "closed" }, q.m.now());
  });

it("five finished at once go in one by one, each on the newest main, for four checks more, not ten", async () => {
  await started([8, 9, 10, 11]);
  expect(q.checks()).toHaveLength(5);
  expect(q.why(108)).toMatch(AGAIN);
  expect([109, 110, 111].map(q.why)).toEqual([behind(108), behind(108), behind(108)]);
  for (let i = 0; i < 6; i++) await goesOn();
  expect(q.merged).toEqual([107, 108, 109, 110, 111].map((pr) => ({ pr, newest: true })));
  expect(q.updated).toEqual([108, 109, 110, 111]);
  expect(q.checks().slice(5)).toEqual([108, 109, 110, 111]);
});

describe("one that can't go in holds up no other", () => {
  it("when it waits for the user before its turn: it isn't checked again until it can go in", async () => {
    q = await queueWorld([8, 9]);
    await q.review();
    isDraft(8);
    await q.look();
    expect([merged(), q.updated, q.why(108)]).toEqual([[107], [109], "it is a draft"]);
    await goesOn();
    expect([merged(), q.updated]).toEqual([[107, 109], [109]]);
    isDraft(8, false);
    await q.look();
    expect(q.why(108)).toMatch(AGAIN);
    await goesOn();
    expect([merged(), q.updated]).toEqual([
      [107, 109, 108],
      [109, 108],
    ]);
  });

  it("when a check of it is in dispute, for as long as only one agent has passed it", async () => {
    q = await queueWorld([8, 9]);
    await q.review();
    const key = { repo: FAKE_REPO, number: 8 };
    q.w.inStore((store) => {
      const { head = "", result } = store.latestReview(FAKE_REPO, 8) ?? {};
      if (!result) throw new Error("it wasn't checked");
      const dispute = { attempt: 0, at: "2020-01-01T00:00:00.000Z", words: "It is right." };
      store.keepDispute(key, { ...dispute, head, review: result });
    });
    await q.look();
    const now = await q.w.inStore((store) => store.merge(FAKE_REPO, 108));
    expect(now?.why).toContain("in dispute");
    expect([merged(), q.updated]).toEqual([[107], [109]]);
    const asked = q.checks().length;
    await goesOn(); // the group looks at #108, and one agent at #109
    expect([merged(), q.updated]).toEqual([[107, 109], [109]]);
    expect(q.checks().slice(asked).toSorted()).toEqual([108, 108, 108, 109]);
    await q.look();
    expect([q.updated, q.why(108)]).toEqual([[109, 108], expect.stringMatching(AGAIN)]);
    await goesOn(); // on the newest code it is the whole group's again
    expect(q.checks().slice(-3)).toEqual([108, 108, 108]);
    expect(merged()).toEqual([107, 109, 108]);
  });

  it("when it is the user's once it was checked again", async () => {
    await started([8, 9]);
    isDraft(8);
    await goesOn();
    expect([q.why(108), q.updated]).toEqual(["it is a draft", [108, 109]]);
    await goesOn();
    expect(merged()).toEqual([107, 109]);
  });

  it("when its ticket changed in its turn, so that no check of it begins", async () => {
    await started([8, 9]);
    q.w.inStore((store) => {
      const {
        state: _,
        created_at: __,
        updated_at: ___,
        ...kept
      } = store.ticket(FAKE_REPO, 8) as Ticket;
      store.keepYes({ repo: FAKE_REPO, number: 8 });
      store.upsert({ ...kept, title: "Something else" }, q.m.now());
    });
    await goesOn();
    await goesOn();
    expect(merged()).toEqual([107, 109]);
    expect(q.checks().slice(3)).toEqual([109]);
  });

  it("when its check never ends: after two hours", async () => {
    await started([8, 9]);
    q.of(8).ciOf.set(q.of(8).head, "pending");
    await goesOn();
    q.m.pass(105 * MINUTE);
    await goesOn();
    expect([q.updated, q.why(109)]).toEqual([[108], behind(108)]);
    await goesOn();
    expect(q.updated).toEqual([108, 109]);
    await goesOn();
    expect(merged()).toEqual([107, 109]);
  });

  it("when GitHub never updates its branch: after two hours, and then it goes last", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    q = await queueWorld([8, 9]);
    let asked = 0;
    q.hooks.before = async (args) => {
      if (!args.some((one) => one.endsWith("/pulls/108/update-branch"))) return;
      asked += 1;
      throw Object.assign(new Error("Command failed"), { killed: true });
    };
    await q.review();
    await q.look();
    await q.look();
    expect([q.updated, q.why(109)]).toEqual([[], behind(108)]);
    q.m.pass(120 * MINUTE);
    await q.look();
    expect([q.why(108), asked, q.updated]).toEqual([behind(109), 2, [109]]);
  });

  it("when its ticket is closed, in its turn or before it", async () => {
    await started([8, 9, 10]);
    close(8);
    await goesOn();
    expect(q.updated).toEqual([108, 109]);
    q.w.github.gain({ "by-hand.md": "x\n" });
    close(9);
    await goesOn();
    expect(q.updated).toEqual([108, 109, 110]);
    await goesOn();
    expect(merged()).toEqual([107, 110]);
  });

  it("when its ticket is closed while it waits for its turn", async () => {
    await started([8, 9, 10]);
    close(9);
    await goesOn();
    expect([merged(), q.updated]).toEqual([
      [107, 108],
      [108, 110],
    ]);
  });

  it("when a later review of it doesn't pass it, though it was ready", async () => {
    await started([8, 9, 10]);
    // #109, which waits for its turn, is reviewed anew at the user's word, and that comes to nothing.
    q.w.inStore((store) => {
      const last = store.latestReview(FAKE_REPO, 9);
      if (last) store.withdrawReview(last);
    });
    isDraft(8);
    await q.reviews.poll();
    await q.reviews.idle();
    q.w.inStore((store) => {
      const last = store.latestReview(FAKE_REPO, 9);
      if (last) store.withdrawReview(last);
    });
    await q.look();
    expect(q.updated).toEqual([108, 110]);
  });
});

it("the one opened first goes first, though a later one is looked at sooner", async () => {
  await started([8, 9, 10]);
  q.w.inStore((store) => {
    const row = store.merge(FAKE_REPO, 109);
    if (row) store.putMerge({ ...row, next_at: later(q.m.now(), 8 * MINUTE) });
  });
  await goesOn();
  expect([merged(), q.updated, q.why(110)]).toEqual([[107, 108], [108], behind(109)]);
  await q.look();
  expect(q.updated).toEqual([108, 109]);
});

it("a check that is switched off for a while changes no one's turn", async () => {
  q = await queueWorld([8, 9]);
  await q.review();
  await q.look();
  q.m.github.switches.required = ["check"];
  await goesOn();
  await goesOn();
  expect([merged(), q.updated]).toEqual([[107], [108]]);
  const ready = () => q.w.inStore((store) => store.readyMerges(FAKE_REPO).map(({ pr }) => pr));
  expect(ready()).toEqual([108, 109]);
  q.m.github.switches.required.push("test-guard");
  await goesOn();
  expect([merged(), q.updated]).toEqual([
    [107, 108],
    [108, 109],
  ]);
});

it("two engines never have two of them checked again at once", async () => {
  q = await queueWorld([8, 9]);
  await q.review();
  isDraft(8);
  isDraft(9);
  await q.look();
  isDraft(9, false);
  // This engine has looked at #109 to its end, and has yet to begin its turn: that takes the settings' lock.
  let looked: Promise<void> | undefined;
  await withLock(q.w.file("settings"), async () => {
    await new Promise<void>((done) => {
      q.hooks.before = async (args) => {
        if (/\/compare\/\w{40}\.\.\.main$/.test(args.at(-1) ?? "")) setImmediate(done);
      };
      looked = q.look();
    });
    const { head } = q.of(8);
    q.w.inStore((store) => {
      const had = store.merge(FAKE_REPO, 108);
      if (had) store.putMerge({ ...had, held: false });
      const row = { repo: FAKE_REPO, pr: 108, number: 8, attempt: 1, head, tip: head, why: "" };
      store.keepRetest({ ...row, at: q.m.now().toISOString() }); // another engine gives #108 its turn
    });
  });
  await looked;
  expect(q.why(109)).toBe(behind(108)); // though it was about to
  expect([merged(), q.updated]).toEqual([[107], []]);
  expect(q.w.inStore((store) => store.retests(FAKE_REPO, 109))).toEqual([]);
});
