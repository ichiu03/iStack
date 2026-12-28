// A change of a given risk, passed or not by who checks it, for tests of what merges by itself: by the fresh
// agent, which really runs its checks here (fake-checker.ts has no model), or by a reviewer that says what a
// test gives it. Over the pretend GitHub of merge-world.ts, with the switch on.
import { ROUTES } from "../engine/src/api.ts";
import type { CheckAnswer } from "../engine/src/review/check-answer.ts";
import { both, checkRun, PASS, PLAN } from "./check-world.ts";
import type { CheckerScript } from "./fake-checker.ts";
import { freshAgentWorld } from "./fresh-agent-world.ts";
import { type MergeWorld, MINUTE, mergeWorld } from "./merge-world.ts";
import { answer } from "./review-world.ts";

export const HELD = "it is high risk, so it waits for you";

/** The pull request brings a way to see its page, and the fresh agent's check looks at it. */
const SHOW = `import { readFileSync } from "node:fs";
console.log(readFileSync(new URL("../page-1.md", import.meta.url), "utf8"));
`;
const LOOKS = `import { spawnSync } from "node:child_process";
const looked = spawnSync("node", [\`\${process.argv[2]}/app/show.mts\`], { encoding: "utf8" });
console.log(looked.stdout || looked.stderr);
process.exit(looked.status === 0 ? 0 : 1);
`;
const [K1] = PLAN.checks;
const saw = { did: "Opened it.", happened: "It explains it.", expected: "It explains it." };
export const line = (over: object = {}): CheckAnswer["criteria"] => [
  { id: "C1", status: "met", ...saw, ...over },
];
/** The run of its own check that it points to. */
const shown = { command: checkRun("K1", "after", "looks.mjs"), output: "The page" };
const FACT = { fact: "Nothing else reads the page.", why: "page-1.md:1" };
const checks = (over: Partial<CheckAnswer>): CheckerScript => ({
  plan: {
    checks: K1 ? [{ ...K1, file: "looks.mjs" }] : [],
    files: [{ name: "looks.mjs", text: LOOKS }],
  },
  acts: both("K1", "looks.mjs"),
  answer: {
    ...{ ...PASS, criteria: line(), safety: { status: "proven", ...FACT, shown } },
    ...over,
  },
});
const SMALL: CheckAnswer["findings"] = [
  {
    ...{ file: "page-1.md", line: 1, severity: "minor", title: "A typo", category: "wording" },
    ...{ did: "Read it.", happened: "It says teh.", expected: "It says the.", shown },
  },
];
/** What the fresh agent answers for each of its two passes. */
export const PASSES = {
  PASS: {},
  "PASS+NOTES": { verdict: "PASS+NOTES", findings: SMALL },
} satisfies Record<string, Partial<CheckAnswer>>;

/** A scripted reviewer's pass that proves what makes the change safe, or says it couldn't. */
export const safely = (status: "proven" | "unproven" = "proven") =>
  answer("ship", [], { safety: { status, ...FACT } });

/** The ticket is of this risk from now on, and iStack knows. */
export async function rated(m: MergeWorld, risk: string) {
  m.rate(risk);
  await m.w.post(ROUTES.conductorSync);
}

async function reviewed(world: Promise<MergeWorld>, risk: string) {
  const m = await world;
  await rated(m, risk);
  await m.w.review();
  await m.set("on");
  return m;
}
/** A ticket of this risk, its pull request looked at once by the fresh agent, which answers this. */
export const freshly = (over: Partial<CheckAnswer>, risk: string) =>
  reviewed(freshAgentWorld(checks(over), { "app/show.mts": SHOW }), risk);
/** The same by a reviewer that gives these answers in turn. */
export const scriptedly = (said: unknown[], risk = "low") => reviewed(mergeWorld(said), risk);

/** A look after everything kept from the last one has run out, and why it didn't merge. */
export async function look(m: MergeWorld): Promise<string | null> {
  m.pass(5 * MINUTE);
  await m.merges.poll();
  const { why = null } = m.row() ?? {};
  return why;
}
