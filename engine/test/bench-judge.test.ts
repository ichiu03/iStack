// The benchmark's reviewer (engine/src/bench/judge.ts), end to end through the run command with
// nothing injected: a fake `claude` for the attempts (test-support/fake-bench-claude.ts) and for
// the review (test-support/fake-bench-reviewer.ts), which records everything it is handed. The
// real Claude Code runs a review in the container (bench-container.test.ts).
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { isAlive } from "../../test-support/alive.ts";
import {
  type BenchCall,
  type BenchWorld,
  benchWorld,
  CASE_ID,
  type ReviewCall,
  type WorldOptions,
} from "../../test-support/bench-fake.ts";
import type { GoldenCase } from "../src/bench/golden.ts";
import { ATTEMPT, blindFiles, openJudge, RUN } from "../src/bench/judge.ts";
import { type AttemptResult, foldResults, readResults } from "../src/bench/results.ts";
import type { RunRequest } from "../src/bench/run-command.ts";
import { parseReviewSettings } from "../src/registry.ts";

const TIMEOUT = 120_000;

const worlds: BenchWorld[] = [];
afterAll(async () => {
  for (const w of worlds) for (const pid of w.marked()) process.kill(pid, "SIGKILL");
  await Promise.all(worlds.map((w) => w.close()));
});

/** The one run folder under the world's ~/.istack/bench. */
async function runDir(w: BenchWorld): Promise<string> {
  const root = join(w.home, ".istack", "bench");
  return join(root, (await readdir(root))[0] as string);
}

/** A run of `plan` in a new world: its output, its attempt lines, and what each review got. */
async function runPlan(
  plan: Record<string, string[]>,
  request: RunRequest = {},
  world: WorldOptions = {},
) {
  const w = await benchWorld(world);
  worlds.push(w);
  await w.plan(plan);
  const ran = await w.run({ repeats: 1, ...request });
  expect(ran.code, ran.out).toBe(0);
  const lines = foldResults(await readResults(join(await runDir(w), "results.jsonl")));
  return { w, out: ran.out, lines, reviews: await w.reviews() };
}

const byArm = (lines: AttemptResult[], arm: string) =>
  lines.find((line) => line.arm === arm) as AttemptResult;

/** The value after a flag in claude's arguments. */
const flag = (call: { args: string[] }, name: string) => call.args[call.args.indexOf(name) + 1];

/** A review's folder of its own: its working folder's and code's parent. */
const placeOf = (review: { cwd: string }) => dirname(review.cwd);

/**
 * Everything a review was handed, with its own temp folders' paths made neutral: not its pid, nor
 * which other reviews were running beside it, which the fake records for the cleanup test.
 */
const handed = ({ pid: _, places: __, ...review }: ReviewCall) =>
  JSON.stringify(review).replaceAll(review.cwd, "<folder>").replaceAll(placeOf(review), "<place>");

describe("a real run's reviews", () => {
  it(
    "give an attempt that passed every other check the reviewer's verdict: ship resolves it",
    async () => {
      const { out, lines, reviews } = await runPlan({ istack: ["fix"], control: ["fix"] });
      expect(reviews).toHaveLength(2);
      for (const line of lines) {
        expect(line, out).toMatchObject({ verdict: "ship", resolved: true, review_usd: 0.25 });
        expect(line).not.toHaveProperty("harness_error");
      }
    },
    TIMEOUT,
  );

  it(
    "record fix, and block as fix, and review no attempt that failed a check",
    async () => {
      for (const verdict of ["fix", "block"]) {
        const { lines, reviews } = await runPlan({
          istack: ["noop", "noop"],
          control: ["fix"],
          review: [verdict],
        });
        expect(reviews).toHaveLength(1);
        expect(byArm(lines, "control")).toMatchObject({ verdict: "fix", resolved: false });
        expect(byArm(lines, "istack")).toMatchObject({ verdict: "unknown", hidden_tests: "fail" });
        expect(byArm(lines, "istack")).not.toHaveProperty("review_usd");
      }
    },
    TIMEOUT,
  );

  it(
    "count a reviewer's failure or unusable answer as the harness's, at what it cost",
    async () => {
      const failed = await runPlan({ istack: ["fix"], control: ["fix"], review: ["fail"] });
      for (const line of failed.lines) {
        expect(line).toMatchObject({ verdict: "unknown", review_usd: 0.25 });
        expect(line.harness_error).toMatch(/^review: .*claude ended error_during_execution/);
      }
      const garbled = await runPlan({ istack: ["fix"], control: ["fix"], review: ["garbled"] });
      for (const line of garbled.lines) {
        expect(line).toMatchObject({ verdict: "unknown" });
        expect(line.harness_error).toMatch(/^review: .*failed the schema/);
      }
    },
    TIMEOUT,
  );

  it(
    "get the reviewer's flags, at most the lower of its size's budget and --attempt-usd",
    async () => {
      const { reviews } = await runPlan({ istack: ["fix"], control: ["noop", "noop"] }, {});
      const capped = await runPlan(
        { istack: ["fix"], control: ["noop", "noop"] },
        { attemptUsd: 2.5 },
      );
      // An S case: review.S in .istack/agents.yaml is $5.
      expect(flag(reviews[0] as ReviewCall, "--max-budget-usd")).toBe("5.00");
      expect(flag(capped.reviews[0] as ReviewCall, "--max-budget-usd")).toBe("2.50");
      for (const review of [...reviews, ...capped.reviews]) {
        expect(flag(review, "--tools")).toBe("Read,Glob,Grep");
        expect(flag(review, "--permission-mode")).toBe("dontAsk");
        expect(flag(review, "--model")).toBe("claude-opus-5-6");
        expect(flag(review, "--effort")).toBe("medium");
        expect(JSON.parse(flag(review, "--settings") as string).sandbox.enabled).toBe(true);
      }
    },
    TIMEOUT,
  );
});

describe("what a review is handed", () => {
  it(
    "is the same for identical attempts of the two arms, and gives away neither arm nor answer",
    async () => {
      const { w, reviews } = await runPlan({ istack: ["fix"], control: ["fix"] });
      expect(reviews).toHaveLength(2);
      const [one, other] = reviews as [ReviewCall, ReviewCall];
      expect(placeOf(one)).not.toBe(placeOf(other));
      expect(handed(one)).toBe(handed(other));

      // What it gets: the whole ticket, the diff, the code at the final commit, the base's rules,
      // and that the suite and the guard passed.
      const ticket = await readFile(join(w.golden, CASE_ID, "ticket.md"), "utf8");
      expect(Object.keys(one.folder).sort()).toEqual(["checks.json", "diff.patch", "ticket.md"]);
      expect(one.folder["ticket.md"]).toBe(ticket);
      expect(one.folder["diff.patch"]).toContain("+exports.add = (a, b) => a + b;");
      expect(JSON.parse(one.folder["checks.json"] as string)).toMatchObject({
        suite: expect.stringMatching(/^passed/),
        test_guard: expect.stringMatching(/^passed/),
      });
      expect(Object.keys(one.copy).sort()).toEqual([
        "AGENTS.md",
        "README.md",
        "package.json",
        "src.js",
        "suite.js",
        "test/helpers.js",
      ]);
      expect(one.copy["src.js"]).toBe("exports.add = (a, b) => a + b;\n");
      expect(flag(one, "--add-dir")).toBe(one.code);
      expect(flag(one, "--append-system-prompt")).toContain("Keep it small.");
      expect(flag(one, "--append-system-prompt")).toContain("<review-md>(none)</review-md>");
      expect(one.stdin).toContain(`read-only: ${one.code}`);
      expect(one.stdin).toContain("no pull request, CI");

      // What it never gets: the arm, the PR text, the transcript, the hidden tests, the fix, the
      // source PR or issue, or either attempt's commit.
      const dir = await runDir(w);
      const tips = (await readdir(join(dir, "attempts")))
        .filter((name) => name.endsWith(".bundle"))
        .map((name) => {
          const bundle = join(dir, "attempts", name);
          return execFileSync("git", ["bundle", "list-heads", bundle], { encoding: "utf8" });
        })
        .map((heads) => heads.split(" ")[0] as string);
      expect(tips).toHaveLength(2);
      const never = [
        ...[`${CASE_ID}.istack`, `${CASE_ID}.control`, "control"],
        ...["Fixes add.", "What and why", "pr-body", "pr.md", "working on", "__golden__"],
        ...["add ok", w.fix, w.fix.slice(0, 7), ...w.leaks],
        ...[...tips, ...tips.map((tip) => tip.slice(0, 7))],
      ];
      for (const review of reviews) {
        const { env: _, ...given } = review;
        const text = JSON.stringify(given);
        expect(never.filter((one) => text.includes(one))).toEqual([]);
        expect(`${review.stdin}\n${Object.values(review.folder).join("\n")}`).not.toMatch(
          /\b4[12]\b/,
        );
        // Its environment: no API key, GitHub token or the user's Claude config.
        expect(review.env.ANTHROPIC_API_KEY).toBeUndefined();
        expect(review.env.GH_TOKEN).toBeUndefined();
        expect(review.env.CLAUDE_CONFIG_DIR).toBe(join(placeOf(review), "claude"));
        expect(review.env.CLAUDE_CODE_OAUTH_TOKEN).toBe("test-token");
      }
    },
    TIMEOUT,
  );

  it(
    "is in a folder every attempt's sandbox denies, there before any attempt starts",
    async () => {
      const { w, reviews } = await runPlan(
        { istack: ["fix"], control: ["fix"] },
        { repeats: 2, concurrency: 2 },
      );
      const calls: BenchCall[] = await w.calls();
      expect(calls).toHaveLength(4);
      expect(reviews).toHaveLength(4);
      const folder = dirname(placeOf(reviews[0] as ReviewCall));
      for (const review of reviews) {
        expect(dirname(placeOf(review))).toBe(folder);
        expect(review.code.startsWith(`${folder}/`)).toBe(true);
      }
      for (const call of calls) {
        const { denyRead, denyWrite } = JSON.parse(flag(call, "--settings") as string).sandbox
          .filesystem;
        expect(denyRead).toContain(folder);
        expect(denyWrite).toContain(folder);
      }
    },
    TIMEOUT,
  );

  it(
    "gives neither arm away when the attempt committed its own name and paths, in a file's name or text",
    async () => {
      const { w, reviews } = await runPlan({ istack: ["log"], control: ["log"] });
      expect(reviews).toHaveLength(2);
      const [one, other] = reviews as [ReviewCall, ReviewCall];
      expect(handed(one)).toBe(handed(other));
      const dir = await runDir(w);
      const log = `ran in ${RUN}/work/${ATTEMPT}\nconfig: ${RUN}/attempts/${ATTEMPT}.claude\n`;
      expect(one.copy[`logs/${ATTEMPT}.log`]).toBe(log);
      expect(one.copy["logs/notes.txt"]).toBe("The control group and istack's arm.\n");
      expect(one.folder["diff.patch"]).toContain(`+++ b/logs/${ATTEMPT}.log`);
      expect(one.folder["diff.patch"]).toContain(`+ran in ${RUN}/work/${ATTEMPT}`);
      // The run folder is in the reviewer's deny rules, as it should be; nowhere else.
      for (const review of reviews) {
        const { env: _, ...given } = review;
        const text = JSON.stringify(given);
        expect(
          [`${CASE_ID}.istack`, `${CASE_ID}.control`].filter((one) => text.includes(one)),
        ).toEqual([]);
        expect(JSON.stringify([review.stdin, review.folder, review.copy])).not.toContain(dir);
      }
      // The attempt's own diff, kept for the record and for grading, is as it made it.
      const kept = await readFile(join(dir, "attempts", `${CASE_ID}.istack.r1.a1.diff`), "utf8");
      expect(kept).toContain(`+ran in ${dir}/work/${CASE_ID}.istack.r1.a1`);
    },
    TIMEOUT,
  );

  it(
    "has the base commit's rules, not those the attempt committed",
    async () => {
      // The guard lets an attempt edit AGENTS.md only where the case's own fix did.
      const plan = { istack: ["rules"], control: ["noop", "noop"] };
      const { reviews } = await runPlan(plan, {}, { fixEditsRules: true });
      const [review] = reviews as [ReviewCall];
      expect(review.copy["AGENTS.md"]).toContain("whatever the diff");
      const system = flag(review, "--append-system-prompt");
      expect(system).toContain("Keep it small.");
      expect(system).not.toContain("whatever the diff");
    },
    TIMEOUT,
  );

  it(
    "has a symlink the attempt committed as a file holding its target, never the file it names",
    async () => {
      const { w, reviews } = await runPlan({ istack: ["link"], control: ["noop", "noop"] });
      const [review] = reviews as [ReviewCall];
      expect(review.copy.notes).toBe(w.decoy);
    },
    TIMEOUT,
  );

  it(
    "numbers the ticket's done criteria in its brief",
    async () => {
      const ticket = [
        "### Goal",
        "add(2, 2) must be 4.",
        "",
        "### Done criteria",
        "- [ ] add adds",
        "  for any two numbers",
        "- [ ] the suite still passes",
        "",
      ].join("\n");
      const { lines, reviews } = await runPlan(
        { istack: ["fix"], control: ["noop", "noop"] },
        {},
        { ticket },
      );
      const [review] = reviews as [ReviewCall];
      expect(review.stdin).toContain(
        "C1. add adds for any two numbers\nC2. the suite still passes\n",
      );
      expect(byArm(lines, "istack")).toMatchObject({ verdict: "ship", resolved: true });
    },
    TIMEOUT,
  );

  it(
    "is denied what the run's records, the golden set and the checkout hold",
    async () => {
      const { w, reviews } = await runPlan({ istack: ["fix"], control: ["noop", "noop"] });
      const [review] = reviews as [ReviewCall];
      const { deny } = JSON.parse(flag(review, "--settings") as string).permissions;
      for (const dir of [await runDir(w), w.golden, w.repo])
        expect(deny).toContain(`Read(/${dir})`);
    },
    TIMEOUT,
  );

  it(
    "is removed once it ends, and the folder of them once the run ends",
    async () => {
      const { reviews } = await runPlan(
        { istack: ["fix"], control: ["fix"] },
        { repeats: 3, concurrency: 1 },
      );
      expect(reviews).toHaveLength(6);
      // A block's two reviews may run at once; none sees an earlier block's.
      for (const review of reviews) expect(review.places.length).toBeLessThanOrEqual(2);
      expect(existsSync(dirname(placeOf(reviews[0] as ReviewCall)))).toBe(false);
    },
    TIMEOUT,
  );

  it(
    "is in the reviews folder's real path when the temp folder is reached through a symlink",
    async () => {
      // As macOS's is: /var/folders/... is /private/var/folders/...
      const real = await realpath(await mkdtemp(join(tmpdir(), "istack-real-tmp-")));
      const linked = `${real}.link`;
      await symlink(real, linked);
      const before = process.env.TMPDIR;
      process.env.TMPDIR = linked;
      try {
        const { w, reviews } = await runPlan({ istack: ["fix"], control: ["fix"] });
        const [one, other] = reviews as [ReviewCall, ReviewCall];
        expect(handed(one)).toBe(handed(other));
        const folder = dirname(placeOf(one));
        expect(folder.startsWith(`${real}/`)).toBe(true);
        expect(one.code.startsWith(`${folder}/`)).toBe(true);
        for (const call of await w.calls()) {
          const { denyRead } = JSON.parse(flag(call, "--settings") as string).sandbox.filesystem;
          expect(denyRead).toContain(folder);
        }
      } finally {
        if (before === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = before;
        await rm(linked);
        await rm(real, { recursive: true, force: true });
      }
    },
    TIMEOUT,
  );
});

describe("what a review's copy is made blind of", () => {
  it("is the attempt's name and run folder, in text files and names, never in a binary file", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "istack-blind-")));
    try {
      const name = "adder.control.r1.a2";
      const run = "/home/x/.istack/bench/run-1";
      const binary = Buffer.from(`\0${run}/work/${name}`);
      await mkdir(join(dir, name, "deep"), { recursive: true });
      await writeFile(join(dir, name, "deep", `${name}.log`), `${run}/work/${name}\n`);
      await writeFile(join(dir, "words.txt"), "control istack adder.control.r1\n");
      await writeFile(join(dir, `${name}.bin`), binary);
      await blindFiles(dir, [
        [run, RUN],
        [name, ATTEMPT],
      ]);
      const files = (await readdir(dir, { recursive: true })).sort();
      expect(files).toEqual([
        ATTEMPT,
        `${ATTEMPT}.bin`,
        `${ATTEMPT}/deep`,
        `${ATTEMPT}/deep/${ATTEMPT}.log`,
        "words.txt",
      ]);
      const read = (path: string) => readFile(join(dir, path), "utf8");
      expect(await read(`${ATTEMPT}/deep/${ATTEMPT}.log`)).toBe(`${RUN}/work/${ATTEMPT}\n`);
      expect(await read("words.txt")).toBe("control istack adder.control.r1\n");
      expect(await readFile(join(dir, `${ATTEMPT}.bin`))).toEqual(binary);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("a review that doesn't end", () => {
  /** Runs one repeat with every review doing `behaviour`, stopping the run once one is under way. */
  async function stopDuring(behaviour: string) {
    const w = await benchWorld();
    worlds.push(w);
    await w.plan({ istack: ["fix"], control: ["noop", "noop"], review: [behaviour] });
    const stop = new AbortController();
    const started = Date.now();
    const watch = setInterval(async () => {
      if ((await w.reviews()).length > 0) stop.abort();
    }, 100);
    const ran = await w
      .run({ repeats: 1, attemptUsd: 2.5 }, stop.signal)
      .finally(() => clearInterval(watch));
    expect(ran.code, ran.out).toBe(0);
    const lines = foldResults(await readResults(join(await runDir(w), "results.jsonl")));
    return { w, ran, line: byArm(lines, "istack"), seconds: (Date.now() - started) / 1000 };
  }

  it(
    "is stopped with the run, and counts as its maximum",
    async () => {
      const { w, line, seconds } = await stopDuring("hang");
      expect(seconds).toBeLessThan(30);
      expect(line).toMatchObject({ verdict: "unknown", review_usd: 2.5, review_usd_unknown: true });
      expect(line.harness_error).toMatch(/^review: the review failed: stopped/);
      const pids = (await w.reviews()).map((review) => review.pid);
      expect(pids.filter(isAlive)).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "is stopped with the run when something it started holds its output open, and holds nothing open",
    async () => {
      const pipes = () => process.getActiveResourcesInfo().filter((one) => one === "PipeWrap");
      const before = pipes().length;
      const { w, line, seconds } = await stopDuring("orphan");
      expect(w.marked().length).toBeGreaterThan(0);
      expect(seconds).toBeLessThan(30);
      expect(line).toMatchObject({ verdict: "unknown", review_usd: 2.5, review_usd_unknown: true });
      expect(line.harness_error).toMatch(/^review: the review failed: stopped/);
      // A pipe the orphan holds open would keep `bench/cli.ts run` from exiting.
      expect(pipes()).toHaveLength(before);
    },
    TIMEOUT,
  );
});

describe("openJudge", () => {
  const settings = parseReviewSettings(
    "review:\n  enabled: false\n  adapter: claude\n  max_review_rounds: 2\n  concurrency: 2\n  S: {minutes: 20, usd: 5}\n  M: {minutes: 40, usd: 10}\n",
  );
  const golden = (size: string) => ({ size }) as GoldenCase;
  const options = { repo: "/nowhere", env: {}, engineFiles: [] };

  it("allows a review the lower of its size's budget and --attempt-usd, M's for no size", async () => {
    const judge = await openJudge({ settings, ...options });
    const capped = await openJudge({ settings, attemptUsd: 2.5, ...options });
    try {
      expect(["S", "M", "unlabelled"].map((size) => judge.maxUsd(golden(size)))).toEqual([
        5, 10, 10,
      ]);
      expect(["S", "M"].map((size) => capped.maxUsd(golden(size)))).toEqual([2.5, 2.5]);
    } finally {
      await judge.close();
      await capped.close();
    }
  });

  it("refuses an adapter no reviewer has, before the run starts", async () => {
    await expect(
      openJudge({ settings: { ...settings, adapter: "nobody" }, ...options }),
    ).rejects.toThrow(/review.adapter nobody names no reviewer/);
  });
});
