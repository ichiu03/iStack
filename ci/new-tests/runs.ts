// Runs test files in a copy of the repo and reads back what happened, test by test.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type Clock, OUT_OF_TIME } from "./clock.ts";
import { inOwnSpace } from "./own-space.ts";
import { type FileRun, type Place, RESULTS_VARIABLE, readWrote, type TestRun } from "./results.ts";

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

/** The copy a run is in, and the time there is for it. */
export interface Where {
  dir: string;
  clock: Clock;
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

/** Runs a tool in a process space and group of its own, ending all of it with the tool, after `ms` or
 * when the check's time is up. */
function tool(where: Where, name: string, args: string[], ms: number, env = environment()) {
  const { dir, clock } = where;
  return new Promise<Ended>((done) => {
    if (clock.over) return done({ output: "", code: null, late: true });
    const [command = "", ...rest] = inOwnSpace([join(dir, "node_modules/.bin", name), ...args]);
    const child = spawn(command, rest, {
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
    const stop = () => {
      late = true;
      end();
    };
    const timer = setTimeout(stop, ms);
    clock.ended.addEventListener("abort", stop);
    const finish = (code: number | null, said = "") => {
      clearTimeout(timer);
      clock.ended.removeEventListener("abort", stop);
      end();
      child.stdout.destroy();
      child.stderr.destroy();
      // A shell between, as in a space of its own, turns a signal into a number over 128.
      done({ output: output + said, code: code !== null && code > 128 ? null : code, late });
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

/**
 * Runs one tool on `asked`; each file is marked broken when the run gave no results of its own. Of a run
 * that was stopped, what had already ended still counts: the reporter wrote it down at once.
 */
async function results(where: Where, name: string, args: string[], asked: Asked[]) {
  const place: Place = { path: `${where.dir}-results.json`, key: randomUUID() };
  rmSync(place.path, { force: true });
  const limit = limitOf(asked);
  const env = environment({ [RESULTS_VARIABLE]: JSON.stringify(place) });
  const ended = await tool(where, name, args, limit, env);
  const why = ended.late && where.clock.over ? OUT_OF_TIME : brokenBy(ended, limit);
  const wrote = why && !ended.late ? null : readWrote(place);
  if (wrote && !why) return wrote.files;
  const broke = why ?? `it gave no results: ${ended.output.trim().split("\n").slice(-3).join(" ")}`;
  return asked.map(({ file }): FileRun => {
    const early = wrote?.files.find((run) => run.file === file || run.file === "");
    if (early && wrote?.ended.includes(early.file)) return early;
    return { file, loadError: null, broke, tests: early?.tests ?? [] };
  });
}

/** A tool's filter for the tests asked for, or none for whole files. */
function filter(asked: Asked[], flag: string, before: string, after: string): string[] {
  if (asked.some(({ tests }) => !tests)) return [];
  const picks = asked.flatMap(({ tests = [] }) => tests.map((test) => escaped(test.pick)));
  const pattern = `${before}(${picks.join("|")})${after}`;
  return pattern.length > LONGEST_FILTER ? [] : [flag, pattern];
}

async function vitest(where: Where, asked: Asked[], extra: string[]): Promise<FileRun[]> {
  if (asked.length === 0) return [];
  const args = ["run", "--allowOnly", "--includeTaskLocation", "--reporter", reporter("vitest")];
  const files = asked.map(({ file }) => file);
  const chosen = [...extra, ...filter(asked, "-t", "^", "$")];
  const ran = await results(where, "vitest", [...args, ...chosen, ...files], asked);
  if (asked.length === 1 || where.clock.over || !ran.some((one) => one.broke)) return ran;
  // One file can break a run for them all, so each it left without results runs alone to see which.
  const kept = ran.filter((run) => !run.broke);
  for (const one of asked)
    if (!kept.some(({ file }) => file === one.file))
      kept.push(...(await vitest(where, [one], extra)));
  return kept;
}

/** One spec file at a time: one that can't load, or never ends, stops its whole run. */
async function playwright(where: Where, asked: Asked[], extra: string[]): Promise<FileRun[]> {
  const ran: FileRun[] = [];
  for (const one of asked) {
    const chosen = [
      ...(one.testMs ? ["--timeout", String(one.testMs)] : []),
      // Playwright puts a test's tags after its titles.
      ...filter([one], "--grep", " ", "( @\\S+)*$"),
      `^${escaped(join(where.dir, one.file))}$`,
    ];
    const args = ["test", "--reporter", reporter("playwright"), ...extra, ...chosen];
    const files = await results(where, "playwright", args, [one]);
    ran.push(...files.map((run) => ({ ...run, file: one.file })));
  }
  return ran;
}

const each = async (where: Where, asked: Asked[], unit: string[], app: string[]) => [
  ...(await vitest(
    where,
    asked.filter((one) => !isPlaywright(one)),
    unit,
  )),
  ...(await playwright(where, asked.filter(isPlaywright), app)),
];

export const runTests = (where: Where, asked: Asked[]) =>
  each(where, asked, ["--expect.requireAssertions"], ["--retries", "0", "--trace", "off"]);

/** The tests in `files` as they are there, without running them. */
export const listTests = (where: Where, files: string[]) =>
  // For Vitest, a name nothing matches: every file is loaded and every test skipped.
  each(
    where,
    files.map((file) => ({ file })),
    ["-t", "(?!)"],
    ["--list"],
  );

/** Builds the app the Playwright tests open, or says why it couldn't. A copy with switches in it
 * has type errors, which don't stop the build, so only one that wrote nothing counts as broken. */
export async function build(where: Where): Promise<string | null> {
  const { output } = await tool(where, "tsc", ["-p", "tsconfig.build.json"], START_MS);
  return existsSync(join(where.dir, "dist")) ? null : `the app didn't build: ${output.slice(-300)}`;
}
