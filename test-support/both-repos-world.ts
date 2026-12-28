// iStack on two repos at once in tests (engine/src/repo-work.ts and other-repos.ts): one engine with its one
// store and Runner, a set of loops for its own repo and what the settings turn on beside it, two GitHubs whose
// tickets and pull requests have the same numbers, real git, and the pretend `claude` of worker-fake.ts.
// Everything looks a few times a second, over a clock the test can move on. Nothing here touches ~/.istack or
// ~/.claude.
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, vi } from "vitest";
import { rulesPath } from "../engine/src/alfred/rules.ts";
import { type Board, type ReposView, ROUTES, type Runs, UNDO_MS } from "../engine/src/api.ts";
import { Runner } from "../engine/src/conductor/run.ts";
import type { TicketStore } from "../engine/src/conductor/store.ts";
import type { Gh } from "../engine/src/gh.ts";
import { loadPrices } from "../engine/src/ledger/prices.ts";
import { OtherRepos } from "../engine/src/other-repos.ts";
import { RepoWork } from "../engine/src/repo-work.ts";
import { readRepos } from "../engine/src/repos.ts";
import type { Reviewer, ReviewInput } from "../engine/src/review/port.ts";
import { startEngine } from "../engine/src/server.ts";
import { isAlive } from "./alive.ts";
import { FAKE_REPO } from "./github-fake.ts";
import { Switches } from "./github-switches.ts";
import { askEngine, ON, OWN, ownRegistry, SECOND } from "./repo-pair.ts";
import { answer, PR, ReviewGithub, TICKET, TICKET_BODY } from "./review-world.ts";
import { storeAt } from "./starts-world.ts";
import { FAKE_LOGIN, type RunWorld, runWorld } from "./worker-fake.ts";

/** What GitHub says of a repo it won't show, of an empty one, and of one with no lockfile. */
export const TROUBLE = {
  refused: { "": "gh: Not Found (HTTP 404)" },
  empty: { "/commits?per_page=1": "gh: Git Repository is empty. (HTTP 409)" },
  "no lockfile": { "/contents/pnpm-lock.yaml": "gh: Not Found (HTTP 404)" },
} satisfies Record<string, Record<string, string>>;
export type Trouble = keyof typeof TROUBLE;

/** The risk rules of a repo beside iStack's own: what the pretend agent changes is no high risk. */
const RISK_RULES = `version: 1
levels:
  high:
    paths: ["secrets/**"]
  medium:
    paths: ["config/**"]
  low:
    paths: ["**"]
`;

/** One repo's GitHub, whichever its name: review-world.ts's, that also says how it stands and merges. */
export class RepoGithub {
  readonly repo: string;
  readonly github: ReviewGithub;
  trouble: Trouble | null = null;
  mergedAt: string | null = null;
  /** What GitHub calls it, when that isn't what the test does. */
  called: string | null = null;
  /** The files of its pull request, once that is merged: GitHub still lists them, though `main` has them now. */
  #mergedFiles: string | null = null;
  /** The risk rules on its default branch; iStack's own go by its files. */
  rules = RISK_RULES;
  readonly calls: string[][] = [];
  readonly #switches = new Switches(FAKE_REPO);
  readonly #now: () => Date;

  constructor(repo: string, w: RunWorld, now: () => Date) {
    this.repo = repo;
    this.github = new ReviewGithub(w.origin, w.prsFile);
    this.github.issue = { ...this.github.issue, body: TICKET_BODY, author: FAKE_LOGIN };
    this.#now = now;
  }

  /** What `engine/src/other-repos.ts` asks of a repo before it works there. */
  #standing(path: string): string | undefined {
    const why = this.trouble && (TROUBLE[this.trouble] as Record<string, string>)[path];
    if (why) throw new Error(why);
    if (path === "") return JSON.stringify({ full_name: FAKE_REPO, permissions: { push: true } });
    return ["/commits?per_page=1", "/contents/pnpm-lock.yaml"].includes(path) ? "[]" : undefined;
  }

  /** As if the repo were the one that review-world.ts knows. */
  readonly gh: Gh = async (args) => {
    this.calls.push(args);
    const said = await this.#answer(
      args.map((arg) => arg.replaceAll(new RegExp(this.repo, "gi"), FAKE_REPO)),
    );
    const [owner, name] = (this.called ?? this.repo).split("/");
    return said
      .replaceAll(FAKE_REPO, this.called ?? this.repo)
      .replaceAll(
        '"name":"repo","owner":{"login":"owner"}',
        `"name":"${name}","owner":{"login":"${owner}"}`,
      );
  };

  /** What it says of a path in the repo that isn't about its pull request; undefined for any other. */
  #plain(args: string[]): string | undefined {
    const root = `repos/${FAKE_REPO}`;
    const path = args.find((arg) => arg.startsWith(root))?.slice(root.length);
    if (path === undefined || args.includes("--method")) return undefined;
    if (path === "/contents/.istack/risk.yaml") return this.rules;
    if (path.startsWith(`/pulls/${PR}/files`) && this.#mergedFiles) return this.#mergedFiles;
    const standing = args.length === 2 ? this.#standing(path) : undefined;
    const checks = standing === undefined ? this.#switches.answer(path.slice(1)) : undefined;
    return checks === undefined ? standing : JSON.stringify(checks);
  }

  async #answer(args: string[]): Promise<string> {
    const plain = this.#plain(args);
    if (plain !== undefined) return plain;
    if (this.trouble === "refused") throw new Error(TROUBLE.refused[""]);
    if (args.slice(0, 2).join(" ") === "pr merge") {
      const files = [
        "api",
        "--paginate",
        "--slurp",
        `repos/${FAKE_REPO}/pulls/${PR}/files?per_page=100`,
      ];
      this.#mergedFiles = await this.github.gh(files);
      this.github.merge();
      this.mergedAt = `${this.#now().toISOString().slice(0, 19)}Z`;
      return "";
    }
    const said = await this.github.gh(args);
    if (!args.some((arg) => arg.includes("mergeStateStatus"))) return said;
    return JSON.stringify({
      ...{ isDraft: false, isCrossRepository: false, mergeStateStatus: "CLEAN" },
      ...{ headRefName: this.github.branch, mergedAt: this.mergedAt, labels: [] },
      ...JSON.parse(said),
    });
  }
}

/** Has every repo's AGENTS.md say whose it is. */
function ownRules(w: RunWorld, repo: string) {
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: w.checkout,
    });
  execFileSync("sh", ["-c", `echo 'The rules of ${repo}.' > AGENTS.md`], { cwd: w.checkout });
  git("commit", "-qam", "Its rules");
  git("push", "-q", "origin", "main");
}

export interface BothOptions {
  /** The settings file; the second repo on, and each finished change merged by itself, when left out. */
  settings?: string;
  /** The registry's text changed. */
  registry?: (text: string) => string;
  /** What the reviewer says of a repo's change; ship when left out. */
  review?: (input: ReviewInput) => unknown;
  /** What is wrong with the second repo. */
  trouble?: Trouble;
  /** Agents wait, once started, until the test lets them go (`go`). */
  held?: boolean;
}

export async function bothRepos(options: BothOptions = {}) {
  const [w, w2] = [await runWorld(), await runWorld()];
  const file = (name: string) => join(w.dir, name);
  const clock = { ahead: 0 };
  const now = () => new Date(Date.now() + clock.ahead);
  const githubs = [new RepoGithub(OWN, w, now), new RepoGithub(SECOND, w2, now)] as const;
  const [own, second] = githubs;
  second.trouble = options.trouble ?? null;
  for (const [i, world] of [w, w2].entries()) ownRules(world, [OWN, SECOND][i] as string);
  const origins = new Map([
    [OWN, w.origin],
    [SECOND, w2.origin],
  ]);
  const remote = (repo: string) => {
    const url = origins.get(repo.toLowerCase());
    if (!url) throw new Error(`no such repo: ${repo}`);
    return url;
  };
  const about = (args: string[]) => {
    const named = args.at(-2) === "-R" ? args.at(-1) : args.join(" ");
    return named?.toLowerCase().includes(SECOND) ? second : own;
  };
  const gh: Gh = async (args) => about(args).gh(args);

  if (options.held) await w.plan({ [TICKET]: ["held-pr"] });
  const registryFile = file("agents.yaml");
  await writeFile(registryFile, (options.registry ?? ((text) => text))(await ownRegistry()));
  const settingsFile = file("settings");
  await writeFile(settingsFile, options.settings ?? `${ON}auto_merge=on\n`);

  /** Every look the reviewer was asked for. */
  const seen: ReviewInput[] = [];
  const reviewer: Reviewer = {
    name: "claude",
    review: async (input) => {
      seen.push(input);
      const raw = await (options.review ?? (() => answer("ship")))(input);
      return { raw, model: "fake-1", costUsd: 1 };
    },
  };
  const storeFile = file("conductor.db");
  const place = { dir: w.dir, gh, env: w.env, remote, now, reviewers: [reviewer] };
  let engine = await engineOver(place);

  const ask = (method: string, path: string, body?: object) =>
    askEngine(engine.port, method, path, body);
  const get = async <T>(path: string, repo?: string) =>
    (await ask("GET", repo ? `${path}?repo=${repo}` : path)).body as T;
  const post = (path: string, body: object = {}) => ask("POST", path, body);
  const inStore = <T>(work: (store: TicketStore) => T) => storeAt(storeFile, work);
  const shown = async (repo: string, number = TICKET) =>
    (await get<Board>(ROUTES.conductorBoard, repo)).tickets.find((one) => one.number === number);

  return {
    ...{ w, w2, file, own, second, clock, seen, ask, get, post, inStore, shown, now },
    engine: () => engine,
    settings: (text: string) => writeFile(settingsFile, text),
    repos: () => get<ReposView>(ROUTES.repos),
    runs: (repo: string) => get<Runs>(ROUTES.conductorRuns, repo),
    state: (repo: string, number = TICKET) => inStore((s) => s.ticket(repo, number)?.state),
    attempts: (repo: string, number = TICKET) => inStore((s) => s.attempts(repo, number)),
    /** iStack's own tickets, asked for as the window does by itself; the other's come by themselves. */
    async sync() {
      await post(ROUTES.conductorSync);
      await post(ROUTES.conductorRoute);
    },
    /** The user's yes to a repo's ticket as the board shows it, its time to undo over. */
    async approve(repo: string, number = TICKET) {
      const version = (await shown(repo, number))?.waiting?.version;
      const said = await post(ROUTES.conductorApprove, { repo, number, version, start: true });
      clock.ahead += UNDO_MS;
      return said;
    },
    pass: (ms: number) => {
      clock.ahead += ms;
    },
    /** The repos whose agent has begun, by the folders they were started in. */
    async working(): Promise<string[]> {
      const all = (await w.calls()).map(({ cwd }) => (cwd.includes(`/${SECOND}/`) ? SECOND : OWN));
      return all.sort().reverse();
    },
    /** The held agents go on. */
    go: () => writeFile(`${file("plan.json")}.go`, ""),
    /** Stops the engine as a quit does, and starts another on the same files. */
    async restart() {
      await engine.stop();
      engine = await engineOver(place);
    },
    async close() {
      await engine.stop();
      for (const pid of await w.pids()) if (isAlive(pid)) process.kill(pid, "SIGKILL");
    },
  };
}

export type BothRepos = Awaited<ReturnType<typeof bothRepos>>;

/** For the tests: the longest one may take, and how soon what they wait for comes. */
export const FLOW = { timeout: 120_000 };
export const SOON = { timeout: 30_000 };

/** How far a repo's ticket is, and why: what its start waits for, and how each of its runs went. */
const howFar = (b: BothRepos, repo: string) =>
  b.inStore((s) => ({
    ...{ repo, state: s.ticket(repo, TICKET)?.state, start: s.start(repo, TICKET) },
    runs: s.attempts(repo, TICKET).map(({ outcome, reason }) => ({ outcome, reason })),
    merge: s.merge(repo, PR),
  }));

/** Waits for the ticket of each of `repos` to go from its run to its merge, a step at a time: each may take `SOON`. */
export async function mergedAll(b: BothRepos, repos: string[]) {
  const poll = async (step: (repo: string) => unknown) => {
    const late = () => repos.filter((repo) => !step(repo)).map((repo) => howFar(b, repo));
    await expect.poll(late, SOON).toEqual([]);
  };
  await poll((repo) => b.attempts(repo).some(({ outcome }) => outcome === "pr"));
  await poll((repo) => b.inStore((s) => s.latestReview(repo, TICKET)));
  await poll((repo) => b.inStore((s) => s.merge(repo, PR))?.state === "merged");
  await poll((repo) => b.state(repo) === "merged");
}

const going: BothRepos[] = [];
/** iStack on both, whose tickets have been asked for; `closeAll` closes it. */
export async function bothGoing(options: BothOptions = {}): Promise<BothRepos> {
  const b = await bothRepos(options);
  going.push(b);
  await b.sync();
  return b;
}
export async function closeAll(): Promise<void> {
  for (const one of going.splice(0)) await one.close();
  vi.restoreAllMocks();
}

/** What an engine stands on: a folder with its registry and settings, and the fakes it works with. */
export interface Place {
  dir: string;
  gh: Gh;
  env: NodeJS.ProcessEnv;
  remote: (repo: string) => string;
  now: () => Date;
  reviewers: readonly Reviewer[];
}

/** An engine as main.ts makes it, but for its looks' pace: on `OWN`, and whatever the settings name. */
export async function engineOver({ dir, gh, env, remote, now, reviewers }: Place) {
  const file = (name: string) => join(dir, name);
  const [storeFile, settingsFile] = [file("conductor.db"), file("settings")];
  const registryFile = file("agents.yaml");
  const isolation = { mirrorsDir: file("mirrors"), workDir: file("work"), remote };
  const runner = new Runner({
    ...{ storeFile, registryFile, settingsFile, gh, now, env, isolation, sandbox: true },
    ...{ ledgerFile: file("ledger.jsonl"), claudeProjects: join(dir, "claude", "projects") },
    prices: () => loadPrices(),
    timing: { minuteMs: 60_000, tickMs: 20, graceMs: 300, fetchMs: 10_000, scanRetryMs: 1 },
  });
  const runs = { runner, places: { workDir: isolation.workDir, runsDir: file("runs") } };
  const asAlfred = {
    ...{ storeFile, registryFile, settingsFile, gh, env, own: OWN, now },
    ...{ rulesDir: rulesPath(import.meta.dirname), engineFiles: [storeFile] },
    owner: () => runner.owner(),
    agents: runner.agents,
  };
  const tries = { env, command: file("try.cjs") }; // which a test writes
  const shared = { runs, asAlfred, remote, tries, pollMs: 250 };
  const work = new RepoWork(shared, { repo: OWN });
  const repos = () => readRepos(settingsFile, OWN);
  const others = new OtherRepos({ shared, repos, pollMs: 250 });
  const { alfred, problems, rough, autopilot, tries: ownTries } = work;
  const server = await startEngine({
    ...{ port: 0, settingsFile, registryFile, ticketsFile: storeFile, gh, repo: OWN },
    ...{ ledgerFile: file("ledger.jsonl"), build: "test", dispatch: runs },
    ...{ alfred, problems, rough, autopilot, tries: ownTries, others },
  });
  work.start({ reviewers });
  others.begin({ reviewers });
  return {
    ...{ runner, work, others },
    port: (server.address() as AddressInfo).port,
    async stop() {
      const closed = new Promise<void>((done) => server.close(() => done()));
      await Promise.all([work.stop(), others.stop(), runner.shutdown(20_000)]);
      await closed;
    },
  };
}

/**
 * Counts the looks of every watch of a kind, such as `Reviews`, until `restoreAllMocks`: what it answers
 * resolves once both repos' watches have begun `times` more, so that all but the last of those are over.
 */
export function looksOf(kind: { prototype: { poll(): Promise<void> } }) {
  const { contexts } = vi.spyOn(kind.prototype, "poll").mock;
  return async (times = 4) => {
    const from = contexts.length;
    const least = () => {
      const since = contexts.slice(from);
      const counts = [...new Set(since)].map((one) => since.filter((by) => by === one).length);
      return counts.length === 2 && Math.min(...counts) >= times;
    };
    await expect.poll(least, SOON).toBe(true);
  };
}

/** Has the user say yes to each repo's ticket, once it waits for that. */
export async function approveBoth(b: BothRepos): Promise<void> {
  for (const repo of [OWN, SECOND]) {
    await expect.poll(() => b.state(repo), SOON).toBe("awaiting_approval");
    await b.approve(repo);
  }
}
