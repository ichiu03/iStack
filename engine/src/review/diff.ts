// The diff's changed lines: where a finding's `file:line` must fall to count as "in the diff".

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** The head-side lines one file's hunks add or change. */
function hunkLines(lines: string[]): Set<number> {
  const added = new Set<number>();
  let next = 0;
  for (const line of lines) {
    const hunk = HUNK.exec(line);
    if (hunk) next = Number(hunk[1]);
    else if (line.startsWith("+")) added.add(next++);
    else if (line.startsWith(" ")) next++;
  }
  return added;
}

/**
 * The lines each file adds or changes on the head side of a unified diff (`git diff`), by path.
 * Only the `+++` line in a file's header names it (an added line can start "++"). A deleted file
 * has none; a path git had to quote (odd characters) is left out, so a finding there reads "not
 * in the diff".
 */
export function changedLines(diff: string): Map<string, Set<number>> {
  const changed = new Map<string, Set<number>>();
  for (const file of diff.split(/^diff --git /m).slice(1)) {
    const lines = file.split("\n");
    const firstHunk = lines.findIndex((line) => HUNK.test(line));
    const header = firstHunk === -1 ? lines : lines.slice(0, firstHunk);
    const path = header.find((line) => line.startsWith("+++ b/"))?.slice(6);
    if (path && firstHunk !== -1) changed.set(path, hunkLines(lines.slice(firstHunk)));
  }
  return changed;
}
