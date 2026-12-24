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

/**
 * The folder of whoever ran it, on Linux, macOS and Windows. A name on the last two may have spaces:
 * then it ends at the next slash or quote.
 */
const HOME = new RegExp(
  [
    String.raw`\/home\/[^/\s"'\`:)]+`,
    String.raw`(?<![\w.~-])\/root(?![\w.-])`,
    String.raw`(?:\/Users\/|\b[A-Za-z]:\\+Users\\+)(?:[^/\\\s"'\`:)]+(?: [^/\\\s"'\`:)]+){1,3}(?=[/\\"'\`])|[^/\\\s"'\`:)]+)`,
  ].join("|"),
  "g",
);

const HIDDEN = "(hidden)";
/** What a name that holds a secret has in it, in any case. */
const SECRET_NAME =
  "(?:token|secret|passw(?:or)?d|passphrase|pwd|credential|(?:api|access|private|signing|encryption|auth)[_-]?key)";
/** A value: up to the end of its quotes, which may be escaped (JSON in a string), else one word. */
const VALUE = String.raw`(?:(\\*)(["'])[\s\S]*?(?:(?<!\\)\2\3|$)|\S+)`;
/** Secrets known by what they are called, not their shape, which `findSecret` goes by. */
const NAMED: [RegExp, string][] = [
  [
    new RegExp(String.raw`(${SECRET_NAME}[\w.-]{0,64}\\*["']?\s{0,4}[=:]\s{0,4})${VALUE}`, "gi"),
    `$1${HIDDEN}`,
  ],
  [
    new RegExp(String.raw`(--[\w-]{0,64}?${SECRET_NAME}[\w-]{0,64}\s{1,4})${VALUE}`, "gi"),
    `$1${HIDDEN}`,
  ],
  [/\b(Bearer|Basic) [\w.~+/=-]{16,}/gi, `$1 ${HIDDEN}`],
  // A web token. Each part is bounded, or a long run of its letters would take a scan per start in it.
  [/\beyJ[\w-]{10,2000}\.[\w-]{10,2000}(?:\.[\w-]{0,2000})?/g, HIDDEN],
];

/** The most of a line that is looked at by name: more than is shown, and a bound on what that takes. */
const MOST_READ = 2000;
/** What is dropped from the end of a line cut there: a secret cut in two may not be known as one. */
const UNSURE = 100;

/** A line without the secrets in it that are known by their names. */
function withoutNamed(line: string): string {
  const cut = line.length > MOST_READ;
  const read = cut ? line.slice(0, MOST_READ) : line;
  const clean = NAMED.reduce((text, [pattern, by]) => text.replace(pattern, by), read);
  return cut ? `${clean.slice(0, -UNSURE)}…` : clean;
}

const KEY_START = /-----BEGIN [A-Z0-9 ]{0,64}PRIVATE KEY-----/;
const KEY_END = /-----END [A-Z0-9 ]{0,64}PRIVATE KEY-----/;
/** A line that may be a private key's own: one word, or a header of an encrypted one. */
const KEY_LINE = /^\s*(?:\S*|(?:Proc-Type|DEK-Info): .*)\s*$/;

/** The line after the private key that opens at `start`: past its end, or, with none, its own lines. */
function afterKey(lines: string[], start: number): number {
  if (KEY_END.test(lines[start] as string)) return start + 1;
  const marked = (line: string, i: number) =>
    i > start && (KEY_END.test(line) || KEY_START.test(line));
  const end = lines.findIndex(marked);
  if (end >= 0 && KEY_END.test(lines[end] as string)) return end + 1;
  const other = lines.findIndex((line, i) => i > start && !KEY_LINE.test(line));
  return other < 0 ? lines.length : other;
}

/** The lines with no known secret in them: one that holds one goes whole, a private key with its lines. */
function withoutSecrets(lines: string[]): string[] {
  const kept: string[] = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i] as string;
    const secret = findSecret(line);
    kept.push(secret ? `(a line is left out: it holds what looks like ${secret})` : line);
    i = KEY_START.test(line) ? afterKey(lines, i) : i + 1;
  }
  return kept;
}

export const withoutColour = (text: string) => text.replace(COLOUR, "");

/** A log's lines as text: no times, colours or other control characters. */
const textLines = (log: string) =>
  log
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => plain(withoutColour(line.replace(TIME, "")), Number.POSITIVE_INFINITY));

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

/** A line safe to quote: no value named as a secret, home folder or drawn rule, and not too long. */
const safe = (line: string) =>
  plain(withoutNamed(line).replace(HOME, "~").replace(RULE, "$1$1$1").trimEnd(), MOST_LINE);

/**
 * The last of `lines`, made safe, that fit in `most` characters once quoted, saying so when some
 * didn't. Only those are made safe: a log may be of millions of lines, on the engine's main thread.
 */
function ending(lines: string[], most: number): string[] {
  const note = "(earlier output is left out)";
  let room = most - note.length - QUOTING;
  const kept: string[] = [];
  for (const line of lines.toReversed()) {
    const shown = safe(line);
    room -= shown.length + QUOTING;
    if (room < 0) return [note, ...kept.reverse()];
    kept.push(shown);
  }
  return kept.reverse();
}

/** Output of someone else's code, every line of it safe to quote where anyone may read it. */
export const quotable = (text: string): string =>
  withoutSecrets(textLines(text)).map(safe).join("\n");

/** What the failed steps in a job's log printed: made safe to quote, and cut to their endings. */
export function failureOutput(log: string): string {
  const steps = failedSteps(textLines(log));
  const most = Math.floor(MOST / steps.length);
  const shown = steps.map((step) => {
    const lines = withoutSecrets(step)
      .filter((line) => !PASSED.test(line))
      .filter((line, i, all) => line.trim() !== "" || all[i - 1]?.trim() !== "");
    return ending(lines, most).join("\n").trim();
  });
  return shown.join("\n").trim();
}

/** gh prints a log with colours in it only when told that it may, from the version that has the flag. */
const RAW = "--allow-escape-sequences";

async function readLog(gh: Gh, path: string): Promise<string> {
  try {
    return await gh(["api", RAW, path]);
  } catch (error) {
    if (!ghSaid(error).includes(`unknown flag: ${RAW}`)) throw error;
    return gh(["api", path]);
  }
}

/** What gh said as it failed, without the command that Node puts before it. */
function ghSaid(error: unknown): string {
  const { message = "", stderr } = error as Error & { stderr?: string };
  return stderr?.trim() || message.replace(/^Command failed: .*\n?/, "").trim() || message;
}

/** A red run with each failed job's output, or why GitHub didn't give its log. */
export async function withOutput(gh: Gh, repo: string, ci: CiResult): Promise<CiResult> {
  if (ci.state !== "red") return ci;
  const failed = new Set(failedJobs(ci));
  const jobs = ci.jobs.map(async (job) => {
    if (!failed.has(job)) return job;
    try {
      const log = await readLog(gh, `repos/${repo}/actions/jobs/${job.id}/logs`);
      return { ...job, output: failureOutput(log) || "(nothing)" };
    } catch (error) {
      return {
        ...job,
        noOutput: plain(
          withoutSecrets(textLines(ghSaid(error)))
            .map(safe)
            .join(" "),
          200,
        ),
      };
    }
  });
  return { ...ci, jobs: await Promise.all(jobs) };
}
