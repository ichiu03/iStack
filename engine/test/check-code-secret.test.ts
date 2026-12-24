// A check stays secret from whoever wrote the change (own-checks.ts): marks planted all through one, its
// comments, names, code and file name, are looked for in every place a builder could read after a FAIL.
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ADA,
  both,
  checked,
  checkRun,
  checkWorld,
  GREETS,
  PASS,
  PLAN,
  problem,
  script,
} from "../../test-support/check-world.ts";
import type { CheckerScript } from "../../test-support/fake-checker.ts";
import { freshAgentWorld, PRIVATE } from "../../test-support/fresh-agent-world.ts";
import type { MergeWorld } from "../../test-support/merge-world.ts";
import { fixClaude, PR_BODY } from "../../test-support/review-world.ts";
import type { CheckAnswer, CheckPlan } from "../src/review/check-answer.ts";
import type { OpenPlace } from "../src/review/check-place.ts";
import { freshAgent } from "../src/review/fresh-agent.ts";
import { withoutTraces } from "../src/review/own-checks.ts";
import { ReviewFailure, runReview } from "../src/review/port.ts";
import { theirRuns } from "../src/review/their-runs.ts";

const FLOW = { timeout: 90_000 };

let m: MergeWorld | undefined;
afterEach(async () => {
  await m?.close();
  m = undefined;
});

/** What is planted; every part of the check holds one. */
const MARK = /quartz|zebra|okapi|quokka/i;
const FILE = "zebraQuartz.mjs";
/** Its check, which prints its own insides when the page is wrong, and stops there or crashes. */
const check = (end: string) => `import assert from "node:assert";
import { spawnSync } from "node:child_process";
// quartz: looks whether the page tells what it is for
/* zebra: and whether it says so in plain words */
class QuartzError extends Error {}
const zebraPage = spawnSync("node", [\`\${process.argv[2]}/show.mjs\`], { encoding: "utf8" });
async function quartzLooksAt(zebraText) {
  console.log("The page holds:", zebraText.trim());
  if (!zebraText.includes("what it is for")) ${end}
}
await quartzLooksAt(zebraPage.stdout);
`;
const STOPS = "process.exit(quartzLooksAt.length);";
const CRASHES = 'throw new QuartzError("the page never says what it is for");';

const SHOW = `import { readFileSync } from "node:fs";
console.log(readFileSync(new URL("page-1.md", import.meta.url), "utf8"));
`;
const [K1] = PLAN.checks;
const plan = (end: string): CheckPlan => ({
  checks: K1 ? [{ ...K1, file: FILE }] : [],
  files: [{ name: FILE, text: check(end) }],
});

/** What Node prints of a check that throws, as an agent copies it. */
const CRASH = `file://$GIVEN/checks/${FILE}:9
  if (!zebraText.includes("what it is for")) ${CRASHES}
                                             ^

QuartzError: the page never says what it is for
    at quartzLooksAt (file://$GIVEN/checks/${FILE}:9:52)
    at file://$GIVEN/checks/${FILE}:11:7`;
/** Ways a check's own crash prints what it wanted, or what it calls things, and what is copied of that. */
const OTHERS: [string, string, string][] = [
  [
    "crashes by node:assert",
    'assert.strictEqual(zebraText.trim(), "It says: Quokka-77!");',
    "  actual: 'The page.',\n  expected: 'It says: Quokka-77!',\n  operator: 'strictEqual'",
  ],
  ["crashes by node:assert, copied in part", 'assert.equal(1, "Quokka-77!");', "'Quokka-77!'"],
  ["crashes on a name", "okapi();", "ReferenceError: okapi is not defined"],
  ["crashes on what is none", "zebraText.okapi();", "okapi is not a function"],
  [
    "tells an error it caught",
    'try { assert.equal(1, "Quokka-77!"); } catch (error) { console.log(error); process.exit(1); }',
    "expected: 'Quokka-77!'",
  ],
  [
    "tells the message of an assertion",
    'try { assert.equal(1, "Quokka-77!"); } catch (error) { console.log(error.message); process.exit(1); }',
    "1 == 'Quokka-77!'",
  ],
  [
    "tells an assertion as a text",
    'try { assert.strictEqual("a", "Quokka-77!"); } catch (error) { console.log(String(error)); process.exit(1); }',
    "'a' !== 'Quokka-77!'",
  ],
  [
    "uses console.assert",
    '{ console.assert(false, "Quokka-77!"); process.exit(1); }',
    "Assertion failed: Quokka-77!",
  ],
  [
    "tells an error of its own with no stack",
    '{ const error = new QuartzError("no\\nQuokka-77!"); console.log(String(error)); process.exit(1); }',
    "Error: no\nQuokka-77!",
  ],
  [
    "tells how a program it started crashed, as JSON",
    '{ const its = spawnSync("node", ["-e", "okapi()"], { encoding: "utf8" }); console.log(JSON.stringify(its)); process.exit(1); }',
    "ReferenceError: okapi is not defined",
  ],
  [
    "is a test of node:test",
    '{ const { test } = await import("node:test"); test("greets", () => assert.equal(1, "Quokka-77!")); }',
    "expected: 'Quokka-77!'",
  ],
];
/** Its first lines, broken so that none is long enough to know by itself. */
const BROKEN =
  check("0")
    .slice(30, 170)
    .replace(/\s+/g, " ")
    .match(/.{1,7}/g)
    ?.join("\n") ?? "";

/** An agent that finds the page wrong, and tells it with all it can of its check. */
const tells = (end: string, output: string): CheckerScript => ({
  plan: plan(end),
  acts: both("K1", FILE),
  answer: {
    ...{ ...PASS, verdict: "FAIL" },
    criteria: [
      {
        ...{ id: "C1", status: "unmet", did: "Opened the page.\n// quartz: looks whether the" },
        ...{ happened: "It never says what it is for.", expected: "It says what it is for." },
      },
    ],
    findings: [
      problem({
        ...{ file: FILE, line: 1, severity: "blocker", title: "The page says too little" },
        did: `Opened the page.\nquartzLooksAt in ${FILE} read it.`,
        happened: "It never says what it is for.\nzebra: and whether it says so in plain words",
        expected: "It says what it is for.\nThen quartzLooksAt wouldn't have thrown.",
        shown: { command: checkRun("K1", "after", FILE), output },
      }),
    ],
    summary: `The page says too little.\n${FILE} shows it, by zebraPage.`,
  },
});

/** Every file of the world but what is the engine's own, with its text. */
async function written(dir: string): Promise<[string, string][]> {
  const files = await readdir(dir, { recursive: true, withFileTypes: true });
  const all = files.filter((one) => one.isFile()).map((one) => join(one.parentPath, one.name));
  const open = all.filter((path) => !PRIVATE.some((name) => path.startsWith(join(dir, name))));
  return Promise.all(
    open.map(async (path) => [path, await readFile(path, "latin1")] as const),
  ).then((read) => read.map(([path, text]) => [path, text]));
}

/** A review whose first step ends by `error`. */
async function endsEarly(error: ReviewFailure) {
  const w = await checkWorld(script());
  const place: OpenPlace = async () => ({
    ...{ before: "/w/before", given: "/w/given", scratch: "/w/scratch", wrote: [], stuck: null },
    plan: () => Promise.reject(error),
    bring: () => Promise.reject(new Error("not reached")),
    check: () => Promise.reject(new Error("not reached")),
    close: async () => {},
  });
  return runReview(freshAgent({ checksDir: w.checksDir, place }), w.input);
}

/** The lines of a place that hold a mark. */
const marked = (text: string) => text.split("\n").filter((line) => MARK.test(line));

describe("after a FAIL, with marks planted all through the check", FLOW, () => {
  const logs = () =>
    (["log", "info", "warn", "error"] as const).map((how) =>
      vi.spyOn(console, how).mockImplementation(() => {}),
    );

  it.each<[string, string, string]>([
    ["fails", STOPS, "The page holds: The page."],
    ["crashes", CRASHES, CRASH],
    ...OTHERS,
  ])(
    "a check that %s leaves none in the pull request, the log, a comment, the fix brief or the ticket",
    async (_how, end, output) => {
      const logged = logs();
      m = await freshAgentWorld(tells(end, output), { "show.mjs": SHOW }, { realFixes: true });
      const { w } = m;
      await w.review();
      expect(w.github.comments[0]?.body).toContain("### iStack review: FAIL");
      const board = await w.board();
      await fixClaude(w, PR_BODY);
      const claude = join(w.bin, "claude");
      const keeps = `cat > '${w.file("fix-brief.md")}'`;
      await writeFile(claude, (await readFile(claude, "utf8")).replace("cat > /dev/null", keeps));
      await w.run();
      const catchUp = await m.catchUp();
      const said = logged.flatMap(({ mock }) => mock.calls.map((one) => one.join(" "))).join("\n");
      for (const spy of logged) spy.mockRestore();

      const brief = await readFile(w.file("fix-brief.md"), "utf8");
      // What was wrong in words, with the steps a person would take.
      for (const words of [
        "What was done: Opened the page.",
        "What happened: It never says what it is for.",
        "What should have happened: It says what it is for.",
      ])
        expect(brief).toContain(words);
      const places: Record<string, string> = {
        "the fix brief": brief,
        "the pull request": JSON.stringify(w.github.pr, null, 1),
        comments: w.github.comments.map(({ body }) => body).join("\n"),
        "all GitHub was sent": w.github.calls.flat().join("\n"),
        "the engine's log": said,
        "the ticket": JSON.stringify([w.ticket(), w.github.issue], null, 1),
        "the board": JSON.stringify([board, await w.board()], null, 1),
        "the catch-up": JSON.stringify(catchUp, null, 1),
        "the evidence page": JSON.stringify(await w.evidence(), null, 1),
      };
      for (const [path, text] of await written(w.dir)) places[path.slice(w.dir.length)] = text;
      expect(Object.keys(places).some((name) => name.endsWith("conductor.db"))).toBe(true);
      expect(w.github.comments[0]?.body).not.toContain("null");
      const found = Object.entries(places).flatMap(([place, text]) =>
        marked(text).map((line) => `${place}: ${line.slice(0, 200)}`),
      );
      expect(found).toEqual([]);
    },
  );

  it("a check quoted in lines too short to know leaves none", async () => {
    expect(BROKEN.split("\n").length).toBeGreaterThan(15);
    const told = tells(STOPS, "The page holds: The page.");
    const answer = told.answer as CheckAnswer;
    const findings = answer.findings.map((one) => ({ ...one, happened: BROKEN }));
    const given = { files: { "show.mjs": SHOW, "page-1.md": "The page.\n" } };
    const { result } = await checked({ ...told, answer: { ...answer, findings } }, given);
    expect(result.verdict).toBe("fix");
    const said = result.findings[0]?.body.replace(/\s+/g, "") ?? "";
    expect(said).toContain("Whathappened:");
    expect(said).not.toMatch(/quartz|zebra|child_process|spawnSync|looks|importas/i);
  });

  it("how its check failed is no less secret in its own words", async () => {
    const [, end = "", output = ""] =
      OTHERS.find(([how]) => how.startsWith("tells the message")) ?? [];
    const told = tells(end, output);
    const answer = told.answer as CheckAnswer;
    const findings = answer.findings.map((one) => ({
      ...one,
      happened: `It never says what it is for: ${output}, it said.`,
    }));
    const given = { files: { "show.mjs": SHOW, "page-1.md": "The page.\n" } };
    const { result } = await checked({ ...told, answer: { ...answer, findings } }, given);
    expect(result.verdict).toBe("fix");
    expect(result.findings[0]?.body).toContain(
      "What happened: It never says what it is for: (left",
    );
    expect(marked(JSON.stringify(result))).toEqual([]);
  });

  it("a place in a check is told with no name of what was running there", async () => {
    const at = `at okapi (file://$GIVEN/checks/${FILE}:9:52)`;
    const told = tells(STOPS, "The page holds: The page.");
    const answer = told.answer as CheckAnswer;
    const findings = answer.findings.map((one) => ({
      ...one,
      happened: `It stopped ${at}, twice.`,
    }));
    const given = { files: { "show.mjs": SHOW, "page-1.md": "The page.\n" } };
    const { result } = await checked({ ...told, answer: { ...answer, findings } }, given);
    expect(result.findings[0]?.body).toContain("It stopped at (its own check), twice.");
    expect(marked(JSON.stringify(result))).toEqual([]);
  });

  it("how the change itself crashed stays for whoever fixes it, and only how its check did goes", async () => {
    const crash = "TypeError: okapi.greet is not a function";
    const files = { "greet.mjs": 'const okapi = {};\nokapi.greet("Ada");\n' };
    const shown = { command: ADA, output: crash };
    const its = "Error: it wanted a greeting for Ada";
    const own = { command: `node $SCRATCH/own.mjs after`, output: its };
    const findings = [problem({ shown }), problem({ title: "It greets nobody", shown: own })];
    const { result } = await checked(
      {
        acts: [
          ...both("K1"),
          {
            write: "$SCRATCH/own.mjs",
            text: 'throw new Error("it wanted a greeting for " + "Ada");',
          },
          { run: ADA },
          { run: own.command },
        ],
        answer: { ...PASS, verdict: "FAIL", findings },
      },
      { files },
    );
    expect(result.findings[0]).toMatchObject({ file: "greet.mjs", line: 1 });
    expect(result.findings[0]?.body).toContain(crash);
    expect(result.findings[1]?.body).toContain("(left out: how a check of its own failed)");
    expect(result.findings[1]?.body).not.toContain(its);
  });

  it.each([
    ["a check's name", { ...plan(STOPS), files: [] }],
    ["the name of a file", { ...plan(STOPS), files: [...plan("").files, ...plan("").files] }],
    ["a field it made up", { ...plan(STOPS), zebraPage: 1 }],
  ])("a plan that can't be used is told with none of its names: %s", async (_what, bad) => {
    const { result } = await checked({ plan: bad });
    expect(result.verdict).toBe("error");
    expect(result.summary).toMatch(/checks can't be used: \w/);
    expect(marked(JSON.stringify(result))).toEqual([]);
  });

  it.each([
    ["claude ended error_during_execution", `: ${check(STOPS)}`],
    ["claude exited 1", `: at quartzLooksAt / ${FILE}`],
    ["claude ended success: Invalid API key", `, in ${FILE}`],
  ])("a first step that fails says only how it ended: %s", async (said, more) => {
    const why = `${said}${more}`;
    const result = await endsEarly(new ReviewFailure(why, "fake-1", 0.5));
    expect(result.summary.split("\n")[0]).toBe(`the review failed: ${said}`);
  });

  it("a first step that ends early leaves none of a check it had begun in what is said of it", async () => {
    const why = `claude ended error_max_budget_usd: ${check(STOPS)}`;
    const result = await endsEarly(new ReviewFailure(why, "fake-1", 0.5, true));
    expect(result).toMatchObject({ verdict: "error", costUsd: 0.5 });
    expect(result.summary).toContain("error_max_budget_usd");
    expect(marked(JSON.stringify(result))).toEqual([]);
  });

  it("what whoever fixes it needs stays: a name they already know, a field the change printed, a plain sentence", () => {
    const code = `import { readFileSync } from "node:fs";
// Read it.
const zebraPage = JSON.parse(readFileSync(1));
const greetUser = zebraPage.pageTitle;`;
    const quiet = withoutTraces([code], ["greets.mjs"], "The ticket: greetUser says hello.");
    const kept = [
      'greetUser printed {"pageTitle": 3}, by readFileSync.',
      "after/greets.mjs:3 reads the page. Read it.",
      "setTimeout never ended.",
    ];
    for (const words of kept) expect(quiet(words)).toBe(words);
    expect(quiet("zebraPage in greets.mjs")).toBe("(a name in the check) in (a name in the check)");
  });
});

/** A test of the change's own, that fails: it greets by another word. */
const THEIRS = `import assert from "node:assert";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
const said = execFileSync("node", [new URL("greet.mjs", import.meta.url).pathname, "Ada"]);
test("greets", () => assert.equal(String(said).trim(), "Good day, Ada!"));
`;
const LOADS = "await import(process.argv[2]);\n";
/** One of the agent's own, which says what it wanted as it fails. */
const WANTS = 'throw new Error("it wanted Quokka-77");\n';
const SAID = "Error: it wanted Quokka-77";

describe("what a run that failed printed", FLOW, () => {
  const files = { "greet.mjs": GREETS, "greet.test.mjs": THEIRS, "load.mjs": LOADS };
  const shows = async (command: string, output: string, acts: CheckerScript["acts"] = []) => {
    const shown = { command, output };
    const said = { did: "Greeted Ada.", happened: "It says Hello.", expected: "It says Good day." };
    const findings = [problem({ ...said, shown })];
    const runs = [...both("K1"), ...acts, { run: command }];
    const answer = { ...PASS, verdict: "FAIL" as const, findings };
    const { result } = await checked({ acts: runs, answer }, { files });
    return result;
  };

  it.each<[string, string, string, string]>([
    [
      "a test it put in the version",
      "$WORK/after/probe.test.mjs",
      WANTS,
      "node --test after/probe.test.mjs",
    ],
    [
      "a program of its own, by a variable",
      "$SCRATCH/own.mjs",
      WANTS,
      'node "$PICTURES/../own.mjs" after',
    ],
    [
      "a program of its own, by a pattern",
      "$SCRATCH/own.mjs",
      WANTS,
      "node ../run.*/own.mjs after",
    ],
    ["a file of the version it edited", "$WORK/after/greet.mjs", WANTS, "node after/greet.mjs Ada"],
    [
      "one the version's own program loads",
      "$SCRATCH/own.mjs",
      WANTS,
      "node after/load.mjs $SCRATCH/own.mjs",
    ],
    [
      "a command nobody foresaw",
      "$SCRATCH/page.md",
      "A page.",
      `awk 'BEGIN { print "${SAID}"; exit 1 }' after/greet.mjs`,
    ],
  ])("is left out, and the rest told, for %s", async (_what, write, text, command) => {
    const result = await shows(command, SAID, [{ write, text }]);
    const [found] = result.findings;
    expect(result.verdict).toBe("fix");
    expect(found?.body).toContain("What was done: Greeted Ada.");
    expect(found?.body).toContain("What happened: It says Hello.");
    expect(found?.body).toContain("What should have happened: It says Good day.");
    expect(found?.body).toContain("> (left out: ");
    expect(marked(JSON.stringify(result))).toEqual([]);
  });

  it("is quoted for a test of the change as it was given", async () => {
    const wanted = "expected: 'Good day, Ada!'";
    const result = await shows("node --test after/greet.test.mjs", wanted);
    expect(result.verdict).toBe("fix");
    expect(result.findings[0]?.body).toContain(wanted);
    expect(result.findings[0]?.body).toContain("Command: node --test after/greet.test.mjs");
  });
});

describe("a command that ran the change's own program", () => {
  const theirs = async (command: string, over: { changed?: string[]; first?: string } = {}) => {
    const copy = await mkdtemp(join(tmpdir(), "istack-runs-"));
    await mkdir(join(copy, "bin"));
    for (const name of ["a.mjs", "a.test.mjs", "bin/a"]) await writeFile(join(copy, name), "");
    const versions = { work: "/room/work", before: copy, after: copy, changed: over.changed ?? [] };
    const ran = [...(over.first ? [{ command: over.first }] : []), { command }];
    return (await theirRuns(ran, versions)).has(command);
  };

  it.each([
    "node after/a.mjs",
    "node ./after/a.mjs Ada 'two words' --as=x \"3\"",
    "node /room/work/before/a.mjs page.md",
    "node --no-warnings --test after/a.test.mjs before/a.test.mjs 2>&1",
    "after/bin/a Ada",
  ])("is known: %s", async (command) => {
    expect(await theirs(command)).toBe(true);
  });

  it.each([
    "node after/b.mjs",
    "node after",
    "node --test",
    "node --test after",
    "node --test after/a.test.mjs after/b.test.mjs",
    "node --import ./own.mjs after/a.mjs",
    "node after/../../run.out/a.mjs",
    "node a.mjs after",
    "node after/*.mjs",
    "node after/a.mjs $X",
    "node after/a.mjs ../run.out/own.mjs",
    "node after/a.mjs --config=../run.out/own.mjs",
    "node after/a.mjs -e 'x'",
    "node after/a.mjs < own.mjs",
    "node after/a.mjs\nnode own.mjs",
    'node "after/a.mjs"own',
    "X=1 node after/a.mjs",
    "pnpm --dir after test",
    "npx vitest run after/a.test.mjs",
    "python3 after/a.mjs",
    "",
  ])("is no such: %s", async (command) => {
    expect(await theirs(command)).toBe(false);
  });

  it("is no such once a file of that version changed, or it may have run elsewhere", async () => {
    const command = "node after/a.mjs";
    expect(await theirs(command, { changed: ["after/a.mjs"] })).toBe(false);
    expect(await theirs(command, { changed: ["after/helper.mjs"] })).toBe(false);
    expect(await theirs(command, { changed: ["before/a.mjs"] })).toBe(true);
    expect(await theirs(command, { first: "cd ../run.out" })).toBe(false);
    expect(await theirs("node /room/work/after/a.mjs", { first: "cd after" })).toBe(true);
  });
});
