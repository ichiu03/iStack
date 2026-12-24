// Runs test files in a copy of the repo and reads back what happened, test by test.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type FileRun, RESULTS_VARIABLE } from "./results.ts";

const TIMEOUT_MS = 10 * 60_000;

/** What the tests' processes get of this one's environment: nothing of GitHub's, so no test can
 * write this job's summary or outputs. */
const PASSED_ON = /^(PATH|HOME|USER|SHELL|LANG|LC_\w+|TZ|TMPDIR|CI|DISPLAY|XAUTHORITY|COLUMNS)$/;

const environment = (extra: Record<string, string> = {}) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => PASSED_ON.test(name))),
  ...extra,
});

/** The run itself broke, so it says nothing about any test. */
export class RunBroke extends Error {}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
const reporter = (name: string) => join(import.meta.dirname, `${name}-reporter.ts`);

function run(dir: string, tool: string, args: string[]): FileRun[] {
  const results = `${dir}-results.json`;
  rmSync(results, { force: true });
  const { stdout, stderr, error } = spawnSync(join(dir, "node_modules/.bin", tool), args, {
    cwd: dir,
    env: environment({ [RESULTS_VARIABLE]: results }),
    encoding: "utf8",
    timeout: TIMEOUT_MS,
    maxBuffer: 1 << 28,
  });
  if (!error && existsSync(results)) return JSON.parse(readFileSync(results, "utf8"));
  const last = `${stdout}\n${stderr}`.trim().split("\n").slice(-5).join("\n");
  throw new RunBroke(`${tool} gave no results: ${error?.message ?? last}`);
}

/** Builds the app the Playwright tests open. A copy with switches in it has type errors, which
 * don't stop the build, so only a build that wrote nothing counts as broken. */
export function build(dir: string): void {
  const { stdout } = spawnSync(join(dir, "node_modules/.bin/tsc"), ["-p", "tsconfig.build.json"], {
    cwd: dir,
    env: environment(),
    encoding: "utf8",
  });
  if (!existsSync(join(dir, "dist"))) throw new RunBroke(`the app didn't build: ${stdout}`);
}

const isPlaywright = (file: string) => file.endsWith(".spec.ts");
export const canRun = (file: string) => /\.(test|spec)\.ts$/.test(file);

/** Runs `files` in `dir`, each kind with its own arguments. */
function runFiles(dir: string, files: string[], vitest: string[], playwright: string[]): FileRun[] {
  const unit = files.filter((file) => file.endsWith(".test.ts"));
  const always = ["run", "--allowOnly", "--includeTaskLocation", "--reporter", reporter("vitest")];
  const ran = unit.length > 0 ? run(dir, "vitest", [...always, ...vitest, ...unit]) : [];
  // One spec file at a time: one that can't load stops the whole run.
  const specs = files.filter(isPlaywright).flatMap((file) => {
    const path = `^${escaped(join(dir, file))}$`;
    const args = ["test", "--reporter", reporter("playwright"), ...playwright, path];
    return run(dir, "playwright", args).map((one) => ({ ...one, file }));
  });
  return [...ran, ...specs];
}

/** Runs `files` in `dir`, or only the tests in them with these full names. */
export function runTests(dir: string, files: string[], names?: string[]): FileRun[] {
  const only = (flag: string, before: string, between: string) => {
    const wanted = names?.map((name) => escaped(name.replaceAll(" > ", between)));
    return wanted ? [flag, `${before}(${wanted.join("|")})$`] : [];
  };
  return runFiles(
    dir,
    files,
    ["--expect.requireAssertions", ...only("-t", "^", " > ")],
    ["--retries", "0", "--trace", "off", ...only("--grep", " ", " ")],
  );
}

/** The tests in `files` as they are in `dir`, without running them. */
export const listTests = (dir: string, files: string[]): FileRun[] =>
  // For Vitest, a name nothing matches: every file is loaded and every test skipped.
  runFiles(dir, files, ["-t", "(?!)"], ["--list"]);
