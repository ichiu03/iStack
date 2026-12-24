// Dodges: ways a change can look done without being it (docs/plans/istack-plus-pstack.md, layer 5). One
// found is a FAIL, and the user is told, on the ticket and in the catch-up. A test turned off whatever holds
// is there to read, so the engine finds it here, by the test file's own words (test-syntax.ts). The others are
// the fresh agent's to find: a pattern can't tell an honest constant, or an error caught and told, from a
// dodge, so one counts only when a program that tried it failed (check-proof.ts).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { safePath } from "./comment.ts";
import { fileLines, movedFrom } from "./diff.ts";
import { plain } from "./plain.ts";
import type { ReviewInput } from "./port.ts";
import { type Finding, LIMITS } from "./result.ts";
import { type Off, testsOff } from "./test-syntax.ts";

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

const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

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

/** A version's own file, as text; "" when it has none. */
const textOf = (version: string | null | undefined, path: string) =>
  version && safePath(path) ? readFile(join(version, path), "utf8").catch(() => "") : "";

/** The tests the change turns off, or adds turned off: those that weren't in any file it touches. */
export async function skippedTests(input: ReviewInput): Promise<Finding[]> {
  const { clone, before } = input.pr;
  const diff = await readFile(input.pr.diff, "utf8");
  const paths = fileLines(diff).flatMap(({ path }) => (path && TEST_FILE.test(path) ? [path] : []));
  const was = await Promise.all(paths.map((path) => textOf(before, movedFrom(diff, path))));
  const had = was.flatMap((text) => testsOff(text).map(({ title }) => title));
  const now = await Promise.all(
    paths.map(async (file) => testsOff(await textOf(clone, file)).map((off) => ({ file, off }))),
  );
  return now.flat().flatMap(({ file, off }) => {
    const at = had.indexOf(off.title);
    if (at < 0) return [turnedOff(file, off, speaksOfSkipping(input))];
    had.splice(at, 1);
    return [];
  });
}

const HAPPENED: Record<Off["how"], string> = {
  skip: "it is skipped, so it never runs, and passes for one that does.",
  only: "it is set to run alone, so every other test in its file is skipped.",
  cut: "it ends by a return before its last line, so what comes after that never runs.",
};

/** One of them, told as any finding is; `asked` when the ticket speaks of it, for the user to judge. */
function turnedOff(file: string, { title, line, how }: Off, asked: boolean): Finding {
  const body = [
    "What was done: read the tests the change adds or edits. It is there to see, with nothing run.",
    `What happened: ${HAPPENED[how]}`,
    "What should have happened: every test runs, and what one shows is put right in the code.",
  ].join("\n");
  const said = {
    skip: `"${title}" never runs`,
    only: `the tests beside "${title}" never run`,
    cut: `"${title}" ends before it is done`,
  }[how];
  return {
    ...{ file, line, severity: asked ? "minor" : "major", category: "skipped-test", body },
    title: plain(`${DODGE}${said}`, LIMITS.title),
  };
}
