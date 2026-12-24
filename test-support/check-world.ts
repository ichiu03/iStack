// The fresh agent in tests, on a small program with two versions: `greet.mjs`, which the pull request
// adds. A pretend claude (fake-checker.ts) really runs it; GitHub is a fake over a local repository.
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CheckAnswer, CheckPlan } from "../engine/src/review/check-answer.ts";
import { freshAgent } from "../engine/src/review/fresh-agent.ts";
import { gatherInput } from "../engine/src/review/gather.ts";
import { runReview } from "../engine/src/review/port.ts";
import { type CheckerScript, checkerBin } from "./fake-checker.ts";
import { fakePrGh, prWorld } from "./github-pr-fake.ts";
import { originWithPr, REPO } from "./review-fixtures.ts";

/** The agent's own check program; its text must never reach whoever wrote the change. */
export const CHECK_CODE = `import { execFileSync } from "node:child_process";
const [, , version] = process.argv;
const wantedOfAda = ["Hello,", "Ada!"].join(" ");
const said = execFileSync("node", [\`\${version}/greet.mjs\`, "Ada"], { encoding: "utf8" });
if (said.trim() !== wantedOfAda) throw new Error(\`it said \${said}\`);
console.log("it greets Ada");
`;

export const PLAN: CheckPlan = {
  checks: [
    { id: "K1", criterion: "C1", what: "Greet Ada by name.", expect: "Hello, Ada!" },
    { id: "K2", criterion: "C2", what: "Greet nobody.", expect: "Hello!" },
  ],
  files: [{ name: "greets.mjs", text: CHECK_CODE }],
};

export const GREETS = `const [, , name] = process.argv;
console.log(name ? \`Hello, \${name}!\` : "Hello!");
`;

const DID = { did: "Ran it.", happened: "It greeted.", expected: "A greeting." };
export const ADA = "node after/greet.mjs Ada";
export const NOBODY = "node after/greet.mjs";
const BROKEN = "Cannot find module";
const before = (command: string) => ({
  command: command.replace("after", "before"),
  output: BROKEN,
});

/** What an agent that ran both and found all well answers. */
export const PASS: CheckAnswer = {
  verdict: "PASS",
  criteria: [
    {
      ...{ id: "C1", check: "K1", status: "met", ...DID, before: before(ADA) },
      after: { command: ADA, output: "Hello, Ada!" },
    },
    {
      ...{ id: "C2", check: "K2", status: "met", ...DID, before: before(NOBODY) },
      after: { command: NOBODY, output: "Hello!" },
    },
  ],
  ...{ findings: [], planted: [], summary: "Both greetings work." },
};

/** The commands that show it. */
export const RUNS = [ADA, NOBODY].flatMap((run) => [
  { run: run.replace("after", "before") },
  { run },
]);

export const script = (over: Partial<CheckerScript> = {}): CheckerScript => ({
  ...{ plan: PLAN, acts: RUNS, answer: PASS, ...over },
});

export interface CheckedPr {
  /** The pull request's files. */
  files?: Record<string, string>;
  body?: string;
  risk?: string;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
}

const BODY =
  "### Goal\nIt greets.\n\n### Done criteria\n- [ ] It greets by name.\n- [ ] It greets nobody.\n";

const TICKET = { number: 3, title: "Greet", size: "S", body: BODY };

/** Everything a review of the pull request is given, and a fresh agent that follows `how`. */
export async function checkWorld(how: CheckerScript, given: CheckedPr = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "istack-check-")));
  const origin = await originWithPr(root, given.files ?? { "greet.mjs": GREETS });
  const world = prWorld(REPO, origin.head);
  world.pr.body =
    given.body ?? "Closes #3\n\n## Done criteria and proof\n- C1 `check`\n- C2 `check`\n";
  const signal = given.signal ?? new AbortController().signal;
  const from = { repo: REPO, pr: 7, url: origin.url, gh: fakePrGh(world) };
  const told = {
    transcript: "THE BUILDER'S TRANSCRIPT",
    budgetFor: () => ({ minutes: 5, usd: 4 }),
  };
  const ticket = { ...TICKET, risk: given.risk ?? "low" };
  const dir = join(root, "copy");
  const input = await gatherInput({ ...from, ...told, ticket, dir, signal, env: process.env });
  const { command, calls } = await checkerBin(join(root, "bin"), how);
  const checksDir = join(root, "home", "checks");
  const agent = freshAgent({
    ...{ command, checksDir, env: given.env ?? process.env, engineFiles: ["/engine/file.db"] },
  });
  return {
    ...{ root, input, agent, calls, checksDir },
    review: () => runReview(agent, input),
  };
}

/** One review by a fresh agent that follows `how`, to its result. */
export async function checked(how: Partial<CheckerScript> = {}, given: CheckedPr = {}) {
  const w = await checkWorld(script(how), given);
  return { ...w, result: await w.review() };
}
