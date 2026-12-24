// What a fresh agent's runs show, and what they don't (engine/src/review/check-proof.ts): a failure is
// an exit code of the check's own, the old version's runs count as much as the new one's, and nothing
// of a check's code is told to whoever wrote the change (own-checks.ts).
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CheckedPr } from "../../test-support/check-world.ts";
import * as greeting from "../../test-support/check-world.ts";
import type { Act } from "../../test-support/fake-checker.ts";
import type { CheckPlan } from "../src/review/check-answer.ts";
import { isShowable } from "../src/review/own-checks.ts";

const {
  ADA,
  both,
  CHECK_CODE,
  checked,
  checkRun,
  checkWorld,
  GREETS,
  PASS,
  PLAN,
  problem,
  RUNS,
  said,
  script,
} = greeting;
const FLOW = { timeout: 60_000 };
const UNMET = said({
  verdict: "FAIL",
  criteria: PASS.criteria.map((one) => ({ ...one, status: "unmet" as const })),
});
const why = (text: string) => ["unproven", expect.stringContaining(text)];
const MET = ["met", "It greeted."];

/** What a review came to, with each line of the ticket and why. */
async function came(acts: Act[], answer = PASS, given: CheckedPr = {}, plan = PLAN) {
  const { result } = await checked({ acts, answer, plan }, given);
  const lines = result.criteria.map(({ status, why }) => [status, why]);
  return { ...{ verdict: result.verdict, lines }, summary: result.summary, result };
}

/** Both lines checked by a program that looks for `file`, which step 1 says there was before. */
const holding = (file: string): CheckPlan => ({
  checks: PLAN.checks.map((one) => ({ ...one, before: "holds", file: "there.mjs" })),
  files: [
    {
      name: "there.mjs",
      text: `import { existsSync } from "node:fs";
const there = existsSync(\`\${process.argv[2]}/${file}\`);
console.log(there ? "there" : "gone");
process.exit(there ? 0 : 1);
`,
    },
  ],
});
const HOLDING = [...both("K1", "there.mjs"), ...both("K2", "there.mjs")];

describe("a change no check of the ticket shows", FLOW, () => {
  it("is the user's to judge, with that reason, unless the ticket says refactor", async () => {
    const { verdict, lines, summary } = await came(HOLDING, PASS, {}, holding("README.md"));
    expect(verdict).toBe("block");
    expect(summary).toContain("none failed on the version before the change");
    // Each line is met, and says how little that is.
    const same = "It greeted. Its checks pass on the old version too, as they should.";
    expect(lines).toEqual([
      ["met", same],
      ["met", same],
    ]);
    for (const ticket of [{ title: "Refactor the greeting" }, { type: "refactor" }])
      expect((await came(HOLDING, PASS, { ticket }, holding("README.md"))).verdict).toBe("ship");
  });
});

describe("a run that never ended by itself", FLOW, () => {
  const SECOND = both("K2");
  const [OLD, NEW] = both("K1") as [Act, Act];
  const HOW: [string, string | null][] = [
    ["had no answer", null],
    ["was cancelled", "The user doesn't want to proceed with this tool use."],
    ["met an error of the tool's own", "Error: spawn /bin/zsh ENOENT"],
    ["was stopped at its time", "Exit code 143\nCommand timed out after 2s"],
    ["was stopped by a signal", "Exit code 137"],
    ["found no program to run", "Exit code 127\nsh: node: not found"],
  ];

  it.each(HOW)("is no failure of the old version's: one that %s", async (_name, says) => {
    const old = { unended: checkRun("K1", "before"), says };
    expect(await came([old, NEW, ...SECOND])).toMatchObject({
      ...{ verdict: "block", lines: [why("never ended by itself on the old version"), MET] },
    });
  });

  it.each(HOW)("nor of the new one's: one that %s", async (_name, says) => {
    const now = { unended: checkRun("K1", "after"), says };
    const { verdict, lines } = await came([OLD, now, ...SECOND], UNMET);
    expect(verdict).toBe("block");
    expect(lines[0]).toEqual(why("names no command it ran"));
  });
});

describe("a run that never ended by itself, quoted all the same", FLOW, () => {
  it.each([
    ["was cancelled", "The user doesn't want to proceed.\nHello, Bo!"],
    ["was stopped at its time", "Exit code 143\nCommand timed out after 2s\nHello, Bo!"],
    ["found no program to run", "Exit code 127\nsh: node: not found\nHello, Bo!"],
  ])(
    "shows neither an unmet line, a problem nor what makes it safe: one that %s",
    async (_name, says) => {
      const shown = { command: "node after/greet.mjs Bo", output: "Hello, Bo!" };
      const answer = said({
        verdict: "FAIL",
        criteria: PASS.criteria.map((one) => ({ ...one, status: "unmet", shown })),
        findings: [problem({ severity: "blocker", shown })],
        safety: { status: "proven", fact: "It greets.", why: "Seen.", shown },
      });
      const acts = [...RUNS, { unended: shown.command, says }];
      const { verdict, lines, result } = await came(acts, answer, { risk: "medium" });
      expect([verdict, result.findings]).toEqual(["block", []]);
      const never = why("it never ended by itself, so that shows nothing");
      expect(lines).toEqual([never, never]);
      expect(result.safety).toMatchObject({ status: "unproven", why: never[1] });
    },
  );
});

describe("what was so before the change", FLOW, () => {
  it("is no proof against who wrote it, though a check says it should hold", async () => {
    const shown = { command: checkRun("K1", "after", "there.mjs"), output: "gone" };
    const answer = {
      ...UNMET,
      criteria: UNMET.criteria.map((one) => ({ ...one, shown })),
      findings: [problem({ shown })],
    };
    const { verdict, lines, result } = await came(HOLDING, answer, {}, holding("none.txt"));
    // Not `fix`: nothing goes back to a builder, so no try is used up.
    expect([verdict, result.findings]).toEqual(["block", []]);
    const old = why("the check fails on the old version too");
    expect(lines).toEqual([old, old]);
  });

  it("nor does it pass", async () => {
    const { verdict, lines } = await came(HOLDING, PASS, {}, holding("none.txt"));
    expect(verdict).toBe("block");
    expect(lines[0]).toEqual(why("the check fails on the old version too"));
  });
});

describe("a package that isn't there", FLOW, () => {
  const needs = { "greet.mjs": `import pad from "left-pad";\n${GREETS}` };

  it("is the change's to list, though a package of a package has it", async () => {
    const json = JSON.stringify({ dependencies: { "is-left-pad": "1.0.0" } });
    const lock = "packages:\n  left-pad@1.3.0:\n  is-left-pad@1.0.0:\n";
    const there = { "node_modules/is-left-pad/index.js": "" };
    const files = { ...needs, "package.json": json, "pnpm-lock.yaml": lock, ...there };
    const { verdict, lines } = await came(RUNS, UNMET, { files });
    expect(verdict).toBe("fix");
    expect(lines[0]?.[0]).toBe("unmet");
  });

  it("explains nothing of a run that went well", async () => {
    const files = {
      "greet.mjs": `console.error("left-pad: not found, so going on without");\n${GREETS}`,
      "package.json": JSON.stringify({ dependencies: { "left-pad": "1.3.0" } }),
    };
    const text = `${CHECK_CODE}console.log(ran.stderr);\n`;
    const plan = { ...PLAN, files: [{ name: "greets.mjs", text }] };
    const { verdict, lines } = await came(RUNS, PASS, { files }, plan);
    expect([verdict, lines[0]]).toEqual(["ship", MET]);
  });
});

it.each(["null", "not json", '{"scripts": null}', '{"packageManager": 5}'])(
  "a package.json that names no scripts stops no review: %s",
  FLOW,
  async (text) => {
    const w = await checkWorld(script());
    for (const dir of [w.input.pr.before, w.input.pr.clone])
      await writeFile(join(dir ?? "", "package.json"), text);
    expect(await w.review()).toMatchObject({ verdict: "ship" });
    expect(await readdir(w.checksDir)).toEqual([]);
  },
);

describe("the command a finding shows", FLOW, () => {
  it.each([
    "node after/greet.mjs Ada",
    "node --disable-sigusr1 /r/given/checks/a.mjs /r/work/after K1",
    `node after/greet.mjs '{"names": ["Ada", "Grace"]}' "two words"`,
    "pnpm --dir after run greet --name=Ada",
  ])("is told: %s", (command) => expect(isShowable(command)).toBe(true));

  it.each([
    "node - after <<< 'process.exit(1)'",
    "node -e process.exitCode=1 after/greet.mjs",
    "node -p '1' after",
    "node --import data:text/javascript,run after/greet.mjs",
    'node after/greet.mjs "$(cat own.mjs)"',
    "node after/greet.mjs `cat own.mjs`",
    "node 'wanted === 1' after/greet.mjs",
    "node after/greet.mjs\nprocess.exit(1)",
    "bash -c 'node after/greet.mjs'",
    "python3 -c 'import os' after",
    "X=1 node after/greet.mjs",
  ])("isn't, with room in it for code: %s", (command) => expect(isShowable(command)).toBe(false));

  it("and is left out of the pull request where it is code", async () => {
    const code = "const wantedLine = 7; process.exit(wantedLine)";
    const run = `node - after <<< '${code}'`;
    const shown = { command: run, output: "Exit code" };
    const answer = said({ findings: [problem({ did: `Ran ${code}`, shown })] });
    const { result } = await came([...RUNS, { run }], answer);
    expect(result.findings[0]?.body).toContain("Command: (left out");
    expect(JSON.stringify(result)).not.toContain("wantedLine");
  });
});

it.each(["base64", "hex"] as const)(
  "a check the change printed encoded isn't shown: %s",
  FLOW,
  async (how) => {
    const code = Buffer.from(CHECK_CODE).toString(how);
    const files = { "greet.mjs": `console.error(${JSON.stringify(code)});\n${GREETS}` };
    const part = code.slice(100, 160);
    const findings = [code, part].map((output) => problem({ shown: { command: ADA, output } }));
    const { result } = await came(RUNS, said({ findings }), { files });
    expect(result.findings).toHaveLength(2);
    for (let at = 0; at + 24 < code.length; at += 24)
      expect(JSON.stringify(result)).not.toContain(code.slice(at, at + 24));
    // A commit's own name, and a path, are told.
    const plain = `${"a1b2c3d4".repeat(5)} engine/src/review/check-proof.ts`;
    const told = said({
      findings: [problem({ happened: plain, shown: { command: ADA, output: "Hello" } })],
    });
    expect((await came(RUNS, told)).result.findings[0]?.body).toContain(plain);
  },
);
