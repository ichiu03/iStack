// The one rule that puts a group's answers together, what each checker is told, and the real fresh agent
// asked three times, each in a room of its own; its claude is a pretend one that really runs commands.
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkRun,
  checkWorld,
  GREETS,
  PASS,
  PLAN,
  said,
  script,
} from "../../test-support/check-world.ts";
import { fixSection } from "../src/conductor/brief.ts";
import { checkSystem, planBrief, planSystem } from "../src/review/check-words.ts";
import { renderReview } from "../src/review/comment.ts";
import { type Answer, askGroup, GROUP, together } from "../src/review/group.ts";
import type { Reviewer, ReviewInput } from "../src/review/port.ts";
import { type AngleId, type ReviewResult, reviewResultErrors } from "../src/review/result.ts";

type FixGiven = Parameters<typeof fixSection>[0];
const HEAD = "a".repeat(40);
const ASKED = { angles: GROUP, why: "its ticket says it is high risk" };

const result = (over: Partial<ReviewResult> = {}): ReviewResult => ({
  ...{
    verdict: "ship",
    findings: [],
    summary: "Fine.",
    reviewedHead: HEAD,
    adapter: "fresh-agent",
  },
  criteria: [
    { id: "C1", status: "met", proof: "K1", why: "" },
    { id: "C2", status: "met", proof: "K2", why: "" },
  ],
  ...{ model: "m", costUsd: 1, minutes: 2, ran: { commands: 4, dropped: 1 }, ...over },
});
const line = (id: string, status: "met" | "unmet" | "unproven" | "not-judged", why = "") => ({
  ...{ id, status, proof: "", why },
});
const problem = (title: string, severity: "blocker" | "major" | "minor") => ({
  ...{ file: "a.ts", line: 1, severity, title, body: "It broke.", category: "wrong" },
});
const failed = result({
  ...{ verdict: "fix", findings: [problem("Slow", "minor"), problem("Lost", "major")] },
  criteria: [line("C1", "unmet"), line("C2", "met")],
});
const gone = result({
  ...{ verdict: "error", criteria: [line("C1", "not-judged"), line("C2", "not-judged")] },
  ...{ summary: "the review took over 40 min", ran: undefined },
});
const open = result({
  ...{ verdict: "block", criteria: [line("C1", "met"), line("C2", "unproven", "no display")] },
  summary: "It waits for you, as not all of it is proven. C2 is unproven: no display",
});
const answers = (...results: ReviewResult[]): Answer[] =>
  results.map((one, i) => ({ angle: GROUP[i] as AngleId, result: one }));
const verdictOf = (...results: ReviewResult[]) => together(answers(...results), ASKED).verdict;

describe("the group's one answer", () => {
  it("is the worst of theirs: a proven problem, then a missing answer, then what isn't proven", () => {
    const ship = result();
    expect(verdictOf(ship, ship, ship)).toBe("ship");
    expect(verdictOf(ship, ship, open)).toBe("block");
    expect(verdictOf(open, gone, ship)).toBe("error");
    expect(verdictOf(gone, open, failed)).toBe("fix");
  });

  it("isn't a pass when one was never asked", () => {
    expect(verdictOf(result(), result())).toBe("error");
    expect(verdictOf(failed)).toBe("fix");
  });

  it("holds every problem once, worst first, and the worst said of each line", () => {
    const other = result({
      verdict: "fix",
      findings: [problem("Lost", "major"), problem("Gone", "blocker")],
    });
    const all = together(answers(failed, open, other), ASKED);
    expect(all.findings.map(({ title }) => title)).toEqual(["Gone", "Lost", "Slow"]);
    expect(all.criteria.map(({ status }) => status)).toEqual(["unmet", "unproven"]);
    expect(all.ran).toEqual({ commands: 12, dropped: 3 });
    expect(all.summary).toMatch(/^2 of 3 fresh agents found a problem\./);
    expect(reviewResultErrors(all)).toEqual([]);
  });

  it("holds what makes it safe as whoever couldn't prove it has it", () => {
    const safety = (status: "proven" | "unproven") => ({ status, fact: status, why: "" });
    const ship = result({ safety: safety("proven") });
    const held = result({ verdict: "block", safety: safety("unproven") });
    expect(together(answers(ship, held, ship), ASKED).safety?.status).toBe("unproven");
  });

  it("says what each came to on the pull request, and keeps to a result's limits", () => {
    const many = result({
      ...{ verdict: "fix", summary: "x".repeat(600) },
      findings: Array.from({ length: 50 }, (_, i) => problem(`${"y".repeat(195)}${i}`, "major")),
    });
    const all = together(answers(many, failed, gone), { ...ASKED, after: HEAD });
    expect(reviewResultErrors(all)).toEqual([]);
    const comment = renderReview(all, "octo/demo", null, new Set());
    expect(comment).toContain("Trying to break it");
    expect(comment).toContain("gave no answer, though it was asked twice");
    expect(comment.length).toBeLessThan(65_536);
  });
});

describe("the builder's word on it", () => {
  it("is asked for, on a fix, in a file of its own, and nowhere else", () => {
    const review = { summary: "One bug.", findings: [], criteria: [] };
    const fix = { ...{ pr: 9, head: HEAD, body: "OLD" }, review } as unknown as FixGiven;
    const said = fixSection(fix, "/box/disputed.md");
    expect(said).toMatch(
      /is wrong, leave it.*`\/box\/disputed\.md`.*nothing you write elsewhere does/s,
    );
    expect(said).not.toContain("**Disputed");
  });
});

/** The review's input, as step by step told to a fresh agent. */
const input = (over: Partial<ReviewInput> = {}) =>
  ({ pr: {}, ticket: null, rules: { review: null, agents: null }, ...over }) as ReviewInput;

describe("what each is told", () => {
  it("is its own angle in both steps, and nothing to an agent that is alone", () => {
    const alone = `${planSystem(input())}${checkSystem(input())}`;
    expect(alone).not.toMatch(/your angle|one of several/i);
    const angle = { checks: ["LOOK HERE FIRST"], runs: ["RUN THIS TOO"] };
    expect(planSystem(input({ angle }))).toContain("LOOK HERE FIRST");
    expect(planSystem(input({ angle }))).not.toContain("RUN THIS TOO");
    expect(checkSystem(input({ angle }))).toContain("RUN THIS TOO");
  });
});

describe("the real fresh agent, as a group", { timeout: 60_000 }, () => {
  it("runs the change three times, each on its own copy, and none reads another's words", async () => {
    const w = await checkWorld(script());
    const { result: all, usd } = await askGroup(w.agent, w.input, ASKED);
    expect(all).toMatchObject({ verdict: "ship", ran: { commands: 15 } });
    expect(all.group?.checkers.map(({ said }) => said)).toEqual(["pass", "pass", "pass"]);
    const calls = w.calls();
    expect(calls.map(({ step }) => step)).toEqual([
      "plan",
      "check",
      "plan",
      "check",
      "plan",
      "check",
    ]);
    expect(new Set(calls.map(({ cwd }) => cwd)).size).toBe(6);
    const systems = calls.map(({ args }) => args[args.indexOf("--append-system-prompt") + 1]);
    expect(new Set(systems).size).toBe(6);
    expect(calls.map(({ brief }) => brief).join("\n")).not.toContain("Both greetings work.");
    expect(usd).toBe(all.costUsd);
    expect(await readdir(w.checksDir).catch(() => [])).toEqual([]);
  });

  it("tells the one that looks at a fix what was wrong, only once it has written its checks", async () => {
    const w = await checkWorld(script());
    const asked = { angles: ["fix" as const], why: "x", after: HEAD, earlier: "> IT LOST A FILE" };
    const { result: one } = await askGroup(w.agent, w.input, asked);
    expect(one.group).toMatchObject({ after: HEAD, checkers: [{ angle: "fix", said: "pass" }] });
    const [plan, check] = w.calls().map((call) => JSON.stringify([call.args, call.brief]));
    expect(plan).not.toContain("IT LOST A FILE");
    expect(check).toContain("IT LOST A FILE");
    expect(planBrief("before")).not.toContain("earlier");
  });

  // As with the port its app needs taken by another run's: the tool ends with 126 (prove/proof.ts).
  it.each([
    ["never opens", false, "block", "unproven"],
    ["opens when they try again", true, "ship", "pass"],
  ] as const)(
    "is no fail of theirs when the app they check %s",
    async (_, again, verdict, came) => {
      const tries = await mkdtemp(join(tmpdir(), "istack-tries-"));
      const text = `import { existsSync, writeFileSync } from "node:fs";
const [, , version, check] = process.argv;
const tried = "${tries}/" + check + version.replaceAll("/", "-");
if (${!again} || !existsSync(tried)) {
  writeFileSync(tried, "");
  process.exit(126);
}
process.exit(version.endsWith("before") ? 1 : 0);`;
      const checks = PLAN.checks.map((one) => ({ ...one, file: "opens.mjs" }));
      const once = checks.flatMap(({ id }) =>
        (["before", "after"] as const).map((version) => ({
          run: checkRun(id, version, "opens.mjs"),
        })),
      );
      const unmet = PASS.criteria.map((one) => ({ ...one, status: "unmet" as const }));
      const w = await checkWorld(
        script({
          plan: { checks, files: [{ name: "opens.mjs", text }] },
          acts: again ? [...once, ...once] : once,
          answer: again ? PASS : said({ verdict: "FAIL", criteria: unmet }),
        }),
        {
          files: { "greet.mjs": GREETS, "package.json": '{ "scripts": { "dev": "node a.mjs" } }' },
        },
      );
      const { result: all } = await askGroup(w.agent, w.input, ASKED);
      expect([all.verdict, all.findings]).toEqual([verdict, []]);
      expect(all.group?.checkers.map((one) => one.said)).toEqual([came, came, came]);
      const calls = w.calls();
      expect(calls).toHaveLength(6); // each was asked once
      const told = calls.filter(({ step }) => step === "check").map(({ args }) => args.join(" "));
      const tryAgain = expect.stringMatching(
        /another run's app has its port.*: run it again then/s,
      );
      expect(told).toEqual([tryAgain, tryAgain, tryAgain]);
    },
  );

  it("asks nobody more once the review is stopped, and counts what was seen of the one that was cut off", async () => {
    const w = await checkWorld(script());
    const stop = new AbortController();
    let asked = 0;
    const reviewer: Reviewer = {
      name: "claude",
      review: async ({ spent }) => {
        asked += 1;
        spent?.(0.5);
        stop.abort();
        throw new Error("stopped");
      },
    };
    const { result: all, usd } = await askGroup(
      reviewer,
      { ...w.input, signal: stop.signal },
      ASKED,
    );
    expect([asked, usd, all.verdict]).toEqual([1, 0.5, "error"]);
  });
});
