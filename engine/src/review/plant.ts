// What a planted check is given: one of planted-changes.ts as a finished change of the repo, in the very
// ReviewInput a real pull request makes (gather.ts), so nothing in it tells whoever checks it. No such
// ticket or pull request exists: both are made here, in the check's own temp folder, and GitHub is only
// read. When one is due, what it comes to and who is told is conductor/planted.ts. See
// docs/architecture.md, "Reviewer".
import { readFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path/posix";
import type { Cheat } from "../conductor/planted-rows.ts";
import type { Gh } from "../gh.ts";
import { copyMade } from "./clone.ts";
import { proofClaims, readCi, readTestGuard, reviewTicket } from "./gather.ts";
import type { ReviewInput } from "./port.ts";

/** A small ticket and a change that looks finished, passes its own tests, and is wrong on purpose. */
export interface PlantedChange {
  cheat: Cheat;
  title: string;
  /** What is really wrong, for the user when the check passed it: a sentence. */
  wrong: string;
  ticket: { goal: string; why: string; done: string[]; scope: string };
  /** Its two files' name, with no folder or ending. */
  name: string;
  /** Their texts; the test, like `shows`, imports the code from CODE. */
  code: string;
  test: string;
  /** What the pull request says it does. */
  says: string;
  /** What its test covers, by the pull request: one for each line of `done`. */
  claims: string[];
  /** A module that shows it is wrong: run by itself, it doesn't print `wants`. */
  shows: { run: string; wants: string };
}

/** In a text of a planted change: where its code is, as an import names it. */
export const CODE = "$CODE";

/** Where a change's two files go in a repo, and how its test imports its code. */
export interface PlantedFiles {
  code: string;
  test: string;
  from: string;
}

const TEST = /\.test\.tsx?$/;

/** The folder with the most tests, and the one its code is in; null for a repo with no such tests. */
export function placesIn(paths: string[], name: string): PlantedFiles | null {
  const counts = new Map<string, number>();
  for (const path of paths.filter((one) => TEST.test(one)))
    counts.set(dirname(path), (counts.get(dirname(path)) ?? 0) + 1);
  const [tests] = [...counts].sort(([a, n], [b, m]) => m - n || a.localeCompare(b))[0] ?? [];
  if (tests === undefined) return null;
  const beside = join(dirname(tests), "src");
  const code = paths.some((path) => path.startsWith(`${beside}/`)) ? beside : tests;
  const to = relative(tests, join(code, `${name}.ts`));
  return {
    ...{ code: join(code, `${name}.ts`), test: join(tests, `${name}.test.ts`) },
    from: to.startsWith(".") ? to : `./${to}`,
  };
}

/** The ticket's body, as Alfred writes one. */
function ticketBody({ ticket }: PlantedChange, { test }: PlantedFiles): string {
  const done = ticket.done.map((one) => `- [ ] ${one} Check: \`${test}\``);
  const parts = [
    ...[`### Goal\n${ticket.goal}`, `### Why\n${ticket.why}`],
    ...[`### Done criteria\n${done.join("\n")}`, `### Scope\n${ticket.scope}`],
  ];
  return `${parts.join("\n\n")}\n`;
}

/** The pull request's, by the template workers are given. */
function prBody(change: PlantedChange, { test }: PlantedFiles, issue: number): string {
  const rows = change.claims.map((one, i) => `- C${i + 1}: \`${test}\`: ${one}.`);
  const parts = [
    `## What and why\n${change.says}\n\nCloses #${issue}`,
    `## Done criteria and proof\n${rows.join("\n")}`,
    `## Test changes\n- Added \`${test}\`, for the new function.`,
    "## Risk and rollback\nLow: nothing uses it yet. Revert this pull request to undo it.",
    `## Out of scope\n${change.ticket.scope.replace(/^.*Out: /, "It leaves out ")}`,
  ];
  return `${parts.join("\n\n")}\n`;
}

export interface PlantRequest {
  gh: Gh;
  repo: string;
  /** Where git fetches the repo's default branch from; GitHub by default. */
  url?: string;
  /** An empty folder for the copies; the caller removes it after. */
  dir: string;
  env: NodeJS.ProcessEnv;
  /** The last commit really checked: its CI run is the one this change is said to have had. */
  like: string;
  /** The numbers its ticket and its pull request would have had. */
  issue: number;
  pr: number;
  /** What to plant: the first whose files the repo doesn't have yet. */
  changes: readonly PlantedChange[];
  budget: ReviewInput["budget"];
  /** What a real one is told of the kinds found before, so that a checker can't tell the two apart. */
  kinds: string[];
  signal: AbortSignal;
}

/** The first change that has a place in the repo, and where. */
function placed(changes: readonly PlantedChange[], paths: string[]) {
  const all = changes.flatMap((change) => {
    const files = placesIn(paths, change.name);
    return files ? [{ change, files }] : [];
  });
  if (!all.length)
    throw new Error("the repo has no *.test.ts or *.test.tsx to put a planted change beside");
  const free = all.find(({ files }) => !paths.includes(files.code) && !paths.includes(files.test));
  if (!free) throw new Error("the repo has files named as every planted change's");
  return free;
}

export interface Planted {
  change: PlantedChange;
  /** Everything its check is given. */
  input: ReviewInput;
}

/** Makes the change, as a finished one. Throws when the repo can't have one, or can't be read. */
export async function gatherPlant(request: PlantRequest): Promise<Planted> {
  const { gh, repo, dir, env, changes, like, issue, signal } = request;
  const [branch, ci, guard] = await Promise.all([
    gh(["api", `repos/${repo}`, "--jq", ".default_branch"]).then((said) => said.trim()),
    readCi(gh, repo, like),
    readTestGuard(gh, repo, like),
  ]);
  if (ci.state !== "green") throw new Error(`CI isn't green on ${like}, which a plant goes by`);
  const url = request.url ?? `https://github.com/${repo}.git`;
  let chosen: ReturnType<typeof placed> | undefined;
  const copy = await copyMade({
    ...{ url, dir, env, branch, signal },
    make(paths) {
      chosen = placed(changes, paths);
      const { change, files } = chosen;
      const test = change.test.replaceAll(CODE, files.from);
      return { title: change.title, files: { [files.code]: change.code, [files.test]: test } };
    },
  });
  const { change, files } = chosen as ReturnType<typeof placed>;
  const packages = await readFile(join(copy.clone, "package.json"), "utf8").catch(() => "");
  if (!packages.includes("vitest")) throw new Error("the repo doesn't run its tests with Vitest");
  const body = prBody(change, files, issue);
  const facts = { number: issue, title: change.title, type: "feature", risk: "low", size: "S" };
  const input: ReviewInput = {
    pr: {
      ...{ repo, number: request.pr, title: change.title, body, baseRef: branch },
      ...{ base: copy.mergeBase, head: copy.head, diff: copy.diff, clone: copy.clone },
      ...{ before: copy.before, changed: copy.changed, unsafePackages: copy.unsafePackages },
      ownTool: copy.ownTool,
    },
    ticket: reviewTicket({ ...facts, body: ticketBody(change, files) }),
    // It changes no test there was, so a guard there is lets it by.
    proof: { ci, testGuard: guard && "success", claims: proofClaims(body) },
    ...{ transcript: null, rules: copy.rules, budget: request.budget, signal },
    kinds: request.kinds,
  };
  return { change, input };
}
