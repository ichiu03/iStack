// What a finished change does to the tests and checks that judge it, for the user to see before they
// label it: every such line as it was and as it is, whole, and plain facts, never a word on whether a
// check got looser. Which files count is the guard's rule (okayed-tests.ts). See docs/architecture.md,
// "Changed tests and checks".
import { isCollected, isProse, silencersIn } from "../../../ci/check-files.ts";
import type { ChangedCheck, ChecksChanged, EvidencePage } from "../api.ts";
import type { Gh } from "../gh.ts";
import { plain, quoted } from "../review/plain.ts";
import { changedFiles, type Guarded, type GuardedChanges, guardedChanges } from "./okayed-tests.ts";
import type { ChangedFile } from "./risk.ts";

/** Lines that changed together. */
interface Block {
  before: string[];
  after: string[];
}

/** A diff's changed lines, in blocks. */
function blocksOf(patch: string): Block[] {
  const blocks: Block[] = [];
  let open = false;
  for (const line of patch.split("\n")) {
    const side = ({ "-": "before", "+": "after" } as const)[line[0] ?? ""];
    if (side && !open) blocks.push({ before: [], after: [] });
    if (side) blocks.at(-1)?.[side].push(line.slice(1));
    open = side !== undefined;
  }
  return blocks;
}

const TEST =
  /(?:(?<![.\w])(?:it|test)(?:\.\w+)*(?:\([^()]*\))?|\]\))\(\s*(["'`])((?:(?!\1)[^\\]|\\.)*)\1/g;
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
    if (!now) return gone.map((name) => `The test ${quoted(name)} is gone.`);
    return gone.length > now ? [`${gone.length} tests here became ${now}.`] : [];
  });
}

/** Whether GitHub shows fewer changed lines of a file than it counts. */
function isCut({ patch, changes = 0 }: ChangedFile): boolean {
  const shown = blocksOf(patch ?? "").flatMap(({ before, after }) => [...before, ...after]);
  return shown.length < changes;
}

/** What became of the file itself, as GitHub tells it. */
function ofFile(file: ChangedFile): string[] {
  const { filename, previous_filename: was, status, patch } = file;
  if (status === "removed") return ["This file is gone."];
  const unshown = isCut(file) || (patch === undefined && status !== "renamed");
  const lost = was && isCollected(was) && !isCollected(filename);
  return [
    was && (lost || !isCollected(filename)) && `This file was ${plain(was, MOST_PATH)} before.`,
    lost && "It is no longer where the tests are looked for, so nothing in it is run.",
    status === "changed" && "It is another kind of file now, such as a link.",
    unshown && "GitHub doesn't show all that changed in it.",
  ].filter((one) => typeof one === "string");
}

const wasProse = ({ previous_filename: was }: ChangedFile) =>
  was && isProse(was)
    ? [`This file was ${plain(was, MOST_PATH)} before, where no line could silence a check.`]
    : [];

const MOST_PATH = 300;
/** Lines as text, whole, with nothing in them that hides or turns others. */
const text = (lines: string[]) =>
  plain(lines.join("\n").replaceAll("\t", "  "), Number.POSITIVE_INFINITY, true);

/** What a file's change is told by: the facts, and its lines. */
function told(file: ChangedFile, isLocked: boolean, blocks: Block[], written: ReadonlySet<string>) {
  if (!isLocked) {
    const after = silencersIn(file.patch ?? "");
    return { facts: wasProse(file), blocks: after.length ? [{ before: [], after }] : [] };
  }
  const tests = file.status === "removed" ? [] : testsGone(blocks, written);
  return { facts: [...ofFile(file), ...tests], blocks };
}

/**
 * What a PR with these files does to the tests and checks `guarded` names (okayed-tests.ts), file by file:
 * the one list there is of it. A file that only moved between places the tests are run from isn't in it.
 */
export function checkLines(files: ChangedFile[], guarded: Guarded[]): ChangedCheck[] {
  const all = files.map((file) => ({ file, blocks: blocksOf(file.patch ?? "") }));
  const written = new Set(all.flatMap(({ blocks }) => blocks.flatMap((one) => namesIn(one.after))));
  const locked = new Map(guarded.map(({ path, lines_only }) => [path, !lines_only]));
  const lists = all.map(({ file, blocks }): ChangedCheck | null => {
    const { filename, previous_filename = filename } = file;
    const isLocked = locked.get(previous_filename) ?? locked.get(filename);
    if (isLocked === undefined) return null;
    const { facts, blocks: shown } = told(file, isLocked, blocks, written);
    const changes = shown.map(({ before, after }) => ({
      ...{ before: text(before), after: text(after), lines: before.length + after.length },
    }));
    return { file: plain(filename, MOST_PATH), facts, changes };
  });
  return lists.filter(
    (one) => one !== null && one.facts.length + one.changes.length > 0,
  ) as ChangedCheck[];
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
  { guarded, all }: GuardedChanges,
  { testChanges }: Pick<EvidencePage, "testChanges">,
): ChecksChanged {
  const list = checkLines(files, guarded);
  // In a file GitHub doesn't show whole, a line that can silence a check goes unseen; not by the guard.
  const isUnseen = files.some(
    (one) => one.status !== "removed" && !isProse(one.filename) && isCut(one),
  );
  return { files: list, all: all && !isUnseen, says: saidOf(testChanges, list) };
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
    return checksChanged(files, await guardedChanges(gh, repo, base.trim(), files), page);
  } catch {
    return null;
  }
}

/** The files named in the report; the rest are counted. */
const MOST_NAMED = 5;

/** What the report says of it: the facts, how many lines there are to see, and its agent's words. */
export function checkNotes({ checks }: Pick<EvidencePage, "checks">): string[] {
  if (!checks?.files.length) return [];
  const { files, says } = checks;
  const lines = files.flatMap(({ changes }) => changes).reduce((sum, one) => sum + one.lines, 0);
  const told = files.filter((one) => one.facts.length);
  const more = told.length - MOST_NAMED;
  const of = files.length > 1 ? `${files.length} files` : (files[0]?.file ?? "");
  return [
    ...(lines
      ? [
          `It changes ${lines} ${lines > 1 ? "lines" : "line"} of tests and checks in ${of}; the ticket shows them.`,
        ]
      : []),
    ...told.slice(0, MOST_NAMED).map(({ file, facts }) => `${file}: ${facts.join(" ")}`),
    ...(more > 0 ? [`${more} more of its files changed as a whole; the ticket names them.`] : []),
    ...(says ? [`Its agent says of its test changes: ${says}`] : []),
  ];
}
