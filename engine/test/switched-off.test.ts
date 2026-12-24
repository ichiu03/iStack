// A check that is switched off on GitHub holds every merge iStack would make by itself, from when it
// notices until the check is back on; one it can't read about holds them too, and isn't called off.
// Over a real store and the engine's routes, with a fake gh (test-support/merge-world.ts).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type MergeWorld, MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import { answer, TICKET } from "../../test-support/review-world.ts";
import { type Board, ROUTES } from "../src/api.ts";

const FLOW = { timeout: 60_000 };

let m: MergeWorld;
beforeEach(async () => {
  m = await mergeWorld([answer("ship")]);
  await m.w.review();
  await m.set("on");
});
afterEach(async () => {
  // It only reads: nothing is switched on or off for the user.
  const writes = m.github.calls.filter((args) => args.includes("--method"));
  expect(writes.filter((args) => /rules|branches|workflows/.test(args.join(" ")))).toEqual([]);
  await m.close();
});

const switches = () => m.github.switches;
const checksOff = async () =>
  ((await m.ask("GET", ROUTES.conductorBoard)).body as Board).checks_off;
async function look(minutes = 5) {
  m.pass(minutes * MINUTE);
  await m.merges.poll();
  return m.row()?.why ?? null;
}
const holds = (what: string) =>
  `a check is switched off on GitHub (${what}), so nothing merges by itself until it is back on`;

const NOT_REQUIRED = "the check “test-guard” is no longer required on main";
const CASES: [string, () => void, string][] = [
  [
    "test-guard isn't required",
    () => {
      switches().required = ["check"];
    },
    NOT_REQUIRED,
  ],
  [
    "check isn't required",
    () => {
      switches().required = ["test-guard"];
    },
    "the check “check” is no longer required on main",
  ],
  [
    "any workflow is disabled",
    () => {
      switches().workflows.push({ name: "Slow", path: "x.yml", state: "disabled_manually" });
    },
    "the workflow “Slow” is disabled",
  ],
  [
    "a workflow the checks run in is gone",
    () => {
      switches().workflows.splice(1, 1);
    },
    "the workflow test-guard.yml is gone",
  ],
  [
    "a required check stopped reporting",
    () => {
      for (const [i, sha] of ["a1", "a2", "a3"].entries()) switches().ran(sha, ["check"], i + 2);
      switches().ran("a4", ["check", "test-guard"], 30);
    },
    "the check “test-guard” stopped reporting on pull requests",
  ],
];

describe("a check that is switched off on GitHub", FLOW, () => {
  it.each(CASES)("holds a PR that is ready: %s", async (_when, off, what) => {
    off();
    expect(await look()).toBe(holds(what));
    expect(m.asked()).toEqual([]);
    expect(m.state()).toBe("in_review");
    expect((await checksOff())?.off.map((one) => one.what)).toEqual([what]);
  });

  it("holds it until it is back on, then merges, with nobody asking", async () => {
    const [, off] = CASES[0] as (typeof CASES)[0];
    const from = m.now().toISOString();
    off();
    await look(0);
    const since = (await checksOff())?.off[0]?.since ?? "";
    expect(since >= from && since <= m.now().toISOString()).toBe(true);

    expect(await look(60)).toBe(holds(NOT_REQUIRED));
    expect((await checksOff())?.off).toEqual([{ what: NOT_REQUIRED, since }]); // when it noticed
    const [waiting] = (await m.catchUp()).waiting;
    expect(waiting).toMatchObject({
      number: TICKET,
      recommended: { pick: "Don't merge it yet." }, // nor by the user's own hand
      not_merged: `Not merged: ${holds(NOT_REQUIRED)}.`,
    });

    switches().required = ["check", "test-guard"];
    await look(1);
    expect(m.state()).toBe("merged");
    expect(await checksOff()).toBeUndefined();
  });

  it("is noticed with no PR to merge, and at the last moment before a merge", async () => {
    m.github.view.isDraft = true;
    expect(await look()).toBe("it is a draft");
    expect(await checksOff()).toBeUndefined();
    switches().required = [];
    expect(await look()).toBe("it is a draft");
    expect((await checksOff())?.off).toHaveLength(2);

    switches().required = ["check", "test-guard"];
    await look();
    expect(await checksOff()).toBeUndefined();
    m.github.view.isDraft = false;
    m.github.before = async (args) => {
      if (args.some((arg) => arg.includes("mergeStateStatus"))) switches().required = ["check"];
    };
    expect(await look()).toBe(holds(NOT_REQUIRED));
    expect(m.asked()).toEqual([]);
  });

  it("isn't one that the older branch protection requires, or that one PR missed", async () => {
    switches().required = ["check"];
    expect(await look()).toBe(holds(NOT_REQUIRED));
    switches().protection = ["test-guard"];
    for (const sha of ["b1", "b2", "b3"]) switches().ran(sha, ["check"], 0.1); // may still report
    switches().ran("b4", ["check"], 2); // one that missed it is no switch
    switches().ran("b5", ["check", "test-guard"], 3);
    await look();
    expect(m.state()).toBe("merged");
  });
});

describe("checks GitHub can't tell about", FLOW, () => {
  const UNREAD =
    "iStack couldn't read from GitHub whether its checks are still on (this login may not do it), so nothing merges by itself until it can";
  const refuse = (what: RegExp) => {
    m.github.before = async (args) => {
      if (what.test(args.join(" "))) throw new Error("gh: Not Found (HTTP 403)");
    };
  };

  it.each([/rules\/branches/, /branches\/main$/, /actions\/workflows/, /runs\?event=pull/])(
    "hold a PR too, and aren't called off: %s",
    async (what) => {
      refuse(what);
      expect(await look()).toBe(UNREAD);
      expect(m.asked()).toEqual([]);
      const state = await checksOff();
      expect(state?.off).toEqual([]);
      expect(state?.unread?.why).toBe("this login may not do it");
      expect((await m.catchUp()).waiting[0]?.not_merged).toBe(`Not merged: ${UNREAD}.`);

      m.online();
      await look(1);
      expect(m.state()).toBe("merged");
    },
  );

  it("don't take back one that was seen off, nor hide one that still can be", async () => {
    switches().required = ["check"];
    await look();
    const before = (await checksOff())?.off;
    refuse(/rules\/branches/);
    switches().workflows.push({ name: "Slow", path: "x.yml", state: "disabled_inactivity" });
    expect(await look()).toBe(
      holds(`${NOT_REQUIRED}; the workflow “Slow” is disabled`)
        .replace("a check is", "2 checks are")
        .replace("until it is", "until they are"),
    );
    const now = await checksOff();
    expect(now?.off[0]).toEqual(before?.[0]);
    expect(now?.unread).not.toBeNull();
  });

  it("are asked about only while merging by itself is on, and not at every look", async () => {
    const asked = () => switches().asked.filter((path) => path.startsWith("rules/")).length;
    m.github.view.isDraft = true;
    await look();
    const once = asked();
    expect(once).toBeGreaterThan(0);
    await look(1);
    expect(asked()).toBe(once);
    await m.set("off");
    await look(60);
    expect(asked()).toBe(once);
  });
});
