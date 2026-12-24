// Runs test files in a copy of the repo and reads back what happened, test by test.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  type FileRun,
  type Place,
  RESULTS_VARIABLE,
  readResults,
  type TestRun,
} from "./results.ts";

const START_MS = 2 * 60_000;
/** The most a test is likely to take: an e2e test may set itself two minutes. */
const UNIT_MS = 30_000;
const APP_MS = 2 * 60_000;
const MOST_MS = 20 * 60_000;
/** A filter longer than this may not fit on a command line, so the whole files run. */
const LONGEST_FILTER = 100_000;

/** What the tests' processes get of this one's environment: nothing of GitHub's, so no test can
 * write this job's summary or outputs. */
const PASSED_ON = /^(PATH|HOME|USER|SHELL|LANG|LC_\w+|TZ|TMPDIR|CI|DISPLAY|XAUTHORITY|COLUMNS)$/;

const environment = (extra: Record<string, string> = {}) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => PASSED_ON.test(name))),
  ...extra,
});

/** A file to run, or only these tests of it, each stopped after `testMs` where the tool can. */
export interface Asked {
  file: string;
  tests?: TestRun[];
  testMs?: number;
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
const reporter = (name: string) => join(import.meta.dirname, `${name}-reporter.ts`);
const isPlaywright = ({ file }: { file: string }) => file.startsWith("e2e/");
/** Whether these files open the built app, as Playwright's do. */
export const needsApp = (files: { file: string }[]) => files.some(isPlaywright);

/** How a tool's run ended: all it said last, and its exit code (null for a signal or a late end). */
interface Ended {
  output: string;
  code: number | null;
  late: boolean;
}

/** Runs a tool in a process group of its own, ending all of it with the tool or after `ms`. */
function tool(dir: string, name: string, args: string[], ms: number, env = environment()) {
  return new Promise<Ended>((done) => {
    const child = spawn(join(dir, "node_modules/.bin", name), args, {
      cwd: dir,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let late = false;
    const keep = (chunk: Buffer) => (output = (output + chunk).slice(-10_000));
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const end = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {} // none of it is left
    };
    const timer = setTimeout(() => {
      late = true;
      end();
    }, ms);
    const finish = (code: number | null, said = "") => {
      clearTimeout(timer);
      end();
      child.stdout.destroy();
      child.stderr.destroy();
      done({ output: output + said, code, late });
    };
    child.on("error", (error) => finish(null, error.message));
    // Not "close": a process a test left behind can hold the output open.
    child.on("exit", (code) => finish(code));
  });
}

/** How long a run may take before it is ended as stuck: longer the more tests it runs. */
export function limitOf(asked: Asked[]): number {
  const each = asked.map(
    (one) => (one.tests?.length ?? 0) * (isPlaywright(one) ? APP_MS : UNIT_MS),
  );
  return Math.min(
    MOST_MS,
    each.reduce((sum, ms) => sum + ms, START_MS),
  );
}

/** Why a run's results can't be used, or null. Vitest and Playwright end with 0 or 1 when they ran
 * their tests; any other end, a signal's too, is something else's doing. */
function brokenBy({ output, code, late }: Ended, limit: number): string | null {
  if (late) return `it was stopped after ${Math.round(limit / 60_000)} minutes`;
  if (code === null) return "something ended it before it was done";
  if (code === 0 || code === 1) return null;
  return output.trim().split("\n").slice(-3).join(" ") || `it ended without a word, with ${code}`;
}

/** Runs one tool on `asked`; each file is marked broken when the run gave no results of its own. */
async function results(dir: string, name: string, args: string[], asked: Asked[]) {
  const place: Place = { path: `${dir}-results.json`, key: randomUUID() };
  rmSync(place.path, { force: true });
  const limit = limitOf(asked);
  const env = environment({ [RESULTS_VARIABLE]: JSON.stringify(place) });
  const ended = await tool(dir, name, args, limit, env);
  const why = brokenBy(ended, limit);
  const wrote = why ? null : readResults(place);
  if (wrote) return wrote;
  const broke = why ?? `it gave no results: ${ended.output.trim().split("\n").slice(-3).join(" ")}`;
  return asked.map(({ file }): FileRun => ({ file, loadError: null, broke, tests: [] }));
}

/** A tool's filter for the tests asked for, or none for whole files. */
function filter(asked: Asked[], flag: string, before: string, after: string): string[] {
  if (asked.some(({ tests }) => !tests)) return [];
  const picks = asked.flatMap(({ tests = [] }) => tests.map((test) => escaped(test.pick)));
  const pattern = `${before}(${picks.join("|")})${after}`;
  return pattern.length > LONGEST_FILTER ? [] : [flag, pattern];
}

async function vitest(dir: string, asked: Asked[], extra: string[]): Promise<FileRun[]> {
  if (asked.length === 0) return [];
  const args = ["run", "--allowOnly", "--includeTaskLocation", "--reporter", reporter("vitest")];
  const files = asked.map(({ file }) => file);
  const chosen = [...extra, ...filter(asked, "-t", "^", "$")];
  const ran = await results(dir, "vitest", [...args, ...chosen, ...files], asked);
  if (asked.length === 1 || !ran.some((one) => one.broke)) return ran;
  // One file can break a run for them all, so each runs alone to see which.
  const alone: FileRun[] = [];
  for (const one of asked) alone.push(...(await vitest(dir, [one], extra)));
  return alone;
}

/** One spec file at a time: one that can't load, or never ends, stops its whole run. */
async function playwright(dir: string, asked: Asked[], extra: string[]): Promise<FileRun[]> {
  const ran: FileRun[] = [];
  for (const one of asked) {
    const chosen = [
      ...(one.testMs ? ["--timeout", String(one.testMs)] : []),
      // Playwright puts a test's tags after its titles.
      ...filter([one], "--grep", " ", "( @\\S+)*$"),
      `^${escaped(join(dir, one.file))}$`,
    ];
    const args = ["test", "--reporter", reporter("playwright"), ...extra, ...chosen];
    const files = await results(dir, "playwright", args, [one]);
    ran.push(...files.map((run) => ({ ...run, file: one.file })));
  }
  return ran;
}

const each = async (dir: string, asked: Asked[], unit: string[], app: string[]) => [
  ...(await vitest(
    dir,
    asked.filter((one) => !isPlaywright(one)),
    unit,
  )),
  ...(await playwright(dir, asked.filter(isPlaywright), app)),
];

export const runTests = (dir: string, asked: Asked[]) =>
  each(dir, asked, ["--expect.requireAssertions"], ["--retries", "0", "--trace", "off"]);

/** The tests in `files` as they are in `dir`, without running them. */
export const listTests = (dir: string, files: string[]) =>
  // For Vitest, a name nothing matches: every file is loaded and every test skipped.
  each(
    dir,
    files.map((file) => ({ file })),
    ["-t", "(?!)"],
    ["--list"],
  );

/** Builds the app the Playwright tests open, or says why it couldn't. A copy with switches in it
 * has type errors, which don't stop the build, so only one that wrote nothing counts as broken. */
export async function build(dir: string): Promise<string | null> {
  const { output } = await tool(dir, "tsc", ["-p", "tsconfig.build.json"], START_MS);
  return existsSync(join(dir, "dist")) ? null : `the app didn't build: ${output.slice(-300)}`;
}
