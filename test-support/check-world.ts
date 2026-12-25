// The fresh agent in tests, on a small program with two versions: `greet.mjs`, which the pull request
// adds. A pretend claude (fake-checker.ts) really runs it; GitHub is a fake over a local repository.
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CheckAnswer, CheckFinding, CheckPlan } from "../engine/src/review/check-answer.ts";
import { freshAgent } from "../engine/src/review/fresh-agent.ts";
import { gatherInput } from "../engine/src/review/gather.ts";
import { runReview } from "../engine/src/review/port.ts";
import { type CheckerScript, checkerBin } from "./fake-checker.ts";
import { fakePrGh, prWorld } from "./github-pr-fake.ts";
import { originWithPr, REPO } from "./review-fixtures.ts";

/** The agent's own check program; its text must never reach whoever wrote the change. */
export const CHECK_CODE = `import { spawnSync } from "node:child_process";
const [, , version, check] = process.argv;
const wantedOfAda = ["Hello,", "Ada!"].join(" ");
const names = check === "K1" ? ["Ada"] : [];
const ran = spawnSync("node", [\`\${version}/greet.mjs\`, ...names], { encoding: "utf8" });
console.log(ran.stdout || ran.stderr);
if (ran.stdout.trim() !== (names[0] ? wantedOfAda : "Hello!")) process.exit(1);
`;

const GREETING = { file: "greets.mjs", before: "fails" as const };
export const PLAN: CheckPlan = {
  checks: [
    { id: "K1", criterion: "C1", what: "Greet Ada by name.", expect: "Hello, Ada!", ...GREETING },
    { id: "K2", criterion: "C2", what: "Greet nobody.", expect: "Hello!", ...GREETING },
  ],
  files: [{ name: "greets.mjs", text: CHECK_CODE }],
};

export const GREETS = `const [, , name] = process.argv;
console.log(name ? \`Hello, \${name}!\` : "Hello!");
`;

const DID = { did: "Ran it.", happened: "It greeted.", expected: "A greeting." };
export const ADA = "node after/greet.mjs Ada";

/** The engine's command for a check, as the pretend claude is told it (fake-checker.ts). */
export const checkRun = (id: string, version: "before" | "after", file = "greets.mjs") =>
  `node --disable-sigusr1 $GIVEN/alone.mjs $GIVEN/checks/${file} $WORK/${version} ${id}`;
/** Runs a check on both versions. */
export const both = (id: string, file?: string) => [
  { run: checkRun(id, "before", file) },
  { run: checkRun(id, "after", file) },
];

/** What an agent that ran both and found all well answers. */
export const PASS: CheckAnswer = {
  verdict: "PASS",
  criteria: [
    { id: "C1", status: "met", ...DID },
    { id: "C2", status: "met", ...DID },
  ],
  ...{ findings: [], planted: [], summary: "Both greetings work." },
};

/** That answer, but for `over`. */
export const said = (over: Partial<CheckAnswer>): CheckAnswer => ({ ...PASS, ...over });
/** A problem it says it found, but for `over`. */
export const problem = (over: Partial<CheckFinding>): CheckFinding => ({
  ...{ file: "greet.mjs", line: 1, severity: "major", title: "It is wrong", category: "wrong" },
  ...{ did: "Ran it.", happened: "It went wrong.", expected: "It greets.", ...over },
});

/** The commands that show it, and one more a user would give. */
export const RUNS = [...both("K1"), ...both("K2"), { run: ADA }];

export const script = (over: Partial<CheckerScript> = {}): CheckerScript => ({
  ...{ plan: PLAN, acts: RUNS, answer: PASS, ...over },
});

export interface CheckedPr {
  /** The pull request's files. */
  files?: Record<string, string>;
  body?: string;
  risk?: string;
  /** What else its ticket says, by its title, its `type:` label or its whole text. */
  ticket?: { title?: string; type?: string; body?: string };
  /** What iStack kept of the ticket's runs, `<proof>/<file>` each. */
  kept?: string[];
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  /** The engine's home, in the test's own folder. */
  home?: string;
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
    kinds: [],
  };
  const ticket = { ...TICKET, risk: given.risk ?? "low", ...given.ticket };
  const dir = join(root, "copy");
  const input = await gatherInput({
    ...from,
    ...told,
    ticket,
    dir,
    signal,
    env: process.env,
    kept: given.kept,
  });
  const { command, calls } = await checkerBin(join(root, "bin"), how);
  const checksDir = join(root, given.home ?? "home", "checks");
  const agent = freshAgent({
    ...{ command, checksDir, env: given.env ?? process.env, engineFiles: ["/engine/file.db"] },
  });
  return {
    ...{ root, input, agent, calls, checksDir },
    review: () => runReview(agent, input),
  };
}

/** Puts these files in the two versions that a review was given. */
export async function writeVersions(
  { before, clone }: { before?: string; clone?: string | null },
  ...[old, now]: [Record<string, string>, Record<string, string>]
): Promise<void> {
  for (const [dir, files] of [
    [before, old],
    [clone, now],
  ] as const)
    for (const [name, text] of Object.entries(files)) {
      await mkdir(join(dir ?? "", name, ".."), { recursive: true });
      await writeFile(join(dir ?? "", name), text);
    }
}

/** One review by a fresh agent that follows `how`, to its result. */
export async function checked(how: Partial<CheckerScript> = {}, given: CheckedPr = {}) {
  const w = await checkWorld(script(how), given);
  return { ...w, result: await w.review() };
}
