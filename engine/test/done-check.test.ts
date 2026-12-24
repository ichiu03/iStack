// Layer 6's done check, rule by rule, read from a fake GitHub through the same gh calls as for real.
import { truncate } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type Approval, judge } from "../../ci/test-guard.ts";
import {
  greenWorld,
  HEAD,
  PR_BODY,
  PR_REPO,
  type PrWorld,
  prFakeGh,
} from "../../test-support/pr-fake.ts";
import type { EvidencePage } from "../src/api.ts";
import { doneCheck, staysUndone } from "../src/review/done-check.ts";
import { readFacts } from "../src/review/facts.ts";
import type { ReviewResult } from "../src/review/verdict.ts";

const ship = (overrides: Partial<ReviewResult> = {}): ReviewResult => ({
  verdict: "ship",
  findings: [],
  criteria: [
    { id: "C1", status: "met", proof: "engine/test/answer.test.ts", why: "it answers" },
    { id: "C2", status: "met", proof: "answer.png", why: "it shows" },
  ],
  summary: "Looks right.",
  reviewedHead: HEAD,
  adapter: "fake",
  model: "fake-1",
  costUsd: 0,
  minutes: 1,
  ...overrides,
});

async function check(
  change: (world: PrWorld) => void = () => {},
  verdict: ReviewResult | string | null = ship(),
): Promise<EvidencePage> {
  const world = greenWorld();
  change(world);
  return doneCheck(
    await readFacts(
      prFakeGh(() => world),
      PR_REPO,
      world.pr.number,
    ),
    verdict,
  );
}

const status = (page: EvidencePage, id: string) => page.criteria.find((c) => c.id === id)?.status;

const guardSays = (state: string, description: string) => (world: PrWorld) => {
  world.statuses = [{ ...(world.statuses[0] as PrWorld["statuses"][number]), state, description }];
};

describe("the done check", () => {
  // GitHub filters runs by head_sha, but the check doesn't trust it to: a run for another commit
  // must never stand in for the head's.
  it("ignores a CI run GitHub returns for another commit", async () => {
    const world = greenWorld();
    const other = {
      ...(world.runs[0] as PrWorld["runs"][number]),
      id: 950,
      head_sha: "b".repeat(40),
    };
    const base = prFakeGh(() => world);
    const gh = async (args: string[]) => {
      const answer = await base(args);
      if (!args.some((one) => one.includes("/actions/runs?head_sha="))) return answer;
      const runs = JSON.parse(answer) as { workflow_runs: unknown[] };
      return JSON.stringify({ workflow_runs: [...runs.workflow_runs, other] });
    };
    const page = doneCheck(await readFacts(gh, PR_REPO, 5), ship());
    expect(page.ci.summary).toMatch(/^run 900 /);
  });

  it.each(["abc", "A".repeat(40), `${HEAD}0`, ""])(
    "refuses a head commit that isn't 40 hex digits: %j",
    async (head) => {
      const world = greenWorld();
      world.pr.headRefOid = head;
      await expect(
        readFacts(
          prFakeGh(() => world),
          PR_REPO,
          5,
        ),
      ).rejects.toThrow(/gh gave PR #5 no head commit/);
    },
  );

  it("all green with a ship verdict on the head: done, nothing flagged", async () => {
    const page = await check();
    expect(page).toMatchObject({ done: true, reasons: [], flags: [] });
    expect(page.criteria.map((c) => c.status)).toEqual(["proven", "proven"]);
    expect(page.ci.state).toBe("success");
    expect(page.guard.state).toBe("success");
    expect(page.proofComment.state).toBe("current");
  });

  it.each<[string, (world: PrWorld) => void, RegExp]>([
    [
      "CI failed",
      (w) => Object.assign(w.runs[0] as object, { conclusion: "failure" }),
      /CI hasn't passed on the head: run 900 concluded failure/,
    ],
    [
      "CI still running",
      (w) => Object.assign(w.runs[0] as object, { status: "in_progress", conclusion: null }),
      /CI hasn't passed on the head: run 900 is in_progress/,
    ],
    ["CI never ran on the head", (w) => (w.runs = []), /CI hasn't run on aaaaaaa/],
    [
      "only another workflow named CI ran (matched by path, not name)",
      (w) => Object.assign(w.runs[0] as object, { path: ".github/workflows/fake-ci.yml" }),
      /CI hasn't run on aaaaaaa/,
    ],
    [
      "CI ran on a fork's branch",
      (w) => Object.assign(w.runs[0] as object, { head_repository: { full_name: "fork/repo" } }),
      /CI hasn't run/,
    ],
    [
      "the guard failed for another reason",
      guardSays("failure", "The guard failed: HTTP 500"),
      /test-guard hasn't passed on the head \(failure\): The guard failed: HTTP 500/,
    ],
    [
      "the guard is pending",
      guardSays("pending", "Checking."),
      /test-guard hasn't passed.*pending/,
    ],
    ["the guard never reported", (w) => (w.statuses = []), /no test-guard status on aaaaaaa/],
    ["the proof comment is missing", (w) => (w.comments = []), /proof comment is missing/],
    [
      "the proof comment is for an older commit",
      (w) =>
        Object.assign(w.comments[0] as object, {
          body: "<!-- istack:ci-proof -->\n[CI run 800](x) on `bbbbbbb`",
        }),
      /proof comment is for an older commit/,
    ],
    [
      "the proof comment is for the head but an older CI run",
      (w) =>
        Object.assign(w.comments[0] as object, {
          body: "<!-- istack:ci-proof -->\n[CI run 899](x) on `aaaaaaa`: **success**.",
        }),
      /proof comment is for an older commit/,
    ],
    [
      "the only marked comment isn't the bot's",
      (w) => Object.assign(w.comments[0] as object, { user: { login: "someone" } }),
      /proof comment is missing/,
    ],
    ["the PR closes no ticket", (w) => (w.pr.closes = []), /closes no ticket/],
    [
      "the PR closes an issue in another repo only",
      (w) => (w.pr.closes = ["other/repo#7"]),
      /closes no ticket/,
    ],
    [
      "the PR closes two tickets",
      (w) => {
        w.pr.closes.push(`${PR_REPO}#8`);
      },
      /closes 2 tickets \(#7, #8\); the done check reads one/,
    ],
    [
      "the ticket has no done criteria",
      (w) => Object.assign(w.issues[0] as object, { body: "### Goal\nSomething.\n" }),
      /ticket #7 has no done criteria/,
    ],
  ])("not done when %s", async (_name, change, reason) => {
    const page = await check(change);
    expect(page.done).toBe(false);
    expect(page.reasons.join("\n")).toMatch(reason);
  });

  /** By the check's own words: whoever rewords one, and not what picks them out, sees it here. */
  describe("what keeps it from being done until someone acts", () => {
    const gone = (w: PrWorld) => {
      w.pr.body = PR_BODY.replace(/^- C1 .*$/m, "");
    };
    const unsafe = {
      safety: { fact: "It has a limit.", status: "unproven", why: "nothing shows it" },
    } as const;
    it.each<[string, (w: PrWorld) => void, (ReviewResult | string)?]>([
      ["CI failed", (w) => Object.assign(w.runs[0] as object, { conclusion: "failure" })],
      ["the guard failed", guardSays("failure", "The guard failed: HTTP 500")],
      ["the PR closes no ticket", (w) => (w.pr.closes = [])],
      ["the PR closes two tickets", (w) => w.pr.closes.push(`${PR_REPO}#8`)],
      [
        "there are no criteria",
        (w) => Object.assign(w.issues[0] as object, { body: "### Goal\n" }),
      ],
      ["a criterion is unproven", gone],
      ["what makes it safe is unproven", () => {}, ship(unsafe)],
      ["the verdict can't be read", () => {}, "no JSON"],
    ])("%s", async (_, change, verdict = ship()) => {
      const { reasons } = await check(change, verdict);
      expect(staysUndone(reasons)).toEqual(reasons);
      expect(reasons).toHaveLength(1);
    });

    it.each<[string, (w: PrWorld) => void]>([
      [
        "still runs",
        (w) => Object.assign(w.runs[0] as object, { status: "queued", conclusion: null }),
      ],
      ["hasn't run", (w) => (w.runs = [])],
    ])("nothing yet while CI %s", async (_, change) => {
      const { reasons } = await check((w) => {
        gone(w);
        change(w);
      });
      expect(reasons.length).toBeGreaterThan(1);
      expect(staysUndone(reasons)).toEqual([]);
    });
  });

  describe("the guard failing only for want of tests-approved still reaches the user, flagged", () => {
    const changed = ["engine/test/old.test.ts"];
    // The guard's own messages, so a change to its wording breaks this test, not the user's inbox.
    const lastLine = (approval: Approval) =>
      judge(changed, approval).message.split("\n").at(-1) ?? "";
    it.each<[string, Approval]>([
      ["never labelled", { kind: "unlabeled" }],
      ["labelled before protected changes", { kind: "changed", sha: HEAD, since: changed }],
      ["labelled at a rewritten commit", { kind: "rewritten", sha: HEAD }],
    ])("%s", async (_name, approval) => {
      const description = lastLine(approval);
      const page = await check(guardSays("failure", `PR #5: ${description}`));
      expect(page.guard.state).toBe("needs-label");
      expect(page).toMatchObject({ done: true, reasons: [] });
      expect(page.flags[0]).toBe(`needs your test approval: PR #5: ${description}`);
    });
  });

  describe("criteria and their proof", () => {
    const row = (c1: string) => (w: PrWorld) => {
      w.pr.body = PR_BODY.replace(/^- C1 .*$/m, c1);
    };

    it.each<[string, string, RegExp]>([
      [
        "names no proof",
        "- C1 The engine answers: I checked by hand.",
        /names no test file, CI step or screenshot/,
      ],
      ["has no row", "", /has no row for it/],
      [
        "names a test not at the head",
        "- C1 `engine/test/gone.test.ts` passes.",
        /gone\.test\.ts: not in the head commit/,
      ],
      [
        "names a screenshot CI didn't capture",
        "- C1 see `nope.png`.",
        /nope\.png: not in CI's e2e-results on run 900/,
      ],
    ])(
      "a criterion whose row %s is unproven, so the PR isn't done, and says why",
      async (_n, c1, why) => {
        const page = await check(row(c1));
        expect(status(page, "C1")).toBe("unproven");
        expect(page.criteria[0]?.why).toMatch(why);
        expect(page).toMatchObject({ done: false, gatesPass: false, flags: [] });
        expect(page.reasons.join("\n")).toMatch(/^C1 is unproven/);
      },
    );

    it.each([
      ["a file whose name only ends the same", "engine/test/my-answer.test.ts"],
      ["a folder whose name only ends the same", "engine/xtest/answer.test.ts"],
    ])("a test name matches whole path segments, not %s", async (_n, file) => {
      const page = await check((w) => {
        w.files = [file];
        w.pr.body = PR_BODY.replace("`engine/test/answer.test.ts`", "`test/answer.test.ts`");
      });
      expect(page.criteria[0]?.proof[0]).toMatchObject({
        ok: false,
        note: "not in the head commit",
      });
    });

    // The artifact's zip is capped before download; this caps what it unzips to (a zip bomb).
    it("a screenshot artifact that unzips too large proves nothing", async () => {
      const world = greenWorld();
      const base = prFakeGh(() => world);
      const gh = async (args: string[]) => {
        const answer = await base(args);
        if (args[1] === "download") {
          const dir = args[args.indexOf("-D") + 1] as string;
          await truncate(join(dir, "answer-shows/answer.png"), 300 * 1024 * 1024); // sparse: no real disk
        }
        return answer;
      };
      const page = doneCheck(await readFacts(gh, PR_REPO, 5), ship());
      expect(page.criteria[1]?.status).toBe("unproven");
      expect(page.criteria[1]?.why).toMatch(/e2e-results artifact unzips to more than 200 MB/);
    });

    it("a test counts only if the step that runs it passed", async () => {
      const page = await check((w) => {
        Object.assign(w.jobs[900]?.[0]?.steps?.[0] as object, { conclusion: "failure" });
      });
      expect(status(page, "C1")).toBe("unproven");
      expect(page.criteria[0]?.proof[0]).toMatchObject({
        ok: false,
        note: expect.stringMatching(/`Run pnpm test` didn't pass/),
      });
    });

    it("a CI step named in the row is proof when it passed", async () => {
      const page = await check(row("- C1 `pnpm test` passes on CI."));
      expect(page.criteria[0]).toMatchObject({
        status: "proven",
        proof: [{ kind: "ci", ok: true }],
      });
      expect(page.criteria[0]?.proof[0]?.link).toBe(
        `https://github.com/${PR_REPO}/actions/runs/900/job/31#step:8:1`,
      );
    });

    it("a criterion the PR marks inconclusive stays so, even with proof", async () => {
      const page = await check(
        row("- C1 `engine/test/answer.test.ts`: inconclusive, it needs a merge."),
      );
      expect(status(page, "C1")).toBe("inconclusive");
      expect(page).toMatchObject({ done: false, gatesPass: false, flags: [] });
      expect(page.reasons.join("\n")).toMatch(/^C1 is inconclusive/);
    });

    // The word anywhere in the row keeps the criterion inconclusive: a false inconclusive only
    // sends the PR to the user, a missed one could count unclear proof as proven.
    it.each([
      "- C1 Inconclusive: it needs a merge. `engine/test/answer.test.ts`",
      "- C1 **inconclusive** `engine/test/answer.test.ts`",
      "- C1 `engine/test/answer.test.ts` passes. Inconclusive.",
      "| C1 | `engine/test/answer.test.ts` | inconclusive |",
      "- C1 `engine/test/answer.test.ts` \u2014 inconclusive",
      "- C1 `engine/test/answer.test.ts` \u2013 inconclusive",
      "- C1 `engine/test/answer.test.ts` (inconclusive)",
      "- C1 `engine/test/answer.test.ts` \u26a0\ufe0finconclusive",
      "- C1 `engine/test/answer.test.ts` \ud83d\udfe1 inconclusive",
      "- C1 `engine/test/answer.test.ts`. Status \u2014 inconclusive",
      "- C1 `engine/test/answer.test.ts` covers proven; inconclusive; unmet.",
    ])("the word inconclusive anywhere in C1's row keeps it so: %s", async (c1) => {
      expect(status(await check(row(c1)), "C1")).toBe("inconclusive");
    });

    it("rows without criterion numbers are matched by order, and that is flagged", async () => {
      const page = await check((w) => {
        w.pr.body = w.pr.body.replace("- C1 ", "- ").replace("- C2 ", "- ");
      });
      expect(page.criteria.map((c) => c.status)).toEqual(["proven", "proven"]);
      expect(page.flags).toContain(
        "the PR names no criterion numbers (C1, C2, …), so its rows were matched to criteria by order",
      );
    });
  });

  describe("the review verdict, when given", () => {
    it.each<[string, ReviewResult | string, RegExp]>([
      ["fix", ship({ verdict: "fix" }), /the review verdict is fix, not ship/],
      ["block", ship({ verdict: "block" }), /the review verdict is block, not ship/],
      [
        "stale (judged another head)",
        ship({ reviewedHead: "b".repeat(40) }),
        /stale: it judged bbbbbbb, the head is aaaaaaa/,
      ],
      [
        "unparseable",
        "verdict.verdict is missing or malformed",
        /doesn't fit the ReviewResult schema/,
      ],
    ])("not done when it is %s", async (_name, verdict, reason) => {
      const page = await check(undefined, verdict);
      expect(page.done).toBe(false);
      expect(page.reasons.join("\n")).toMatch(reason);
    });

    it("a ship verdict with an unmet criterion is not done", async () => {
      const verdict = ship();
      Object.assign(verdict.criteria[1] as object, { status: "unmet", why: "nothing on screen" });
      const page = await check(undefined, verdict);
      expect(status(page, "C2")).toBe("unmet");
      expect(page.done).toBe(false);
      expect(page.reasons).toContain("C2 is unmet: the reviewer marks it unmet: nothing on screen");
    });

    // Plan rule 4: a given verdict is ship on the head, so no verdict is never done.
    it("without one, the PR is not done, though its gates pass", async () => {
      const page = await check(undefined, null);
      expect(page).toMatchObject({
        done: false,
        gatesPass: true,
        reasons: ["no review verdict yet"],
        flags: [],
        verdict: null,
      });
    });

    it("without one and with a failing gate, the gates don't pass either", async () => {
      const page = await check(
        (w) => Object.assign(w.runs[0] as object, { conclusion: "failure" }),
        null,
      );
      expect(page).toMatchObject({ done: false, gatesPass: false });
      expect(page.reasons).toContain("no review verdict yet");
    });
  });
});

describe("what the fresh agent tried itself", () => {
  const ran = { commands: 4, dropped: 0 };
  const tried = async (over: Partial<ReviewResult>) =>
    (await check(() => {}, ship(over))).criteria.map(({ checked }) => checked);

  it("is told of a line it met, on this very commit, by running it", async () => {
    expect(await tried({ ran })).toEqual(["engine/test/answer.test.ts", "answer.png"]);
    expect(await tried({})).toEqual([undefined, undefined]);
    expect(await tried({ ran, reviewedHead: "b".repeat(40) })).toEqual([undefined, undefined]);
    const criteria = (["unmet", "unproven"] as const).map((status, at) => ({
      ...{ id: `C${at + 1}`, status, proof: "Ran it.", why: "It doesn't." },
    }));
    expect(await tried({ ran, criteria })).toEqual([undefined, undefined]);
  });
});
