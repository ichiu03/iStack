// A check that is switched off on GitHub holds every merge iStack would make by itself, from when it
// notices until the check is back on; one it can't read about holds them too, and isn't called off.
// Over a real store and the engine's routes, with a fake gh (test-support/merge-world.ts).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import {
  type MergeWorld,
  MINUTE,
  mergeWorld,
  NEEDS_LABEL,
} from "../../test-support/merge-world.ts";
import { answer, TICKET } from "../../test-support/review-world.ts";
import { type Check, type UndoWorld, undoWorld } from "../../test-support/undo-world.ts";
import { type Board, ROUTES } from "../src/api.ts";
import { LABEL } from "../src/conductor/undo-words.ts";
import type { Gh } from "../src/gh.ts";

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

const disable = (name: string, state = "disabled_manually") => {
  for (const one of switches().workflows) if (one.name === name) one.state = state;
};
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
    "a workflow the checks run in is disabled",
    () => disable("Test-change guard"),
    "the workflow “Test-change guard” is disabled",
  ],
  [
    "the new-tests check is disabled",
    () => disable("New tests"),
    "the workflow “New tests” is disabled",
  ],
  [
    "anyone's word would do for one",
    () => {
      switches().required = ["check"];
      switches().others = [{ context: "test-guard", app: null }];
    },
    "the check “test-guard” is no longer required to come from GitHub Actions on main",
  ],
  [
    "another app's word would do for one",
    () => {
      switches().required = ["check"];
      switches().others = [{ context: "test-guard", app: 7 }];
    },
    "the check “test-guard” is no longer required to come from GitHub Actions on main",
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
  [
    "a required check is skipped each time, which GitHub takes for a pass",
    () => {
      for (const sha of ["a1", "a2"]) switches().ran(sha, ["check", "test-guard"]);
      switches().skipped = ["check"];
    },
    "the check “check” stopped reporting on pull requests",
  ],
];

describe("a private repo on GitHub's free plan, which can require no check", FLOW, () => {
  /** As GitHub answered for such a repo on 2026-12-27; of its branch it says that nothing protects it. */
  beforeEach(() => {
    switches().required = [];
    m.github.before = async (args) => {
      if (/rules\/branches/.test(args.join(" ")))
        throw new Error(
          "gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)",
        );
    };
  });

  it("has its finished work merged by itself, as iStack's own check asks for both", async () => {
    await look();
    await look(1);
    expect(m.state()).toBe("merged");
    expect(await checksOff()).toBeUndefined();
  });

  it.each<[string, () => void]>([
    [
      "CI is red",
      () => {
        m.w.github.ci = "red";
      },
    ],
    [
      "CI still runs",
      () => {
        m.w.github.ci = "pending";
      },
    ],
    [
      "the guard asks for the label",
      () => {
        m.github.guard = NEEDS_LABEL;
      },
    ],
    [
      "the guard hasn't said yet",
      () => {
        m.github.guard = { state: "pending", description: "" };
      },
    ],
  ])("has nothing merged while %s, though GitHub would let it in", async (_when, off) => {
    off();
    await look();
    await look(1);
    expect(m.asked()).toEqual([]);
    expect(m.state()).not.toBe("merged");
  });

  it.each([
    "gh: Upgrade to GitHub Enterprise to enable this feature. (HTTP 422)",
    "gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 500)",
  ])("is known by GitHub's own words for it alone: %s", async (said) => {
    m.github.before = async (args) => {
      if (/rules\/branches/.test(args.join(" "))) throw new Error(said);
    };
    expect(await look()).toMatch(/^iStack couldn't read from GitHub whether its checks/);
    expect(m.asked()).toEqual([]);
  });

  it("is held by a check that is off all the same", async () => {
    disable("Test-change guard");
    expect(await look()).toBe(holds("the workflow “Test-change guard” is disabled"));
    expect(m.asked()).toEqual([]);
  });
});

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
      recommended: { pick: "Switch that check back on, and it merges by itself." },
      not_merged: `Not merged: ${holds(NOT_REQUIRED)}.`,
    });

    switches().required = ["check", "test-guard"];
    await look(1);
    expect(m.state()).toBe("merged");
    expect(await checksOff()).toBeUndefined();
  });

  it("isn't a guard that is silent on small pull requests, which it leaves to the big one", async () => {
    const small = (n: number) => ({ head_branch: `istack/7/piece/1-${n}` });
    for (const n of [1, 2, 3]) switches().ran(`b${n}`, ["check"], n + 1, small(n));
    await look();
    expect(await checksOff()).toBeUndefined();
    expect(m.state()).toBe("merged");
  });

  it("isn't on the board while something holds all merging, as nobody looks then", async () => {
    const shown = async () => (await checksOff())?.off.map(({ what }) => what);
    const hold = (what: string | null) =>
      m.w.inStore((store) =>
        what
          ? store.pauseReviews(FAKE_REPO, what, m.now().toISOString())
          : store.resumeReviews(FAKE_REPO),
      );
    switches().required = ["check"];
    await look();
    expect(await shown()).toEqual([NOT_REQUIRED]);
    hold("you paused them");
    expect(await shown()).toBeUndefined();
    hold(null);
    expect(await shown()).toEqual([NOT_REQUIRED]);
    await m.set("off");
    expect(await shown()).toBeUndefined();
  });

  it("isn't off any more once a newer pull request has it again", async () => {
    switches().ran("a1", ["check"], 2);
    expect(await look()).toBe(holds("the check “test-guard” stopped reporting on pull requests"));
    // Pushed to minutes ago, and its other runs may still be going.
    const going = { status: "in_progress" };
    switches().ran("b1", ["check"], 0.2, going);
    expect(await look(0)).toContain("stopped reporting");
    switches().ran("b2", ["test-guard"], 0.1, going);
    expect(await look(1)).toBeNull();
    expect(m.state()).toBe("merged");
  });

  it("is told after what holds the PR itself, which the user can still merge", async () => {
    m.rate("high");
    const own = "it is high risk, so it waits for you";
    expect(await look()).toBe(own);
    switches().required = ["check"];
    await look();
    const waiting = async () => (await m.catchUp()).waiting[0];
    const both = `Not merged: ${own}; and ${holds(NOT_REQUIRED)}.`;
    expect((await waiting())?.not_merged).toBe(both);
    const { pick, why } = (await waiting())?.recommended ?? {};
    expect(pick).toBe("Try it, then merge it.");
    expect(why).toContain(`nothing merges by itself until it is back on.`);
    const said = m.github.before;
    m.github.before = async (args) => {
      if (args[0] === "pr") throw new Error("HTTP 502"); // the PR, and not the checks
    };
    expect((await waiting())?.not_merged).toBe(both); // by what it last kept
    m.github.before = said;
    switches().required = ["check", "test-guard"];
    await look();
    expect((await waiting())?.not_merged).toBe(`Not merged: ${own}.`);
  });

  it("never takes the place of what holds the PR itself, however often it is looked at", async () => {
    m.rate("high");
    switches().required = ["check"];
    const own = "it is high risk, so it waits for you";
    for (let looks = 0; looks < 3; looks++) expect(await look()).toBe(own);
    expect((await checksOff())?.off).toHaveLength(1);
  });

  it("is looked for before each merge, as the one before it takes a while", async () => {
    m.readyToo(11);
    const { headRefName } = m.github.view;
    const merged: string[] = [];
    const twin = { headRefName: "istack/11/claude-code/1", state: "OPEN" };
    // The other ticket and its PR are the first ones' twins but for their numbers, branch and file.
    const ofFirst = (arg: string) =>
      arg.replace(/\b111\b/, "107").replace(/^11$|(?<=issues\/)11\b/, "7");
    const files = JSON.stringify([[{ filename: "page-2.md", status: "added", changes: 0 }]]);
    const merge = (pr: string) => {
      merged.push(pr);
      m.w.github.git("update-ref", "refs/heads/main", m.w.github.head);
      m.github.mergedAt = `${m.now().toISOString().slice(0, 19)}Z`;
      switches().required = ["check"];
      return "";
    };
    const ask = (args: string[]) => {
      const first = args.map(ofFirst);
      const own = { headRefName, state: merged.length ? "MERGED" : "OPEN" };
      Object.assign(m.github.view, first.join() === args.join() ? own : twin);
      return m.gh(first);
    };
    const gh: Gh = async (args) => {
      if (args.join(" ").includes("pulls/111/files")) return files;
      return args.slice(0, 2).join(" ") === "pr merge" ? merge(String(args[2])) : ask(args);
    };
    m.pass(5 * MINUTE);
    await m.newMerges({ gh }).poll();
    expect(merged).toEqual(["107"]);
    const why = m.w.inStore((store) => store.merge(FAKE_REPO, 111)?.why);
    expect(why).toBe(holds(NOT_REQUIRED));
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

  it.each<[string, () => void, string]>([
    ["off", () => disable("CI"), "so nothing merges by itself until it is back on"],
    ["unreadable", () => m.offline(), "GitHub couldn't be reached"],
  ])(
    "costs one look at the checks a minute while it is %s, however many PRs are ready",
    async (_, stop, says) => {
      for (const number of [11, 12, 13, 14, 15, 16, 17, 18, 19]) m.readyToo(number);
      stop();
      await look(0);
      const [other, checks] = [m.github.calls.length, switches().asked.length];
      for (let minute = 0; minute < 60; minute++) await look(1);
      expect(m.github.calls.slice(other)).toEqual([]);
      const each = (switches().asked.length - checks) / 60;
      expect(each).toBeGreaterThanOrEqual(1);
      expect(each).toBeLessThanOrEqual(5);
      const why = m.w.inStore((store) => [11, 19].map((n) => store.merge(FAKE_REPO, n + 100)?.why));
      expect(why).toEqual([m.row()?.why, m.row()?.why]);
      expect(why[0]).toContain(says);
    },
  );

  /** Three PRs' newest commits that lack the guard's status, `more` saying what is otherwise about them. */
  const missed = (more: object) => {
    for (const [i, sha] of ["d1", "d2", "d3"].entries())
      switches().ran(sha, ["check"], i + 2, more);
  };
  it.each<[string, () => void]>([
    [
      "that runs still going will report",
      () => {
        missed({});
        missed({ status: "in_progress" }); // of the same commits: one run has ended, another hasn't
      },
    ],
    [
      "that only forks' PRs missed",
      () => missed({ head_repository: { full_name: "someone/else" } }),
    ],
    [
      "that no merge needs",
      () => switches().workflows.push({ name: "Slow", path: "x.yml", state: "disabled_manually" }),
    ],
  ])("isn't one %s", async (_which, set) => {
    switches().required = ["check"];
    set();
    expect(await look()).toBe(holds(NOT_REQUIRED)); // that one, and nothing of the others
    switches().required = ["check", "test-guard"];
    await look();
    expect(m.state()).toBe("merged");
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

describe("a merge that broke main, while a check is off", () => {
  const CI_OFF = holds("the workflow “CI” is disabled");
  const NO_CHECK = holds("the check “check” is no longer required on main");
  const disableCi = (u: UndoWorld) => {
    const [ci] = u.m.github.switches.workflows;
    if (ci) ci.state = "disabled_manually";
  };
  const requireGuardOnly = (u: UndoWorld) => {
    u.github.required = ["test-guard"];
  };
  const NOT_RUN = "none of the checks GitHub requires ran on it, so run its checks again on GitHub";
  /** What the window says of its undo, once `set` switched something off while its checks ran. */
  async function undoSays(onUndo: Check, set: (u: UndoWorld) => void) {
    const u = await undoWorld();
    try {
      await u.withUndo();
      u.github.onUndo = onUndo;
      set(u);
      await u.settle();
      expect(u.undo()?.state).toBe("OPEN");
      return (await u.board()).main?.says;
    } finally {
      await u.close();
    }
  }

  it.each<[string, Check, (u: UndoWorld) => void, string]>([
    ["no check ever starts on the undo", "none", disableCi, `yet: ${CI_OFF}.`],
    ["they were cut short", "cancelled", disableCi, `yet: ${CI_OFF}; and on it, `],
    [
      "the undo needs a label too",
      "success",
      (u) => {
        disableCi(u);
        u.github.guard = NEEDS_LABEL;
      },
      `yet: ${CI_OFF}; and ${LABEL}.`,
    ],
    [
      "no check of main counts any more",
      "running",
      requireGuardOnly,
      `itself: ${NO_CHECK}; and ${NOT_RUN}.`,
    ],
  ])(
    "is named first, before what else holds the undo: %s",
    async (_when, onUndo, set, says) => {
      expect(await undoSays(onUndo, set)).toContain(says);
    },
    60_000,
  );

  it("keeps its undo from going in by itself, which says why, until the check is back on", async () => {
    const u = await undoWorld();
    try {
      await u.withUndo();
      u.github.required = ["check"];
      u.github.onUndo = "success";
      await u.settle();
      expect(u.undo()?.state).toBe("OPEN");
      const says = (await u.board()).main?.says;
      expect(says).toContain(
        `Its undo is pull request #201, not merged yet: ${holds(NOT_REQUIRED)}.`,
      );
      u.github.required = ["check", "test-guard"];
      await u.settle();
      expect(u.undo()?.state).toBe("MERGED");
    } finally {
      await u.close();
    }
  }, 60_000);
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

  it("look at a pull request's checks under GitHub's own name for the repo", async () => {
    const head_repository = { full_name: FAKE_REPO.toUpperCase() };
    for (const sha of ["1", "2", "3"]) switches().ran(sha, ["check"], 2, { head_repository });
    expect(await look()).toBe(holds("the check “test-guard” stopped reporting on pull requests"));
  });

  it("hold a PR when GitHub lists only part of the workflows, calling none gone", async () => {
    switches().workflows.pop();
    switches().total = 4;
    expect(await look()).toMatch(
      /^iStack couldn't read from GitHub whether its checks are still on/,
    );
    expect((await checksOff())?.off).toEqual([]);
    expect(m.asked()).toEqual([]);
  });

  it("don't take back one that was seen off, nor hide one that still can be", async () => {
    switches().required = ["check"];
    await look();
    const before = (await checksOff())?.off;
    refuse(/rules\/branches/);
    disable("New tests", "disabled_inactivity");
    expect(await look()).toBe(
      holds(`${NOT_REQUIRED}; the workflow “New tests” is disabled`)
        .replace("a check is", "2 checks are")
        .replace("until it is", "until they are"),
    );
    const now = await checksOff();
    expect(now?.off[0]).toEqual(before?.[0]);
    expect(now?.unread).not.toBeNull();
  });

  it("take back what another read finds to be on again", async () => {
    switches().required = ["check"];
    disable("New tests");
    await look();
    expect((await checksOff())?.off).toHaveLength(2);
    switches().required = ["check", "test-guard"];
    refuse(/actions\/workflows/);
    await look();
    const now = await checksOff();
    expect(now?.off.map(({ what }) => what)).toEqual(["the workflow “New tests” is disabled"]);
    expect(now?.unread).not.toBeNull();
  });

  it("leave the user to merge it by hand, as that is the only way on", async () => {
    refuse(/rules\/branches/);
    await look();
    const { pick, why } = (await m.catchUp()).waiting[0]?.recommended ?? {};
    expect(pick).toBe("Merge it.");
    expect(why).toContain(` ${UNREAD}.`); // and iStack's name as it is written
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
