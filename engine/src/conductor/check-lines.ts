// What a finished change does to the tests and checks that judge it, for the user to see before they
// label it: every such line as it was and as it is, whole, and plain facts, never a word on whether a
// check got looser. Which files count is the guard's rule (okayed-tests.ts). See docs/architecture.md,
// "Changed tests and checks".
import { isCollected, isProse, silences, widens } from "../../../ci/check-files.ts";
import type { ChangedCheck, ChecksChanged, EvidencePage } from "../api.ts";
import type { Gh } from "../gh.ts";
import { plain, quoted } from "../review/plain.ts";
import {
  changedFiles,
  type Guarded,
  type GuardedChanges,
  guardedChanges,
  isAway,
  isUnseen,
} from "./okayed-tests.ts";
import { type ChangedFile, EMPTY, PICTURE_OR_FONT, pathsOf } from "./risk.ts";

/** Lines that changed together, with those just above and below them. */
interface Block {
  before: string[];
  after: string[];
  above: string[];
  below: string[];
}

/** How many of the lines beside a change are kept, on each side of it. */
const BESIDE = 2;
const SIDES: Record<string, "before" | "after"> = { "-": "before", "+": "after" };

/** Reads a diff into blocks, line by line; each line beside a change goes to one block. */
class Blocks {
  readonly all: Block[] = [];
  #isOpen = false;
  #above: string[] = [];

  /** Another part of the file: nothing before it is beside what follows. */
  part(): void {
    this.#isOpen = false;
    this.#above = [];
    this.all.push({ before: [], after: [], above: [], below: [] });
  }

  changed(side: "before" | "after", text: string): void {
    if (!this.#isOpen) this.all.push({ before: [], after: [], above: this.#above, below: [] });
    this.#isOpen = true;
    this.#above = [];
    this.all.at(-1)?.[side].push(text);
  }

  beside(text: string): void {
    this.#isOpen = false;
    const last = this.all.at(-1);
    const isBelow =
      last && last.before.length + last.after.length > 0 && last.below.length < BESIDE;
    if (isBelow) last.below.push(text);
    else this.#above = [...this.#above, text].slice(-BESIDE);
  }
}

/** A diff's changed lines that are to be `shown`, in blocks. */
function blocksOf(patch: string, shown = (_line: string) => true): Block[] {
  const blocks = new Blocks();
  for (const line of patch.split("\n")) {
    const [side, text] = [SIDES[line[0] ?? ""], line.slice(1)];
    if (line.startsWith("@@ ")) blocks.part();
    else if (side && shown(line)) blocks.changed(side, text);
    else if (side === "after" || line.startsWith(" ")) blocks.beside(text);
  }
  return blocks.all.filter(({ before, after }) => before.length + after.length > 0);
}

/** Whether a diff's line silences a check, or takes out what ended that. */
const isSilencer = (line: string) =>
  line.startsWith("+") ? silences(line) : line.startsWith("-") && widens(line);

const TEST =
  /(?:(?<![.\w])(?:it|test)(?:\.(?!(?:describe|step)\b)\w+)*(?:\([^()]*\))?|\]\))\(\s*(["'`])((?:(?!\1)[^\\]|\\.)*)\1/g;
/** The names of the tests in these lines, less any in a comment. */
const namesIn = (lines: string[]): string[] => {
  const code = lines.filter((line) => !/^\s*(?:\/\/|\/?\*)/.test(line)).join("\n");
  return [...code.matchAll(TEST)].map((one) => one[2] ?? "");
};

/** The tests a file's blocks take out: named nowhere in what the PR writes. With other names in their
 * place, which became which can't be told, only that there are fewer. */
function testsGone(blocks: Block[], written: ReadonlySet<string>): string[] {
  return blocks.flatMap(({ before, after }) => {
    const had = namesIn(before);
    const gone = had.filter((name) => !written.has(name));
    const now = namesIn(after).filter((name) => !had.includes(name)).length;
    if (!now) return gone.map((name) => `The test ${named(name)} is gone.`);
    return gone.length > now ? [`${gone.length} tests here became ${now}.`] : [];
  });
}

/** Whether these lines read the same once their spaces, tabs and line endings are left out. */
const isSpaceOnly = ({ before, after }: Block) =>
  before.length > 0 &&
  after.length > 0 &&
  before.join("").replace(/\s/g, "") === after.join("").replace(/\s/g, "");

/** What became of the file itself, as GitHub tells it. One `edited` as well as renamed says so. Where another
 * repo's tests are run from isn't known here, so there each says so. */
function ofFile(file: ChangedFile, isLink: boolean, edited: boolean, isOwn: boolean): string[] {
  const { filename, previous_filename: was, status, sha } = file;
  if (status === "removed") return ["This file is gone."];
  const lost = isOwn && was && isCollected(was) && !isCollected(filename);
  return [
    was && (!isOwn || edited || !isCollected(filename)) && `This file was ${named(was)} before.`,
    lost && "It is no longer where the tests are looked for, so nothing in it is run.",
    isAway(file, isOwn) && "Lint, the types or the duplicate check pass over it.",
    isLink && "It is a link: what is read in its place is the file it leads to.",
    !isLink && status === "changed" && "It is another kind of file now, such as a link.",
    status === "added" && sha === EMPTY && "It is new, with nothing in it.",
    isUnseen(file) && "GitHub doesn't show all that changed in it.",
  ].filter((one) => typeof one === "string");
}

const wasProse = ({ previous_filename: was }: ChangedFile) =>
  was && isProse(was)
    ? [`This file was ${named(was)} before, where no line could silence a check.`]
    : [];

/** What shows as nothing or as a plain space, or as a line break or a turn that isn't there, so that
 * what stands before or after it reads as something else. */
const UNSHOWN = /(?![\t ])[\p{Cc}\p{Cf}\p{Z}\p{Default_Ignorable_Code_Point}]/gu;
const mark = (one: string) =>
  `\u27e8U+${one.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0")}\u27e9`;
/** Text with a mark for each of those. */
const visible = (one: string) => one.replace(UNSHOWN, mark).replaceAll("\t", "  ");

const MOST_PATH = 300;
/** A file's or test's name, in quotation marks nothing in it can close. */
const named = (name: string) => quoted(visible(name), MOST_PATH);
/** Lines as text, whole; null for none. */
const text = (lines: string[]) => (lines.length ? lines.map(visible).join("\n") : null);

const SPACES =
  "Where lines read the same before and after, only their spaces, tabs or line endings changed.";

/** What a file's change is told by: the facts, and its lines. */
function told(
  { file, blocks }: { file: ChangedFile; blocks: Block[] },
  is: Guarded,
  written: ReadonlySet<string>,
  isOwn: boolean,
) {
  if (is.lines_only)
    return { facts: wasProse(file), blocks: blocksOf(file.patch ?? "", isSilencer) };
  const tests = file.status === "removed" ? [] : testsGone(blocks, written);
  const spaces = blocks.some(isSpaceOnly) ? [SPACES] : [];
  return {
    facts: [...ofFile(file, is.link === true, blocks.length > 0, isOwn), ...tests, ...spaces],
    blocks,
  };
}

/**
 * What a PR with these files does to the tests and checks `guarded` names (okayed-tests.ts), file by file:
 * the one list there is of it. A file that only moved between places the tests are run from isn't in it.
 * `isOwn` is false for a repo that isn't iStack's.
 */
export function checkLines(files: ChangedFile[], guarded: Guarded[], isOwn = true): ChangedCheck[] {
  const all = files.map((file) => ({ file, blocks: blocksOf(file.patch ?? "") }));
  const written = new Set(all.flatMap(({ blocks }) => blocks.flatMap((one) => namesIn(one.after))));
  const locked = new Map(guarded.map((one) => [one.path, one]));
  return all.flatMap(({ file, blocks }): ChangedCheck[] => {
    const { filename, previous_filename = filename } = file;
    const is = locked.get(previous_filename) ?? locked.get(filename);
    if (!is) return [];
    const { facts, blocks: shown } = told({ file, blocks }, is, written, isOwn);
    const changes = shown.map(({ before, after, above, below }) => ({
      ...{ above: text(above), before: text(before), after: text(after), below: text(below) },
      lines: before.length + after.length,
    }));
    const only = {
      ...(is.lines_only && { lines_only: true as const }),
      ...(is.other && { other: true as const }),
    };
    if (!facts.length && !changes.length) return [];
    return [{ file: plain(visible(filename), MOST_PATH), facts, changes, ...only }];
  });
}

const MOST_SAID = 600;

/** What the PR's "Test changes" says of these files: the items that name one, else all of it. */
function saidOf(testChanges: string, files: ChangedCheck[]): string | null {
  const items = testChanges.split(/\n(?=\s*[-*] )/).map((one) => one.replace(/^\s*[-*] /, ""));
  const names = files.flatMap(({ file }) => [file, file.split("/").at(-1) ?? file]);
  const about = items.filter((item) => names.some((name) => item.includes(name)));
  const said = (about.length ? about : items).join(" ").trim();
  return !files.length || /^(?:none\W*)?$/i.test(said) ? null : quoted(said, MOST_SAID);
}

/** That list with its agent's words on it, for the page of a finished PR. */
export function checksChanged(
  files: ChangedFile[],
  { guarded, all, elsewhere }: GuardedChanges,
  { testChanges }: Pick<EvidencePage, "testChanges">,
): ChecksChanged {
  const list = checkLines(files, guarded, !elsewhere);
  const paths = new Set(guarded.map(({ path }) => path));
  const moved = files.filter(
    (one) => one.status === "renamed" && pathsOf(one).some((path) => paths.has(path)),
  );
  const isMoved = moved.length > checkLines(moved, guarded, !elsewhere).length;
  // In a file GitHub doesn't show whole, a line that can silence a check goes unseen; not by the guard.
  const isHidden = files.some(
    (one) => !isProse(one.filename) && !PICTURE_OR_FONT.test(one.filename) && isUnseen(one),
  );
  return {
    ...{ files: list, all: all && !isHidden, says: saidOf(testChanges, list) },
    ...(isMoved && { moved: true as const }),
  };
}

/** The same, read from GitHub; null when it can't be. */
export async function readChecksChanged(
  gh: Gh,
  repo: string,
  pr: number,
  page: EvidencePage,
): Promise<ChecksChanged | null> {
  try {
    const [files, base] = await Promise.all([
      changedFiles(gh, repo, pr),
      gh(["api", `repos/${repo}`, "--jq", ".default_branch"]),
    ]);
    return checksChanged(
      files,
      await guardedChanges(gh, { repo, pr, base: base.trim() }, files),
      page,
    );
  } catch {
    return null;
  }
}

/** The files named in the report; the rest are counted. */
const MOST_NAMED = 5;

/** Whether a PR changes a test or a check itself, by what could be read of it. */
export const changesChecks = (checks: EvidencePage["checks"]): boolean =>
  checks?.files.some(({ other }) => !other) ?? false;

/** What the report says of it: the facts, how many lines there are to see, and its agent's words. */
export function checkNotes({ checks }: Pick<EvidencePage, "checks">): string[] {
  if (!checks?.files.length) return [];
  const { files, says } = checks;
  const lines = files.flatMap(({ changes }) => changes).reduce((sum, one) => sum + one.lines, 0);
  const told = files.filter((one) => one.facts.length);
  const more = told.length - MOST_NAMED;
  const of = files.length > 1 ? `${files.length} files` : quoted(files[0]?.file ?? "");
  const many = `${lines} ${lines > 1 ? "lines" : "line"}`;
  const see = files.some(({ other }) => other)
    ? `The test-change guard asks about ${many} in ${of}; the ticket shows them.`
    : `It changes ${many} of tests and checks in ${of}; the ticket shows them.`;
  return [
    ...(lines ? [see] : []),
    ...told.slice(0, MOST_NAMED).map(({ file, facts }) => `${quoted(file)}: ${facts.join(" ")}`),
    ...(more > 0 ? [`${more} more of its files changed as a whole; the ticket names them.`] : []),
    ...(says ? [`Its agent says of its test changes: ${says}`] : []),
  ];
}
