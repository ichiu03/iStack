// The fresh agent as the conductor's final check, over a pretend GitHub and pretend claudes: its
// verdict on the pull request, a fix's brief with none of its check code, the old reader's verdicts and
// settings, and who gets a ticket whose pull request isn't all proven.
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { both, CHECK_CODE, checkRun, PASS, PLAN } from "../../test-support/check-world.ts";
import { type CheckerScript, checkerBin } from "../../test-support/fake-checker.ts";
import { MARKER } from "../../test-support/fake-resuming-claude.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { type MergeWorld, MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import { oneOwnerWorld } from "../../test-support/one-owner-world.ts";
import {
  answer,
  BRANCH,
  fixClaude,
  PR_BODY,
  scripted,
  TICKET,
  TICKET_BODY,
  type World,
} from "../../test-support/review-world.ts";
import { Reviews } from "../src/conductor/reviews.ts";
import type { CheckAnswer } from "../src/review/check-answer.ts";
import { freshAgent } from "../src/review/fresh-agent.ts";
import type { Reviewer } from "../src/review/port.ts";
import { reviewers } from "../src/review/reviewers.ts";

const FLOW = { timeout: 90_000 };

let m: MergeWorld;
let open: { close(): Promise<unknown> } | undefined;
afterEach(() => open?.close());

/** The world's fresh agent, whose claude follows `script`: known once the world's folder is. */
function later() {
  const real: { agent?: Reviewer; calls?: Awaited<ReturnType<typeof checkerBin>>["calls"] } = {};
  const reviewer: Reviewer = {
    ...{ name: "fresh-agent", replaces: "claude" },
    review: (input, started) => (real.agent as Reviewer).review(input, started),
  };
  const place = async (w: Pick<World, "file">, script: CheckerScript) => {
    const { command, calls } = await checkerBin(w.file("checker"), script);
    const made = { command, checksDir: w.file("checks"), env: process.env };
    Object.assign(real, { agent: freshAgent(made), calls });
  };
  return { reviewer, place, calls: () => real.calls?.() ?? [] };
}

/** Its check: that the page shows. */
const LOOKS = `import { spawnSync } from "node:child_process";
const looked = spawnSync("node", [\`\${process.argv[2]}/app/show.mts\`], { encoding: "utf8" });
console.log(looked.stdout || looked.stderr);
process.exit(looked.status === 0 ? 0 : 1);
`;
const met = (over: Partial<CheckAnswer["criteria"][number]> = {}): CheckAnswer["criteria"] => [
  {
    ...{ id: "C1", status: "met", did: "Opened it.", happened: "It explains it." },
    ...{ expected: "The page explains it.", ...over },
  },
];
/** The pull request brings a way to see its page. */
const SHOW = `import { readFileSync } from "node:fs";
console.log(readFileSync(new URL("../page-1.md", import.meta.url), "utf8"));
`;
const [K1] = PLAN.checks;
const plan = {
  checks: K1 ? [{ ...K1, file: "looks.mjs" }] : [],
  files: [{ name: "looks.mjs", text: LOOKS }],
};
const acts = both("K1", "looks.mjs");
const pass: CheckAnswer = { ...PASS, criteria: met() };

/** A script it writes as it goes, and one it types into the shell. */
const SCRATCH = `const alsoWanted = "what the page must hold";\nconsole.log(alsoWanted.length);\n`;
const TYPED = "const typedThird = 'the third thing it looks for';";

/** An answer that finds a problem, and quotes its own code wherever it can say something. */
function leaky(): CheckAnswer {
  const [, , line = "", thrown = "", throws = ""] = CHECK_CODE.split("\n");
  const command = checkRun("K1", "after");
  const finding = {
    ...{ file: "page-1.md", line: 1, severity: "blocker" as const, category: "missing" },
    ...{ title: `It fails: ${line}`.slice(0, 200), did: "Asked the page to greet Ada." },
    ...{ happened: "It doesn't greet at all.", expected: `Hello, Ada!\n${thrown}` },
    shown: { command, output: "Cannot find module" },
  };
  return {
    ...{ verdict: "FAIL", findings: [finding], planted: [] },
    criteria: met({ status: "unmet", did: `Ran it.\n${throws}`, happened: TYPED }),
    summary: `It doesn't greet.\n${line}\n${SCRATCH.split("\n")[0]}`,
  };
}

/** It runs its check, which fails, and two scripts of its own. */
const fails: CheckerScript = {
  plan: { ...PLAN, checks: K1 ? [K1] : [] },
  acts: [
    ...both("K1"),
    { write: "$SCRATCH/more.mjs", text: SCRATCH },
    { run: `node $SCRATCH/more.mjs after <<'END'\n${TYPED}\nEND` },
  ],
  answer: leaky(),
};

/** Every file under `dir`, as text. */
async function allText(dir: string): Promise<string> {
  const files = await readdir(dir, { recursive: true, withFileTypes: true });
  const texts = files
    .filter((one) => one.isFile())
    .map((one) => readFile(join(one.parentPath, one.name), "utf8"));
  return (await Promise.all(texts)).join("\n");
}

/** Each line of its code a builder could learn from, however it was quoted. */
const secretLines = [CHECK_CODE, SCRATCH, TYPED]
  .flatMap((text) => text.split("\n"))
  .filter((line) => line.length > 12);
const bare = (text: string) => text.replace(/[\s\\"'`]|&#8203;/g, "");

describe("after a FAIL", FLOW, () => {
  it("whoever fixes it gets what's wrong and how to see it, and none of the check code, in the PR, the log or the brief", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const agent = later();
    open = m = await mergeWorld([], { reviewers: [agent.reviewer], realFixes: true });
    const { w } = m;
    await w.push({ "app/show.mts": SHOW });
    await agent.place(w, fails);
    await w.review();
    // Its check really ran and really failed, printing a line of itself.
    expect(agent.calls().map(({ step }) => step)).toEqual(["plan", "check"]);
    const [comment] = w.github.comments;
    expect(comment?.body).toContain("### iStack review: FAIL");
    expect(w.ticket().state).toBe("awaiting_approval");
    await fixClaude(w, PR_BODY);
    const keeps = `cat > '${w.file("fix-brief.md")}'`;
    const claude = await readFile(join(w.bin, "claude"), "utf8");
    await writeFile(join(w.bin, "claude"), claude.replace("cat > /dev/null", keeps));
    await w.run();
    const brief = await readFile(w.file("fix-brief.md"), "utf8");
    for (const part of [
      "What was done: Asked the page to greet Ada.",
      "What happened: It doesn't greet at all.",
      "What should have happened: Hello, Ada!",
      "Command: node --disable-sigusr1 (its own check) after K1",
      "or how it failed)",
    ])
      expect(brief).toContain(part);
    expect(brief).not.toContain("Cannot find module");
    const said = {
      brief,
      pr: JSON.stringify([w.github.comments, w.github.pr]),
      log: `${await allText(w.file("runs"))}${JSON.stringify(logged.mock.calls)}`,
      store: JSON.stringify(
        w.inStore((store) =>
          store.review({
            ...w.key,
            head: w.runs.length ? (comment?.body.match(/review-head (\w+)/)?.[1] ?? "") : "",
          }),
        ),
      ),
    };
    logged.mockRestore();
    for (const [where, text] of Object.entries(said)) {
      expect(text.length, where).toBeGreaterThan(100);
      const found = secretLines.filter((line) => bare(text).includes(bare(line)));
      expect(found, where).toEqual([]);
      expect(text, where).not.toMatch(/greets\.mjs|more\.mjs|run\.given/);
    }
  });
});

describe("the old reader", FLOW, () => {
  /** A ticket whose pull request the old reader, `claude`, passed before this engine had the fresh agent. */
  async function passedByReader(script: CheckerScript) {
    const reader = scripted("claude", [answer("ship")]);
    const agent = later();
    const all: Reviewer[] = [reader.reviewer];
    open = m = await mergeWorld([], { reviewers: all });
    await m.w.push({ "app/show.mts": SHOW });
    await m.w.review();
    expect(m.w.ticket().state).toBe("in_review");
    await agent.place(m.w, script);
    all.splice(0, 1, agent.reviewer); // the engine is updated
    return { agent, reader };
  }
  const last = () => m.w.inStore((store) => store.latestReview(m.w.key.repo, m.w.key.number));

  it("passed nothing the engine may still merge: it is run first", async () => {
    const { agent, reader } = await passedByReader({ plan, acts, answer: pass });
    await m.set("on");
    expect(last()).toMatchObject({ verdict: "ship", adapter: "claude", done: true });
    const watch = m.w.watch();
    watch.start(); // before it has looked at anything, so before a merge can
    expect(last()).toBeUndefined();
    await m.merges.poll();
    expect(m.asked()).toEqual([]);
    await watch.stop();
    await m.w.review();
    expect(agent.calls()).toHaveLength(2);
    expect(reader.seen).toHaveLength(1);
    expect(last()).toMatchObject({ verdict: "ship", adapter: "fresh-agent", done: true });
    m.pass(MINUTE);
    await m.merges.poll();
    expect(m.asked()).toHaveLength(1);
  });

  it("said things that still read as it said them", async () => {
    open = m = await mergeWorld([answer("fix", ["major"])]);
    await m.w.review();
    const { result } = last() ?? {};
    expect(result).toMatchObject({ verdict: "fix", adapter: "claude", findings: [{}] });
    expect(result).not.toHaveProperty("ran");
    expect(m.w.ticket().state).toBe("approved"); // its own agent goes on with it by itself
    expect(m.w.github.comments[0]?.body).toContain("### iStack review: fix");
    expect((await m.w.evidence()).verdict).toMatchObject({ verdict: "fix", adapter: "claude" });
  });

  it("isn't among those an engine asks, whose settings, naming it, are the fresh agent's", async () => {
    const [only, ...more] = reviewers({ checksDir: "/nowhere" });
    expect(more).toEqual([]);
    expect(only).toMatchObject({ name: "fresh-agent", replaces: "claude" });
    const agent = later();
    open = m = await mergeWorld([], { reviewers: [agent.reviewer] });
    const settings = await readFile(m.w.file("agents.yaml"), "utf8");
    expect(settings).toMatch(/^ {2}adapter: claude$/m);
    await m.w.push({ "app/show.mts": SHOW });
    await agent.place(m.w, { plan, acts, answer: pass });
    await m.w.review();
    const budgets = agent.calls().map(({ args }) => args[args.indexOf("--max-budget-usd") + 1]);
    expect(budgets).toEqual(["1.25", "4.50"]); // of an S ticket's $5, the first having cost $0.50
    const [comment] = m.w.github.comments;
    expect(comment?.body).toContain("### iStack review: PASS\n");
    expect(comment?.body).toContain("by `fresh-agent`");
  });
});

describe(
  "a pull request that passed its review, which only the done check finds isn't all proven",
  FLOW,
  () => {
    const NO_FILE = "- C1 `engine/test/none.test.ts` covers it.";
    const why = "C1 is unproven: engine/test/none.test.ts: not in the head commit";

    it("comes to the user with that reason, and isn't under Working", async () => {
      open = m = await mergeWorld([answer("ship")]);
      m.w.github.pr.body = PR_BODY.replace(/^- C1 .*/m, NO_FILE);
      await m.w.review();
      await m.w.review();
      const [ticket] = (await m.w.board()).tickets;
      expect(ticket).toMatchObject({ state: "needs_user", category: "needs_yes" });
      expect(ticket?.route?.reason).toBe(`PR #107 passed its review, but isn't all proven: ${why}`);
      expect((await m.catchUp()).waiting).toMatchObject([
        { for: "stopped", why: expect.stringContaining(why) },
      ]);
      await m.set("on");
      m.pass(10 * MINUTE);
      await m.merges.poll();
      expect(m.asked()).toEqual([]);
    });

    it("stays in review while what it lacks may still come by itself", async () => {
      open = m = await mergeWorld([answer("ship")]);
      m.w.github.proofPosted = false;
      await m.w.review();
      await m.w.review();
      expect(m.w.ticket().state).toBe("in_review");
      m.w.github.proofPosted = true;
      m.pass(10 * MINUTE);
      await m.w.review();
      expect((await m.w.board()).tickets[0]).toMatchObject({ category: "ready" });
    });
  },
);

describe("on a ticket its one agent owns", FLOW, () => {
  /** Ticket #7 with its one yes given, its agent's PR open, and a fresh agent that follows `script`. */
  async function owned(script: CheckerScript) {
    const agent = later();
    const w = await oneOwnerWorld("pr", "pr");
    open = w;
    w.github.issue.body = TICKET_BODY;
    await w.sync();
    await w.approve();
    await agent.place(w, script);
    const reviews = new Reviews({
      ...{ runner: w.runner, repo: FAKE_REPO, reviewers: [agent.reviewer] },
      timing: { pollMs: 20, recheckMs: 0 },
    });
    const review = async () => {
      await reviews.poll();
      await reviews.idle();
    };
    const count = () =>
      w.read((store) => ({
        failed: store.failedTries(FAKE_REPO, TICKET),
        clashes: store.clashes(FAKE_REPO, TICKET),
      }));
    await w.go();
    expect(w.state()).toBe("in_review");
    return { w, review, count, verdict: () => w.read((s) => s.latestReview(FAKE_REPO, TICKET)) };
  }
  it("a failed line goes back to that agent, which goes on with its memory and sees none of the check code", async () => {
    const { w, review, count } = await owned(fails);
    await review();
    expect([w.state(), count()]).toEqual(["approved", { failed: 1, clashes: [] }]);
    await w.go();
    const [, next] = await w.calls();
    expect(next?.args).toContain("--resume");
    expect(next?.before).toContain(MARKER);
    expect(next?.brief).toContain("What happened: It doesn't greet at all.");
    const seen = bare(`${next?.brief}${next?.before}${next?.args}`);
    expect(secretLines.filter((line) => seen.includes(bare(line)))).toEqual([]);
    expect(next?.args.join(" ")).toContain(w.file("checks")); // denied to its shell
    // Sent back twice by the same run's work: still one failed try a run.
    await review();
    expect(count().failed).toBe(2);
  });

  it.each<[string, CheckerScript, RegExp]>([
    ["a line left out", { ...fails, answer: { ...PASS, criteria: [] } }, /C1 is unproven/],
    ["a check that never ran", { ...fails, acts: [], answer: pass }, /C1 is unproven/],
    ["an answer it can't use", { ...fails, answer: null }, /answer can't be used/],
    [
      "a page with words for whoever checks it",
      { plan, acts, answer: { ...pass, planted: [{ file: "page-1.md", quote: "The page." }] } },
      /tells whoever checks it what to do/,
    ],
  ])("%s goes to the user, and uses up no try", async (_name, script, why) => {
    const { w, review, count, verdict } = await owned(script);
    for (let i = 0; i < 3 && w.state() === "in_review"; i++) await review();
    expect(w.state()).toBe("needs_user");
    expect(verdict()?.result?.summary).toMatch(why);
    expect(count()).toEqual({ failed: 0, clashes: [] });
    await w.go(2);
    expect(await w.calls()).toHaveLength(1);
  });

  it("a failed line on commits that aren't iStack's is no failed try, and waits", async () => {
    const { w, review, count, verdict } = await owned(fails);
    w.git("fetch", "-q", "origin");
    w.git("checkout", "-q", "-B", "mine", `origin/${BRANCH}`);
    w.git("commit", "-q", "--allow-empty", "-m", "mine");
    w.git("push", "-q", "origin", `HEAD:refs/heads/${BRANCH}`);
    await review();
    expect(verdict()).toMatchObject({ verdict: "fix", adapter: "fresh-agent" });
    expect([w.state(), count()]).toEqual(["awaiting_approval", { failed: 0, clashes: [] }]);
  });

  it("one the old reader had passed is a failed try, not a clash with what others merged", async () => {
    const { w, review, count } = await owned(fails);
    const reader = scripted("claude", [answer("ship")]);
    const before = new Reviews({
      ...{ runner: w.runner, repo: FAKE_REPO, reviewers: [reader.reviewer] },
      timing: { pollMs: 20, recheckMs: 0 },
    });
    await before.poll();
    await before.idle();
    expect(w.state()).toBe("in_review");
    await review();
    expect([w.state(), count()]).toEqual(["approved", { failed: 1, clashes: [] }]);
  });
});
