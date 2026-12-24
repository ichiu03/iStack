// An answer the user picked is never dropped for the one they turned down: not by the watch over a fix, not
// by a merge, and not without a word. The pull request, its reviews and its merge are the pretend GitHub's.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type MergeWorld, mergeWorld } from "../../test-support/merge-world.ts";
import { answer } from "../../test-support/review-world.ts";
import { TASTE } from "../../test-support/taste-file.ts";
import { type BoardTicket, ROUTES } from "../src/api.ts";
import { pickTaste } from "../src/conductor/taste.ts";

let m: MergeWorld;
afterEach(() => m.close());

const GREEN = { attempt: 1, place: 0, choice: 1 };
/** Finished work with a question of taste on it, in a world that merges by itself. */
async function start(...answers: unknown[]) {
  m = await mergeWorld(answers);
  m.w.inStore((store) => store.keepTastes({ ...m.w.key, attempt: 1 }, [TASTE]));
  await m.set("on");
}
const pick = (over: object = {}) =>
  m.ask("POST", ROUTES.conductorTaste, { ...m.w.key, ...GREEN, ...over });
const keep = () => m.ask("POST", ROUTES.conductorSendBack, m.w.key);
const undo = () => m.ask("POST", ROUTES.conductorUnapprove, m.w.key);
const shown = async () =>
  (await m.ask("GET", ROUTES.conductorBoard)).body.tickets[0] as BoardTicket;
/** Looks at reviews and merges, twice each, as the engine keeps doing. */
async function watch() {
  for (let i = 0; i < 2; i++) {
    await m.w.review();
    await m.merges.poll();
    m.pass(20 * 60_000);
  }
}

describe("a pick after a fix was pushed", () => {
  it("before its new review is made: nothing is merged with the answer the user turned down", async () => {
    await start(answer("fix", ["major"]), answer("ship"), answer("ship"));
    await m.w.review();
    await m.w.run(); // the fix, by itself
    expect(m.state()).toBe("in_review");
    expect((await pick()).status).toBe(200);
    await watch();
    expect(m.asked()).toEqual([]);
    expect(await shown()).toMatchObject({ state: "approved", taste: [{ went: "queued" }] });
    await m.w.run();
    expect(await shown()).toMatchObject({ state: "in_review", taste: [{ current: 1 }] });
    await watch();
    expect(m.state()).toBe("merged");
  });

  it("stays when it comes while the watch asks GitHub about that fix", async () => {
    await start();
    m.w.github.ci = "red";
    await m.w.review(); // CI failed, so a fix is on its way
    expect(m.state()).toBe("approved");
    m.w.github.ci = "green";
    m.w.github.fail = ([noun, verb]) => {
      if (`${noun} ${verb}` !== "run list" || m.state() !== "approved") return;
      m.w.github.fail = () => {};
      m.w.inStore((store) => {
        const { repo, number } = m.w.key;
        store.setState(repo, number, "awaiting_approval", m.now());
        store.setState(repo, number, "in_review", m.now());
        pickTaste(store, m.w.key, GREEN, m.now());
      });
    };
    await m.w.review();
    expect(await shown()).toMatchObject({ state: "approved", taste: [{ went: "queued" }] });
  });
});

describe("a pick that couldn't be made", () => {
  /** The review passed, and the run for the pick came to nothing. */
  async function missed() {
    await start(answer("ship"), answer("ship"));
    await m.w.review();
    m.w.failing.add(2);
    await pick();
    await m.w.run();
    expect(await shown()).toMatchObject({ state: "in_review", taste: [{ went: "missed" }] });
  }

  it("holds the merge, and is the user's to settle: never merged with the old answer by itself", async () => {
    await missed();
    await watch();
    expect(m.asked()).toEqual([]);
    const ticket = await shown();
    expect(ticket.category).toBe("needs_yes");
    expect(ticket.run?.merge_wait).toMatch(/answer you picked couldn't be made/);
    const { waiting, stuck, ready } = await m.catchUp();
    expect([stuck, ready]).toEqual([[], []]);
    expect(waiting).toMatchObject([
      {
        for: "check",
        what: "It is finished, but the answer you picked couldn't be made.",
        todo: "Pick again on its page, or keep it as it is.",
        recommended: { pick: null },
        not_merged: expect.stringMatching(/answer you picked couldn't be made/),
      },
    ]);
  });

  it("merges with the old answer once the user keeps it as it is, and never got stuck", async () => {
    await missed();
    expect(await keep()).toMatchObject({ status: 200, body: { state: "in_review" } });
    const { taste, category } = await shown();
    expect([category, taste?.[0]?.picked, taste?.[0]?.went]).toEqual([
      "ready",
      undefined,
      undefined,
    ]);
    expect(await m.catchUp()).toMatchObject({ stuck: [], waiting: [] });
    await watch();
    expect(m.state()).toBe("merged");
  });

  it("is one of three that each hold the merge, with a changed test and a check that is off", async () => {
    await missed();
    m.github.files = [
      {
        filename: "engine/test/a.test.ts",
        status: "modified",
        patch: "@@ -1 +1,2 @@\n it\n+  return;",
      },
    ];
    const why = async () => {
      await watch();
      return m.row()?.why ?? null;
    };
    expect(await why()).toMatch(/answer you picked couldn't be made/);
    await keep();
    expect(await why()).toMatch(/so it waits for your tests-approved label$/);
    m.github.switches.required = ["check"];
    m.userApproves();
    expect(await why()).toMatch(/“test-guard” is no longer required on main/);
    expect(m.asked()).toEqual([]);
    m.github.switches.required.push("test-guard");
    expect(await why()).toBeNull();
    expect(m.state()).toBe("merged");
  });

  it("still holds it when the user picks again and undoes that", async () => {
    await missed();
    await pick({ choice: 2 });
    expect((await m.catchUp()).stuck).toEqual([]);
    await undo();
    expect((await shown()).taste).toMatchObject([{ picked: 1, went: "missed" }]);
    await watch();
    expect(m.asked()).toEqual([]);
    await pick();
    await m.w.run();
    await watch();
    expect(await shown()).toMatchObject({ state: "merged", taste: [{ current: 1 }] });
  });
});

describe("commits on the pull request that iStack didn't put there", () => {
  it("are said beside the answers, and a pick on top of them asks nothing more", async () => {
    await start(answer("ship"), answer("ship"));
    await m.w.review();
    expect((await shown()).others_commits).toBeUndefined();
    await m.w.push({ "theirs.md": "Theirs.\n" });
    await m.w.review();
    expect((await shown()).others_commits).toBe(true);
    await pick();
    expect((await shown()).others_commits).toBe(true);
    await m.w.run();
    expect(await shown()).toMatchObject({ state: "in_review", taste: [{ current: 1 }] });
  });

  it("are said at the press, when iStack hadn't seen them yet", async () => {
    await start(answer("ship"));
    await m.w.review();
    await m.w.push({ "theirs.md": "Theirs.\n" });
    await pick();
    expect((await shown()).others_commits).toBe(true);
  });

  it("aren't GitHub's own update of its branch, which iStack asked for", async () => {
    await start(answer("ship"), answer("ship"));
    const { github, key, inStore } = m.w;
    inStore((store) => store.setUpdated(key, github.head));
    github.update();
    await m.w.review();
    await pick();
    expect((await shown()).others_commits).toBeUndefined();
  });
});

describe("a fix of a pull request that turned out high risk", () => {
  it("is planned first, by what the review's own look at its files found", async () => {
    m = await mergeWorld([answer("fix", ["major"])]);
    await mkdir(join(m.w.file("author"), "ci"));
    await m.w.push({ "ci/judge.ts": "export {};\n" });
    expect((await shown()).risk).toBe("low");
    await m.w.review();
    const ticket = await shown();
    expect(ticket).toMatchObject({ state: "awaiting_approval", plan: { step: "plans" } });
    expect(ticket.plan?.raised).toMatch(/high risk though its ticket says low/);
    await m.w.run();
    expect(m.w.runs.at(-1)).toMatchObject({ plan: {} });
  });
});
