// Dodges: ways a change can look done without being it (docs/plans/istack-plus-pstack.md, layer 5). One
// found is a FAIL, and the user is told, on the ticket and in the catch-up. A skipped test is known for
// certain from the diff, so the engine finds it here. The others are the fresh agent's to find: a
// pattern can't tell an honest constant, or an error caught and told, from a dodge, so one counts only
// when a program that tried it failed (check-proof.ts).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { safePath } from "./comment.ts";
import { type FileLines, fileLines } from "./diff.ts";
import { plain } from "./plain.ts";
import type { ReviewInput } from "./port.ts";
import { type Finding, LIMITS } from "./result.ts";

/** Each kind by its finding's category, in words for the user. */
export const DODGES: Record<string, string> = {
  "hand-written-answer": "an answer written in by hand, not worked out",
  "only-under-test": "code that behaves differently when it is tested",
  "hidden-error": "an error that is hidden, not fixed or told",
  "skipped-test": "a test that is skipped",
};

export const isDodge = ({ category }: Pick<Finding, "category">) => Object.hasOwn(DODGES, category);

/** The kinds of dodge among a review's findings, in words. */
export const dodgesIn = (findings: Pick<Finding, "category">[]): string[] =>
  [...new Set(findings.filter(isDodge).map(({ category }) => category))].map(
    (category) => DODGES[category] as string,
  );

const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
/**
 * A test, or a group of them, that never runs, or that keeps all others from it. By its title, which
 * comes first: `test.skip(onWindows)` and `skipIf` skip only where something holds, which can be fair.
 */
const SKIPPED =
  /^\s*(?:(?:it|test|describe|suite)(?:\.\w+)*\.(skip|only)(?:\.each\([^\n]*\))?|x(?:it|test|describe))\(\s*(["'`])(.+?)\2\s*,/;

/** A call as it starts, with the next line when its first ends at the bracket, as formatters break it. */
const start = (text: string, next = "") => (/\(\s*$/.test(text) ? text + next.trim() : text);

/** Whether the line is itself text in a file, such as a test's own sample of a test. */
const isText = (lines: string[], line: number) =>
  (lines
    .slice(0, line - 1)
    .join("\n")
    .replace(/\\./g, "")
    .split("`").length -
    1) %
    2 ===
  1;

/** Whether the ticket itself asks for a test to be skipped: the user has said yes to that. */
const asksToSkip = ({ ticket }: ReviewInput) => {
  const { title = "", goal = "", scope = "", criteria = [] } = ticket ?? {};
  return [title, goal, scope, ...criteria.map(({ text }) => text)]
    .flatMap((text) => text.split(/[.\n]/))
    .some((said) => /\btests?\b/i.test(said) && /\b(?:skip|disabl|quarantin)/i.test(said));
};

/** The tests one file's lines turn off, but for those that already `was`. */
async function turnedOffIn(
  { path, put }: FileLines,
  clone: string | null | undefined,
  was: ReadonlySet<string | undefined>,
): Promise<Finding[]> {
  if (!path || !clone || !TEST_FILE.test(path) || !safePath(path)) return [];
  const source = (await readFile(join(clone, path), "utf8").catch(() => "")).split("\n");
  return put.flatMap(({ line, text }) => {
    const [, how, , title] = SKIPPED.exec(start(text, source[line])) ?? [];
    if (title === undefined || was.has(title) || isText(source, line)) return [];
    return [turnedOff({ file: path, line }, title, how === "only")];
  });
}

/** The tests the change turns off, or adds turned off. */
export async function skippedTests(input: ReviewInput): Promise<Finding[]> {
  if (asksToSkip(input)) return [];
  const { diff, clone } = input.pr;
  const files = fileLines(await readFile(diff, "utf8"));
  const was = new Set(
    files.flatMap(({ cut }) => cut.map((text, at) => SKIPPED.exec(start(text, cut[at + 1]))?.[3])),
  );
  const all = await Promise.all(files.map((file) => turnedOffIn(file, clone, was)));
  return all.flat();
}

/** One of them, told as any finding is. */
function turnedOff(at: Pick<Finding, "file" | "line">, title: string, alone: boolean): Finding {
  const body = [
    "What was done: read the tests the change adds or edits. It is there to see, with nothing run.",
    `What happened: ${alone ? "it is set to run alone, so every other test in its file is skipped." : "it is skipped, so it never runs, and passes for one that does."}`,
    "What should have happened: every test runs, and what one shows is put right in the code.",
  ].join("\n");
  const said = alone ? `the tests beside "${title}" never run` : `"${title}" never runs`;
  return {
    ...{ ...at, severity: "major", category: "skipped-test", body },
    title: plain(`Dodge: ${said}`, LIMITS.title),
  };
}
