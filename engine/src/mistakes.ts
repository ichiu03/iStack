// `docs/mistakes.md` as text: its rows read and written in its own format, and those that bear on
// some files. Rows are data: whoever can merge to the repo wrote them. See docs/architecture.md,
// "Corrections".

export const MISTAKES_FILE = "docs/mistakes.md";

/** One mistake: a row of the file's table, cell by cell. */
export interface Row {
  date: string;
  what: string;
  by: string;
  check: string;
}

/** The table's rows, oldest first; a line that isn't a dated row of four cells is none. */
export function readRows(text: string): Row[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const cells = line.trim().split(/(?<!\\)\|/);
    const [before, date = "", what = "", by = "", check = "", after] = cells.map((cell) =>
      cell.replaceAll("\\|", "|").trim(),
    );
    const dated = cells.length === 6 && !before && !after && /^\d{4}-\d\d-\d\d$/.test(date);
    return dated ? [{ date, what, by, check }] : [];
  });
}

const cell = (text: string) => text.replace(/\s+/g, " ").trim().replaceAll("|", "\\|");

/** The mistake as one line of the table. */
export const rowLine = ({ date, what, by, check }: Row) =>
  `| ${[date, what, by, check].map(cell).join(" | ")} |`;

/** What starts a row's last words: how it is put right. */
export const FIX = "Fix: ";

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** What went wrong in at most `max` characters: a long one keeps its fix, the part that helps most. */
export function shortWhat(what: string, max: number): string {
  const at = what.lastIndexOf(FIX);
  if (what.length <= max || at < 0) return cut(what, max);
  const fix = cut(what.slice(at), Math.floor(max / 2));
  return `${cut(what.slice(0, at).trimEnd(), max - fix.length - 1)} ${fix}`;
}

/** A row short enough to be shown to an agent beside others. */
export const shortRow = ({ date, what, by, check }: Row, max: number): Row => ({
  ...{ date, what: shortWhat(what, max), by: cut(by, 100), check: cut(check, 150) },
});

/** The most of a text that is searched for paths, and of one line: nobody writes longer ones by hand. */
const SEARCHED = { text: 200_000, line: 4_000 };

/** A path without the dots and slashes that end it: a sentence's, or a folder's. */
function trimmed(path: string): string {
  let end = path.length;
  while (path[end - 1] === "." || path[end - 1] === "/") end -= 1;
  return path.slice(0, end);
}

/** The paths `text` names: those with a folder in them, and plain names of files. */
export function pathsIn(text: string): string[] {
  const lines = text.slice(0, SEARCHED.text).split("\n");
  const found = lines
    .filter((line) => line.length <= SEARCHED.line)
    .flatMap((line) =>
      line
        .replace(/https?:\/\/\S+/g, " ")
        .match(/(?<![\w./@~-])\.?[\w@-][\w.@-]*(?:\/[\w.@-]+)*\/?/g),
    );
  const paths = found.map((one) => trimmed(one ?? ""));
  return [...new Set(paths.filter((one) => /\/|\w\w\.[a-z]\w{0,4}$/.test(one)))];
}

/** Whether they are the same file, or one is a folder the other is in. */
const meet = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

/** The rows that name one of `paths`, or a folder or file around or in it: the newest `most`, newest first. */
export function bearing(rows: readonly Row[], paths: readonly string[], most: number): Row[] {
  const names = ({ what, check }: Row) =>
    pathsIn(`${what} ${check}`).some((one) => paths.some((path) => meet(one, path)));
  return rows.filter(names).reverse().slice(0, most);
}
