// A small built-in secret scan of what a run is about to push: common token shapes in any text it
// adds (every new file's bytes, every commit message, the PR's title and body) and file names
// that hold credentials. No dependency; it catches mistakes and the obvious, not a determined
// worker (see docs/architecture.md, "Runs").
import type { Gh } from "../gh.ts";

/**
 * Where a token can start, for a shape too plain to look for in the middle of a word (`sk-` is in
 * `task-`): at a word's start, or after what captured output puts before one, a colour code
 * (`ESC[32m`) or an escaped newline or tab (`\n`), whose last letter would otherwise make it one word.
 */
const START = String.raw`(?:\b|(?<=\[[\d;]{0,16}m)|(?<=\\[nrt]))`;

/**
 * What each pattern finds, in the words a run's reason uses. Every run is bounded and starts at a
 * literal prefix, so a scan stays linear in its input: a worker's file of millions of `a`s mustn't
 * freeze the engine (the scan runs on its main thread). A pattern only needs to see enough of a
 * token to know it, so the shapes end at the shortest length that counts. A prefix no word has
 * counts wherever it is, whatever comes right before it.
 */
const PATTERNS: [string, RegExp][] = [
  ["a GitHub token", /(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22})/],
  ["a GitLab token", /glpat-[A-Za-z0-9_-]{20}/],
  ["an npm token", /npm_[A-Za-z0-9]{36}\b/],
  ["an npm auth token", /_authToken[ \t]{0,8}=[ \t]{0,8}[^\s$]/],
  ["an AWS access key", /(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  [
    "an AWS secret key",
    /aws_?secret[\w-]{0,32}["']?[ \t]{0,8}[:=][ \t]{0,8}["']?[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+])/i,
  ],
  ["a private key", /-----BEGIN (?:[A-Z0-9]{1,16} ){0,4}PRIVATE KEY-----/],
  ["a Slack token", /xox[abposr]-[A-Za-z0-9-]{10}/],
  ["a Stripe key", /[sr]k_live_[A-Za-z0-9]{20}/],
  ["a Hugging Face token", /hf_[A-Za-z0-9]{30}/],
  ["an Anthropic API key", /sk-ant-[A-Za-z0-9_-]{20}/],
  ["an OpenAI API key", new RegExp(`${START}sk-(?:proj-)?[A-Za-z0-9_-]{32}`)],
  ["a Google API key", /AIza[0-9A-Za-z_-]{35}\b/],
  [
    "a password in a URL",
    new RegExp(`${START}[a-z][a-z0-9+.-]{0,31}://[^\\s/:@]{1,256}:[^\\s/@]{1,256}@`, "i"),
  ],
];

/**
 * What captured output can put inside a token without showing: colour codes (as they are, or
 * escaped, as JSON and source write them), NUL bytes (text in UTF-16) and characters of no width.
 * Those are here twice: as text, and as their UTF-8 bytes, since a blob is read a byte a character.
 */
const UNSEEN = new RegExp(
  [
    String.raw`(?:\x1b|\x9b|\\(?:u001[bB]|x1[bB]|0?33|e))\[[\d;:?]{0,32}[@-~]`,
    String.raw`[\0\xad\u180e\u200b-\u200f\u2060-\u2064\ufeff]`,
    String.raw`\xe2\x80[\x8b-\x8f]|\xe2\x81[\xa0-\xa4]|\xef\xbb\xbf|\xe1\xa0\x8e|\xc2\xad`,
  ].join("|"),
  "g",
);

/** A text as it looks, without what doesn't show in it. */
export const asShown = (text: string): string => text.replace(UNSEEN, "");

const inPlainText = (text: string) => PATTERNS.find(([, pattern]) => pattern.test(text))?.[0];

/**
 * The first secret-shaped thing in `text`, as what it is, or null, with what doesn't show (UNSEEN)
 * and without it. Binary is read as text. A token encoded or split on purpose isn't found.
 */
export function findSecret(text: string): string | null {
  const found = inPlainText(text);
  if (found) return found;
  const shown = asShown(text);
  return (shown.length < text.length && inPlainText(shown)) || null;
}

/** The patterns, to find every place they match. */
const EVERY = PATTERNS.map(([what, { source, flags }]) => [what, source, `${flags}g`] as const);
/** The most secret-shaped things of one file that are compared; one with more is taken as new. */
const MOST_COMPARED = 1000;
const KEY_BYTES = 16_384;

/** A line without the comment at its end, by how most languages begin one. */
const code = (line: string) => line.replace(/(?:\/\/|\/\*|#).*$/, "").trimEnd();
/** Whether a line goes on in the next: it is a comment or ends with an operator, or the next begins with one. */
const goesOn = (line: string, next: string) =>
  [line, code(line) || "+"].some((one) => /[+(\\|&?]/.test(one.slice(-1))) ||
  /^(?:[+?:]|\|\||&&)/.test(next);
const holdsValue = (line: string) => /[a-z0-9]/i.test(code(line));
/** What is left of a line of Markdown that only names the setting, in backticks, and a next line that may have its value. */
const [ONLY_NAMED, QUOTED] = [/^`[.,;:)]{0,3}$/, /^`|"|(?<![a-z0-9])'/i];

/**
 * An npm auth token's value, from its first character. That may be a quote or a backslash before the token, and
 * the token may be on a line after it, so it is all up to the end of the first line that has a letter or a digit
 * outside a comment, and of those the code goes on in. Blank lines don't count.
 */
function authValue(rest: string): string {
  const [first = "", ...more] = rest.split(/[\r\n]+/).flatMap((line) => line.trim() || []);
  const value = [first];
  let holds = holdsValue(first);
  for (const next of more) {
    const other = holds || (ONLY_NAMED.test(first) && !QUOTED.test(next));
    if (other && !goesOn(value.at(-1) ?? "", next)) break;
    value.push(next);
    holds ||= holdsValue(next);
  }
  return value.join("\n");
}

/**
 * How each goes on from the last character that its pattern saw, for those that may hold a space or a quote: a
 * key to its end, and a password to the last `@` of its address.
 */
const WHOLE: Record<string, (rest: string) => string | undefined> = {
  "a private key": (rest) => /^[\s\S]*?-----END/.exec(rest)?.[0],
  "a password in a URL": (rest) => /^(?:[^\s/]*@)?[^\s"'`]*/.exec(rest)?.[0],
  "an npm auth token": authValue,
};
/** How any other does: a token has neither in it. */
const token = (rest: string) => /^[^\s"'`]*/.exec(rest)?.[0];

/** The whole of what a pattern found in `text`, which it sees only enough of to know it. */
function wholeOf(what: string, text: string, { 0: found, index }: RegExpExecArray): string {
  const last = index + found.length - 1;
  const rest = text.slice(last, last + KEY_BYTES);
  return found.slice(0, -1) + ((WHOLE[what] ?? token)(rest) ?? rest);
}

/** All secret-shaped things in `text`, each whole, with what doesn't show (UNSEEN) and without it. */
function* wholes(text: string): Generator<{ what: string; whole: string }> {
  const shown = asShown(text);
  const forms = shown.length < text.length ? [text, shown] : [text];
  const looks = forms.flatMap((form) => EVERY.map((pattern) => [form, ...pattern] as const));
  for (const [form, what, source, flags] of looks) {
    for (const found of form.matchAll(new RegExp(source, flags))) {
      yield { what, whole: wholeOf(what, form, found) };
    }
  }
}

/** Those of a file that a newer version of it may hold too. */
function toCompare(text: string): string[] {
  const all = new Set<string>();
  for (const { whole } of wholes(text)) {
    if (all.size >= MOST_COMPARED) break;
    all.add(whole);
  }
  return [...all];
}

/** A file as it is on GitHub already, in one commit or in more; null for a text that is in none. */
export type Had = string | readonly string[] | null;

/**
 * The first secret-shaped thing in a file's `text` that `had`, the same file as it is on GitHub already,
 * doesn't hold word for word; null for none. With no `had`, any one counts.
 */
export function findNewSecret(text: string, had: Had): string | null {
  const first = findSecret(text);
  if (first === null || had === null) return first;
  const old = new Set([had].flat().flatMap(toCompare));
  let compared = 0;
  for (const { what, whole } of wholes(text)) {
    compared += 1;
    if (compared > MOST_COMPARED || !old.has(whole)) return what;
  }
  return null;
}

/** A file of a diff, as far as that shows it: its lines before the change and after it. */
interface Shown {
  was: string[];
  now: string[];
  /** Git says it is a copy, so what it held before is another file's. */
  copied: boolean;
}

/** A hunk's header: how many lines there were and are, 1 when it doesn't say, and the old line git names it by. */
const HUNK = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@([\s\S]*)$/;
const NO_NEWLINE = "\\ No newline at end of file";
/** How many lines, of the old file and of the new, one with this mark is. */
const MARKS: Record<string, readonly [number, number]> = { " ": [1, 1], "-": [1, 0], "+": [0, 1] };

/** Where the hunk ends whose first line is `at`: by its counts, so no text of a file is taken for a header. */
function hunkEnd(lines: string[], at: number, was: number, now: number): number {
  let [end, old, next] = [at, was, now];
  for (; old > 0 || next > 0; end += 1) {
    if (lines[end] === NO_NEWLINE) continue;
    const mark = MARKS[lines[end]?.[0] ?? ""];
    if (!mark) throw new Error("a hunk is cut off");
    old -= mark[0];
    next -= mark[1];
  }
  if (old < 0 || next < 0) throw new Error("a hunk isn't as long as it says");
  return end;
}

/** Notes a line that is in no hunk: a file's header, or what git says of one it shows no lines of. */
function readHeader(files: Shown[], line: string): void {
  const file = files.at(-1);
  if (line.startsWith("diff --git ")) files.push({ was: [], now: [], copied: false });
  else if (file?.now.length && line !== NO_NEWLINE) throw new Error("a file without its header");
  else if (file && line.startsWith("copy from ")) file.copied = true;
}

/** A diff's files, and the text that is in none of their hunks. Throws when any of it isn't as git writes one. */
function readDiff(diff: string): { files: Shown[]; rest: string[] } {
  const lines = diff.split("\n");
  if (lines.pop() !== "") throw new Error("a line is cut off");
  const [files, rest]: [Shown[], string[]] = [[], []];
  for (let at = 0; at < lines.length; ) {
    const line = lines[at] ?? "";
    const hunk = HUNK.exec(line);
    at += 1;
    if (!hunk) {
      rest.push(line);
      readHeader(files, line);
      continue;
    }
    const file = files.at(-1);
    if (!file) throw new Error("a hunk of no file");
    const [, was = "1", now = "1", near = ""] = hunk;
    const end = hunkEnd(lines, at, Number(was), Number(now));
    const shown = lines.slice(at, end).filter((one) => one !== NO_NEWLINE);
    const without = (mark: string) =>
      shown.filter((one) => one[0] !== mark).map((one) => one.slice(1));
    file.was.push(near, ...without("+"));
    file.now.push(near, ...without("-"));
    at = end;
  }
  return { files, rest };
}

/** The first secret in a diff that its files, as they were, don't show too. */
function secretInDiff(diff: string): string | null {
  let read: ReturnType<typeof readDiff>;
  try {
    read = readDiff(diff);
  } catch {
    return findSecret(diff);
  }
  const { files, rest } = read;
  const found = files.map(({ was, now, copied }) =>
    findNewSecret(now.join("\n"), copied ? null : was.join("\n")),
  );
  return findSecret(rest.join("\n")) ?? found.find((one) => one !== null) ?? null;
}

/**
 * What looks like a secret in the PR's diff or body, as GitHub has them now, or null. Throws when gh
 * can't show them, so a PR nobody could look over never counts as clean. `gh` is bound to its repo. What
 * a file's lines before the change show is on GitHub already, so the same after it isn't the PR's
 * (findNewSecret). The body, the files' names and a diff that can't be read as one are compared with nothing.
 */
export async function secretInPr(gh: Gh, pr: number): Promise<string | null> {
  const [diff, body] = await Promise.all([
    gh(["pr", "diff", String(pr)]),
    gh(["pr", "view", String(pr), "--json", "body", "--jq", ".body"]),
  ]);
  return findSecret(body) ?? secretInDiff(diff);
}

/**
 * Whether a file of this path holds credentials by its name: an env file with values (`.env`,
 * `.env.local`, not an example or template), an SSH key, a certificate store, `.npmrc`,
 * `credentials.json`.
 */
export function isSecretFile(path: string): boolean {
  const name = path.split("/").at(-1) ?? "";
  return (
    /^\.env(?:\.(?!example$|sample$|template$|dist$)[\w.-]+)?$/.test(name) ||
    /^id_(?:rsa|dsa|ecdsa|ed25519)/.test(name) ||
    /\.(?:pem|p12|pfx|key)$/.test(name) ||
    name === ".npmrc" ||
    name === "credentials.json"
  );
}
