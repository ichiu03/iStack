// A fresh agent's checks of a web app that couldn't be opened (exit code 125, prove/web.ts): on the old version
// that shows nothing of the change, and nothing against it when the new one's can't be opened either.
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, it } from "vitest";
import {
  ADA,
  both,
  checked,
  checkRun,
  PASS,
  PLAN,
  problem,
  said,
} from "../../test-support/check-world.ts";
import type { CheckAnswer } from "../src/review/check-answer.ts";

/** A command of the agent's own, whose app never comes up. */
const DOWN = `node -e 'console.log("no app"); process.exit(125)' after`;

let counts: string;
beforeEach(async () => {
  counts = await mkdtemp(join(tmpdir(), "istack-old-app-"));
});

/** What the review makes of checks that end so on the old version and on the new one. */
async function ending(
  before: number | number[],
  after: number,
  was: "fails" | "holds" = "fails",
  over: Partial<CheckAnswer> = {},
) {
  const codes = [before].flat();
  // One code after another on the old version, for each of the two checks.
  const text = `import { appendFileSync, readFileSync } from "node:fs";
const [, , version, check] = process.argv;
const log = \`${counts}/\${check}\`;
if (!version.endsWith("before")) process.exit(${after});
appendFileSync(log, "x");
process.exit(${JSON.stringify(codes)}[readFileSync(log).length - 1]);`;
  const checks = PLAN.checks.map((one) => ({ ...one, before: was, file: "opens.mjs" }));
  const plan = { checks, files: [{ name: "opens.mjs", text }] };
  const again = codes.slice(1).flatMap(() => ["K1", "K2"]);
  const acts = [
    ...again.map((id) => ({ run: checkRun(id, "before", "opens.mjs") })),
    ...[...both("K1", "opens.mjs"), ...both("K2", "opens.mjs"), { run: ADA }, { run: DOWN }],
  ];
  // Where the new one's didn't work either, it blames the change for that.
  const criteria = PASS.criteria.map((one) => ({ ...one, status: "unmet" as const }));
  const answer = after ? said({ verdict: "FAIL", criteria, ...over }) : PASS;
  const { result } = await checked({ plan, acts, answer });
  return result;
}

it.each([
  ["neither version's could", 125, 125, "fails"],
  ["neither could, where the old one's was to work", 125, 125, "holds"],
  ["the old one's couldn't, and the new one works", 125, 0, "fails"],
  ["the old one's couldn't, where it was to work, and the new one fails", 125, 1, "holds"],
] as const)("shows nothing when %s", async (_, before, after, was) => {
  const { criteria, findings, verdict } = await ending(before, after, was);
  const why = expect.stringContaining("the old version's app wasn't seen to open here");
  for (const one of criteria) expect([one.status, one.why]).toEqual(["unproven", why]);
  expect([findings, verdict === "ship"]).toEqual([[], false]);
});

it.each([
  [1, "fails"],
  [0, "holds"],
] as const)(
  "counts against a change after which it no longer opens (%s before)",
  async (before, was) => {
    const { criteria } = await ending(before, 125, was);
    expect(criteria.map(({ status }) => status)).toEqual(["unmet", "unmet"]);
  },
);

it("counts against it too when the old one was slow to open once", async () => {
  const { criteria } = await ending([125, 0], 125, "holds");
  expect(criteria.map(({ status }) => status)).toEqual(["unmet", "unmet"]);
});

it("takes a check that showed nothing, and was asked again, by what it showed then", async () => {
  const { criteria } = await ending([126, 1], 0);
  expect(criteria.map(({ status }) => status)).toEqual(["met", "met"]);
});

it.each([
  ["nothing", 125, 0],
  ["a problem", 1, 1],
] as const)(
  "shows %s by a command of the agent's own whose app stays down, with %s before",
  async (_, before, found) => {
    const findings = [problem({ shown: { command: DOWN, output: "no app" } })];
    expect((await ending(before, 125, "fails", { findings })).findings).toHaveLength(found);
  },
);

it("is told of no skill where the change put a file in the skills' place", async () => {
  const { calls } = await checked({}, { files: { ".claude/skills": "a file", "greet.mjs": "" } });
  expect(calls()).toHaveLength(2); // it planned, and then it checked
});
