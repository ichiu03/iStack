// A file's diff as GitHub gives it, in the pieces the finder of loosened checks (../loosened.ts) reads.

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

/** Lines that changed together: the ones taken out, and the ones put there. */
export interface Block {
  cut: string[];
  put: string[];
  /** The lines above it that are there after the change, the nearest first; last the hunk's own. */
  above: string[];
}

/** What a change to one file is judged by. */
export interface Changed {
  file: string;
  blocks: Block[];
  /** Every line the PR puts anywhere, trimmed: one that is only moved is among them. */
  put: ReadonlySet<string>;
}

/** What got looser in a file: which part of its check, and that part before and after. */
export interface Looser {
  /** The setting, or a name for the check that says more than its file does; left out for neither. */
  part?: string;
  check?: string;
  before: string;
  after: string;
}

export const GONE = "gone";
export const UNSET = "not set";

/** The blocks of one hunk, from the text git puts after its `@@`s and its lines. */
function hunkBlocks(head: string, lines: string[]): Block[] {
  const blocks: Block[] = [];
  const above = [head];
  let open = false;
  for (const line of lines) {
    const text = line.slice(1);
    const side = ({ "-": "cut", "+": "put" } as const)[line[0] ?? ""];
    if (side) {
      if (!open) blocks.push({ cut: [], put: [], above: [...above] });
      blocks.at(-1)?.[side].push(text);
    }
    open = side !== undefined;
    if (side !== "cut") above.unshift(text);
  }
  return blocks;
}

export function blocksOf(patch = ""): Block[] {
  const hunks = patch.split(/^@@.*?@@ ?/m).slice(1);
  return hunks.flatMap((hunk) => {
    const [head = "", ...lines] = hunk.replace(/\n$/, "").split("\n");
    return hunkBlocks(head, lines);
  });
}

/** A line's text without its comment, and without the comma after it. */
export function bare(line: string): string {
  const code = line.replace(/^\s*(?:#|\/\/|\/?\*).*$|\s(?:#|\/\/)\s.*$/, "");
  return code.trim().replace(/,$/, "");
}

/** The lines of a block that say something, less those it only moves or indents. */
export function apart({ cut, put }: Block): { cut: string[]; put: string[] } {
  const [was, is] = [cut, put].map((lines) => lines.map(bare).filter(Boolean)) as [
    string[],
    string[],
  ];
  return {
    cut: was.filter((line) => !is.includes(line)),
    put: is.filter((line) => !was.includes(line)),
  };
}

/** The lines `cut` that have one like them in `put`, each with it; and those left on either side. */
export function paired<T>(cut: T[], put: T[], alike: (a: T, b: T) => boolean) {
  const added = [...put];
  const pairs: [T, T][] = [];
  const lost = cut.filter((line) => {
    const at = added.findIndex((other) => alike(line, other));
    if (at < 0) return true;
    pairs.push([line, ...added.splice(at, 1)] as [T, T]);
    return false;
  });
  return { pairs, lost, added };
}
