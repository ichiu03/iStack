import { describe, expect, it } from "vitest";
import { DIFF, HEAD, RED, reviewInput, reviewResult } from "../../test-support/review-fixtures.ts";
import { changedLines } from "../src/review/diff.ts";
import { fakeReviewer } from "../src/review/fake.ts";
import { type ReviewInput, runReview, verdictByRule } from "../src/review/port.ts";
import {
  type Finding,
  type ReviewResult,
  reviewResultErrors,
  type Severity,
} from "../src/review/result.ts";

const answer = (overrides: Record<string, unknown> = {}) => ({
  verdict: "ship",
  findings: [],
  criteria: [
    { id: "C1", status: "met", proof: "engine/test/add.test.ts", why: "tested" },
    { id: "C2", status: "met", proof: "README.md", why: "documented" },
  ],
  summary: "Looks right.",
  ...overrides,
});

/** A valid result whose two criteria were not judged. */
function expectNothingJudged(result: ReviewResult) {
  expect(result.criteria.map((c) => c.status)).toEqual(["not-judged", "not-judged"]);
  expect(reviewResultErrors(result)).toEqual([]);
}

const finding = (severity: Severity, file = "src/add.ts", line = 10) => ({
  ...{ file, line, severity, title: `a ${severity}`, body: "why" },
  category: "logic-error",
});

describe("the ReviewResult schema", () => {
  it("accepts a valid result", () => {
    expect(reviewResultErrors(reviewResult())).toEqual([]);
  });

  it("names what is wrong with an invalid one", () => {
    const bad = { ...reviewResult(), verdict: "lgtm", extra: 1, reviewedHead: "HEAD" };
    expect(reviewResultErrors(bad)).toEqual([
      "result.extra isn't allowed",
      "result.verdict isn't one of ship, fix, block, error",
      "result.reviewedHead doesn't match ^[0-9a-f]{40}$",
    ]);
  });

  it.each(["../x.ts", "a/../../b", "a/./b", "./a", ".", "..", "a//b", "a/", ""])(
    "refuses the finding path %j",
    (file) => {
      const [first, ...rest] = reviewResult().findings;
      const bad = reviewResult({ findings: [{ ...(first as Finding), file }, ...rest] });
      expect(reviewResultErrors(bad)).toEqual([expect.stringContaining("findings[0].file")]);
    },
  );

  it.each([".github/ci.yml", "..a/b", "a/...", "a b/c.ts"])(
    "accepts the finding path %j",
    (file) => {
      const [first, ...rest] = reviewResult().findings;
      expect(
        reviewResultErrors(reviewResult({ findings: [{ ...(first as Finding), file }, ...rest] })),
      ).toEqual([]);
    },
  );

  it("refuses a summary over three lines, and a finding's absolute path", () => {
    const four = reviewResult({ summary: "1\n2\n3\n4" });
    expect(reviewResultErrors(four)).toEqual([expect.stringContaining("result.summary")]);
    const [first, ...rest] = reviewResult().findings;
    const absolute = reviewResult({
      findings: [{ ...(first as Finding), file: "/etc/passwd" }, ...rest],
    });
    expect(reviewResultErrors(absolute)).toEqual([expect.stringContaining("findings[0].file")]);
  });
});

describe("runReview: answers that fail the schema", () => {
  const cases: [string, unknown][] = [
    ["not an object", "verdict: ship"],
    ["no answer at all", undefined],
    ["the engine's own verdict", answer({ verdict: "error" })],
    ["an unknown verdict", answer({ verdict: "approve" })],
    ["a field the schema lacks", answer({ approve: true })],
    [
      "a finding with no category",
      answer({ findings: [{ ...finding("nit"), category: undefined }] }),
    ],
    ["a finding at line 0", answer({ findings: [finding("nit", "src/add.ts", 0)] })],
    [
      "a criterion with a bad status",
      answer({ criteria: [{ id: "C1", status: "done", proof: "", why: "" }] }),
    ],
  ];
  it.each(cases)("%s is error, never ship", async (_name, raw) => {
    const result = await runReview(
      fakeReviewer(() => raw),
      await reviewInput(),
    );
    expect(result.verdict).toBe("error");
    expect(result.summary).toMatch(/failed the schema/);
    expect(result.findings).toEqual([]);
    expectNothingJudged(result);
  });

  it("an adapter that throws is error", async () => {
    const throwing = { name: "fake", review: async () => Promise.reject(new Error("boom")) };
    const result = await runReview(throwing, await reviewInput());
    expect(result).toMatchObject({ verdict: "error", summary: "the review failed: boom" });
  });

  it("an adapter past the budget's minutes is stopped and error", async () => {
    let stopped = false;
    const slow = {
      name: "fake",
      review: (input: ReviewInput) =>
        new Promise<never>((_, reject) =>
          input.signal.addEventListener("abort", () => {
            stopped = true;
            reject(new Error("stopped"));
          }),
        ),
    };
    const result = await runReview(slow, await reviewInput({ budget: { minutes: 0.001, usd: 1 } }));
    expect(stopped).toBe(true);
    expect(result).toMatchObject({
      verdict: "error",
      summary: "the review failed: the review took over 0.001 min",
    });
  });
});

describe("the verdict rule", () => {
  const met = [{ status: "met" as const }];
  const unmet = [{ status: "unmet" as const }];
  const cases: [string, Parameters<typeof verdictByRule>, string][] = [
    [
      "ship stays ship with minor findings",
      ["ship", [{ severity: "minor" }, { severity: "nit" }], met],
      "ship",
    ],
    ["a blocker makes ship fix", ["ship", [{ severity: "blocker" }], met], "fix"],
    ["a major makes ship fix", ["ship", [{ severity: "major" }], met], "fix"],
    ["an unmet criterion makes ship fix", ["ship", [], unmet], "fix"],
    ["fix stays fix with nothing found", ["fix", [], met], "fix"],
    [
      "the adapter's block stands over a blocker",
      ["block", [{ severity: "blocker" }], unmet],
      "block",
    ],
    ["block stands with nothing found", ["block", [], met], "block"],
    ["no verdict of its own, clean: ship", [null, [{ severity: "nit" }], met], "ship"],
    ["no verdict of its own, a blocker: fix", [null, [{ severity: "blocker" }], met], "fix"],
    ["an unproven criterion is the user's: block", ["ship", [], [{ status: "unproven" }]], "block"],
    ["nor is it a reason to fix by itself", ["fix", [], [{ status: "unproven" }]], "block"],
    [
      "unproven, with an unmet one to fix: fix",
      ["ship", [], [{ status: "unproven" }, ...unmet]],
      "fix",
    ],
    [
      "an unproven safety fact is the user's: block",
      ["ship", [], met, { status: "unproven" }],
      "block",
    ],
    ["a proven safety fact ships", [null, [], met, { status: "proven" }], "ship"],
  ];
  it.each(cases)("%s", (_name, args, verdict) => {
    expect(verdictByRule(...args)).toBe(verdict);
  });

  it("applies to an adapter's answer: ship with a blocker comes back fix", async () => {
    const raw = answer({ findings: [finding("blocker")] });
    const result = await runReview(
      fakeReviewer(() => raw),
      await reviewInput(),
    );
    expect(result.verdict).toBe("fix");
  });
});

describe("runReview: a part left for the user's yes", () => {
  /** The review of a PR whose row for C2 is this, by a reviewer that calls C2 unmet. */
  async function reviewed(row: string, over: Record<string, unknown> = {}) {
    const unmet = { id: "C2", status: "unmet", proof: "none", why: "the table is still there" };
    const raw = answer({ verdict: "fix", criteria: [answer().criteria[0], unmet], ...over });
    const { pr, ...input } = await reviewInput();
    const body = pr.body.replace(/^- \**C2\b.*$/m, row);
    expect(body).toContain(row);
    return runReview(
      fakeReviewer(() => raw),
      { ...input, pr: { ...pr, body } },
    );
  }

  it.each([
    "- C2: Inconclusive: it waits for the user's yes.",
    "- **C2** \u274c _inconclusive_, **waits for your yes**",
    "- C2: inconclusive. Needs the user\u2019s yes: see `drafts.md`",
  ])(
    "is unproven, so the user's and not a fix's, though the reviewer calls it unmet: %s",
    async (row) => {
      const missing = {
        ...finding("major"),
        title: "Spec: the table isn't dropped",
        criterion: "C2",
      };
      for (const findings of [[], [missing]]) {
        const result = await reviewed(row, { findings });
        expect(result.criteria[1]).toMatchObject({ id: "C2", status: "unproven" });
        expect(result.verdict).toBe("block");
        expect(result.findings).toHaveLength(findings.length);
        expect(result.summary).toContain("C2 is unproven");
      }
    },
  );

  it("changes nothing for the rest: what else is wrong is still to fix", async () => {
    const row = "- C2: Inconclusive: it waits for the user's yes.";
    expect((await reviewed(row)).verdict).toBe("block");
    const other = { ...finding("major"), criterion: "C1" };
    for (const findings of [[other], [finding("blocker")]])
      expect((await reviewed(row, { findings })).verdict).toBe("fix");
    const both = answer().criteria.map((one) => ({ ...one, status: "unmet" }));
    expect((await reviewed(row, { criteria: both })).verdict).toBe("fix");
    // Not said to wait for a yes: unmet stands, whatever else its row says.
    for (const said of ["- C2: inconclusive: no time left", "- C2: `README.md`"])
      expect((await reviewed(said)).verdict).toBe("fix");
  });
});

describe("runReview: a completed review", () => {
  it("marks findings in or out of the diff, and lines criteria up with the ticket", async () => {
    const raw = answer({
      findings: [
        finding("nit", "src/add.ts", 11),
        finding("nit", "src/add.ts", 9),
        finding("minor", "README.md", 3),
      ],
      criteria: [
        { id: "C9", status: "met", proof: "", why: "not the ticket's" },
        answer().criteria[1],
      ],
    });
    const result = await runReview(
      fakeReviewer(() => raw),
      await reviewInput(),
      () => 0,
    );
    expect(result.findings.map((f) => f.inDiff)).toEqual([true, false, true]);
    expect(result.criteria).toEqual([
      { id: "C1", status: "not-judged", proof: "", why: "the reviewer gave none" },
      answer().criteria[1],
    ]);
    expect(result).toMatchObject({
      verdict: "ship",
      reviewedHead: HEAD,
      adapter: "fake",
      costUsd: 0,
    });
    expect(reviewResultErrors(result)).toEqual([]);
  });

  it.each([
    ["it is met", [{ id: "C3", status: "met", proof: "a.ts", why: "gone" }], "ship", "met"],
    ["it isn't", [{ id: "C3", status: "unmet", proof: "a.ts", why: "still so" }], "fix", "unmet"],
    [
      "it wasn't judged",
      [{ id: "C3", status: "not-judged", proof: "", why: "" }],
      "block",
      "unproven",
    ],
    ["nothing at all", [], "block", "unproven"],
  ])(
    "asks for no row of a question of iStack's own, but for an answer: %s",
    async (_, said, verdict, status) => {
      const input = await reviewInput();
      const own = { id: "C3", text: "What was found in part 1 is put right.", own: true as const };
      if (input.ticket) input.ticket.criteria.push(own);
      const raw = answer({ criteria: [...answer().criteria, ...said] });
      const result = await runReview(
        fakeReviewer(() => raw),
        input,
      );
      expect(result.verdict).toBe(verdict);
      expect(result.criteria).toMatchObject([
        { status: "met" },
        { status: "met" },
        { id: "C3", status },
      ]);
    },
  );

  it("reads changed lines only from each file's header and hunks", () => {
    expect(changedLines(DIFF)).toEqual(
      new Map([
        ["src/add.ts", new Set([10, 11])],
        ["README.md", new Set([3])],
      ]),
    );
  });
});

describe("runReview: CI", () => {
  it("CI red gives fix with the failing jobs, and never calls the adapter", async () => {
    const seen: ReviewInput[] = [];
    const base = await reviewInput();
    const input = { ...base, proof: { ...base.proof, ci: RED } };
    const result = await runReview(fakeReviewer(undefined, seen), input);
    expect(seen).toEqual([]);
    expect(result).toMatchObject({ verdict: "fix", adapter: "ci", costUsd: 0 });
    expect(result.findings).toEqual([
      {
        ...{ file: null, line: null, severity: "blocker", title: "CI job check ended failure" },
        body: expect.stringMatching(/^Failing steps: Test\nIts log couldn't be fetched/),
        category: "ci-failure",
      },
    ]);
    expectNothingJudged(result);
  });

  it.each(["pending", "missing"] as const)(
    "CI %s gives error, and never calls the adapter",
    async (state) => {
      const seen: ReviewInput[] = [];
      const base = await reviewInput();
      const ci = { state, runId: null, conclusion: null, jobs: [] };
      const result = await runReview(fakeReviewer(undefined, seen), {
        ...base,
        proof: { ...base.proof, ci },
      });
      expect(seen).toEqual([]);
      expect(result.verdict).toBe("error");
      expect(result.summary).toContain(`CI hasn't finished on ${HEAD} (${state})`);
    },
  );
});
