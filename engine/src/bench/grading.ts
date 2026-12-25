// Grading one attempt after its claude has ended, outside its worker sandbox
// (docs/plans/benchmark-v1.md, "Metrics"). Its branch is snapshotted with the conductor's one
// hardened fetch (harvest), kept as a bundle and a diff, checked by the repo's test guard (less
// the protected changes the case's real fix made) and the conductor's secret scan. Then a fresh
// checkout of that commit installs and runs the base suite, and only then gets the hidden tests
// applied and run: both in grading's own sandbox (grade-sandbox.ts), since they run the worker's
// code. The transcript is scanned for the fix: a hit, or a secret in its commits, voids the
// attempt. What each command printed is kept, and a failure the attempt didn't cause is told apart
// from one it did.
import { appendFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { protectedChanges } from "../../../ci/test-guard.ts";
import { sweep } from "../conductor/claude-adapter.ts";
import { git, hardened, harvest, SAFE, scanObjects } from "../conductor/isolation.ts";
import { type Ran, STOPPED } from "./attempt.ts";
import type { GoldenCase } from "./golden.ts";
import { type GradeSandbox, homesOf, type Phase } from "./grade-sandbox.ts";
import { allParts, type CheckResult } from "./results.ts";
import { pnpmFromPackage, type Run, SUITE_TIMEOUTS, shell, skipPattern } from "./validate.ts";

export interface Graded {
  /** The branch's final commit, as snapshotted; the base commit when it made none. */
  tip: string;
  commits: number;
  hidden_tests: CheckResult;
  /** A big ticket's parts, each graded even when another failed; left out for any other ticket. */
  parts?: Record<string, CheckResult>;
  suite: CheckResult;
  guard: CheckResult;
  /**
   * Why the attempt is void, in words (never the transcript's text): what named the fix, or a
   * secret in its commits; null when nothing did.
   */
  leak: string | null;
  /** Why grading stopped early, if it did; every check it couldn't run fails. */
  error: string | null;
  /** Whether that was the harness's failure, not the attempt's: its checks then say nothing. */
  harness: boolean;
}

/** Grading stopped because of something the attempt did; any other error is the harness's. */
class AttemptFault extends Error {}

/**
 * Files that decide what an install does: a failed install is the attempt's if it changed one,
 * unless the registry was down (registryDown).
 */
const MANIFESTS =
  /(^|\/)(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc|\.?pnpmfile\.[cm]?js)$/;

export interface GradeInput {
  ran: Ran;
  golden: GoldenCase;
  /** The checkout the base commit is fetched from, read only. */
  repo: string;
  /** The GitHub repo the case came from (`owner/name`), for the leak scan. */
  slug: string;
  runDir: string;
  /** The engine's environment, for git. */
  env: NodeJS.ProcessEnv;
  /** Where the worker's code runs while graded. */
  sandbox: GradeSandbox;
  /** Stops grading when the run is stopped: the running command's group is killed, no more run. */
  signal?: AbortSignal;
  /** The command that runs pnpm in a checkout. Default: npx with its packageManager. */
  pnpm?: (checkout: string) => Promise<string[]>;
  timeoutMs?: number;
}

const pass = (ok: boolean): CheckResult => (ok ? "pass" : "fail");

/** What a case's hidden tests came to, by how each of its commands did. */
type Hidden = Pick<Graded, "hidden_tests" | "parts">;

/** The hidden tests of a case none of whose commands ran. */
const noneRan = ({ parts }: GoldenCase): Hidden => ({
  hidden_tests: "fail",
  ...(parts.length && { parts: Object.fromEntries(parts.map(({ name }) => [name, "fail"])) }),
});

/** Snapshots, keeps and grades the attempt; never throws for anything the attempt did. */
export async function gradeAttempt(input: GradeInput): Promise<Graded> {
  const { ran, golden } = input;
  const leak = await findLeak(ran, golden, input.slug);
  const failed = (error: string, harness = false): Graded => ({
    tip: golden.baseCommit,
    commits: 0,
    ...noneRan(golden),
    suite: "fail",
    guard: "fail",
    leak,
    error,
    harness,
  });
  let tip: string;
  try {
    tip = await snapshot(input);
  } catch (error) {
    const why = `couldn't snapshot its branch: ${(error as Error).message}`;
    return failed(why, !(error instanceof AttemptFault));
  }
  const mirror = ran.clone.mirror;
  const g = (...args: string[]) => git(["-C", mirror, ...SAFE, ...args], hardened(input.env));
  const range = `${golden.baseCommit}..${tip}`;
  const commits = Number((await g("rev-list", "--count", range)).trim());
  if (commits > 0) await keep(input, tip);
  const changes = await g("diff", "--name-status", "-z", "--no-renames", golden.baseCommit, tip);
  const found = protectedChanges(changes).map(named);
  // The harness's failure if git can't read the fix (not in the checkout, no parent): the attempt
  // is kept, its guard fails and its checks say nothing, and the secret scan still runs.
  const allowed =
    found.length > 0
      ? await allProtected(input.repo, golden, input.env).catch((error: Error) => error)
      : [];
  const guard = pass(Array.isArray(allowed) && found.every((change) => allowed.includes(change)));
  // What a file held at the base commit isn't the attempt's: docs that name what the scan looks for
  // would void every attempt that adds a line to them.
  const known = golden.baseCommit;
  const secret = commits > 0 ? await scanObjects(mirror, [range], input.env, known) : null;
  if (secret) {
    return {
      ...failed(`its commits hold ${secret}`),
      tip,
      commits,
      guard,
      leak: `a secret in its commits (${secret})`,
    };
  }
  if (allowed instanceof Error) {
    const why = `couldn't read what the fix changed: ${allowed.message}`;
    await appendFile(ran.paths.grading, `grading stopped: ${why}\n`, { mode: 0o600 });
    return { ...failed(why, true), tip, commits };
  }
  const manifests = changes.split("\0").some((path) => MANIFESTS.test(path));
  const tests = await runTests(input, tip, manifests).catch(async (error: Error) => {
    await appendFile(ran.paths.grading, `grading stopped: ${error.message}\n`, { mode: 0o600 });
    return {
      suite: "fail" as const,
      ...noneRan(golden),
      error: error.message,
      harness: !(error instanceof AttemptFault),
    };
  });
  return { tip, commits, guard, leak, ...tests };
}

/** A guard entry as "<status> <path>", so the fix's edit of a file allows no deleting or renaming it. */
const named = ({ status, paths }: { status: string; paths: string[] }) =>
  `${status} ${paths.join(" ")}`;

/**
 * The protected changes the case's real fix made, which an attempt may make too and no other (the
 * user, 2026-12-20): its merge commit against its first parent, the main branch before it, read
 * from the checkout. base..fix would also hold other PRs' changes. Only grading reads it, after
 * claude has ended, so no attempt sees it.
 */
export async function fixProtected(repo: string, fix: string, env: NodeJS.ProcessEnv) {
  const diff = ["diff", "--name-status", "-z", "--no-renames", `${fix}^1`, fix];
  return protectedChanges(await git(["-C", repo, ...SAFE, ...diff], hardened(env))).map(named);
}

/** The protected changes of every PR that built the case's fix: usually one, several for some big tickets. */
export async function allProtected(repo: string, golden: GoldenCase, env: NodeJS.ProcessEnv) {
  const merges = [...golden.earlierPrs.map(({ commit }) => commit), golden.fixCommit];
  const each = await Promise.all(merges.map((merge) => fixProtected(repo, merge, env)));
  return [...new Set(each.flat())];
}

/**
 * The clone's BRANCH, fetched into a new bare repo of the attempt's own (harvest: its `.git`
 * checked first, no config, hooks or lazy fetch, every object checked), with the base commit
 * fetched there first from the checkout.
 */
async function snapshot({ ran, repo, golden, env }: GradeInput): Promise<string> {
  const { mirror } = ran.clone;
  const safe = hardened(env);
  await mkdir(mirror, { recursive: true, mode: 0o700 });
  await git(["-C", mirror, ...SAFE, "init", "--quiet", "--bare"], safe);
  const fetch = ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head"];
  await git(
    ["-C", mirror, ...SAFE, ...fetch, repo, `${golden.baseCommit}:refs/bench/base`],
    safe,
    600_000,
  );
  return harvest(ran.clone, ran.attempt, env).catch((error: Error) => {
    throw new AttemptFault(error.message);
  });
}

/** The attempt's commits as a bundle and its final diff, beside its log, for review later. */
async function keep({ ran, golden, env }: GradeInput, tip: string) {
  const g = (...args: string[]) => git(["-C", ran.clone.mirror, ...SAFE, ...args], hardened(env));
  await g("update-ref", "refs/bench/tip", tip);
  await g(
    "bundle",
    "create",
    "--quiet",
    ran.paths.bundle,
    `refs/bench/tip`,
    `^${golden.baseCommit}`,
  );
  const diff = await g("diff", "--binary", golden.baseCommit, tip);
  await writeFile(ran.paths.diff, diff, { mode: 0o600 });
}

/** One command run in grading's sandbox, its output kept; throws once the run is stopped. */
type Boxed = (phase: Phase, command: string[]) => Promise<Run>;

/**
 * The base suite, then the hidden tests, in a fresh checkout of `tip` from the attempt's bare
 * repo. git sets it up outside the sandbox (no worker code runs there); install, suite and hidden
 * tests run in it, with a home folder, engine state and caches of the attempt's own. Each one's
 * output goes to the attempt's grading log as it ends. `manifests`: whether it changed MANIFESTS.
 */
async function runTests(input: GradeInput, tip: string, manifests: boolean) {
  const { ran, sandbox, signal } = input;
  const own = ran.paths.mirrors;
  const checkout = join(own, "checkout");
  const timeoutMs = input.timeoutMs ?? 15 * 60_000;
  for (const dir of ["home", "state", "tmp", "cache"])
    await mkdir(join(own, dir), { recursive: true });
  await writeFile(join(own, "npmrc"), "");
  const env = gradeEnv(input.env, own);
  const places = { dir: own, homes: homesOf(input.env), bins: (env.PATH ?? "").split(":") };
  const boxed: Boxed = async (phase, command) => {
    const { sh } = shell(checkout, { ...env, ...sandbox.env(phase) }, timeoutMs, signal);
    const ended = await sh(sandbox.wrap(command, phase, places));
    await appendFile(ran.paths.grading, logged(command, ended), { mode: 0o600 });
    if (signal?.aborted) throw new Error(STOPPED);
    return ended;
  };
  try {
    await mkdir(checkout, { recursive: true });
    const { must } = shell(checkout, env, timeoutMs, signal);
    await must("git init", ["git", "init", "-q"]);
    await must("fetching its commit", ["git", "fetch", "-q", "--no-tags", ran.clone.mirror, tip]);
    await must("checkout", ["git", "checkout", "-q", "--detach", tip]);
    const pnpm = await (input.pnpm ?? pnpmFromPackage)(checkout);
    await install(boxed, pnpm, manifests);
    const suite = await runSuite(boxed, pnpm, input.golden);
    await applyHidden(checkout, input);
    const hidden = await runHidden(boxed, input.golden);
    return { suite, ...hidden, error: null, harness: false };
  } finally {
    // Whatever the attempt's code left running in its grading folder (a daemon out of the group).
    await sweep([own]);
    await rm(checkout, { recursive: true, force: true });
  }
}

/**
 * Whether an install failed because the npm registry didn't answer or answered 5xx, as pnpm 12 and
 * the npm that fetches it say so. By the message, not the code: pnpm gives a package that doesn't
 * exist (404) the same code. Only for that registry: another one is the attempt's own choice.
 */
export const registryDown = (output: string) =>
  /https:\/\/registry\.npmjs\.org\/\S*: (error sending request|HTTP status server error)/.test(
    output,
  ) || /npm error (5\d\d .*|request to )https:\/\/registry\.npmjs\.org\//.test(output);

/** No lifecycle scripts: they could publish what they read through the registry proxy. */
async function install(boxed: Boxed, pnpm: string[], manifests: boolean) {
  const command = [...pnpm, "install", "--frozen-lockfile", "--ignore-scripts"];
  const { code, tail, output } = await boxed("install", command);
  if (code === 0) return;
  const why = `install failed\n${tail}`;
  throw manifests && !registryDown(output) ? new AttemptFault(why) : new Error(why);
}

async function runSuite(boxed: Boxed, pnpm: string[], { flakyTests }: GoldenCase) {
  const command = [...pnpm, "test", ...SUITE_TIMEOUTS, ...skipPattern(flakyTests)];
  return pass((await boxed("test", command)).code === 0);
}

/**
 * Puts the hidden tests in the checkout, from outside the sandbox. The suite has run the attempt's
 * code there by now, which may have rewritten its `.git/config`, and `git apply` runs a filter
 * that names. So git is told there is no repository, and reads no config at all. The patch applies
 * to the base commit, so if it doesn't here the attempt is in its way.
 */
async function applyHidden(checkout: string, { golden, env }: GradeInput) {
  const patch = join(golden.dir, "hidden-tests.patch");
  const noRepo = { ...hardened(env), GIT_DIR: "/dev/null" };
  const { must } = shell(checkout, noRepo, 60_000);
  await must("applying hidden-tests.patch", ["git", "apply", patch]).catch((error: Error) => {
    throw new AttemptFault(error.message);
  });
}

/** A big ticket's parts all run, whatever came of the ones before, so each says how it did. */
async function runHidden(boxed: Boxed, { hiddenTests, parts }: GoldenCase): Promise<Hidden> {
  const passes = async (command: string) => (await boxed("test", ["sh", "-c", command])).code === 0;
  if (parts.length === 0) {
    for (const command of hiddenTests)
      if (!(await passes(command))) return { hidden_tests: "fail" };
    return { hidden_tests: "pass" };
  }
  const results: Record<string, CheckResult> = {};
  for (const { name, command } of parts) results[name] = pass(await passes(command));
  return { hidden_tests: allParts(results), parts: results };
}

/** One command of the grading log: what ran, all it printed (its end, if long) and how it ended. */
const logged = (command: string[], { code, output }: Run) =>
  `$ ${command.join(" ")}\n${output.trimEnd()}\n[${code === null ? "killed" : `exit ${code}`}]\n\n`;

/** Only what tests need: PATH and locale, and a home, engine state and caches of the attempt's own. */
function gradeEnv(env: NodeJS.ProcessEnv, own: string): NodeJS.ProcessEnv {
  const kept = ["PATH", "LANG", "TERM", "USER", "LOGNAME", "SHELL"];
  const base = Object.fromEntries(kept.flatMap((name) => (env[name] ? [[name, env[name]]] : [])));
  return {
    ...base,
    HOME: join(own, "home"),
    TMPDIR: join(own, "tmp"),
    NPM_CONFIG_USERCONFIG: join(own, "npmrc"),
    npm_config_cache: join(own, "cache", "npm"),
    pnpm_config_store_dir: join(own, "cache", "pnpm-store"),
    XDG_CACHE_HOME: join(own, "cache", "xdg"),
    ELECTRON_SKIP_BINARY_DOWNLOAD: "1",
    ISTACK_SETTINGS: join(own, "state", "settings"),
    ISTACK_LEDGER: join(own, "state", "ledger.jsonl"),
    ISTACK_DB: join(own, "state", "conductor.db"),
  };
}

/**
 * What in an attempt's transcripts (its session's and its subagents') and log names the answer:
 * the fix commit (7 or more of its hex digits) or the source PR's or issue's page, for every PR that
 * built the fix; or, in a Bash command, WebFetch URL or WebSearch query, the repo's GitHub URL (an
 * attempt to look upstream). The base commit's files can't hold the first two, so reading them never
 * voids an attempt.
 */
export function leakIn(text: string, golden: GoldenCase, slug: string): string | null {
  const repo = slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const { fixCommit: commit, sourcePr: pr, sourceIssue: issue, earlierPrs } = golden;
  const page = (kind: string, number: number) =>
    new RegExp(`github\\.com/${repo}/${kind}/${number}\\b`, "i");
  const patterns: [string, RegExp][] = [];
  for (const one of [{ commit, pr, issue }, ...earlierPrs]) {
    patterns.push(["the fix commit", new RegExp(`\\b${one.commit.slice(0, 7)}`)]);
    patterns.push(["the source PR", page("pull", one.pr)]);
    if (one.issue !== null) patterns.push(["the source issue", page("issues", one.issue)]);
  }
  const hit = patterns.find(([, pattern]) => pattern.test(text));
  if (hit) return hit[0];
  const upstream = new RegExp(`github\\.com/${repo}\\b`, "i");
  return toolInputs(text).some((input) => upstream.test(input)) ? "the repo's GitHub URL" : null;
}

/** What a tool call would reach out with: Bash commands, WebFetch URLs, WebSearch queries. */
function toolInputs(text: string): string[] {
  const lines = text.split("\n").filter((line) => line.includes('"tool_use"'));
  return lines.flatMap((line) => blocksOf(line).flatMap(reachOf));
}

type Block = { type?: unknown; name?: unknown; input?: Record<string, unknown> };

/** The fields of the tools that reach out; Edit and Write content, say, is no attempt to. */
const REACHING: Record<string, string> = { Bash: "command", WebFetch: "url", WebSearch: "query" };

function reachOf(block: Block): string[] {
  const field = block?.type === "tool_use" ? REACHING[String(block.name)] : undefined;
  const value = field ? block.input?.[field] : undefined;
  return typeof value === "string" ? [value] : [];
}

/** A transcript line's message content blocks; none for any other line. */
function blocksOf(line: string): Block[] {
  try {
    const content = (JSON.parse(line) as { message?: { content?: unknown } }).message?.content;
    return Array.isArray(content) ? content : [];
  } catch {
    return [];
  }
}

/** The leak, if any, in the attempt's log and every transcript in its Claude config. */
async function findLeak(ran: Ran, golden: GoldenCase, slug: string): Promise<string | null> {
  const files = [...(await jsonlUnder(join(ran.paths.config, "projects"))), ran.paths.log];
  for (const file of files) {
    const text = await readFile(file, "utf8").catch(() => "");
    const found = leakIn(text, golden, slug);
    if (found) return `${found}, in ${file === ran.paths.log ? "its log" : "a transcript"}`;
  }
  return null;
}

async function jsonlUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
    .map((entry) => join(entry.parentPath, entry.name));
}
