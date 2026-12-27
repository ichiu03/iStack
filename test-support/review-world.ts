// The conductor's review flow in tests, with nothing real: a GitHub whose PRs are branches of a local
// bare repo (runWorld's origin), with CI results, statuses and comments; a worker that commits and
// pushes without a model; reviewers that answer what a test says; and an engine with its Runner and
// Reviews over them. Any gh call it doesn't know throws, so a label, status, review or merge fails.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import {
  type ApprovalQueue,
  type Board,
  type EvidencePage,
  ROUTES,
  type Runs,
} from "../engine/src/api.ts";
import { claudeCode } from "../engine/src/conductor/claude-adapter.ts";
import { Reviews } from "../engine/src/conductor/reviews.ts";
import { Runner } from "../engine/src/conductor/run.ts";
import { openStore, type TicketStore } from "../engine/src/conductor/store.ts";
import type { WorkerAdapter, WorkerContext, WorkerRun } from "../engine/src/conductor/worker.ts";
import type { Gh } from "../engine/src/gh.ts";
import type { AdapterAnswer, Reviewer, ReviewInput } from "../engine/src/review/port.ts";
import type { ReviewerOutput } from "../engine/src/review/result.ts";
import { startEngine } from "../engine/src/server.ts";
import { FAKE_REPO, issue, world } from "./github-fake.ts";
import {
  DOCS_TICKET,
  FAKE_LOGIN,
  fakeRunGh,
  REGISTRY,
  type RunIssue,
  runWorld,
} from "./worker-fake.ts";

/** The ticket every test works on, and the PR its run opens. */
export const TICKET = 7;
export const PR = 107;
/** What GitHub calls what git says became of a file. */
const STATUS: Record<string, string> = { A: "added", M: "modified", D: "removed" };
export const BRANCH = `istack/${TICKET}/claude-code/1`;

export const TICKET_BODY = `### Goal
The docs say what it does.

### Why
People ask.

### Done criteria
- [ ] The page explains it. Check: \`pnpm test\`

### Scope
In: the page.
`;

/** A body whose one proof row names a CI step that passes. */
export const PR_BODY = `## What and why
Closes #${TICKET}

## Done criteria and proof
- C1 \`pnpm test\` covers it.

## Test changes
None
`;

/** `missing`: GitHub started none. `unstarted`: it ended the job before its first step. */
type Ci = "green" | "red" | "pending" | "cancelled" | "missing" | "unstarted";

interface Comment {
  id: number;
  body: string;
  user: { login: string };
}

const CONCLUSION = {
  ...{ green: "success", red: "failure", pending: null, cancelled: "cancelled" },
  ...{ missing: null, unstarted: "failure" },
};

/** GitHub, as far as a review looks: one PR's state (107's), CI per commit, its comments. */
export class ReviewGithub {
  readonly origin: string;
  readonly ticket: number;
  readonly number: number;
  readonly branch: string;
  issue: RunIssue;
  pr = { title: "Explain it", body: PR_BODY, state: "OPEN", mergeable: "MERGEABLE" };
  /** CI's result for a commit; `ci` for one not named. */
  ci: Ci = "green";
  /** Whether CI's proof comment is on the PR. */
  proofPosted = true;
  readonly ciOf = new Map<string, Ci>();
  /** What the reviews and the conductor wrote; CI's own proof comment is made per head. */
  readonly comments: Comment[] = [];
  /** test-guard's status, as the review watch reads it. */
  guard: { state: string; description: string } | null = {
    ...{ state: "success", description: "No existing tests or checks changed." },
  };
  /** When CI ended, and when anything last happened on the pull request; left out until a test says. */
  ended?: string;
  touched?: string;
  readonly calls: string[][] = [];
  /** The labels on the PR, and who put each on, as its events say. */
  labels: { name: string; by: string }[] = [];
  /** Throws for a call it wants to fail. */
  fail: (args: string[]) => void = () => {};
  /** Runs after GitHub has answered a fix run's last look at the PR, before its push. */
  afterView: () => Promise<unknown> = async () => {};
  readonly #runs: Gh;
  #head = "";
  /** Where `main` was as the PR was first asked for. */
  #opened = "";

  constructor(origin: string, prsFile: string, ticket = TICKET) {
    this.origin = origin;
    this.ticket = ticket;
    this.number = ticket + 100;
    this.branch = `istack/${ticket}/claude-code/1`;
    this.issue = issue(ticket, DOCS_TICKET);
    this.pr.body = PR_BODY.replace(`#${TICKET}`, `#${ticket}`);
    this.#runs = fakeRunGh(() => world(this.issue), prsFile);
  }

  git(...args: string[]): string {
    // Who runs the tests may have git name them as the committer: here that is who GitHub says it is.
    const env = { ...process.env, GIT_COMMITTER_NAME: undefined };
    return execFileSync("git", ["-C", this.origin, ...args], { encoding: "utf8", env }).trim();
  }

  /** The PR branch's commit (the last one known once the branch is gone), also as its pull ref. */
  get head(): string {
    const ref = `refs/heads/${this.branch}`;
    const now = this.git("for-each-ref", "--format=%(objectname)", ref);
    if (now) this.#head = now;
    this.git("update-ref", `refs/pull/${this.number}/head`, this.#head);
    return this.#head;
  }

  /** Commits a tree on `parents`, as someone does on GitHub: a branch's new head. */
  #commit(branch: string, title: string, tree: string, parents: string[], by = "t"): void {
    const who = ["-c", `user.name=${by}`, "-c", "user.email=t@example.com"];
    const from = parents.flatMap((one) => ["-p", one]);
    const made = this.git(...who, "commit-tree", tree, "-m", title, ...from);
    this.git("update-ref", `refs/heads/${branch}`, made);
  }

  /** `main` gains `files` (null for one it loses), as when someone merges them. */
  gain(files: Record<string, string | null>): void {
    const tree = this.#with("main", files);
    this.#commit("main", "What someone merged", tree, [this.git("rev-parse", "main")]);
  }

  /** The PR's branch gains `files`, as when someone pushes them. */
  commit(files: Record<string, string | null>): void {
    this.#commit(this.branch, "a change", this.#with(this.head, files), [this.head]);
  }

  /** The tree of `of` with `files` in it (null for one it loses). */
  #with(of: string, files: Record<string, string | null>): string {
    const env = { ...process.env, GIT_INDEX_FILE: join(this.origin, "gaining") };
    const git = (args: string[], input?: string) =>
      execFileSync("git", ["-C", this.origin, ...args], { encoding: "utf8", env, input }).trim();
    git(["read-tree", of]);
    for (const [name, text] of Object.entries(files)) {
      const blob = text === null ? "0".repeat(40) : git(["hash-object", "-w", "--stdin"], text);
      const mode = text === null ? "0" : "100644";
      git(["update-index", "--index-info"], `${mode} ${blob}\t${name}\n`);
    }
    return git(["write-tree"]);
  }

  /** Brings the PR's branch up to date as GitHub does when asked: a merge of `main`, once it has `files`. */
  update(files: Record<string, string> = {}): string {
    if (Object.keys(files).length) this.gain(files);
    const [ours, main] = [this.head, this.git("rev-parse", "main")];
    const tree = this.git("merge-tree", "--write-tree", ours, main);
    this.#commit(this.branch, "Merge branch 'main'", tree, [ours, main], "web-flow");
    return this.head;
  }

  /** Merges the PR as the user does on GitHub: into main, its branch deleted. */
  merge(): void {
    this.git("update-ref", "refs/heads/main", this.head);
    this.git("update-ref", "-d", `refs/heads/${this.branch}`);
    this.pr.state = "MERGED";
  }

  readonly gh: Gh = async (args) => {
    this.calls.push(args);
    this.fail(args);
    if (args[0] === "api" && args[1] !== "user") return this.#api(args);
    const command = args.slice(0, 2).join(" ");
    const answer = this.#commands[command];
    if (!answer) return this.#runs(args);
    if (args.slice(-2).join(" ") !== `-R ${FAKE_REPO}`) {
      throw new Error(`gh call on no repo: ${args.join(" ")}`);
    }
    return answer(args);
  };

  readonly #commands: Record<string, (args: string[]) => Promise<string> | string> = {
    "pr view": async (args) => {
      if (args.includes("--jq")) return this.pr.body;
      const view = JSON.stringify(this.#view());
      if (args.includes("state,headRefOid")) await this.afterView();
      return view;
    },
    "pr edit": async (args) => {
      if (args[2] !== String(this.number) || args[3] !== "--body-file" || args.length !== 7) {
        throw new Error(`unexpected pr edit: ${args.join(" ")}`);
      }
      this.pr.body = await readFile(args[4] as string, "utf8");
      return "";
    },
    "run list": (args) => {
      const [run] = this.#runsOn(args[args.indexOf("--commit") + 1] as string);
      if (!run) return "[]";
      return JSON.stringify([{ ...run, databaseId: run.id, createdAt: "2026-12-18T00:00:00Z" }]);
    },
    "run view": () =>
      JSON.stringify({
        jobs: this.#jobs(this.head).map((job) => ({ ...job, databaseId: job.id })),
      }),
  };

  #view() {
    this.#opened ||= this.git("rev-parse", "refs/heads/main");
    const [owner, name] = FAKE_REPO.split("/");
    const repository = { name, owner: { login: owner } };
    return {
      ...{ number: this.number, headRefOid: this.head, baseRefName: "main", ...this.pr },
      // As on GitHub: where `main` was as the PR was opened, not where it is now.
      baseRefOid: this.#opened,
      ...{ updatedAt: this.touched, url: `https://github.com/${FAKE_REPO}/pull/${this.number}` },
      labels: this.labels.map(({ name }) => ({ name })),
      closingIssuesReferences: [...this.pr.body.matchAll(/Closes #(\d+)/g)].map(([, n]) => ({
        number: Number(n),
        repository,
      })),
    };
  }

  #ciOn = (sha: string): Ci => this.ciOf.get(sha) ?? this.ci;
  #runsOn = (sha: string) => (this.#ciOn(sha) === "missing" ? [] : [this.#run(sha)]);

  #run(sha: string) {
    const ci = this.#ciOn(sha);
    return {
      ...{ id: 900, run_attempt: 1, event: "pull_request", path: ".github/workflows/ci.yml" },
      ...{ head_sha: sha, head_repository: { full_name: FAKE_REPO } },
      ...{ status: ci === "pending" ? "in_progress" : "completed", conclusion: CONCLUSION[ci] },
      updated_at: this.ended,
    };
  }

  #jobs(sha: string) {
    const { conclusion } = this.#run(sha);
    const step = { number: 1, name: "Run pnpm test", status: "completed", conclusion };
    const steps = this.#ciOn(sha) === "unstarted" ? [] : [step];
    return [{ id: 31, name: "check", status: "completed", conclusion, steps }];
  }

  #proofComment(): Comment {
    const body = `<!-- istack:ci-proof -->\n[CI run 900](x) on \`${this.head.slice(0, 7)}\``;
    return { id: 1, body, user: { login: "github-actions[bot]" } };
  }

  #write(args: string[], path: string): string | null {
    const body = args.find((arg) => arg.startsWith("body="))?.slice(5) ?? "";
    const id = /^issues\/comments\/(\d+)$/.exec(path)?.[1];
    if (args.includes("PATCH") && id) {
      const found = this.comments.find((one) => one.id === Number(id));
      if (!found) throw new Error("HTTP 404");
      found.body = body;
      return JSON.stringify(found);
    }
    if (args.includes("PUT") && path === `pulls/${this.number}/update-branch`) {
      this.update();
      return JSON.stringify({ message: "Updating pull request branch." });
    }
    if (!args.includes("POST") || path !== `issues/${this.number}/comments`) return null;
    const made = {
      id: 1000 * this.number + this.comments.length,
      body,
      user: { login: FAKE_LOGIN },
    };
    this.comments.push(made);
    return JSON.stringify(made);
  }

  /** A commit as GitHub shows it; a 404 for one it hasn't got. */
  #commitOf(ref: string) {
    try {
      const said = this.git("log", "-1", "--format=%H%n%cn%n%P", ref).split("\n");
      const [sha, login, parents = ""] = said;
      const on = parents.split(" ").filter(Boolean);
      return { sha, committer: { login }, parents: on.map((one) => ({ sha: one })) };
    } catch {
      throw new Error("gh: Not Found (HTTP 404)");
    }
  }

  /** What `to` has that `from` lacks, and the other way round, as GitHub compares two commits. */
  #compare(from: string, to: string) {
    this.#commitOf(from);
    this.#commitOf(to);
    const [behind = 0, ahead = 0] = this.git(
      "rev-list",
      "--left-right",
      "--count",
      `${from}...${to}`,
    )
      .split("\t")
      .map(Number);
    const news = this.git("rev-list", "--reverse", `${from}..${to}`).split("\n").filter(Boolean);
    const one = behind ? "behind" : "identical";
    return {
      ...{ ahead_by: ahead, behind_by: behind, total_commits: ahead },
      status: ahead ? (behind ? "diverged" : "ahead") : one,
      ...{ commits: news.map((sha) => this.#commitOf(sha)), files: this.#counted(from, to) },
      merge_base_commit: this.#commitOf(this.git("merge-base", from, to)),
    };
  }

  /** What `to` changed since it and `from` parted, with how many lines of each file. */
  #counted(from: string, to: string) {
    const lines = this.git("diff", "--numstat", "--no-renames", `${from}...${to}`).split("\n");
    return this.changed(from, to).map((file, i) => {
      const [added, removed] = (lines[i] ?? "").split("\t").map(Number);
      const patch = `@@ -1 +1 @@${"\n+a".repeat(added || 0)}${"\n-a".repeat(removed || 0)}`;
      return { ...file, changes: (added || 0) + (removed || 0), patch };
    });
  }

  #read(path: string): unknown {
    const [, from, to] = /^compare\/(\w+)\.\.\.(\w+)$/.exec(path) ?? [];
    return from && to ? this.#compare(from, to) : this.#about(path);
  }

  #statuses() {
    const { guard } = this;
    return { statuses: guard ? [{ context: "test-guard", target_url: "", ...guard }] : [] };
  }

  #about(path: string): unknown {
    // Any other branch that a test only names is where `main` is.
    if (/^commits\/(?![0-9a-f]{40})/.test(path)) return this.#commitOf("main");
    const sha = /[0-9a-f]{40}/.exec(path)?.[0] ?? "";
    if (path.startsWith("actions/runs?")) return { workflow_runs: this.#runsOn(sha) };
    if (path.startsWith("actions/runs/900/jobs")) return { jobs: this.#jobs(this.head) };
    if (path === `commits/${sha}`) return this.#commitOf(sha);
    if (path === `git/trees/${sha}?recursive=1`) {
      const files = this.git("ls-tree", "-r", sha).split("\n");
      const tree = files.map((line) => {
        const [mode, type, blob, path] = line.split(/\s/);
        return { mode, type, sha: blob, path };
      });
      return { truncated: false, tree };
    }
    if (path === `commits/${sha}/status`) return this.#statuses();
    const lists: Record<string, () => unknown[]> = {
      [`issues/${this.number}/comments`]: () => [
        ...(this.proofPosted ? [this.#proofComment()] : []),
        ...this.comments,
      ],
      [`pulls/${this.number}/files`]: () => this.changed(),
      // Another ticket's, which a test puts at this one's commit.
      [`pulls/${this.number + 1}/files`]: () => this.changed(),
      [`issues/${this.number}/events`]: () =>
        this.labels.map(({ name, by }) => ({
          ...{ event: "labeled", label: { name }, actor: { type: by } },
          created_at: "2026-12-18T00:00:00Z",
        })),
    };
    const list = lists[path.replace("?per_page=100", "")];
    return list && [list()];
  }

  /** What the PR changes, or `to` since it and `from` parted, as GitHub lists files. */
  changed(from = "main", to = this.head) {
    const lines = this.git("diff", "--name-status", "--no-renames", `${from}...${to}`);
    return lines.split("\n").flatMap((line) => {
      const [letter = "", filename] = line.split("\t");
      return filename ? [{ filename, status: STATUS[letter] ?? "changed" }] : [];
    });
  }

  #api(args: string[]): string {
    const root = `repos/${FAKE_REPO}`;
    const path = args.find((arg) => arg.startsWith(root)) ?? "";
    if (path === root && args.includes(".default_branch")) return "main\n";
    const inside = path.slice(root.length + 1);
    const answer = args.includes("--method")
      ? this.#write(args, inside)
      : JSON.stringify(this.#read(inside));
    if (!path || !answer) throw new Error(`unexpected gh call: ${args.join(" ")}`);
    return answer;
  }

  /** Every call that changes GitHub: all but the reads above. */
  writes(): string[] {
    const reads = /^(issue (list|view)|pr (view|list|diff)|run (list|view))$/;
    return this.calls
      .filter((args) =>
        args[0] === "api" ? args.includes("--method") : !reads.test(args.slice(0, 2).join(" ")),
      )
      .map((args) =>
        args[0] === "api"
          ? `${args[2]} ${args[3]?.replace(/\/\d+$/, "/<id>")}`
          : args.slice(0, 2).join(" "),
      );
  }
}

/** `gh` with a ticket's PR as `github` has it. */
export const withPr =
  (gh: Gh, github: ReviewGithub): Gh =>
  (args, signal) => {
    const { number } = github;
    const about = args[1] === "view" || args.some((arg) => arg.includes(`/${number}/`));
    return about && args[0] !== "issue" ? github.gh(args) : gh(args, signal);
  };

/** A reviewer's answer: this verdict, with findings of these severities. */
export const answer = (
  verdict: ReviewerOutput["verdict"],
  severities: ("blocker" | "major" | "minor")[] = [],
  over: Partial<ReviewerOutput> = {},
): ReviewerOutput => ({
  verdict,
  findings: severities.map((severity, i) => ({
    ...{ file: "page-1.md", line: 1, severity, title: `Problem ${i + 1}` },
    ...{ body: `What is wrong, ${i + 1}.`, category: "wrong-page" },
  })),
  criteria: [
    { id: "C1", status: verdict === "ship" ? "met" : "not-judged", proof: "CI", why: "seen" },
  ],
  summary: `The fake says ${verdict}.`,
  ...over,
});

type Started = (pid: number) => void;
type Script = (input: ReviewInput, started?: Started) => unknown;

/**
 * A review that goes on until it is stopped, and a promise for when it has begun. It ends as the
 * Claude adapter's does when its process is killed: a plain error that says nothing of its cost. It was seen to
 * cost `usd` by then.
 */
export function hanging(usd = 0) {
  let began = () => {};
  const reviewing = new Promise<void>((resolve) => {
    began = resolve;
  });
  const hang = ({ signal, spent }: ReviewInput) => {
    if (usd) spent?.(usd);
    began();
    return new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(new Error("stopped"))),
    );
  };
  return { hang, reviewing };
}

/** The lines iStack has a checker answer of what the last failed check of the whole found. */
export const foundLines = ({ ticket }: ReviewInput): string[] =>
  (ticket?.criteria ?? []).flatMap(({ id, own, text }) =>
    own && text.includes("found in this pull request") ? [id] : [],
  );

/** An answer that says of those what it says of its own last line; one that names them stays as it is. */
export function answersAll<T>(raw: T, input: ReviewInput): T {
  const { criteria = [] } = (raw ?? {}) as { criteria?: { id: string }[] };
  const last = criteria.at(-1);
  if (!last) return raw;
  const left = foundLines(input).filter((id) => !criteria.some((one) => one.id === id));
  return { ...raw, criteria: [...criteria, ...left.map((id) => ({ ...last, id }))] };
}

/** A reviewer called `name` giving each of `answers` in turn (functions are called), at $1 each. */
export function scripted(name: string, answers: unknown[]) {
  const seen: ReviewInput[] = [];
  const reviewer: Reviewer = {
    name,
    review: async (input: ReviewInput, started?: Started): Promise<AdapterAnswer> => {
      seen.push(input);
      const next = answers[seen.length - 1];
      const raw =
        typeof next === "function"
          ? await (next as Script)(input, started)
          : answersAll(next, input);
      return { raw, model: "fake-1", costUsd: 1 };
    },
  };
  return { seen, reviewer };
}

const TOKENS = { input: 1, output: 1, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 };

export interface WorldOptions {
  reviewers?: readonly Reviewer[];
  /** The registry's text changed, such as which reviewer it names. */
  registry?: (text: string) => string;
  /** Fix runs go through the real Claude Code adapter, with the `claude` fixClaude puts on PATH. */
  realFixes?: boolean;
  /** The ticket's risk once its PR is open (openedWorld), as if it had been from the start; low otherwise. */
  risk?: string;
  /** What each run's PR changes besides its page. */
  files?: Record<string, string>;
  /** The watch's clock, with the waits the engine really has; without it, none between checks. */
  now?: () => Date;
}

/** agents.yaml's text with automatic reviews on or off, whatever the repo has now. */
export const switchReviews = (text: string, on: boolean) =>
  text.replace(/^(review:\n {2}enabled: )\w+/m, `$1${on}`);
/** And with two at a time: a test's second pull request is reviewed at the same look as its first. */
const twoReviews = (text: string) =>
  text.replace(
    /^(review:\n(?: {2}.*\n)*? {2}concurrency: )\d+/m,
    (_, before: string) => `${before}2`,
  );

/** The engine on this world, its ticket not yet synced. */
export async function reviewWorld(options: WorldOptions = {}) {
  const w = await runWorld();
  const file = (name: string) => join(w.dir, name);
  const github = new ReviewGithub(w.origin, w.prsFile);
  github.issue.body = TICKET_BODY;
  await writeFile(
    file("agents.yaml"),
    (options.registry ?? ((text) => text))(
      twoReviews(switchReviews(await readFile(REGISTRY, "utf8"), true)),
    ),
  );
  const work = file("author");
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      ...{ cwd: work, encoding: "utf8" },
    }).trim();
  execFileSync("git", ["clone", "-q", w.origin, work]);

  /** Commits `files` on top of the PR's branch (or main, before it has one), as someone with a clone. */
  const push = async (files: Record<string, string>) => {
    git("fetch", "-q", "--prune", "origin");
    const there = git("branch", "-r", "--list", `origin/${BRANCH}`) !== "";
    git("checkout", "-q", "-B", "author", there ? `origin/${BRANCH}` : "origin/main");
    for (const [name, text] of Object.entries(files)) {
      await mkdir(dirname(join(work, name)), { recursive: true });
      await writeFile(join(work, name), text);
    }
    git("add", ".");
    git("commit", "-qm", "a change", "--allow-empty");
    git("push", "-q", "origin", `HEAD:refs/heads/${BRANCH}`);
    return github.head;
  };

  /** What each run was started with, and the failures to give, by attempt. */
  const runs: WorkerContext[] = [];
  const failing = new Set<number>();
  const files: Record<string, string> = { ...options.files };
  const worker = (context: WorkerContext): WorkerRun => {
    const { attempt } = context;
    return {
      pid: undefined,
      async start() {
        runs.push(context);
        return { ended: Promise.resolve() };
      },
      async recover() {},
      async stop() {},
      kill() {},
      async settle() {},
      outcome: () =>
        failing.has(attempt.attempt) ? { failure: "it broke", denied: [] } : { denied: [] },
      async pr(opened) {
        if (!opened) return null;
        await push({ [`page-${attempt.attempt}.md`]: "The page.\n", ...files });
        return PR;
      },
      discard: async () => null,
      usage: async () => ({
        ...{ models: ["fake-1"], effort: [], tokens: TOKENS },
        usd: 2,
        sessions: [],
      }),
    };
  };
  const adapter: WorkerAdapter = {
    agent: "claude-code",
    run: (context) =>
      options.realFixes && context.attempt.fix_pr ? claudeCode.run(context) : worker(context),
  };
  const shared = {
    ...{ registryFile: file("agents.yaml"), settingsFile: file("settings") },
    ...{ ledgerFile: file("ledger.jsonl"), gh: github.gh },
  };
  const runner = new Runner({
    ...shared,
    now: options.now,
    ...{ adapters: [adapter], storeFile: file("conductor.db"), claudeProjects: w.claudeProjects },
    ...{ prices: async () => ({}) as never, env: w.env, sandbox: true },
    isolation: { remote: () => w.origin, mirrorsDir: file("mirrors"), workDir: file("work") },
    timing: { minuteMs: 60_000, tickMs: 50, graceMs: 300, fetchMs: 10_000, scanRetryMs: 10 },
  });
  const watch = (by = runner) =>
    new Reviews({
      ...{ runner: by, repo: FAKE_REPO, reviewers: options.reviewers ?? [] },
      timing: options.now ? undefined : { pollMs: 20, recheckMs: 0 },
    });
  const reviews = watch();
  const engine = await startEngine({
    ...shared,
    ...{ port: 0, ticketsFile: file("conductor.db"), repo: FAKE_REPO, build: "test" },
    dispatch: { runner, places: { workDir: file("work"), runsDir: file("runs") } },
  });
  const ask = async (path: string, init?: RequestInit) => {
    const res = await fetch(
      `http://127.0.0.1:${(engine.address() as AddressInfo).port}${path}`,
      init,
    );
    return { status: res.status, body: await res.json() };
  };
  const json = { "content-type": "application/json" };
  const post = (path: string, body: object = {}) =>
    ask(path, { method: "POST", headers: json, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await ask(path)).body as T;
  const key = { repo: FAKE_REPO, number: TICKET };
  const inStore = <T>(read: (store: TicketStore) => T): T => {
    const store = openStore(file("conductor.db"));
    try {
      return read(store);
    } finally {
      store.close();
    }
  };
  const waiting = async () =>
    (await get<ApprovalQueue>(ROUTES.conductorQueue)).awaiting_approval.find(
      (one) => one.number === TICKET,
    );
  const approve = async () =>
    post(ROUTES.conductorApprove, { ...key, version: (await waiting())?.version });

  return {
    ...{ dir: w.dir, bin: w.bin, file, github, push, runs, failing, files, runner, reviews, watch },
    ...{ post, key, inStore, waiting, approve },
    dispatch: () => post(ROUTES.conductorDispatch, key),
    /** The user's Review again, and their Resume reviews. */
    reviewAgain: () => post("/conductor/review-again", key),
    resume: () => post("/conductor/resume-reviews"),
    board: () => get<Board>(ROUTES.conductorBoard),
    /** Everything In review shows, and whether automatic reviews are on. */
    shown: () => get<Runs>(ROUTES.conductorRuns),
    /** Dollars counted toward the daily cap so far. */
    spent: () => inStore((store) => store.spentSince("2000-01-01")),
    /** The ticket as stored, with its route and attempts. */
    ticket: () =>
      inStore((store) => ({
        ...store.routedTicket(FAKE_REPO, TICKET),
        attempts: store.attempts(FAKE_REPO, TICKET),
      })),
    /** Syncs and routes the ticket, so it waits for approval. */
    async sync() {
      await post(ROUTES.conductorSync);
      await post(ROUTES.conductorRoute);
    },
    /**
     * The user's approval and Run, and the run to its end. One that goes on by itself needs no
     * approval: its yes is the first one's.
     */
    async run() {
      const approved = (await waiting()) ? (await approve()).status : 200;
      const started = await post(ROUTES.conductorDispatch, key);
      await runner.idle();
      return [approved, started.status];
    },
    /** One poll of the watch, with whatever review it starts to its end. */
    async review() {
      await reviews.poll();
      await reviews.idle();
    },
    /** The ticket's entry in the app's In review list. */
    inReview: async () => (await get<Runs>(ROUTES.conductorRuns)).in_review[0],
    evidence: async () => (await post(ROUTES.evidence, { pr: PR })).body as EvidencePage,
    async close() {
      await reviews.stop();
      await runner.stopAll();
      await runner.idle();
      await new Promise<void>((done) => engine.close(() => done()));
    },
  };
}

export type World = Awaited<ReturnType<typeof reviewWorld>>;

/** Gives the world's ticket that risk, as if it had been from the start: without the plan it would have had. */
export async function rate(w: World, risk: string) {
  const others = DOCS_TICKET.filter((label) => !label.startsWith("risk:"));
  w.github.issue.labels = [...others, `risk:${risk}`];
  await w.sync();
  w.inStore((store) => store.keepYes(w.key));
}

/** A world whose ticket is in review with its PR open, and a reviewer `claude` giving `answers`. */
export async function openedWorld(answers: unknown[], options: WorldOptions = {}) {
  const claude = scripted("claude", answers);
  const w = await reviewWorld({ reviewers: [claude.reviewer], ...options });
  await w.sync();
  const statuses = await w.run();
  const { state } = w.ticket();
  if (state !== "in_review") throw new Error(`not in review: ${state}, ${statuses}`);
  if (options.risk) await rate(w, options.risk);
  return { w, seen: claude.seen };
}

/** What a real fix run makes, a commit of fix.md if nothing is said, and what it writes in its file of disputes. */
export interface Handed {
  made?: "a commit" | "a file" | "nothing";
  disputed?: string;
  /** It goes on once it has written all that, and says so in the world's file `handed`. */
  hangs?: boolean;
}

/**
 * Puts a `claude` on the world's PATH for real fix runs. It waits for the file it answers (write it
 * to let the run go on), commits fix.md and asks for its push with `body`.
 */
export async function fixClaude(
  w: World,
  body: string,
  held = false,
  { made = "a commit", disputed, hangs }: Handed = {},
): Promise<string> {
  const go = w.file("go");
  if (!held && !existsSync(go)) await writeFile(go, "");
  await writeFile(w.file("fixed-body.md"), body);
  await writeFile(w.file("disputed.md"), disputed ?? "");
  const script = `#!/bin/sh
cat > /dev/null
box=
while [ $# -gt 0 ]; do [ "$1" = --add-dir ] && box=$2; shift; done
echo started > '${w.file("started")}'
while [ ! -e '${go}' ]; do sleep 0.05; done
${made === "nothing" ? "" : "echo fixed >> fix.md"}
${made === "a commit" ? "git add . && git -c user.name=f -c user.email=f@example.com commit -qm 'Fix what the review found'" : ""}
${body && `cat '${w.file("fixed-body.md")}' > "$box/pr-body.md"`}
${disputed === undefined ? "" : `cat '${w.file("disputed.md")}' > "$box/disputed.md"`}
${hangs ? `echo handed > '${w.file("handed")}'; while :; do sleep 0.05; done` : ""}
echo '{"type":"result","subtype":"success","is_error":false,"result":"done","permission_denials":[]}'
`;
  await writeFile(join(w.bin, "claude"), script, { mode: 0o755 });
  return go;
}
