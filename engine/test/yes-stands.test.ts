// iStack merges nothing the user no longer said yes to: not a ticket whose words changed while it was in
// review, nor work handed in as they pressed Stop. And finished work that mustn't merge yet says one thing.
import { afterEach, describe, expect, it } from "vitest";
import { type MergeWorld, mergeWorld } from "../../test-support/merge-world.ts";
import { sqlOn } from "../../test-support/one-owner-world.ts";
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

/** The store is as an iStack left it that didn't keep the words the user agreed to. */
const fromBefore = () =>
  sqlOn(m.w.file("conductor.db"), "DELETE FROM agreed; DELETE FROM agreed_before");
/** The user picks another answer of the finished work's. */
const pick = async () => {
  m.w.inStore((store) => store.keepTastes({ ...m.w.key, attempt: 1 }, [TASTE]));
  await m.ask("POST", ROUTES.conductorTaste, { ...m.w.key, attempt: 1, place: 0, choice: 1 });
};
const undo = async () =>
  expect((await m.ask("POST", ROUTES.conductorUnapprove, m.w.key)).status).toBe(200);
/** iStack looks at the ticket's work more than once. */
const looks = async () => {
  for (let n = 0; n < 2; n++) {
    await m.w.review();
    await look(m);
  }
};
/** Nothing is checked, but for `checked` so far, nor merged, however often iStack looks. */
const waits = async (checked: number) => {
  await looks();
  expect([m.state(), m.seen.length]).toEqual(["in_review", checked]);
  kept();
};

/** The ticket reads otherwise from now on, and iStack knows; answers what puts it back. */
async function edited(part: "title" | "body") {
  const { issue } = m.w.github;
  const was = issue[part] ?? "";
  issue[part] = `${was} And what nobody has built.`;
  await m.w.sync();
  return async () => {
    issue[part] = was;
    await m.w.sync();
  };
}

/** A check asked for a fix, which iStack queued by itself and the user stopped; then the ticket was edited. */
async function fixStopped(part: "title" | "body") {
  m = await mergeWorld([fix, ship]);
  await m.set("on");
  await m.w.review();
  await undo();
  return edited(part);
}
const checksAndMerges = async () => {
  await m.w.review();
  expect(await look(m)).toBeNull();
  expect(m.state()).toBe("merged");
};

describe("a ticket that changed before its check began", FLOW, () => {
  it.each(["title", "body"] as const)(
    "is the user's, and no check is paid for: its %s",
    async (part) => {
      m = await mergeWorld([ship]);
      await m.set("on");
      const putBack = await edited(part);
      await m.w.review();
      expect(m.seen).toEqual([]);
      expect((await m.w.board()).tickets[0]?.run?.review_wait).toBe(CHANGED);
      expect((await m.catchUp()).waiting).toMatchObject([
        {
          ...{ for: "unproven", what: "It isn't ready to merge." },
          todo: "Put its ticket's old text back, or merge its pull request on GitHub.",
          recommended: {
            pick: "Don't merge it yet.",
            why: expect.stringMatching(/^Its ticket changed/),
          },
          why: "Its newest commit hasn't been checked: that waits too.",
        },
      ]);
      await putBack();
      await checksAndMerges();
      expect(m.seen).toHaveLength(1);
    },
  );

  it("is the user's too by a yes from before iStack kept the title", async () => {
    m = await mergeWorld([ship]);
    await m.set("on");
    fromBefore();
    await edited("title");
    await m.w.review();
    expect(await look(m)).toBeNull();
    expect(m.seen).toEqual([]);
    kept();
  });

  it("keeps the answer the user picked after its title changed, but merges it only by the old one", async () => {
    m = await mergeWorld([ship, ship]);
    await m.set("on");
    await m.w.review();
    const putBack = await edited("title");
    await pick();
    await m.w.run();
    const [picked] = m.w.inStore((store) => store.tastes(m.w.key.repo, m.w.key.number));
    expect(picked).toMatchObject({ current: 1 });
    await m.w.review();
    await look(m);
    expect(m.seen).toHaveLength(1);
    kept();
    await putBack();
    await checksAndMerges();
  });
});

describe("a yes the user took back", FLOW, () => {
  it.each([
    ["", () => {}],
    [", also when it waits since before the update", fromBefore],
  ])(
    "to a changed ticket whose pick waited is none to its words, and the one before the pick stands%s",
    async (_, updated) => {
      m = await mergeWorld([ship]);
      await m.set("on");
      await pick();
      const { issue } = m.w.github;
      const { title, body } = issue;
      Object.assign(issue, {
        title: "Something else",
        body: `${body}\nAnd what nobody has built.\n`,
      });
      await m.ask("POST", ROUTES.conductorDispatch, m.w.key);
      expect(m.state()).toBe("awaiting_approval");
      updated();
      await m.w.approve();
      await undo();
      await waits(0);
      Object.assign(issue, { title, body });
      await m.w.sync();
      await checksAndMerges();
    },
  );

  it.each(["title", "body"] as const)(
    "to the fix of a changed ticket is none to its new %s, whoever fixes it then",
    async (part) => {
      const putBack = await fixStopped(part);
      expect((await m.w.approve()).status).toBe(200);
      await undo();
      expect(m.state()).toBe("awaiting_approval");
      await m.w.push({ "mine.md": "Theirs.\n" });
      await waits(1);
      await putBack();
      await checksAndMerges();
    },
  );

  it("leaves why the ticket waited for it", async () => {
    m = await mergeWorld([fix]);
    await m.w.review();
    m.w.github.issue.body = "Another thing altogether.";
    await m.ask("POST", ROUTES.conductorDispatch, m.w.key);
    const why = async () => (await m.w.board()).tickets[0]?.yes_again;
    const before = await why();
    expect([m.state(), before]).toEqual(["awaiting_approval", expect.any(String)]);
    await m.w.approve();
    await undo();
    expect(await why()).toEqual(before);
  });
});

describe("a pick in a store from before iStack kept what the user agreed to", FLOW, () => {
  it.each(["before", "after"] as const)(
    "is no yes to the title the ticket had by then, made %s the update",
    async (when) => {
      m = await mergeWorld([ship]);
      await m.set("on");
      const putBack = await edited("title");
      if (when === "after") fromBefore();
      await pick();
      if (when === "before") fromBefore();
      await m.w.run();
      await waits(0);
      await putBack();
      await checksAndMerges();
    },
  );
});

it(
  "pays for no check of a changed ticket whose fix the user stopped, whoever fixes it then",
  FLOW,
  async () => {
    const putBack = await fixStopped("title");
    await m.w.push({ "mine.md": "Theirs.\n" });
    await waits(1);
    await putBack();
    await checksAndMerges();
  },
);

describe("Review again", FLOW, () => {
  const again = async () => expect((await m.w.reviewAgain()).status).toBe(200);
  const users = async () => {
    m = await mergeWorld([ship, ship]);
    await m.set("on");
    const { repo, number } = m.w.key;
    m.w.inStore((store) => store.setState(repo, number, "needs_user", m.now()));
  };

  it("is a yes to the title the ticket has then, and to no later one", async () => {
    await users();
    await edited("title");
    await again();
    await m.w.review();
    const putBack = await edited("title");
    expect(await look(m)).toBe(CHANGED);
    kept();
    await putBack();
    expect(await look(m)).toBeNull();
    expect(m.state()).toBe("merged");
  });

  it("is a yes to a title that no sync has seen yet", async () => {
    await users();
    m.w.github.issue.title = "As the user has it now";
    await again();
    await m.w.sync();
    await checksAndMerges();
  });

  it("counts too when GitHub can't say how the ticket reads", async () => {
    await users();
    m.w.github.fail = ([noun]) => {
      if (noun === "issue") throw new Error("dial tcp: no route to host");
    };
    await again();
    m.w.github.fail = () => {};
    await checksAndMerges();
  });

  it.each(["title", "body"] as const)(
    "leaves the words approved good too, for a check and the merge: its old %s put back before the check",
    async (part) => {
      await users();
      const putBack = await edited(part);
      await again();
      await putBack();
      await checksAndMerges();
      expect(m.seen).toHaveLength(1);
    },
  );

  /** Both were edited, the user had it go on by them, and both were put back once that was checked. */
  const bothPutBack = async () => {
    await users();
    const [title, body] = [await edited("title"), await edited("body")];
    await again();
    await waits(1);
    await body();
    await title();
  };

  it("does so for both put back after the check, and for the check of what is pushed then", async () => {
    await bothPutBack();
    await m.w.push({ "mine.md": "Theirs.\n" });
    await checksAndMerges();
    expect(m.seen).toHaveLength(2);
  });

  it("does so for both put back after the check, with nothing to check again", async () => {
    await bothPutBack();
    expect(await look(m)).toBeNull();
    expect([m.state(), m.seen.length]).toEqual(["merged", 1]);
  });

  it("is none to a text that changes after it: no check of that begins", async () => {
    await users();
    await edited("body");
    await again();
    const putBack = await edited("body");
    await waits(0);
    await putBack();
    await m.w.review();
    expect(m.seen).toHaveLength(1);
  });

  it("gets its check though the text changed before it, but no merge", async () => {
    await users();
    await edited("body");
    await again();
    await m.w.review();
    expect(m.seen).toHaveLength(1);
    expect(await look(m)).toBe(CHANGED);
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
    await looks();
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
    await pick();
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
