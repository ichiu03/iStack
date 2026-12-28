// A fake GitHub for reviewer tests: one pull request with its ticket, CI runs, statuses and
// comments, and the `gh` calls the reviewer makes against it. Repo-scoped commands must end
// `-R <repo>`; `gh api` (which has no `-R`) must name the repo in its path.
import type { Gh } from "../engine/src/gh.ts";

export interface FakeJob {
  databaseId: number;
  name: string;
  conclusion: string | null;
  steps: { number: number; name: string; conclusion: string | null }[];
}

export interface FakeRun {
  databaseId: number;
  headSha: string;
  status: string;
  conclusion: string | null;
  createdAt: string;
  jobs: FakeJob[];
}

export interface FakeComment {
  id: number;
  body: string;
  user: { login: string };
}

export interface FakePrWorld {
  repo: string;
  /** gh's own login. */
  me: string;
  /** The repo's default branch; `main` when unset. */
  defaultBranch?: string;
  pr: {
    number: number;
    title: string;
    body: string;
    baseRefName: string;
    baseRefOid: string;
    headRefOid: string;
    state: string;
  };
  issues: { number: number; title: string; body: string; labels: { name: string }[] }[];
  runs: FakeRun[];
  statuses: { sha: string; context: string; state: string }[];
  comments: FakeComment[];
  /** Each job's log, by the job's id. */
  logs?: Record<string, string>;
  /** gh from before `--allow-escape-sequences`: it knows no such flag, and prints any log. */
  oldGh?: boolean;
}

const json = (value: unknown) => JSON.stringify(value);

const flag = (args: string[], name: string) => args[args.indexOf(name) + 1];

function viewIssue(world: FakePrWorld, id: string): string {
  const found = world.issues.find((one) => one.number === Number(id));
  if (!found) throw new Error(`GraphQL: Could not resolve to an issue with the number of ${id}.`);
  return json(found);
}

function viewRun(world: FakePrWorld, id: string): string | undefined {
  const run = world.runs.find((one) => one.databaseId === Number(id));
  return run && json({ jobs: run.jobs });
}

/** Answers for `gh <noun> <verb> <id> ...`, by "noun verb"; undefined is an unexpected call. */
const COMMANDS: Record<
  string,
  (world: FakePrWorld, id: string, args: string[]) => string | undefined
> = {
  "pr view": (world, id) => (Number(id) === world.pr.number ? json(world.pr) : undefined),
  "issue view": viewIssue,
  "run list": (world, _id, args) =>
    flag(args, "--workflow") === "ci.yml"
      ? json(world.runs.filter((run) => run.headSha === flag(args, "--commit")))
      : undefined,
  "run view": viewRun,
};

function repoCommand(world: FakePrWorld, args: string[]): string {
  const [noun, verb, id = ""] = args;
  const answer = COMMANDS[`${noun} ${verb}`]?.(world, id, args);
  if (answer === undefined) throw new Error(`unexpected gh call: gh ${args.join(" ")}`);
  return answer;
}

function editComment(world: FakePrWorld, id: number, body: string): string {
  const found = world.comments.find((one) => one.id === id);
  if (!found) throw new Error(`HTTP 404: comment ${id} not found`);
  if (found.user.login !== world.me) throw new Error("HTTP 403: not the author");
  found.body = body;
  return json(found);
}

function addComment(world: FakePrWorld, body: string): string {
  const made = { id: 1000 + world.comments.length, body, user: { login: world.me } };
  world.comments.push(made);
  return json(made);
}

const RAW = "--allow-escape-sequences";

/** A job's log, refused as gh words it (2.103.2 with no flag, 2.89.0 with it). */
function readLog(world: FakePrWorld, id: string, args: string[]): string {
  const log = world.logs?.[id];
  const raw = args.includes(RAW);
  if (world.oldGh && raw) throw new Error(`unknown flag: ${RAW}`);
  if (log === undefined) throw new Error("gh: Gone (HTTP 410)");
  if (!world.oldGh && !raw && log.includes("\u001b"))
    throw new Error(`the response contains terminal escape sequences; pass ${RAW}`);
  return log;
}

/** Answers for `gh api`, by "METHOD path-pattern" within the repo. */
const API: [
  string,
  RegExp,
  (world: FakePrWorld, match: RegExpExecArray, body: string, args: string[]) => string,
][] = [
  [
    "GET",
    /^commits\/([0-9a-f]{40})\/status$/,
    (world, [, sha]) => json({ statuses: world.statuses.filter((one) => one.sha === sha) }),
  ],
  [
    "GET",
    /^actions\/jobs\/(\d+)\/logs$/,
    (world, [, id = ""], _body, args) => readLog(world, id, args),
  ],
  ["GET", /^issues\/(\d+)\/comments$/, (world) => json([world.comments])],
  ["POST", /^issues\/(\d+)\/comments$/, (world, _match, body) => addComment(world, body)],
  [
    "PATCH",
    /^issues\/comments\/(\d+)$/,
    (world, [, id], body) => editComment(world, Number(id), body),
  ],
];

/** `gh api repos/<repo> --jq .default_branch`, the one repo field read. */
function repoField(world: FakePrWorld, args: string[]): string {
  if (flag(args, "--jq") !== ".default_branch")
    throw new Error(`unexpected gh call: gh ${args.join(" ")}`);
  return world.defaultBranch ?? "main";
}

function apiCall(world: FakePrWorld, args: string[]): string {
  const path = args.find((arg) => arg === "user" || arg.startsWith("repos/")) ?? "";
  if (path === "user") return world.me;
  if (path === `repos/${world.repo}`) return repoField(world, args);
  const prefix = `repos/${world.repo}/`;
  if (!path.startsWith(prefix)) throw new Error(`gh api path not in ${world.repo}: ${path}`);
  const method = args.includes("--method") ? flag(args, "--method") : "GET";
  const body = args.find((arg) => arg.startsWith("body="))?.slice(5) ?? "";
  for (const [verb, pattern, answer] of API) {
    const match = pattern.exec(path.slice(prefix.length));
    if (verb === method && match) return answer(world, match, body, args);
  }
  throw new Error(`unexpected gh call: gh ${args.join(" ")}`);
}

/** gh against `world`, recording every call in `calls`. */
export function fakePrGh(world: FakePrWorld, calls: string[][] = []): Gh {
  return async (args) => {
    calls.push(args);
    if (args[0] === "api") return apiCall(world, args);
    if (args.slice(-2).join(" ") !== `-R ${world.repo}`) {
      throw new Error(`gh call without -R ${world.repo} last: gh ${args.join(" ")}`);
    }
    return repoCommand(world, args.slice(0, -2));
  };
}

/** gh calls that write to GitHub: anything but a read. */
export const writes = (calls: string[][]) =>
  calls.filter((args) => args.includes("--method") && args[args.indexOf("--method") + 1] !== "GET");

/** Ticket #3's body, as the issue form writes it: two done criteria, the second on two lines. */
export const TICKET_BODY = [
  "### Type\nfeature",
  "### Goal\nadd() returns the sum.",
  "### Why\nCallers need sums.",
  "### Done criteria\n<!-- a comment -->\n- [ ] add(1, 2) is 3. Check: unit test\n- [x] The README mentions add.\n  Check: README.md",
  "### Scope\nIn: add. Out: subtract.",
  "### Risk\nlow",
].join("\n\n");

/**
 * PR #7 of `repo` at `head` (base `main`), closing ticket #3 (size S, risk low), with CI's run
 * green and `test-guard` passing on that head, and no comments.
 */
export function prWorld(
  repo: string,
  head: string,
  overrides: Partial<FakePrWorld> = {},
): FakePrWorld {
  return {
    repo,
    me: "istack-user",
    pr: {
      ...{ number: 7, title: "Add add()", baseRefName: "main", baseRefOid: "b".repeat(40) },
      ...{
        body: "## What and why\nCloses #3\n\n## Test changes\nNone",
        headRefOid: head,
        state: "OPEN",
      },
    },
    issues: [
      {
        ...{ number: 3, title: "Add add()", body: TICKET_BODY },
        labels: [{ name: "size:S" }, { name: "risk:low" }, { name: "type:feature" }],
      },
    ],
    runs: [
      {
        ...{ databaseId: 42, headSha: head, status: "completed", conclusion: "success" },
        createdAt: "2026-12-17T10:00:00Z",
        jobs: [{ databaseId: 1, name: "check", conclusion: "success", steps: [] }],
      },
    ],
    statuses: [{ sha: head, context: "test-guard", state: "success" }],
    comments: [],
    ...overrides,
  };
}

/** The world's CI run, to change in a test. */
export function ciRun(world: FakePrWorld): FakeRun {
  const [run] = world.runs;
  if (!run) throw new Error("this world has no CI run");
  return run;
}
