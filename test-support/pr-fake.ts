// A fake GitHub for the done check: one PR, the issues it may close, CI's runs and jobs, the head's
// statuses, the PR's comments, the head's files and CI's e2e-results artifact, answering the `gh`
// calls `engine/src/review/facts.ts` makes. Every gh command but `api` must end `-R <repo>`, and
// every `api` endpoint must start `repos/<repo>/`, so a call that names another repo fails.
// Run as a command (see prFakeBin), it answers from a world file read on every call.
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Job, Run } from "../ci/proof-comment.ts";
import type { Gh } from "../engine/src/gh.ts";
import type { CommitStatus, IssueComment } from "../engine/src/review/facts.ts";
import { Switches } from "./github-switches.ts";

export const PR_REPO = "owner/repo";
export const HEAD = "a".repeat(40);

export interface PrWorld {
  repo: string;
  /** `merge` is what `gh pr view` says of merging it, for a test that has that read (merges.ts). */
  pr: {
    number: number;
    title: string;
    body: string;
    headRefOid: string;
    closes: string[];
    merge?: object;
  };
  issues: { number: number; title: string; body: string }[];
  runs: Run[];
  jobs: Record<string, Job[]>;
  statuses: CommitStatus[];
  comments: IssueComment[];
  files: string[];
  /** What package.json says on the default branch, and in the PR's version; left out, GitHub has none there. */
  mainPackageJson?: string;
  packageJson?: string;
  artifact: { id: number; files: string[]; size_in_bytes?: number } | null;
  /** The files the PR changes, as GitHub lists them; its README when left out. */
  changed?: object[];
  /** What GitHub says of its checks, where it isn't that all are on (github-switches.ts). */
  switches?: Partial<Pick<Switches, "required" | "workflows">>;
}

export const TICKET_BODY = `### Type
feature

### Goal
The thing works.

### Done criteria
- [ ] The engine answers. Check: \`engine/test/answer.test.ts\`
- [ ] The window shows it. Check: an e2e test with a screenshot

### Scope
In: everything.
`;

export const PR_BODY = `## What and why
Closes #7.

## Done criteria and proof
- C1 The engine answers: \`engine/test/answer.test.ts\` failed before, passes now.
- C2 The window shows it: \`e2e/answer.spec.ts\`, screenshot \`answer.png\`.

## Test changes
- Added \`engine/test/answer.test.ts\`.
`;

const step = (number: number, name: string) => ({
  number,
  name,
  status: "completed",
  conclusion: "success",
});

/** A green PR: CI and the guard pass on the head, both criteria have proof, the comment is current. */
export function greenWorld(repo = PR_REPO): PrWorld {
  const run: Run = {
    id: 900,
    event: "pull_request",
    path: ".github/workflows/ci.yml",
    head_sha: HEAD,
    run_attempt: 1,
    status: "completed",
    conclusion: "success",
    head_repository: { full_name: repo },
  };
  const steps = [step(8, "Run pnpm test"), step(10, "Run xvfb-run --auto-servernum pnpm e2e")];
  return {
    repo,
    mainPackageJson: '{"name":"istack"}',
    pr: {
      number: 5,
      title: "Make it work",
      body: PR_BODY,
      headRefOid: HEAD,
      closes: [`${repo}#7`],
    },
    issues: [{ number: 7, title: "Make the thing work", body: TICKET_BODY }],
    runs: [run],
    jobs: { 900: [{ id: 31, name: "check", status: "completed", conclusion: "success", steps }] },
    statuses: [
      {
        context: "test-guard",
        state: "success",
        description: "No existing tests or checks changed.",
        target_url: `https://github.com/${repo}/actions/runs/901`,
      },
    ],
    comments: [
      {
        id: 41,
        user: { login: "github-actions[bot]" },
        body: `<!-- istack:ci-proof -->\n## Proof from CI\n\n[CI run 900](x) (attempt 1) on \`${HEAD.slice(0, 7)}\`: **success**.`,
      },
    ],
    files: ["engine/test/answer.test.ts", "e2e/answer.spec.ts", "README.md"],
    artifact: { id: 77, files: ["answer-shows/answer.png", "answer-shows/trace.zip"] },
  };
}

function closing(world: PrWorld) {
  return world.pr.closes.map((ref) => {
    const [repo = "", number = ""] = ref.split("#");
    const [login, name] = repo.split("/");
    return { number: Number(number), repository: { name, owner: { login } } };
  });
}

/** The endpoints answered, each with its answer from the world and the endpoint's match. */
const README = { filename: "README.md", status: "modified", patch: "+ x" };

const ENDPOINTS: [RegExp, (world: PrWorld, match: RegExpExecArray) => unknown][] = [
  [
    /^actions\/runs\?head_sha=(\w+)/,
    (world, match) => ({ workflow_runs: world.runs.filter((run) => run.head_sha === match[1]) }),
  ],
  [/^actions\/runs\/(\d+)\/jobs/, (world, match) => ({ jobs: world.jobs[match[1] ?? ""] ?? [] })],
  [
    /^actions\/runs\/\d+\/artifacts/,
    ({ artifact }) => ({
      artifacts: artifact
        ? [{ size_in_bytes: 1000, ...artifact, name: "e2e-results", expired: false }]
        : [],
    }),
  ],
  [/^commits\/\w+\/status$/, (world) => ({ statuses: world.statuses })],
  [/^issues\/\d+\/comments/, (world) => [world.comments]],
  // What the PR changes, and that its base has gained nothing since (conductor/latest.ts).
  [/^pulls\/\d+\/files/, (world) => [world.changed ?? [README]]],
  [
    /^compare\/\w+\.\.\.main$/,
    () => ({
      ...{ ahead_by: 0, behind_by: 0, total_commits: 0, commits: [] },
      merge_base_commit: { sha: "b".repeat(40) },
    }),
  ],
  [
    /^contents\/package\.json(\?ref=refs\/pull\/\d+\/head)?$/,
    ({ mainPackageJson, packageJson }, [, pull]) => {
      const text = pull ? packageJson : mainPackageJson;
      if (text === undefined) throw new Error("gh: Not Found (HTTP 404)");
      return { content: Buffer.from(text).toString("base64"), encoding: "base64" };
    },
  ],
  [
    /^git\/trees\/\w+\?recursive=1$/,
    (world) => ({ tree: world.files.map((path) => ({ path, type: "blob" })), truncated: false }),
  ],
];

/** The answer to `gh api repos/<repo>/<endpoint>`. */
function api(world: PrWorld, endpoint: string): unknown {
  const said = Object.assign(new Switches(world.repo), world.switches).answer(endpoint);
  if (said !== undefined) return said;
  for (const [pattern, answer] of ENDPOINTS) {
    const match = pattern.exec(endpoint);
    if (match) return answer(world, match);
  }
  throw new Error(`unexpected gh api endpoint: ${endpoint}`);
}

/** What every screenshot in the artifact shows: a blue bar over two lines, 240 by 135. */
const PICTURE = Buffer.from(
  [
    "iVBORw0KGgoAAAANSUhEUgAAAPAAAACHCAIAAACnEEO8AAABT0lEQVR42u3bMQ0AIAxFQYw0CMAMshHDwMyECZbCJa",
    "egeeNvaX3AM4oTIGgQNAgaBI2gQdAgaBA0CBpBg6BB0CBoEDSCBkGDoEHQIGgEDYIGQcOloOfa8AxBI2gQNAgaBI2g",
    "QdAgaBA0CBpBg6BB0CBoEDSCBkGDoEHQIGgEDYIGQYOg4X7QEZW8BC1oQQsaQQsaQQsaQQta0IIWtKAFjaAFjaAFja",
    "AFLWhBC1rQgkbQ1nYgaAQNggZBg6BB0AgaBA2CBkGDoBE0CBoEDYIGQSNoEDQkDNpb3rffe4IWNIIWNIIWtKAFLWhB",
    "C1rQghY0ghY0gha0oAUtaEEjaEELGkELGms7BA2CBkGDoEHQCBoEDYIGQYOgETQIGgQNggZBI2gQNAgaBA2CRtAgaB",
    "A0CBpBg6BB0CBoEDSCBkGDoEHQIGgEDYIGQYOgQdAIGhI6gP47xYu9DZ0AAAAASUVORK5CYII=",
  ].join(""),
  "base64",
);

async function download(world: PrWorld, args: string[]): Promise<string> {
  const dir = args[args.indexOf("-D") + 1] ?? "";
  for (const file of world.artifact?.files ?? []) {
    await mkdir(dirname(join(dir, file)), { recursive: true });
    await writeFile(join(dir, file), file.endsWith(".png") ? PICTURE : "");
  }
  return "";
}

function view(world: PrWorld, kind: string, number: number): unknown {
  if (kind === "pr" && number === world.pr.number) {
    const { merge, ...pr } = world.pr;
    return { ...pr, closingIssuesReferences: closing(world), ...merge };
  }
  const found = kind === "issue" && world.issues.find((one) => one.number === number);
  if (found) return found;
  throw new Error(
    `GraphQL: Could not resolve to an issue or pull request with the number of ${number}.`,
  );
}

/** `gh api <endpoint>`, refused unless the endpoint names the world's repo. */
function answerApi(world: PrWorld, args: string[]): string {
  if (args.join(" ") === `api repos/${world.repo} --jq .default_branch`) return "main\n";
  const endpoint = args.at(-1) ?? "";
  const prefix = `repos/${world.repo}/`;
  if (!endpoint.startsWith(prefix)) throw new Error(`gh api on another repo: ${endpoint}`);
  return JSON.stringify(api(world, endpoint.slice(prefix.length)));
}

/** Any other gh command, refused unless it ends `-R <repo>`. */
async function answerCommand(world: PrWorld, args: string[]): Promise<string> {
  if (args.slice(-2).join(" ") !== `-R ${world.repo}`) {
    throw new Error(`gh call without -R ${world.repo} last: gh ${args.join(" ")}`);
  }
  if (args[0] === "run" && args[1] === "download") return download(world, args);
  if (args[1] !== "view") throw new Error(`unexpected gh call: ${args.join(" ")}`);
  return JSON.stringify(view(world, args[0] ?? "", Number(args[2])));
}

/** gh answering from `world()`, read on every call. */
export function prFakeGh(world: () => PrWorld): Gh {
  return async (args) =>
    args[0] === "api" ? answerApi(world(), args) : answerCommand(world(), args);
}

/** Puts this fake as `gh` in `bin`, answering from the world in `worldFile`. */
export async function prFakeBin(bin: string, worldFile: string, world: PrWorld): Promise<void> {
  const command = [process.execPath, import.meta.filename, worldFile].map((a) => JSON.stringify(a));
  await mkdir(bin, { recursive: true });
  await writeFile(worldFile, JSON.stringify(world));
  // Node's compile cache spares each call stripping the TypeScript again, as vitest.config.ts does.
  const cache = JSON.stringify(join(tmpdir(), "istack-test-compile-cache"));
  const script = `#!/bin/sh\nNODE_COMPILE_CACHE=${cache} exec ${command.join(" ")} "$@"\n`;
  await writeFile(join(bin, "gh"), script, { mode: 0o755 });
}

if (import.meta.main) {
  const [worldFile = "", ...args] = process.argv.slice(2);
  const world = () => JSON.parse(readFileSync(worldFile, "utf8")) as PrWorld;
  prFakeGh(world)(args).then(
    (out) => process.stdout.write(out),
    (error: Error) => {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    },
  );
}
