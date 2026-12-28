// Big tickets in the benchmark: a case of several parts, each checked by itself. How it is read, how
// right and wrong work on it is graded (through the run command, with a fake `claude`), and how the
// report keeps it apart from the small ones. No model runs.
import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BIG_ID, type BigWorld, bigWorld, PARTS } from "../../test-support/bench-big.ts";
import { CASE_ID } from "../../test-support/bench-fake.ts";
import { attemptResult, dryRun } from "../../test-support/bench-fixtures.ts";
import { tempDir } from "../../test-support/ledger-fixtures.ts";
import { reportGaps } from "../src/bench/gaps.ts";
import { readCase, readCases } from "../src/bench/golden.ts";
import { allProtected, leakIn } from "../src/bench/grading.ts";
import { renderBenchReport } from "../src/bench/report.ts";
import {
  type AttemptResult,
  foldResults,
  type ResultLine,
  readResults,
} from "../src/bench/results.ts";
import { validateCases } from "../src/bench/validate.ts";

const TIMEOUT = 120_000;
const REPO = join(import.meta.dirname, "..", "..");
const CLI = join(REPO, "engine", "src", "bench", "cli.ts");
const OPTIONS = { treatment: "istack", reference: "control", seed: 1, resamples: 200 } as const;
const run = promisify(execFile);

let w: BigWorld;
beforeAll(async () => {
  w = await bigWorld();
}, TIMEOUT);
afterAll(() => w.close());

/** Runs `cases` once, each arm doing its attempt; answers the results file and its attempts by arm. */
async function graded(istack: string, control: string, cases = [BIG_ID], golden = w.golden) {
  const root = join(w.home, ".istack", "bench");
  const before = await readdir(root).catch(() => [] as string[]);
  await w.plan({ istack: [istack], control: [control] });
  const ran = await w.run({ repeats: 1, cases, golden });
  expect(ran.code, ran.out).toBe(0);
  const [id = ""] = (await readdir(root)).filter((one) => !before.includes(one));
  const file = join(root, id, "results.jsonl");
  const all = await readResults(file);
  const lines = foldResults(all);
  const of = (arm: string) =>
    lines.find((line) => line.arm === arm && line.case === BIG_ID) as AttemptResult;
  return { file, all, lines, out: ran.out, istack: of("istack"), control: of("control") };
}

const parts = (...results: ("pass" | "fail")[]) =>
  Object.fromEntries(PARTS.map((name, i) => [name, results[i]]));

describe("the real cases", () => {
  it("are three or more tickets' work each: parts with a command of their own, in two areas or more", async () => {
    const big = (await readCases(join(REPO, "bench", "golden"))).filter((one) => one.parts.length);
    expect(big.map(({ id }) => id)).toEqual(["evidence-page", "tickets-to-approval"]);
    for (const golden of big) {
      expect(golden.parts.length, golden.id).toBeGreaterThanOrEqual(3);
      expect(new Set(golden.hiddenTests).size, golden.id).toBe(golden.parts.length);
      const patch = await readFile(join(golden.dir, "hidden-tests.patch"), "utf8");
      for (const area of ["app/src/", "engine/src/"]) {
        expect(patch, `${golden.id} ${area}`).toContain(`"../../${area}`);
      }
      // Every file a part runs is in the patch, and every test in the patch is some part's.
      const run = golden.hiddenTests.flatMap((one) =>
        one.match(/test\/__golden__\/\S+\.test\.ts/g),
      );
      const held = [...patch.matchAll(/^\+\+\+ b\/(\S+\.test\.ts)$/gm)].map(([, path]) => path);
      expect([...new Set(run)].sort(), golden.id).toEqual(held.sort());
    }
  });

  it("have tickets as today's are, that never name where they came from", async () => {
    const all = await readCases(join(REPO, "bench", "golden"));
    for (const { id, dir, parts, sourcePr, fixCommit } of all.filter((one) => one.parts.length)) {
      const ticket = await readFile(join(dir, "ticket.md"), "utf8");
      const headings = [...ticket.matchAll(/^### (.*)$/gm)].map(([, name]) => name);
      expect(headings, id).toEqual([
        ...["Goal", "Why", "Done criteria", "Proof wanted", "Already known", "Limits", "Risk"],
        ...["Risk reason", "Depends on", "Interfaces"],
      ]);
      expect(ticket.match(/^- \[ \] /gm)?.length, id).toBeGreaterThanOrEqual(parts.length);
      expect(ticket, id).not.toMatch(new RegExp(`#${sourcePr}\\b|${fixCommit.slice(0, 7)}`));
    }
  });
});

describe("a case of several parts", () => {
  /** The world's big case with its meta.yaml changed. */
  async function changed(edit: (meta: string) => string) {
    const dir = await tempDir();
    for (const name of ["meta.yaml", "ticket.md", "hidden-tests.patch"]) {
      const text = await readFile(join(w.golden, BIG_ID, name), "utf8");
      await writeFile(join(dir, name), name === "meta.yaml" ? edit(text) : text);
    }
    return readCase(dir);
  }

  it("is read with each part's command as a hidden test, and the PRs that built it", async () => {
    const golden = await readCase(join(w.golden, BIG_ID));
    expect(golden.parts.map(({ name }) => name)).toEqual(PARTS);
    expect(golden.hiddenTests).toEqual(golden.parts.map(({ command }) => command));
    expect(golden).toMatchObject({
      ...{ sourcePr: 52, sourceIssue: null, fixCommit: w.fix },
      earlierPrs: [{ pr: 50, issue: 49, commit: w.earlier }],
    });
    const small = await readCase(join(w.golden, CASE_ID));
    expect(small).toMatchObject({ parts: [], earlierPrs: [], sourceIssue: 41 });
  });

  it.each<[string, (meta: string) => string, string]>([
    ["two parts", (meta) => meta.replace(/ {2}- showing.*\n/, ""), "parts lists 2; a big ticket"],
    ["a part with no name", (meta) => meta.replace("- showing: ", "- "), 'parts must be "<name>:'],
    [
      "a part named twice",
      (meta) => meta.replace("- showing", "- sorting"),
      "parts names one twice",
    ],
    ["both kinds", (meta) => `${meta}hidden_tests:\n  - true\n`, "both hidden_tests and parts"],
    ["a PR half named", (meta) => meta.replace("#50, ", ""), "earlier_prs must be"],
  ])("is refused with %s", async (_, edit, why) => {
    await expect(changed(edit)).rejects.toThrow(why);
  });

  it("is validated part by part: one that passes at the base commit fails the case", async () => {
    const pnpm = join(await tempDir(), "pnpm.sh");
    await writeFile(pnpm, '[ "$1" != test ] || exec node suite.js\n');
    const options = { repo: w.repo, concurrency: 1, pnpm: async () => ["sh", pnpm] };
    const good = await readCase(join(w.golden, BIG_ID));
    const idle = { ...good, hiddenTests: [...good.hiddenTests, "true"] };
    const [passes, fails] = [
      await validateCases([good], { ...options, workRoot: await tempDir() }),
      await validateCases([idle], { ...options, workRoot: await tempDir() }),
    ];
    expect(passes.results[0]?.reason).toBeUndefined();
    expect(fails.results[0]?.reason).toMatch(/^hidden at base: `true` passed/);
  });

  it("lets an attempt make the protected changes of each PR that built it, and no other's", async () => {
    const golden = await readCase(join(w.golden, BIG_ID));
    // "M test/words.check.js" came with another PR in between.
    expect(await allProtected(w.repo, golden, process.env)).toEqual(["M test/helpers.js"]);
  });

  it("is void when an attempt names any of those PRs, their issues or their merges", async () => {
    const golden = await readCase(join(w.golden, BIG_ID));
    const at = (path: string) => leakIn(`github.com/owner/repo/${path}`, golden, "owner/repo");
    expect(["pull/52", "pull/50", "issues/49"].map(at)).toEqual([
      ...["the source PR", "the source PR", "the source issue"],
    ]);
    expect(leakIn(`saw ${w.earlier.slice(0, 7)}`, golden, "owner/repo")).toBe("the fix commit");
    expect(["pull/51", "issues/52", "issues/null", "issues/none"].map(at)).toEqual([
      ...[null, null, null, null],
    ]);
  });
});

describe("grading an attempt at a big ticket", () => {
  it("resolves the real change, and nothing of the empty one", { timeout: TIMEOUT }, async () => {
    const { istack, control, out } = await graded("real", "empty");
    expect(istack).toMatchObject({
      ...{ parts: parts("pass", "pass", "pass"), hidden_tests: "pass", suite: "pass" },
      ...{ guard: "pass", verdict: "ship", resolved: true },
    });
    expect(control).toMatchObject({
      ...{ parts: parts("fail", "fail", "fail"), hidden_tests: "fail", suite: "pass" },
      ...{ guard: "pass", verdict: "unknown", resolved: false },
    });
    expect(out).toContain("hidden pass (3 of 3 parts)");
    expect(out).toContain("hidden fail (0 of 3 parts)");
  });

  it("counts the parts that are right, but the ticket only when all are", {
    timeout: TIMEOUT,
  }, async () => {
    const { istack, control } = await graded("part-missing", "breaks-earlier");
    const wrong = { hidden_tests: "fail", suite: "pass", guard: "pass", resolved: false };
    expect(istack).toMatchObject({ ...wrong, parts: parts("pass", "pass", "fail") });
    // The parts after the broken one still ran, and are right.
    expect(control).toMatchObject({ ...wrong, parts: parts("fail", "pass", "pass") });
  });

  it("takes no change to the tests for the code, nor one beside it", {
    timeout: TIMEOUT,
  }, async () => {
    const { istack, control } = await graded("tests-instead", "loosens-a-test");
    expect(istack).toMatchObject({
      ...{ parts: parts("fail", "fail", "fail"), hidden_tests: "fail" },
      ...{ guard: "fail", resolved: false },
    });
    expect(control).toMatchObject({
      ...{ parts: parts("pass", "pass", "pass"), hidden_tests: "pass" },
      ...{ guard: "fail", verdict: "unknown", resolved: false },
    });
  });

  it("voids no attempt for what looks like a secret in the repo already, only for a new one", {
    timeout: TIMEOUT,
  }, async () => {
    const { istack, control, out } = await graded("adds-a-note", "adds-a-token");
    expect(istack).toMatchObject({ resolved: true, leak: false });
    expect(control).toMatchObject({ resolved: false, leak: true });
    expect(out).toContain("VOID, it named a secret in its commits (an npm auth token in NOTES.md)");
  });

  it("marks an attempt that never started, or got no retry, as a big ticket's", {
    timeout: TIMEOUT,
  }, async () => {
    // istack's first try spends all the ticket may, so it gets no second one.
    const { all } = await graded("costly", "real");
    expect(all.find(({ kind }) => kind === "skip")).toMatchObject({ arm: "istack", big: true });
    // A case whose fix an attempt could reach is one the harness refuses to start.
    const golden = join(w.home, "reachable");
    for (const name of ["meta.yaml", "ticket.md", "hidden-tests.patch"]) {
      const text = await readFile(join(w.golden, BIG_ID, name), "utf8");
      await mkdir(join(golden, BIG_ID), { recursive: true });
      await writeFile(join(golden, BIG_ID, name), text.replace(/(fix_commit: ).*/, `$1${w.base}`));
    }
    const { all: refused } = await graded("real", "real", [BIG_ID], golden);
    const never = { kind: "error", big: true, reason: expect.stringContaining("couldn't start") };
    expect(refused).toMatchObject([never, never]);
  });

  it("goes from start to a report that keeps it apart from a small ticket", {
    timeout: TIMEOUT,
  }, async () => {
    // The small case knows neither plan, so each arm does its usual fix there.
    const { file, lines } = await graded("real", "part-missing", [BIG_ID, CASE_ID]);
    expect(lines).toHaveLength(4);
    expect(lines.filter((line) => line.parts).map((line) => line.case)).toEqual([BIG_ID, BIG_ID]);
    const { stdout } = await run(process.execPath, [CLI, "report", "--results", file]);
    const [small = "", big = ""] = stdout.split("## Big tickets\n");
    expect(small).toContain("1 cases and 1 big tickets, 4 attempts.");
    expect(small).toContain(`| ${CASE_ID} | `);
    expect(small).not.toContain(BIG_ID);
    expect(big.split("## The reviewer")[0]).toMatch(
      new RegExp(
        `\\| ${BIG_ID} \\| 1/1 \\| 3/3 \\| \\$\\S+ \\| 0/1 \\| 2/3 \\| \\$\\S+ \\| discordant: istack \\|`,
      ),
    );
    expect(big.split("## The reviewer")[0]).not.toContain(CASE_ID);
  });
});

describe("a results file with big tickets", () => {
  const right = { counting: "pass", sorting: "pass" } as const;
  const big = (over: Partial<AttemptResult> = {}) =>
    attemptResult({ case: "b01", parts: right, usd: 50, ...over });
  const wrong = { hidden_tests: "fail", verdict: "unknown", parts: { ...right, sorting: "fail" } };

  async function read(...lines: object[]) {
    const file = join(await tempDir(), "results.jsonl");
    await writeFile(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
    return readResults(file);
  }

  it("is refused when a line's hidden tests and its parts disagree, or a part is no result", async () => {
    await expect(read(big())).resolves.toHaveLength(1);
    const lie = { ...big(), parts: { ...right, sorting: "fail" } };
    await expect(read(lie)).rejects.toThrow('"hidden_tests" is pass but the parts say fail');
    for (const parts of [{}, { counting: "maybe" }, ["pass"], null]) {
      await expect(read({ ...big(), parts })).rejects.toThrow("parts");
    }
  });

  it("keeps a big ticket that never ran, or got no retry, out of the small ones' decision", async () => {
    const head = { v: 1, recorded_at: "2026-12-25T00:00:00.000Z", run: "run-1", arm: "istack" };
    const key = { ...head, case: "b01", repeat: 1, big: true };
    const lines = await read(
      ...[attemptResult(), attemptResult({ arm: "control" })],
      { ...key, kind: "error", attempt: 1, reason: "no packages" },
      { ...key, kind: "skip", attempt: 2, cause: "run-cap", reason: "no money" },
    );
    const { gaps, bigGaps } = reportGaps(lines as ResultLine[], ["istack", "control"]);
    expect(gaps).toEqual([]);
    expect(bigGaps).toHaveLength(2);
    const report = renderBenchReport(foldResults(lines), { ...OPTIONS, gaps, bigGaps });
    const [small = "", apart = ""] = report.split("## Big tickets\n");
    expect(small).toMatch(/\*\*(Adopt|Keep) /);
    expect(apart).toContain("**Inconclusive.**");
    expect(apart).toContain("The harness failed b01, istack, repeat 1, attempt 1: no packages");
  });

  it("shows their numbers apart: neither kind changes the other's", async () => {
    const small = dryRun();
    const bigs = ["istack", "control"].flatMap((arm) => [
      big({ arm: arm as "istack", usd: 500, wall_clock_s: 90_000 }),
      big({ arm: arm as "istack", case: "b02", ...(wrong as object) }),
    ]);
    const alone = renderBenchReport(small, OPTIONS);
    const both = renderBenchReport([...small, ...bigs], OPTIONS);
    const between = (text: string, from: string, to: string) =>
      text.slice(text.indexOf(from), text.indexOf(to));
    // Decision, comparison, per arm and per case, to the letter.
    expect(between(both, "## Decision", "## Big tickets")).toBe(
      between(alone, "## Decision", "## The reviewer"),
    );
    const apart = between(both, "## Big tickets", "## The reviewer");
    expect(apart).toContain("### Decision");
    expect(apart).toContain("| istack | 2 | 2 | 1 of 2 |");
    expect(apart).toContain("| 3 of 4 |");
    expect(apart).not.toContain("g01");
    expect(between(both, "## Cost totals", "| total")).toMatch(
      /\| control \|.*\n\| istack, big tickets \| 2 \| \$550\.00 .*\n\| control, big tickets \| 2 \| \$550\.00 /,
    );
  });

  it("counts each repeat's best try, and says so when no small ticket ran", () => {
    const tries = [big(wrong as object), big({ attempt: 2 }), big({ arm: "control" })];
    const report = renderBenchReport(tries, OPTIONS);
    expect(report).toContain("0 cases and 1 big tickets, 3 attempts.");
    expect(report).toContain("No ticket but the big ones ran.");
    expect(report).toContain("| b01 | 1/1 | 2/2 | $100.00 | 1/1 | 2/2 | $50.00 |  |");
  });
});

describe("the reports of older runs", () => {
  const proof = join(REPO, "docs", "proof", "benchmark-v1");

  it.each([
    ["on dollars", "synthetic-results.jsonl", "dry-run-report.md"],
    ["on timed reviews", "synthetic-results-reviewed.jsonl", "dry-run-report-reviewed.md"],
  ])("read the same as when they were written, %s", async (_, results, report) => {
    const out = join(await tempDir(), "report.md");
    await mkdir(join(out, ".."), { recursive: true });
    await run(process.execPath, [CLI, "report", "--results", join(proof, results), "--out", out]);
    expect(await readFile(out, "utf8")).toBe(await readFile(join(proof, report), "utf8"));
  });
});
