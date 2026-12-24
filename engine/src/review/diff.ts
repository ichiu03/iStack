// The diff's lines, by file: where a finding's `file:line` must fall to count as "in the diff", and what a
// change puts in and takes out.

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** A file's lines in a diff. */
export interface FileLines {
  /** On the head side; null for a deleted file, and for a path git had to quote (odd characters). */
  path: string | null;
  /** The lines it adds or changes, as they are at the head. */
  put: { line: number; text: string }[];
  /** The lines it takes out, or as they were before a change. */
  cut: string[];
}

function hunkLines(lines: string[]): Omit<FileLines, "path"> {
  const [put, cut]: [FileLines["put"], string[]] = [[], []];
  let next = 0;
  for (const line of lines) {
    const hunk = HUNK.exec(line);
    if (hunk) next = Number(hunk[1]);
    else if (line.startsWith("+")) put.push({ line: next++, text: line.slice(1) });
    else if (line.startsWith("-")) cut.push(line.slice(1));
    else if (line.startsWith(" ")) next++;
  }
  return { put, cut };
}

/**
 * Each file of a unified diff (`git diff`) with a hunk in it. Only the `+++` line in a file's header
 * names it (an added line can start "++").
 */
export function fileLines(diff: string): FileLines[] {
  return diff
    .split(/^diff --git /m)
    .slice(1)
    .flatMap((file) => {
      const lines = file.split("\n");
      const firstHunk = lines.findIndex((line) => HUNK.test(line));
      if (firstHunk === -1) return [];
      const named = lines.slice(0, firstHunk).find((line) => line.startsWith("+++ b/"));
      return [{ path: named?.slice(6) || null, ...hunkLines(lines.slice(firstHunk)) }];
    });
}

/**
 * The lines each file adds or changes on the head side, by path. A deleted file has none, nor does one
 * whose path git had to quote, so a finding there reads "not in the diff".
 */
export const changedLines = (diff: string): Map<string, Set<number>> =>
  new Map(
    fileLines(diff).flatMap(({ path, put }) =>
      path === null ? [] : [[path, new Set(put.map(({ line }) => line))] as const],
    ),
  );

/** A file the change touches. */
export interface ChangedFile {
  /** Its path in the new version; null once it is deleted. */
  now: string | null;
  /** Its path in the old one; null for a new file. */
  was: string | null;
}

/** The files of `git diff --name-status -z`: also what a diff shows no line of, such as one git takes for no text. */
export function changedFiles(status: string): ChangedFile[] {
  const words = status.split("\0");
  const files: ChangedFile[] = [];
  for (let at = 0; at + 1 < words.length; ) {
    const [how = "", path = "", to = ""] = words.slice(at, at + 3);
    files.push(changedFile(how, path, to));
    at += isTwo(how) ? 3 : 2;
  }
  return files;
}

/** Whether git names two paths: of a file moved or copied. */
const isTwo = (how: string) => /^[RC]/.test(how);

function changedFile(how: string, path: string, to: string): ChangedFile {
  if (isTwo(how)) return { was: path, now: to };
  return { was: how === "A" ? null : path, now: how === "D" ? null : path };
}
