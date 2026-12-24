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

/** The paths `text` names: those with a folder in them, and plain names of files. */
export function pathsIn(text: string): string[] {
  const found = text
    .replace(/https?:\/\/\S+/g, " ")
    .match(/(?<![\w./@~-])\.?[\w@-][\w.@-]*(?:\/[\w.@-]+)*\/?/g);
  const paths = (found ?? []).map((one) => one.replace(/[./]+$/, ""));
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
