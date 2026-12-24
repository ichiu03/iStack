// What a red CI run's failing steps printed, read from GitHub's log of each failed job, for whoever
// fixes it. The log is untrusted (the PR's own code wrote most of it) and gets quoted in a brief and a
// public comment: so secrets and home folders are taken out here, and it is cut to its end, where
// tools say what failed. `gh run view --log-failed` isn't used: for runs like ours it can't tell one
// step from another ("UNKNOWN STEP") and prints the whole job.
import { findSecret } from "../conductor/secrets.ts";
import type { Gh } from "../gh.ts";
import { plain } from "./plain.ts";
import { type CiResult, failedJobs } from "./port.ts";

/** The most of a job's output that is kept: quoted, it has to fit a finding's body. */
const MOST = 3400;
/** The most of one line. */
const MOST_LINE = 400;
/** What quoting adds to a line: `> ` and its line break. */
const QUOTING = 3;

const TIME = /^\ufeff?\d{4}-\d\d-\d\dT[\d:.]+Z ?/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal colours start with ESC
const COLOUR = /\u001b\[[\d;?]*[ -/]*[@-~]/g;
/** How the runner's log opens each step, ends what it says of its settings, and marks an error. */
const STEP = "##[group]Run ";
const SETTINGS_END = "##[endgroup]";
const ERROR = "##[error]";

/** A test that passed: it takes room from what failed. */
const PASSED = /^\s*(?:[✓✔]|PASS\b|ok \d)/;

/** A drawn rule across the terminal, which says nothing. */
const RULE = /([─⎯━═=_-])\1{9,}/g;

/** The folder of whoever ran it, on Linux, macOS and Windows. */
const HOME =
  /\/(?:home|Users)\/[^/\s"'`:)]+|(?<![\w.~-])\/root(?![\w.-])|\b[A-Za-z]:\\Users\\[^\\\s"'`:)]+/g;

const HIDDEN = "(hidden)";
/** Secrets known by what they are called, not their shape, which `findSecret` goes by. */
const NAMED: [RegExp, string][] = [
  [
    /\b([A-Z0-9_]{0,64}(?:TOKEN|SECRET|PASSWORD|API_KEY)[A-Z0-9_]{0,64}["']?\s{0,4}[=:]\s{0,4})(?:"[^"]*"|'[^']*'|\S+)/g,
    `$1${HIDDEN}`,
  ],
  [/\b(Bearer|Basic) [\w.~+/=-]{16,}/gi, `$1 ${HIDDEN}`],
  [/\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]*/g, HIDDEN],
];

const KEY_START = /-----BEGIN [A-Z0-9 ]{0,64}PRIVATE KEY-----/;
const KEY_END = /-----END [A-Z0-9 ]{0,64}PRIVATE KEY-----/;

/** The lines with no secret in them: one that holds one goes whole, a private key with all its lines. */
function withoutSecrets(lines: string[]): string[] {
  const kept: string[] = [];
  let inKey = false;
  for (const line of lines) {
    const ends = KEY_END.test(line);
    if (inKey) {
      inKey = !ends;
      continue;
    }
    const secret = findSecret(line);
    inKey = KEY_START.test(line) && !ends;
    if (secret) kept.push(`(a line is left out: it holds what looks like ${secret})`);
    else kept.push(NAMED.reduce((text, [pattern, by]) => text.replace(pattern, by), line));
  }
  return kept;
}

/** A log's lines as text: no times, colours or other control characters. */
const textLines = (log: string) =>
  log
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => plain(line.replace(TIME, "").replace(COLOUR, ""), Number.POSITIVE_INFINITY));

/** What each step that logged an error printed, up to its last one; the whole log if none did. */
function failedSteps(lines: string[]): string[][] {
  const starts = lines.flatMap((line, i) => (line.startsWith(STEP) ? [i] : []));
  const steps = starts.map((start, i) => lines.slice(start, starts[i + 1]));
  const failed = steps.flatMap((step) => {
    const last = step.findLastIndex((line) => line.startsWith(ERROR));
    return last < 0 ? [] : [step.slice(step.indexOf(SETTINGS_END) + 1, last + 1)];
  });
  return failed.length ? failed : [lines];
}

/** The last of `lines` that fit in `most` characters once quoted, saying so when some didn't. */
function ending(lines: string[], most: number): string[] {
  const note = "(earlier output is left out)";
  let room = most - note.length - QUOTING;
  let from = lines.length;
  while (from > 0) {
    room -= (lines[from - 1] as string).length + QUOTING;
    if (room < 0) break;
    from--;
  }
  return from === 0 ? lines : [note, ...lines.slice(from)];
}

/** What the failed steps in a job's log printed: made safe to quote, and cut to their endings. */
export function failureOutput(log: string): string {
  const steps = failedSteps(textLines(log));
  const most = Math.floor(MOST / steps.length);
  const shown = steps.map((step) => {
    const lines = withoutSecrets(step)
      .filter((line) => !PASSED.test(line))
      .map((line) => line.replace(HOME, "~").replace(RULE, "$1$1$1").trimEnd())
      .map((line) => plain(line, MOST_LINE))
      .filter((line, i, all) => line !== "" || all[i - 1] !== "");
    return ending(lines, most).join("\n").trim();
  });
  return shown.join("\n").trim();
}

/** A red run with each failed job's output; a job whose log GitHub doesn't give goes without. */
export async function withOutput(gh: Gh, repo: string, ci: CiResult): Promise<CiResult> {
  if (ci.state !== "red") return ci;
  const failed = new Set(failedJobs(ci));
  const read = async (id: number) =>
    failureOutput(await gh(["api", `repos/${repo}/actions/jobs/${id}/logs`]));
  const jobs = ci.jobs.map(async (job) => {
    const output = failed.has(job) ? await read(job.id).catch(() => "") : "";
    return output ? { ...job, output } : job;
  });
  return { ...ci, jobs: await Promise.all(jobs) };
}
