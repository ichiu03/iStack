// Golden-case validation, run before every benchmark run; it spends no model tokens. Each case
// gets a throwaway repo holding only its base and fix commits, and must show:
//   - the hidden tests fail at the base commit
//   - they pass at the fix commit
//   - the existing suite passes at the base commit, twice (flaky_tests left out)
// A case that fails is reported, never patched.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { GoldenCase } from "./golden.ts";

export type Step = "hidden at base" | "hidden at fix" | "suite run 1" | "suite run 2";

export type CaseResult = {
  id: string;
  sourcePr: number;
  ok: boolean;
  /** Each step that ran, and whether it came out as it should. */
  steps: { step: Step; ok: boolean }[];
  /** Why the case failed, with the tail of the failing command's output. */
  reason?: string;
  seconds: number;
};

export type ValidateOptions = {
  /** The repo the commits are fetched from (read only). */
  repo: string;
  /** Where the throwaway repos go: never inside `repo` or `~/.istack`. Default: a temp folder. */
  workRoot?: string;
  /** How many cases run at once. */
  concurrency?: number;
  /** The command that runs pnpm in a checkout. Default: npx with the checkout's packageManager. */
  pnpm?: (checkout: string) => Promise<string[]>;
  /** Keep the throwaway repos, for a look at a failure. */
  keep?: boolean;
  /** Per-command limit, so a hung test fails its case instead of the whole run. */
  timeoutMs?: number;
};

/** How a command ended: its exit code (null if killed), its output's last lines, and all that was kept. */
export type Run = { code: number | null; tail: string; output: string };

const TAIL_LINES = 30;
/** The most of a command's output that is kept, from its end. */
const KEPT = 200_000;

// Vitest's 5 s default judges speed, not behaviour, and older commits predate the suite's fixes for
// a busy machine; with cases running side by side their slow tests time out. Every arm's grading
// should run the suite the same way.
export const SUITE_TIMEOUTS = ["--testTimeout=60000", "--hookTimeout=60000"];

/** SIGKILL to a process group; nothing if it is gone. */
function killGroup(pid: number | undefined) {
  try {
    if (pid) process.kill(-pid, "SIGKILL");
  } catch {}
}

/**
 * Runs a command in a process group of its own, which is killed when the command exits (whatever
 * it left behind in the group), at the timeout, or when `signal` aborts.
 */
export function run(
  command: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal?: AbortSignal,
) {
  return new Promise<Run>((done) => {
    const [file = "", ...args] = command;
    if (signal?.aborted) {
      return done({ code: null, tail: "the run was stopped", output: "the run was stopped" });
    }
    const child = spawn(file, args, { cwd, env, detached: true });
    const stop = () => killGroup(child.pid);
    const timer = setTimeout(stop, timeoutMs);
    signal?.addEventListener("abort", stop, { once: true });
    child.on("exit", stop);
    let output = "";
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-KEPT);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const settle = (result: Run) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      done(result);
    };
    child.on("error", (error) =>
      settle({ code: null, tail: error.message, output: error.message }),
    );
    child.on("close", (code, killed) => {
      const tail = output.trimEnd().split("\n").slice(-TAIL_LINES).join("\n");
      const why = killed ? `killed (${killed})\n` : "";
      settle({ code: killed ? null : code, tail: `${why}${tail}`, output: `${why}${output}` });
    });
  });
}

/** Commands in `cwd`: `sh` answers how one ended, `must` throws, with its output's tail, if it failed. */
export function shell(
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal?: AbortSignal,
) {
  const sh = (command: string[]) => run(command, cwd, env, timeoutMs, signal);
  const must = async (what: string, command: string[]) => {
    const { code, tail } = await sh(command);
    if (code !== 0) throw new Error(`${what} failed\n${tail}`);
  };
  return { sh, must };
}

/** `npx pnpm@<version>` from the checkout's packageManager, as corepack would pick it. */
export async function pnpmFromPackage(checkout: string): Promise<string[]> {
  const pkg = JSON.parse(await readFile(join(checkout, "package.json"), "utf8"));
  const version = /^pnpm@([\w.-]+)/.exec(pkg.packageManager ?? "")?.[1];
  return ["npx", "--yes", version ? `pnpm@${version}` : "pnpm"];
}

/** A vitest name filter that leaves out the listed tests (vitest has no exclude-by-name flag). */
export function skipPattern(names: string[]): string[] {
  if (names.length === 0) return [];
  const escaped = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return ["-t", `^(?!(${escaped.join("|")})$)`];
}

function inside(child: string, parent: string): boolean {
  const path = relative(parent, child);
  return path === "" || (!path.startsWith("..") && !path.startsWith("/"));
}

/** The work root, made and checked: throwaway repos never land in the repo or ~/.istack. */
async function workRootFor(options: ValidateOptions): Promise<string> {
  const root = options.workRoot ?? (await mkdtemp(join(tmpdir(), "istack-golden-")));
  await mkdir(root, { recursive: true });
  const real = await realpath(root);
  const forbidden = [await realpath(options.repo), join(homedir(), ".istack")];
  for (const place of forbidden) {
    if (inside(real, place)) throw new Error(`work root ${root} is inside ${place}`);
  }
  return real;
}

/** Validates one case in its own throwaway repo under workRoot. */
export async function validateCase(
  golden: GoldenCase,
  workRoot: string,
  options: ValidateOptions,
): Promise<CaseResult> {
  const started = Date.now();
  const checkout = join(workRoot, golden.id);
  const timeoutMs = options.timeoutMs ?? 15 * 60_000;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ELECTRON_SKIP_BINARY_DOWNLOAD: "1",
    // Belt and braces: anything that forgets its own temp paths still stays in the work root.
    ISTACK_SETTINGS: join(workRoot, `${golden.id}.state`, "settings"),
    ISTACK_LEDGER: join(workRoot, `${golden.id}.state`, "ledger.jsonl"),
    ISTACK_DB: join(workRoot, `${golden.id}.state`, "conductor.db"),
  };
  const steps: CaseResult["steps"] = [];
  const result = (reason?: string): CaseResult => ({
    id: golden.id,
    sourcePr: golden.sourcePr,
    ok: reason === undefined,
    steps,
    reason,
    seconds: Math.round((Date.now() - started) / 1000),
  });
  const { sh, must } = shell(checkout, env, timeoutMs);
  const patch = join(golden.dir, "hidden-tests.patch");
  const pnpm = options.pnpm ?? pnpmFromPackage;

  const checkoutAt = async (commit: string) => {
    await must("checkout", ["git", "checkout", "-q", "-f", "--detach", commit]);
    await must("clean", ["git", "clean", "-fdq"]);
    await must("install", [
      ...(await pnpm(checkout)),
      "install",
      "--frozen-lockfile",
      "--prefer-offline",
    ]);
  };
  /** Runs the hidden tests; returns the first command whose outcome isn't `expectPass`. */
  const hidden = async (step: Step, expectPass: boolean) => {
    await must("applying hidden-tests.patch", ["git", "apply", patch]);
    for (const command of golden.hiddenTests) {
      const { code, tail } = await sh(["sh", "-c", command]);
      if ((code === 0) !== expectPass) {
        steps.push({ step, ok: false });
        return `${step}: \`${command}\` ${expectPass ? "failed" : "passed"}\n${tail}`;
      }
    }
    steps.push({ step, ok: true });
    return undefined;
  };

  try {
    await mkdir(checkout, { recursive: true });
    await must("git init", ["git", "init", "-q"]);
    await must("fetching the base and fix commits", [
      "git",
      "fetch",
      "-q",
      "--no-tags",
      options.repo,
      golden.baseCommit,
      golden.fixCommit,
    ]);
    await checkoutAt(golden.baseCommit);
    for (const step of ["suite run 1", "suite run 2"] as const) {
      const { code, tail } = await sh([
        ...(await pnpm(checkout)),
        "test",
        ...SUITE_TIMEOUTS,
        ...skipPattern(golden.flakyTests),
      ]);
      steps.push({ step, ok: code === 0 });
      if (code !== 0) return result(`${step} failed at the base commit\n${tail}`);
    }
    const atBase = await hidden("hidden at base", false);
    if (atBase) return result(atBase);
    await checkoutAt(golden.fixCommit);
    return result(await hidden("hidden at fix", true));
  } catch (error) {
    return result((error as Error).message);
  } finally {
    if (!options.keep) await rm(checkout, { recursive: true, force: true });
  }
}

/** Validates every case, `concurrency` at a time; results come back in the cases' order. */
export async function validateCases(
  cases: GoldenCase[],
  options: ValidateOptions,
): Promise<{ workRoot: string; results: CaseResult[] }> {
  const workRoot = await workRootFor(options);
  const results: CaseResult[] = new Array(cases.length);
  let next = 0;
  const worker = async () => {
    while (next < cases.length) {
      const index = next++;
      results[index] = await validateCase(cases[index] as GoldenCase, workRoot, options);
    }
  };
  const lanes = Math.max(1, Math.min(options.concurrency ?? 3, cases.length));
  await Promise.all(Array.from({ length: lanes }, worker));
  if (!options.keep && !options.workRoot) await rm(workRoot, { recursive: true, force: true });
  return { workRoot, results };
}

const STEPS: Step[] = ["hidden at base", "hidden at fix", "suite run 1", "suite run 2"];
const HEADINGS: Record<Step, string> = {
  "hidden at base": "Fails at base",
  "hidden at fix": "Passes at fix",
  "suite run 1": "Suite 1",
  "suite run 2": "Suite 2",
};

/** A Markdown table, one row per case, then each failing case's reason. */
export function renderResults(results: CaseResult[]): string {
  const mark = (result: CaseResult, step: Step) => {
    const found = result.steps.find((one) => one.step === step);
    return found === undefined ? "not run" : found.ok ? "yes" : "NO";
  };
  const rows = results.map((result) =>
    [
      result.id,
      `#${result.sourcePr}`,
      ...STEPS.map((step) => mark(result, step)),
      result.ok ? "pass" : "FAIL",
      `${result.seconds}s`,
    ].join(" | "),
  );
  const header = ["Case", "PR", ...STEPS.map((step) => HEADINGS[step]), "Result", "Time"];
  const failures = results
    .filter((result) => !result.ok)
    .map((result) => `\n### ${result.id}\n${result.reason}`);
  const passed = results.filter((result) => result.ok).length;
  return [
    `| ${header.join(" | ")} |`,
    `|${header.map(() => "---").join("|")}|`,
    ...rows.map((row) => `| ${row} |`),
    "",
    `${passed} of ${results.length} cases pass validation.`,
    ...failures,
  ].join("\n");
}
