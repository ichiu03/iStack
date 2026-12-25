// What merges by itself says of it, and what holds it: a low or medium change once the fresh agent passed
// it as what it is now, with the ticket and the report saying that iStack merged it and why. The worlds are
// test-support/proven-change.ts's.
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { type MergeWorld, mergeWorld } from "../../test-support/merge-world.ts";
import {
  freshly,
  HELD,
  look,
  PASSES,
  rated,
  safely,
  scriptedly,
} from "../../test-support/proven-change.ts";
import { answer, PR, TICKET } from "../../test-support/review-world.ts";
import type { WatchRow } from "../src/conductor/undo-rows.ts";
import { ticketLabels } from "../src/gh.ts";
import { readTicket } from "../src/review/gather.ts";

const FLOW = { timeout: 90_000 };

let m: MergeWorld;
afterEach(() => m?.close());

const last = () => m.w.inStore((store) => store.latestReview(m.w.key.repo, TICKET));
/** Its ticket, the only one there. */
const onBoard = () => m.w.board().then(({ tickets: [only] }) => only);
/** What the ticket and the report say of why iStack merged it. */
const whySaid = async () => {
  const [merged] = (await m.catchUp()).merged;
  return [(await onBoard())?.why_merged, merged?.why_merged];
};
const lowPasses = async () => {
  m = await scriptedly([answer("ship")]);
};

describe("a proven change of low or medium risk", FLOW, () => {
  it.each([
    ["low", "PASS", "passed it"],
    ["medium", "PASS", "passed it"],
    ["low", "PASS+NOTES", "passed it with notes"],
    ["medium", "PASS+NOTES", "passed it with notes"],
  ] as const)(
    "merges by itself: %s risk, on the fresh agent's %s, and says why",
    async (risk, word, passed) => {
      m = await freshly(PASSES[word], risk);
      expect(last()).toMatchObject({ verdict: "ship", adapter: "fresh-agent", done: true });
      // Asked of a medium one alone, and shown by a command that ran.
      expect(last()?.result?.safety?.status).toBe("proven");
      expect(m.w.github.comments[0]?.body).toContain(`### iStack review: ${word}\n`);
      expect(await look(m)).toBeNull();
      expect({ asked: m.asked().length, state: m.state() }).toEqual({ asked: 1, state: "merged" });

      const why_merged = `iStack merged it by itself. It was ${risk} risk, which needs no yes from you once it is proven: the final check ${passed}, on the newest code, and every required check was green.`;
      expect(await onBoard()).toMatchObject({ state: "merged", why_merged });
      expect((await m.catchUp()).merged).toMatchObject([{ number: TICKET, risk, why_merged }]);
    },
  );

  it("has the risk of its files told, not its label's", async () => {
    m = await scriptedly([safely()]);
    m.github.files = [{ filename: "AGENTS.md", status: "modified" }];
    m.userApproves();
    expect(await look(m)).toBeNull();
    const why_merged = expect.stringContaining("It was medium risk, which needs no yes");
    expect(await onBoard()).toMatchObject({ risk: "low", why_merged });
    expect((await m.catchUp()).merged).toMatchObject([{ risk: "medium", why_merged }]);
  });

  it("says its label's risk, and claims no reason, for a merge from before that was kept", async () => {
    await lowPasses();
    await look(m);
    expect(await whySaid()).toEqual([expect.any(String), expect.any(String)]);
    m.w.inStore((store) => {
      const row = m.row();
      if (!row?.proof) throw new Error("not merged");
      const { risk, ...proof } = row.proof;
      store.putMerge({ ...row, proof });
    });
    expect((await m.catchUp()).merged).toMatchObject([{ risk: "low" }]);
    expect(await whySaid()).toEqual([undefined, undefined]);
  });

  it("isn't said to have been fine to merge once that broke main, nor once it is undone", async () => {
    await lowPasses();
    await look(m);
    const became = (state: WatchRow["state"]) =>
      m.w.inStore((store) => {
        const row = store.mainWatch(FAKE_REPO, PR);
        if (!row) throw new Error("nobody watches main");
        store.putWatch({ ...row, state });
      });
    became("fine");
    expect(await whySaid()).toEqual([expect.any(String), expect.any(String)]);
    for (const state of ["broke", "undone"] as const) {
      became(state);
      expect((await onBoard())?.state).toBe("merged");
      expect(await whySaid()).toEqual([undefined, undefined]);
    }
  });

  it("is said to be iStack's merge only once GitHub showed that it is, and never when the user merged it", async () => {
    /** GitHub never answers iStack's request; the review watch sees the merge before iStack settles it. */
    const unanswered = async (merge: () => Promise<unknown>) => {
      await lowPasses();
      m.github.merge = async () => {
        throw new Error("Command failed: gh pr merge\nETIMEDOUT");
      };
      await look(m);
      expect(m.row()?.state).toBe("merging");
      await merge();
      await m.w.review();
      expect(await onBoard()).toMatchObject({ state: "merged" });
      expect(await whySaid()).toEqual([undefined, undefined]);
      await look(m);
    };
    await unanswered(async () => {
      await m.w.push({ "more.md": "Nobody checked this.\n" });
      m.w.github.merge();
    });
    expect(m.row()).toBeUndefined();
    expect(await whySaid()).toEqual([undefined, undefined]);
    await m.close();

    await unanswered(async () => m.w.github.merge());
    expect(m.row()?.state).toBe("merged");
    expect(await whySaid()).toEqual([expect.any(String), expect.any(String)]);
  });
});

describe("a change that is riskier now than when it was checked", FLOW, () => {
  const AGAIN = "and its check hasn't shown what makes it safe, so iStack checks it again as that";
  const MEDIUM = `it is medium risk, ${AGAIN}`;
  const RAISED = `it changes AGENTS.md, which is medium risk though its ticket says low, ${AGAIN}`;
  /** How each review took it, by what makes the change safe: null for one that wasn't asked. */
  const asked = () => m.seen.map(({ ticket }) => ticket?.risk);

  it.each<[string, () => unknown, string]>([
    ["its label, which iStack has read", () => rated(m, "medium"), MEDIUM],
    ["its label, on GitHub alone", () => m.rate("medium"), MEDIUM],
    [
      "its files",
      () => {
        m.github.files = [{ filename: "AGENTS.md", status: "modified" }];
        m.userApproves();
      },
      RAISED,
    ],
  ])("waits, is checked again as that, then merges: by %s", async (_, raise, why) => {
    m = await scriptedly([answer("ship"), safely()]);
    await raise();
    await m.set("off");
    await look(m);
    expect(last()?.verdict).toBe("ship"); // nothing is checked again for a merge that isn't to be
    await m.set("on");
    const { ready, waiting } = await m.catchUp(); // the user has nothing to do about it
    expect([ready.map((one) => one.next), waiting]).toEqual([[`Not merged: ${why}.`], []]);
    const [guard] = m.github.switches.workflows.splice(1, 1); // nor while a check is off
    expect(await look(m)).toMatch(/switched off|gone|disabled/);
    expect(last()?.verdict).toBe("ship");
    if (guard) m.github.switches.workflows.push(guard);
    expect(await look(m)).toBe(why);
    expect({ asked: m.asked(), state: m.state() }).toEqual({ asked: [], state: "in_review" });
    expect((await onBoard())?.run).toMatchObject({ merge_wait: why, review: null });
    expect((await m.catchUp()).waiting).toEqual([]);

    await m.w.review();
    expect(asked()).toEqual(["low", "medium"]);
    await m.merges.poll(); // with no wait
    expect({ asked: m.asked().length, state: m.state() }).toEqual({ asked: 1, state: "merged" });
    expect((await onBoard())?.why_merged).toContain("It was medium risk");
  });

  /** Both watches have the pull request's files from the same GitHub, and those are medium risk. */
  const mediumFiles = () => {
    Object.assign(m.w.runner.deps, { gh: m.gh });
    m.github.files = [{ filename: "AGENTS.md", status: "modified" }];
    m.userApproves();
  };

  it("is checked once when its files say so from the start: as what they are, not as its label", async () => {
    m = await mergeWorld([safely()]);
    mediumFiles();
    await m.w.review();
    await m.set("on");
    expect(await look(m)).toBeNull();
    expect({ asked: asked(), state: m.state() }).toEqual({ asked: ["medium"], state: "merged" });
  });

  it("is brought up to date first when main moved too, so that no check is for nothing", async () => {
    m = await scriptedly([answer("ship"), safely()]);
    mediumFiles();
    m.w.github.gain({ "other.md": "Something else.\n" });
    const { head } = m.w.github;
    expect(await look(m)).toMatch(/so iStack updates its branch and checks it again$/);
    expect(m.w.github.head).not.toBe(head);
    await m.w.review();
    expect(asked()).toEqual(["low", "medium"]);
    expect(await look(m)).toBeNull();
    expect(m.state()).toBe("merged");
  });

  it("says why on its ticket also when an earlier commit has a review that counts", async () => {
    m = await scriptedly([answer("ship"), answer("ship"), safely()]);
    const head = await m.w.push({ "more.md": "More.\n" });
    m.w.inStore((store) => store.keepOwnCommit(m.w.key, head, null));
    await m.w.review();
    m.rate("medium");
    expect(await look(m)).toBe(MEDIUM);
    expect(last()?.head).not.toBe(head);
    expect((await onBoard())?.run?.merge_wait).toBe(MEDIUM);
  });

  it("isn't recommended to merge while iStack merges nothing: the user is told what is missing", async () => {
    await lowPasses();
    m.rate("medium");
    await m.set("off");
    const [waits] = (await m.catchUp()).waiting;
    const unsafe = "t is medium risk, and its check hasn't shown what makes it safe.";
    expect(waits).toMatchObject({
      recommended: { pick: null, why: `I${unsafe}` },
      not_merged: expect.stringContaining(`Look closely: i${unsafe}`),
      risky: [`I${unsafe}`],
    });
  });

  /** Runs `then` once, after iStack read all of the PR and before it acts on that. */
  const midLook = (then: () => Promise<unknown>) => {
    let read = false;
    m.github.before = async (args) => {
      read ||= args.some((arg) => arg.includes("mergeStateStatus"));
      if (!read || !args.some((arg) => arg.includes("actions/workflows"))) return;
      await m.online();
      await then();
    };
  };

  it("is checked again once when two engines look at it together", async () => {
    m = await scriptedly([answer("ship"), safely(), answer("block")]);
    m.rate("medium");
    const other = m.newMerges();
    midLook(async () => {
      await other.poll();
      await m.w.review(); // it passes as medium while the first one still means to have it checked
    });
    await look(m);
    expect(last()?.result?.safety?.status).toBe("proven");
    await m.w.review();
    expect(asked()).toEqual(["low", "medium"]);
    await look(m);
    expect(m.state()).toBe("merged");
    await other.stop();
  });

  it("isn't checked again once the switch was turned off in the middle of a look, until it is on", async () => {
    m = await scriptedly([answer("ship"), safely()]);
    m.rate("medium");
    midLook(() => m.set("off"));
    await look(m);
    expect((await m.setting()).auto_merge).toBe("off");
    expect(last()?.verdict).toBe("ship");
    await m.w.review();
    expect(asked()).toEqual(["low"]);

    await m.set("on");
    await look(m);
    await m.w.review();
    expect(asked()).toEqual(["low", "medium"]);
  });

  it("is checked as high once its label says so, whatever an earlier check took it for", async () => {
    m = await scriptedly([answer("ship"), ...Array(4).fill(safely())]);
    m.rate("medium");
    await look(m);
    await m.w.review();
    await rated(m, "high");
    await m.w.review();
    expect(asked()).toEqual(["low", "medium", "high", "high", "high"]);
  });

  it("goes to the user when that check can't show what makes it safe, and is checked no more", async () => {
    m = await scriptedly([answer("ship"), safely("unproven"), answer("ship")]);
    m.rate("medium");
    for (let i = 0; i < 3; i++) {
      await look(m);
      await m.w.review();
    }
    expect({ asked: m.asked(), state: m.state() }).toEqual({ asked: [], state: "needs_user" });
    expect(asked()).toEqual(["low", "medium"]);

    // Asked for by the user, once the ticket is low again: as what it is then.
    await rated(m, "low");
    await m.w.reviewAgain();
    await m.w.review();
    expect(asked()).toEqual(["low", "medium", "low"]);
    await look(m);
    expect(m.state()).toBe("merged");
  });

  it("waits for the user when a pass still lacks that after it was checked again", async () => {
    await lowPasses();
    m.rate("medium");
    const { head } = m.w.github;
    m.w.inStore((store) => store.keepRiskCheck({ ...m.w.key, head, risk: "medium" }));
    const why =
      "it is medium risk, and its check hasn't shown what makes it safe, nor has another one, so it waits for you";
    expect(await look(m)).toBe(why);
    expect(await look(m)).toBe(why);
    expect(m.row()?.held).toBe(true); // so it holds up no other
    expect(last()?.verdict).toBe("ship");
    expect(m.asked()).toEqual([]);
  });
});

describe("a change that is high risk by one of its labels", FLOW, () => {
  it("is so whatever their order and spelling", () => {
    const riskOf = (...names: string[]) => ticketLabels(names.map((name) => ({ name }))).risk;
    expect(riskOf("risk:low", "risk:high")).toBe("high");
    expect(riskOf("risk:low", "risk:medium")).toBe("medium");
    expect(riskOf("risk:medium", "risk:unsure", "risk:low")).toBe("unsure");
    expect(riskOf("risk:unsure", "risk:high")).toBe("high");
    for (const high of ["Risk:High", "RISK:high", "risk: high", " risk : HIGH "])
      expect(riskOf("risk:low", high)).toBe("high");
    expect(riskOf("Risk:Low")).toBe("low");
    expect(riskOf("type:docs", "at-risk:high")).toBeNull();
  });

  it.each(["risk:high", "RISK: High"])("waits though another says low: %s", async (high) => {
    await lowPasses();
    m.w.github.issue.labels.push(high);
    expect(await look(m)).toBe(HELD);
    expect(m.asked()).toEqual([]);
  });

  it("is given as that to a review asked for by hand", async () => {
    const labels = ["type:docs", "risk:low", "risk:high", "size:S"].map((name) => ({ name }));
    const issue = { number: 3, title: "T", body: "", labels };
    const ticket = await readTicket(async () => JSON.stringify(issue), "o/r", "Closes #3");
    expect(ticket).toMatchObject({ type: "docs", risk: "high", size: "S" });
  });
});

describe("a CI run that succeeded without its required job", FLOW, () => {
  const job = (name: string, conclusion: string | null, id = 31) => ({
    ...{ id, name, status: "completed", conclusion },
    steps: [{ number: 1, name: "Run pnpm test", status: "completed", conclusion: "success" }],
  });
  /** GitHub lists these jobs of the run, and says that there are so many. */
  const lists = (jobs: object[], total_count = jobs.length) => {
    m.github.answer = async (args) =>
      args.some((arg) => arg.includes("actions/runs/900/jobs")) ? { total_count, jobs } : undefined;
  };
  const units = job("units", "success", 32);

  it.each<[string, object[], number | undefined, string]>([
    [
      "skipped it",
      [job("check", "skipped"), units],
      undefined,
      "its job `check` was skipped, so it checked nothing",
    ],
    ["has none", [units], undefined, "it has no job `check`, so nothing says what it checked"],
    [
      "has two, one failed",
      [job("check", "success"), units, job("check", "failure", 33)],
      undefined,
      "its job `check` ended as failure",
    ],
    [
      "has more jobs than were read",
      [job("check", "success"), units],
      101,
      "it has more jobs than iStack reads",
    ],
  ])("holds the merge, and is told as that: it %s", async (_, jobs, total, but) => {
    await lowPasses();
    lists(jobs, total);
    const said = `run 900 concluded success, but ${but}`;
    expect(await look(m)).toBe(`the done check didn't pass: CI hasn't passed on the head: ${said}`);
    expect(m.asked()).toEqual([]);
    const { recommended, why } = (await m.catchUp()).waiting[0] ?? {};
    expect(recommended).toEqual({ pick: "Don't merge it yet.", why: `CI ${said}.` });
    expect(why).toBe(`CI ${said}. Its review passed, but the done check didn't.`);

    // A job that nothing requires may be skipped.
    lists([job("check", "success"), units, job("app", "skipped", 34)]);
    expect(await look(m)).toBeNull();
    expect(m.state()).toBe("merged");
  });
});
