// iStack merges nothing the user no longer said yes to: not a ticket whose words changed while it was in
// review, nor work handed in as they pressed Stop. And finished work that mustn't merge yet says one thing.
import { afterEach, describe, expect, it } from "vitest";
import { type MergeWorld, mergeWorld } from "../../test-support/merge-world.ts";
import { look } from "../../test-support/proven-change.ts";
import { answer, PR } from "../../test-support/review-world.ts";
import { TASTE } from "../../test-support/taste-file.ts";
import { ROUTES } from "../src/api.ts";

const FLOW = { timeout: 60_000 };
const [ship, fix] = [answer("ship"), answer("fix", ["major"])];
const CHANGED =
  "its ticket changed since you said yes, so it waits: put its old text back, or merge it yourself if it still fits";

let m: MergeWorld;
afterEach(() => m?.close());

/** What the user is told of the one thing that waits, in the report and on the ticket. */
const told = async () => {
  const [one] = (await m.catchUp()).waiting;
  return { what: one?.what, todo: one?.todo, pick: one?.recommended.pick, why: one?.not_merged };
};
const kept = () => {
  expect(m.asked()).toEqual([]);
  expect([m.w.github.pr.state, m.w.github.issue.state]).toEqual(["OPEN", "OPEN"]);
};

describe("a ticket that changed while it was in review", FLOW, () => {
  const ready = async () => {
    m = await mergeWorld([ship]);
    await m.w.review();
    await m.set("on");
  };

  it.each([
    ["its text, which iStack has synced", "body", true],
    ["its text, which iStack hasn't seen yet", "body", false],
    ["its title, which iStack has synced", "title", true],
    ["its title, which iStack hasn't seen yet", "title", false],
  ] as const)("doesn't merge by itself, and says why and what to do: %s", async (_, part, sync) => {
    await ready();
    const { issue } = m.w.github;
    const was = issue[part] ?? "";
    issue[part] = `${was} And what nobody has built.`;
    if (sync) await m.w.sync();
    expect(await look(m)).toBe(CHANGED);
    expect(await told()).toEqual({
      what: "It isn't ready to merge.",
      todo: "Put its ticket's old text back, or merge its pull request on GitHub.",
      pick: "Don't merge it yet.",
      why: `Not merged: ${CHANGED}.`,
    });
    expect((await m.w.board()).tickets[0]?.run?.merge_wait).toBe(CHANGED);
    expect(m.state()).toBe("in_review");
    kept();

    issue[part] = was;
    if (sync) await m.w.sync();
    expect(await look(m)).toBeNull();
    expect(m.state()).toBe("merged");
  });

  it("doesn't when the store hears of it after the last look, right before the merge is claimed", async () => {
    await ready();
    let looked = false;
    m.github.before = async (args) => {
      if (args.some((arg) => arg.includes("mergeStateStatus"))) looked = true;
      // What is asked after that is whether a check is off, the last thing before the claim.
      else if (looked) m.w.inStore((store) => store.setBody(m.w.key.repo, m.w.key.number, "No."));
    };
    await look(m);
    expect(looked).toBe(true);
    expect(m.w.inStore((store) => store.body(m.w.key.repo, m.w.key.number)?.text)).toBe("No.");
    expect(m.state()).toBe("in_review");
    kept();
  });
});

describe("a Stop as the run hands in", FLOW, () => {
  /** Runs what is next, and presses Stop once its work is on GitHub. */
  async function stoppedLate() {
    let stopping: Promise<boolean> | undefined;
    m.w.github.fail = ([noun]) => {
      if (noun === "pr" && m.state() === "running") stopping ??= m.w.runner.stopRun(m.w.key);
    };
    await m.w.run();
    m.w.github.fail = () => {};
    expect(await stopping).toBe(true);
  }
  const isUsers = async (checked: number) => {
    for (let n = 0; n < 2; n++) {
      await m.w.review();
      await look(m);
    }
    expect(m.seen).toHaveLength(checked); // no check was paid for
    expect(m.w.ticket()).toMatchObject({
      state: "needs_user",
      route: { reason: `you stopped it as it handed in PR #${PR}` },
    });
    kept();
    expect((await m.catchUp()).waiting).toMatchObject([
      {
        ...{ for: "stopped", why: `you stopped it as it handed in PR #${PR}` },
        todo: "Look at its pull request on GitHub, or ask for another review.",
        recommended: { pick: null, why: expect.stringMatching(/^You stopped it yourself/) },
      },
    ]);
    expect((await m.w.reviewAgain()).status).toBe(200);
    await m.w.review();
    expect(m.seen).toHaveLength(checked + 1);
    expect(await look(m)).toBeNull();
    expect(m.state()).toBe("merged");
  };

  it("leaves a fix with the user, unchecked and unmerged, and Review again leads to its merge", async () => {
    m = await mergeWorld([fix, ship]);
    await m.set("on");
    await m.w.review();
    await stoppedLate();
    await isUsers(1);
  });

  it("does the same for the answer they had picked", async () => {
    m = await mergeWorld([ship]);
    await m.set("on");
    m.w.inStore((store) => store.keepTastes({ ...m.w.key, attempt: 1 }, [TASTE]));
    await m.ask("POST", ROUTES.conductorTaste, { ...m.w.key, attempt: 1, place: 0, choice: 1 });
    await stoppedLate();
    expect(m.w.inStore((s) => s.tastes(m.w.key.repo, m.w.key.number))).toMatchObject([
      { current: 1 },
    ]);
    await isUsers(0);
  });
});

it("says one thing of finished work whose checks turned red, and one next step", async () => {
  m = await mergeWorld([ship]);
  await m.w.review();
  await m.set("on");
  m.w.github.ci = "red";
  expect(await told()).toMatchObject({
    what: "It isn't ready to merge.",
    todo: "See why on its pull request.",
    pick: "Don't merge it yet.",
  });
  m.w.github.ci = "green";
  await m.set("off");
  expect(await told()).toMatchObject({
    what: "It is finished, and waits for you to try and merge it.",
    todo: "Try it, then merge its pull request on GitHub.",
    pick: "Merge it.",
  });
});
