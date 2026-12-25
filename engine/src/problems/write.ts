// Alfred writing one draft: what GitHub has now, one run of claude that can only read, and one more when
// his answer fails the checks, all within the draft's own small budget.

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { foldersOf } from "../alfred/alfred.ts";
import type { Spent } from "../alfred/by-itself.ts";
import { dryRun, type FilingRun } from "../alfred/filing.ts";
import { readBase } from "../alfred/issues.ts";
import { orSay, Shown } from "../alfred/words.ts";
import type { RoleTerms } from "../api.ts";
import { workerEnv } from "../conductor/claude-worker.ts";
import { needsYes } from "../conductor/handed-in.ts";
import { forRepo, ghPath } from "../gh.ts";
import { askClaude } from "../review/claude.ts";
import { copyBranch, tipOf } from "../review/clone.ts";
import { parseGoal } from "../review/markdown.ts";
import { plain } from "../review/plain.ts";
import type { AdapterAnswer } from "../review/port.ts";
import { DRAFT_SCHEMA, readWritten, type Written } from "./draft.ts";
import { brief, type Other, system } from "./prompt.ts";
import { asRequest } from "./request.ts";
import type { Problem } from "./rows.ts";

/** The most open tickets he is shown, the newest. */
const MOST_OPEN = 200;
/** An answer that fails the checks goes back to him once. */
const TRIES = 2;

type Ask = Parameters<typeof askClaude>[0];

export interface WriteDeps {
  repo: string;
  url: string;
  command?: string | undefined;
  engineFiles: string[];
  /** What he runs on (roles.ts). */
  terms: RoleTerms;
  /** Runs `ask`, and counts what it says it has cost so far. */
  paid: (ask: (spent: Spent) => Promise<AdapterAnswer>) => Promise<unknown>;
}

/** What he is told besides the problem. */
interface Around {
  /** The title of the ticket it came from. */
  from: string;
  /** The problems it could repeat. */
  earlier: Problem[];
}

async function openTickets({ repo }: WriteDeps, { gh, signal }: FilingRun): Promise<Other[]> {
  const args = ["issue", "list", "--state", "open", "--limit", String(MOST_OPEN)];
  const text = await orSay(
    "The open tickets couldn't be read from GitHub. Is this Mac online, and gh signed in?",
    forRepo(gh, repo)([...args, "--json", "number,title,body"], signal),
  );
  const issues = JSON.parse(text) as { number: number; title: string; body: string }[];
  return issues.map(({ number, title, body }) => ({
    ...{ name: `#${number}`, title: plain(title), text: plain(parseGoal(body) || body) },
  }));
}

/** What he works from: the repo's files, and the ticket to change or what the problem may repeat. */
async function gather(problem: Problem, { earlier }: Around, deps: WriteDeps, run: FilingRun) {
  const { dir, env, signal } = run;
  const place = { url: deps.url, dir, env: { ...env, PATH: ghPath(env.PATH) }, signal };
  const clone = await orSay(
    "Alfred couldn't read the repo from GitHub. Is this Mac online, and gh signed in?",
    tipOf(place).then(({ branch }) => copyBranch({ ...place, branch })),
  );
  if (problem.n === 0) {
    const base = await readBase(deps.repo, problem.number, run);
    return { clone, base, others: [], names: new Map<string, number | string>() };
  }
  // A part its agent left for the user is on its own ticket, and still not done by it.
  const own = needsYes(problem.said.title) ? `#${problem.number}` : null;
  const tickets = (await openTickets(deps, run)).filter(({ name }) => name !== own);
  const problems = earlier.map(({ said }, i) => ({
    ...{ name: `P${i + 1}`, title: said.title, text: plain(said.body) },
  }));
  const names = new Map<string, number | string>([
    ...tickets.map(({ name }) => [name, Number(name.slice(1))] as const),
    ...earlier.map(({ id }, i) => [`P${i + 1}`, id] as const),
  ]);
  return { clone, base: null, others: [...tickets, ...problems], names };
}

export type Draftable = Exclude<Written, { wrong: string }> & { base: Problem["base"] };

/** One draft of `problem`, checked as filing will check it. */
export async function writeDraft(
  problem: Problem,
  around: Around,
  deps: WriteDeps,
  run: FilingRun,
): Promise<Draftable> {
  const { clone, base, others, names } = await gather(problem, around, deps, run);
  const cwd = join(run.dir, "desk"); // empty: nothing there loads as instructions
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  const folders = foldersOf(run.dir, clone);
  const told = { base, from: around.from, others };
  const ask = (spent: Spent, wrong: string | null): Ask => ({
    ...{ command: deps.command, cwd, spent, engineFiles: deps.engineFiles, clone },
    ...{ signal: run.signal, started: run.started, env: workerEnv(run.env) },
    ...{ ...deps.terms, schema: DRAFT_SCHEMA },
    ...{ system: system(run.rules, base !== null), stdin: brief(problem, clone, told, wrong) },
  });
  let wrong: string | null = null;
  for (let tries = 1; tries <= TRIES; tries++) {
    const asked = wrong;
    const raw = await deps.paid((spent) => askClaude(ask(spent, asked)));
    const written = readWritten(raw, { base, folders, others: names });
    if (!("draft" in written) && !("wrong" in written)) return { ...written, base };
    wrong =
      "wrong" in written
        ? written.wrong
        : await dryRun(asRequest({ ...problem, draft: written.draft, base }), folders, run);
    if (wrong === null) return { ...(written as Exclude<Written, { wrong: string }>), base };
  }
  throw new Shown("what he wrote didn't pass the checks");
}
