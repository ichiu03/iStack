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

/** Whether a line has one, wherever in it. TypeScript also reads UTF-16, where NULs stand between. */
export const silences = (line: string) => SILENCER.test(line.replaceAll("\0", ""));

/** Prose, where such words silence nothing. */
export const isProse = (path: string) => path.endsWith(".md");

/** The lines a diff of one file adds that have one. git's own heading, which names the file, comes before
 * its first `@@`; GitHub gives none. */
export function silencersIn(patch: string): string[] {
  const lines = patch.split("\n");
  return lines
    .slice(
      Math.max(
        0,
        lines.findIndex((line) => line.startsWith("@@ ")),
      ),
    )
    .filter((line) => line.startsWith("+") && silences(line))
    .map((line) => line.slice(1));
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
