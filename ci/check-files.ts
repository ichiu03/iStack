// What a PR does to its tests and checks, as far as its files and lines tell, for the test-change guard
// and for the engine, which shows it to the user: the words that silence a check, and where the tests run
// from. It says nothing of whether a check got looser. See docs/architecture.md, "Changed tests and
// checks".

/** A file of a PR, as GitHub lists it. */
export interface PrFile {
  filename: string;
  previous_filename?: string;
  status: string;
  /** How many lines changed. */
  changes?: number;
  /** Its diff; none for a binary file, or for one GitHub finds too big to show. */
  patch?: string;
}

/** git's letter for how GitHub says a file changed; any other is a change of its kind (`T`). */
const LETTER: Record<string, string> = {
  ...{ added: "A", modified: "M", removed: "D", renamed: "R100", copied: "C100" },
};
export const letterOf = ({ status }: PrFile) => LETTER[status] ?? "T";

/** A PR's files as `git diff --name-status -z` lists them, which is what the guard's rule reads. */
export const nameStatus = (files: PrFile[]): string =>
  files
    .map((file) => {
      const { filename, previous_filename = filename } = file;
      const letter = letterOf(file);
      const paths = /^[RC]/.test(letter) ? [previous_filename, filename] : [filename];
      return `${[letter, ...paths].join("\0")}\0`;
    })
    .join("");

/** What makes Biome, TypeScript or jscpd pass over code. TypeScript takes `nocheck` in any case. */
const SILENCER = /biome-ignore|@ts-(?:ignore|expect-error|nocheck)|jscpd:ignore/i;
/** What ends a stretch those pass over: without it, they pass over all that follows. */
const STRETCH_END = /(?:biome-|jscpd:)ignore-end/i;

/** TypeScript also reads UTF-16, where NULs stand between. */
const has = (what: RegExp, line: string) => what.test(line.replaceAll("\0", ""));
/** Whether a line has one that silences, wherever in it. */
export const silences = (line: string) => has(SILENCER, line);
/** Whether taking a line out silences more than before. */
export const widens = (line: string) => has(STRETCH_END, line);

/** Prose, where such words silence nothing. */
export const isProse = (path: string) => path.endsWith(".md");

/** The lines by which a diff of one file silences a check: added ones that do, and those it takes out that
 * ended that. git's own heading, which names the file, comes before its first `@@`; GitHub gives none. */
export function silencersIn(patch: string): string[] {
  const lines = patch.split("\n");
  const start = Math.max(
    0,
    lines.findIndex((line) => line.startsWith("@@ ")),
  );
  return lines
    .slice(start)
    .filter((line) =>
      line.startsWith("+") ? silences(line) : line.startsWith("-") && widens(line),
    )
    .map((line) => line.slice(1));
}

/** The folders lint, the types and the duplicate check look in (biome.json, tsconfig.json, .jscpd.json). */
const CHECKED = /^(?:engine|app|ci|e2e|test-support)\//;
/** What one of those passes over there, as a file or a folder: what .gitignore names, a package's own
 * folder, and any name that begins with a dot, which TypeScript skips (and lint, `.yarn`). */
const PASSED_OVER =
  /(?:^|\/)(?:\.|(?:node_modules|dist|test-results|playwright-report|out)(?:\/|$))/;
const CODE = /\.(?:[cm]?[jt]sx?|css)$/i;
const SCRIPT = /\.[cm]?[jt]sx?$/i;

/** How much of the checking a file of code gets: 3 for all of it, 2 for all but the duplicate check, 1 for
 * lint alone, 0 for less. All there is of it for a style sheet is lint. */
function checkedBy(path: string): number {
  if (!CHECKED.test(path) || PASSED_OVER.test(path)) return 0;
  if (/\.(?:[cm]?ts|css)$/.test(path)) return 3;
  if (path.endsWith(".tsx")) return 2;
  return /\.[cm]?jsx?$/.test(path) ? 1 : 0;
}

/** Whether a file is code that lint, the types or the duplicate check passes over. */
export const isUnchecked = (path: string) => CODE.test(path) && checkedBy(path) < 3;

/** Whether a file that is added at `path`, or moved there from `from`, is code that gets less of the
 * checking than it did, or than code elsewhere gets. */
export function leavesChecks(path: string, from?: string): boolean {
  if (!isUnchecked(path)) return false;
  const isSameKind =
    from !== undefined && CODE.test(from) && SCRIPT.test(from) === SCRIPT.test(path);
  return !isSameKind || checkedBy(from) > checkedBy(path);
}

/** Where `pnpm test` and `pnpm e2e` look for tests: vitest.config.ts, playwright.config.ts, and the
 * scripts of `test:alfred` in package.json. */
const COLLECTED = [
  /^(?:engine|app|ci)\/test\/(?:.+\/)?[^/]*\.test\.ts$/,
  /^e2e\/(?:.+\/)?[^/]*\.(?:test|spec)\.[cm]?[jt]sx?$/,
  /^\.claude\/skills\/alfred\/test-(?:file-drafts|voice-mode|typed-answers)\.sh$/,
];

/** Whether the tests in a file are run. */
export const isCollected = (path: string) =>
  !/(?:^|\/)node_modules\//.test(path) && COLLECTED.some((where) => where.test(path));
