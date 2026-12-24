// A check stays secret from whoever wrote the change (own-checks.ts): marks planted all through one, its
// comments, names, code and file name, are looked for in every place a builder could read after a FAIL.
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  both,
  checkRun,
  checkWorld,
  PASS,
  PLAN,
  problem,
  script,
} from "../../test-support/check-world.ts";
import type { CheckerScript } from "../../test-support/fake-checker.ts";
import { freshAgentWorld, PRIVATE } from "../../test-support/fresh-agent-world.ts";
import type { MergeWorld } from "../../test-support/merge-world.ts";
import { fixClaude, PR_BODY } from "../../test-support/review-world.ts";
import type { CheckPlan } from "../src/review/check-answer.ts";
import type { OpenPlace } from "../src/review/check-place.ts";
import { freshAgent } from "../src/review/fresh-agent.ts";
import { withoutTraces } from "../src/review/own-checks.ts";
import { ReviewFailure, runReview } from "../src/review/port.ts";

const FLOW = { timeout: 90_000 };

let m: MergeWorld | undefined;
afterEach(async () => {
  await m?.close();
  m = undefined;
});

/** What is planted; every part of the check holds one. */
const MARK = /quartz|zebra/i;
const FILE = "zebraQuartz.mjs";
/** Its check, which prints its own insides when the page is wrong, and stops there or crashes. */
const check = (end: string) => `import { spawnSync } from "node:child_process";
// quartz: looks whether the page tells what it is for
/* zebra: and whether it says so in plain words */
class QuartzError extends Error {}
const zebraPage = spawnSync("node", [\`\${process.argv[2]}/show.mjs\`], { encoding: "utf8" });
function quartzLooksAt(zebraText) {
  console.log("The page holds:", zebraText.trim());
  if (!zebraText.includes("what it is for")) ${end}
}
quartzLooksAt(zebraPage.stdout);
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
const CRASH = `file://$GIVEN/checks/${FILE}:8
  if (!zebraText.includes("what it is for")) ${CRASHES}
                                             ^

QuartzError: the page never says what it is for
    at quartzLooksAt (file://$GIVEN/checks/${FILE}:8:52)
    at file://$GIVEN/checks/${FILE}:10:1`;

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
        ...{ file: "page-1.md", severity: "blocker", title: "The page says too little" },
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

/** The lines of a place that hold a mark. */
const marked = (text: string) => text.split("\n").filter((line) => MARK.test(line));

describe("after a FAIL, with marks planted all through the check", FLOW, () => {
  const logs = () =>
    (["log", "info", "warn", "error"] as const).map((how) =>
      vi.spyOn(console, how).mockImplementation(() => {}),
    );

  it.each([
    ["fails", STOPS, "The page holds: The page."],
    ["crashes", CRASHES, CRASH],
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
      const found = Object.entries(places).flatMap(([place, text]) =>
        marked(text).map((line) => `${place}: ${line.slice(0, 200)}`),
      );
      expect(found).toEqual([]);
    },
  );

  it("a first step that ends early leaves none of a check it had begun in what is said of it", async () => {
    const w = await checkWorld(script());
    const place: OpenPlace = async () => ({
      ...{ before: "/w/before", given: "/w/given", scratch: "/w/scratch", wrote: [], stuck: null },
      plan: async () => {
        const why = `claude ended error_max_budget_usd: ${check(STOPS)}`;
        throw new ReviewFailure(why, "fake-1", 0.5, true);
      },
      bring: () => Promise.reject(new Error("not reached")),
      check: () => Promise.reject(new Error("not reached")),
      close: async () => {},
    });
    const result = await runReview(freshAgent({ checksDir: w.checksDir, place }), w.input);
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
