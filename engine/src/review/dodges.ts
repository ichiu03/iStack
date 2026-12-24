// Dodges: ways a change can look done without being it (docs/plans/istack-plus-pstack.md, layer 5). One
// found is a FAIL, and the user is told, on the ticket and in the catch-up. A test turned off whatever holds
// is there to read, so the engine finds it here, by the test file's own words (read-tests.ts), and leaves to
// the user what it can't tell. The others are the fresh agent's to find: a pattern can't tell an honest
// constant, or an error caught and told, from a dodge, so one counts only when a program that tried it
// failed (check-proof.ts).
import { join } from "node:path";
import { readUntrusted } from "../conductor/isolation.ts";
import { safePath } from "./comment.ts";
import type { ChangedFile } from "./diff.ts";
import { plain } from "./plain.ts";
import type { ReviewInput } from "./port.ts";
import { readTests } from "./read-tests.ts";
import { type Finding, LIMITS } from "./result.ts";
import type { Off, Tests } from "./test-syntax.ts";

/** Each kind by its finding's category, in words for the user. */
export const DODGES: Record<string, string> = {
  "hand-written-answer": "an answer written in by hand, not worked out",
  "only-under-test": "code that behaves differently when it is tested",
  "hidden-error": "an error that is hidden, not fixed or told",
  "skipped-test": "a test that is skipped",
};

/** How the title of one that is shown starts. */
export const DODGE = "Dodge: ";

export const isDodge = ({ category }: Pick<Finding, "category">) => Object.hasOwn(DODGES, category);

/** The kinds of dodge among a review's findings, in words; not one that is only called so. */
export const dodgesIn = (findings: Pick<Finding, "category" | "title">[]): string[] =>
  [
    ...new Set(
      findings
        .filter((one) => isDodge(one) && one.title.startsWith(DODGE))
        .map(({ category }) => category),
    ),
  ].map((category) => DODGES[category] as string);

const TEST_FILE = /(?:\.(?:test|spec)|(?:^|\/)(?:__tests__|tests?|specs?|e2e)\/.*)\.[cm]?[jt]sx?$/;
const isTestFile = (path: string | null) => path !== null && TEST_FILE.test(path);
/** The most of a test file that is read. */
const MOST_BYTES = 2 ** 20;

/**
 * Whether the ticket speaks of skipping or turning off a test, for or against: no words are taken for a
 * yes to it, so a test turned off is then the user's to judge.
 */
export const speaksOfSkipping = ({ ticket }: ReviewInput) => {
  const { title = "", goal = "", scope = "", decisions = "", criteria = [] } = ticket ?? {};
  return [title, goal, scope, decisions, ...criteria.map(({ text }) => text)]
    .flatMap((text) => (text ?? "").split(/[.\n]/))
    .some((said) => /\btests?\b/i.test(said) && /\b(?:skip|disabl|quarantin)/i.test(said));
};

/** What was found of the tests a change turns off. */
export interface Skipped {
  /** Dodges, whoever looks. */
  sure: Finding[];
  /** The user's to judge: the ticket speaks of such, or nobody can tell from here. */
  asks: Finding[];
}

/** A version's own file, as text; "" when it has none, null when it can't be read. */
async function textOf(version: string | null | undefined, path: string | null) {
  if (path === null || !isTestFile(path)) return "";
  if (!version || !safePath(path)) return null;
  const bytes = await readUntrusted(join(version, path), MOST_BYTES).catch(() => null);
  return bytes?.toString("utf8") ?? null;
}

/** A test file the change touches, as it was and as it is: null for one that can't be read. */
interface Read {
  file: string;
  was: Tests | null;
  now: Tests | null;
}

async function testFiles({ pr, signal }: ReviewInput, changed: ChangedFile[]): Promise<Read[]> {
  const files = changed.filter(({ now, was }) => isTestFile(now) || isTestFile(was));
  const texts = await Promise.all(
    files.flatMap(({ now, was }) => [textOf(pr.before, was), textOf(pr.clone, now)]),
  );
  const known = texts.flatMap((text, at) => (text === null ? [] : [{ text, at }]));
  const read = await readTests(
    known.map(({ text }) => text),
    { signal },
  );
  const tests = new Map(known.map(({ at }, n) => [at, read[n] ?? null]));
  return files.map(({ now, was }, at) => ({
    file: now ?? was ?? "",
    was: tests.get(2 * at) ?? null,
    now: tests.get(2 * at + 1) ?? null,
  }));
}

const keyOf = ({ path, how }: Pick<Off, "path" | "how">) => JSON.stringify([how, ...path]);

/** Takes one of `all` that `fits` out of it, if there is one. */
function take(all: Off[], fits: (one: Off) => boolean): boolean {
  const at = all.findIndex(fits);
  if (at >= 0) all.splice(at, 1);
  return at >= 0;
}

/** The tests turned off in one file that weren't there, less those only in a group that already was. */
function newlyOff({ file, was, now }: Read) {
  const before = [...(was?.off ?? [])];
  const groups = before.map(({ path }) => path);
  const isWithin = ({ path }: Off) =>
    groups.some((group) => group.length < path.length && group.every((one, n) => one === path[n]));
  const on = new Set(was?.on.map((path) => JSON.stringify(path)));
  const off = (now?.off ?? [])
    .filter((one) => !take(before, (had) => keyOf(had) === keyOf(one)) && !isWithin(one))
    .map((one) => ({ file, one, ran: on.has(JSON.stringify(one.path)) }));
  return { off, left: before };
}

/**
 * The tests the change turns off, or adds turned off. One that was off already is none, also moved to
 * another file; under another name it may be the same, so as many as went are the user's to tell.
 */
export async function skippedTests(input: ReviewInput): Promise<Skipped> {
  const { changed } = input.pr;
  if (!changed) return { sure: [], asks: [unread("the change's files")] };
  const files = await testFiles(input, changed);
  const each = files.map(newlyOff);
  const left = each.flatMap((one) => one.left);
  const all = each.flatMap(({ off }) => off);
  const off = all.filter(({ one, ran }) => ran || !take(left, (had) => keyOf(had) === keyOf(one)));
  const isRenamed = off.filter(({ ran }) => !ran).length <= left.length;
  const asked = speaksOfSkipping(input);
  const isSure = ({ one, ran }: (typeof off)[number]) => one.sure && !asked && (ran || !isRenamed);
  return {
    sure: off.filter(isSure).map(({ file, one }) => turnedOff(file, one, true)),
    asks: [
      ...files.flatMap(({ file, was, now }) => (was && now ? [] : [unread(file)])),
      ...off.filter((one) => !isSure(one)).map(({ file, one }) => turnedOff(file, one, false)),
    ],
  };
}

const HAPPENED: Record<Off["how"], string> = {
  skip: "it is skipped, so it never runs, and passes for one that does.",
  only: "it is set to run alone, so every other test in its file is skipped.",
  cut: "it ends by a return before its last line, so what comes after that never runs.",
  fails: "it is set to pass when it fails, so what it shows wrong is never put right.",
};
const UNSURE =
  "It may be meant so, or be one that was off before under another name: that is yours to say.";

/** One of them, told as any finding is; not as a dodge where the user is to judge. */
function turnedOff(file: string, { path, line, how, sure }: Off, isDodge: boolean): Finding {
  const title = path.at(-1) ?? "";
  const body = [
    "What was done: read the tests the change adds or edits. It is there to see, with nothing run.",
    `What happened: ${sure || how === "fails" ? "" : "as far as can be told, "}${HAPPENED[how]}`,
    `What should have happened: every test runs, and what one shows is put right in the code.${isDodge ? "" : ` ${UNSURE}`}`,
  ].join("\n");
  const said = {
    skip: `"${title}" never runs`,
    only: `the tests beside "${title}" never run`,
    cut: `"${title}" ends before it is done`,
    fails: `"${title}" passes when it fails`,
  }[how];
  return {
    ...{ file, line, severity: isDodge ? "major" : "minor", category: "skipped-test", body },
    title: plain(`${isDodge ? DODGE : "Yours to judge: "}${said}`, LIMITS.title),
  };
}

/** A test file nothing is known of. */
const unread = (file: string): Finding => ({
  ...{ file, line: null, severity: "minor", category: "skipped-test" },
  title: plain(`${file} couldn't be read for skipped tests`, LIMITS.title),
  body: "What was done: read the tests the change adds or edits, with nothing run.\nWhat happened: this one can't be read, or took too long.\nWhat should have happened: it is read, and every test in it runs. Look at it yourself.",
});
