// What gets looser in a file of tests: a test that is skipped or taken out, a check in one that is gone
// or asks less.
import { basename } from "node:path/posix";
import { apart, type Block, type Changed, GONE, type Looser, paired } from "./loosened-diff.ts";
import { numberLooser } from "./loosened-settings.ts";

const TITLE =
  /(?:(?<![.\w])(?:it|test|describe|suite)(?:\.\w+)*(?:\([^()]*\))?|\]\))\(\s*(["'`])((?:(?!\1).)*)\1/g;
const titles = (lines: string[]) =>
  [...lines.join("\n").matchAll(TITLE)].map((one) => one[2] ?? "");

const SKIPS =
  /(?<![.\w])(?:it|test|describe|suite)(?:\.\w+)*\.(?:skip|todo|fixme|fails|skipIf|runIf)\b|\b(?:skip|todo)\s*:\s*true\b|(?<![.\w])x(?:it|test|describe)\(|\b(?:ctx|context|t|this)\.skip\(/;
/** One that is skipped only where something holds. */
const SOMETIMES = /\.(?:skipIf|runIf)\b|\.(?:skip|fixme)\(\s*[^\s"'`)]/;
const FOCUS = /(?<![.\w])(?:it|test|describe|suite)(?:\.\w+)*\.only\b|\bonly\s*:\s*true\b/;

/** The tests a block skips that it didn't before. */
function skipped({ cut, put }: Block, inFile: string): Looser[] {
  const found = (pattern: RegExp) => {
    const had = cut.filter((line) => pattern.test(line)).length;
    return put.filter((line) => pattern.test(line)).slice(had);
  };
  const named = (line: string) => {
    const [title] = titles([line]);
    return title === undefined ? null : `"${title}"`;
  };
  return [
    ...found(SKIPS).map((line) => ({
      check: named(line) ? `the test ${named(line)}` : `a test in ${inFile}`,
      before: "runs",
      after: SOMETIMES.test(line) ? "skipped in some cases" : "skipped",
    })),
    ...found(FOCUS).map((line) => ({
      check: `every test beside ${named(line) ?? `one in ${inFile}`}`,
      before: "runs",
      after: "skipped",
    })),
  ];
}

/** The tests a block takes out: not elsewhere in the PR, and with no new title in their place. */
function takenOut({ cut, put }: Block, all: ReadonlySet<string>): string[] {
  const [had, has] = [titles(cut), titles(put)];
  const everywhere = titles([...all]);
  const renamed = has.filter((title) => !had.includes(title)).length;
  return had.filter((title) => !everywhere.includes(title)).slice(renamed);
}

const CHECKS = /\bexpect(?:\.\w+)*\(|\bassert\w*[.(]|^(?:check|expect|assert)\w* /;
const VAGUE =
  /\.(?:toBeDefined|toBeTruthy|toBeTypeOf|toBeInstanceOf|toHaveBeenCalled|toThrow)\(\)|\.not\.(?:toBeNull|toBeUndefined|toThrow)\(|expect\.any(?:thing)?\(/;
const BOUND = /\.(toBeLessThan|toBeGreaterThan|toBeCloseTo)(?:OrEqual)?\((?:.*, *)?(-?[\d_.]+)\)/;

/** A check that lets more pass than the one it took the place of. */
function asksLess(file: string, was: string, is: string): Looser[] {
  const [old, now] = [BOUND.exec(was), BOUND.exec(is)];
  if (old && now && old[1] === now[1]) {
    const [, kind = "", before = ""] = old;
    const after = now[2] ?? "";
    // By a name that says which way is looser.
    const name = kind === "toBeLessThan" ? "most" : "min";
    return numberLooser(file, name, before, after) ? [{ part: kind, before, after }] : [];
  }
  return VAGUE.test(is) && !VAGUE.test(was) ? [{ before: was, after: is }] : [];
}

function fewerChecks(file: string, block: Block, all: ReadonlySet<string>): Looser[] {
  const { cut, put } = apart(block);
  const had = cut.filter((line) => CHECKS.test(line) && !all.has(line));
  const has = put.filter((line) => CHECKS.test(line));
  const { pairs, lost } = paired(had, has, () => true);
  return [
    ...pairs.flatMap(([was, is]) => asksLess(file, was, is)),
    ...lost.map((before) => ({ before, after: GONE })),
  ];
}

export function testsLooser({ file, blocks, put }: Changed): Looser[] {
  return blocks.flatMap((block) => {
    const out = takenOut(block, put);
    return [
      ...skipped(block, basename(file)),
      ...out.map((title) => ({ check: `the test "${title}"`, before: "there", after: "deleted" })),
      ...(out.length ? [] : fewerChecks(file, block, put)),
    ];
  });
}
