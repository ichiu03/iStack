// The default branch's commits, and for each the earlier ones whose lines it changed: what says that a
// change the user approved was later fixed (approvals.ts). Read from the engine's own mirror as it is,
// without asking GitHub. See docs/architecture.md, "Review time and approvals".
import { git, hardened, type IsolationPlaces, mirrorOf, SAFE } from "./isolation.ts";

export interface Commit {
  sha: string;
  /** When it was made, in ms. */
  at: number;
  /** Its first line; for GitHub's own merge commit, the pull request's title. */
  title: string;
  /** All of its message. */
  message: string;
  /** The pull request GitHub made it of, by its first line; null for any other. */
  pr: number | null;
  /** The commits, of those read, that had last written a line it changed or removed. */
  over: Set<Commit>;
}

const LOG = [
  ...["log", "--first-parent", "-m", "--reverse", "--format=%x00%H%x00%ct%x00%B%x00"],
  ...["-p", "-U0", "-M", "--no-color", "--no-ext-diff", "--no-textconv"],
  ...["--src-prefix=a/", "--dst-prefix=b/"],
];
const MERGE = /^Merge pull request #(\d+) from \S+$/;
/** What GitHub ends the first line of a squashed pull request with. */
const SQUASH = /\(#(\d+)\)$/;
const HUNK = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const MOST_MS = 30_000;

function commitOf(sha: string, seconds: string, message: string): Commit {
  const [first = "", ...rest] = message.trim().split("\n");
  const pr = (MERGE.exec(first) ?? SQUASH.exec(first))?.[1];
  const title = MERGE.test(first) ? (rest.find((line) => line.trim()) ?? first) : first;
  const at = Number(seconds) * 1000;
  return { sha, at, title: title.trim(), message, pr: pr ? Number(pr) : null, over: new Set() };
}

/** Who last wrote each line of a file, from its top; null for a line older than what was read. */
type Lines = (Commit | null)[];

/** One hunk of `commit`: `gone` lines out of the file and `added` in, the first of them line `start`. */
function rewrite(lines: Lines, commit: Commit, gone: number, start: number, added: number): void {
  const at = added ? start - 1 : start; // git names the line before a hunk that only removes
  while (lines.length < at + gone) lines.push(null);
  const own = Array<Commit>(added).fill(commit);
  for (const was of lines.splice(at, gone, ...own)) if (was && was !== commit) commit.over.add(was);
}

/** Reads what LOG prints: hunks by their counts, so no text in a file is taken for anything else. */
class LogReader {
  readonly commits: Commit[] = [];
  readonly #text: string;
  readonly #files = new Map<string, Lines>();
  #at = 0;
  /** The file a patch starts from, and the lines of the one it is of. */
  #from = "";
  #lines: Lines = [];

  constructor(text: string) {
    this.#text = text;
    while (this.#at < text.length) {
      if (text[this.#at] === "\0") this.#commit();
      else this.#line(this.#until("\n"));
    }
  }

  #until(end: string): string {
    const found = this.#text.indexOf(end, this.#at);
    const to = found < 0 ? this.#text.length : found;
    const part = this.#text.slice(this.#at, to);
    this.#at = to + 1;
    return part;
  }

  #commit(): void {
    this.#at += 1;
    this.commits.push(commitOf(this.#until("\0"), this.#until("\0"), this.#until("\0")));
  }

  /** A line of a patch that isn't in a hunk. */
  #line(line: string): void {
    const [, what = "", rest = ""] =
      /^(rename from |rename to |--- a\/|\+\+\+ )(.*)$/.exec(line) ?? [];
    if (what === "rename to ") {
      this.#files.set(rest, this.#files.get(this.#from) ?? []);
      this.#files.delete(this.#from);
    } else if (what === "+++ ") this.#turnTo(rest === "/dev/null" ? this.#from : rest.slice(2));
    else if (what) this.#from = rest;
    else this.#hunk(line);
  }

  #turnTo(file: string): void {
    this.#lines = this.#files.get(file) ?? [];
    this.#files.set(file, this.#lines);
  }

  #hunk(line: string): void {
    const [hunk, gone = "1", start = "", added = "1"] = HUNK.exec(line) ?? [];
    const commit = this.commits.at(-1);
    if (hunk === undefined || !commit) return;
    rewrite(this.#lines, commit, Number(gone), Number(start), Number(added));
    for (let left = Number(gone) + Number(added); left > 0; ) {
      if (!this.#until("\n").startsWith("\\")) left -= 1; // "\ No newline at end of file" isn't a line
    }
  }
}

export const readLog = (text: string): Commit[] => new LogReader(text).commits;

/**
 * The default branch's commits since `since`, oldest first, as the mirror has them; null when they can't
 * be read: there is no mirror yet, or it holds more than can be read at once.
 */
export async function readHistory(
  { places, env, repo }: { places: IsolationPlaces; env: NodeJS.ProcessEnv; repo: string },
  since: Date,
): Promise<Commit[] | null> {
  const quote = ["-c", "core.quotePath=false"];
  const args = ["-C", mirrorOf(places, repo), ...SAFE, ...quote, ...LOG];
  const text = await git(
    [...args, `--since=${since.toISOString()}`, "HEAD", "--"],
    hardened(env),
    MOST_MS,
  ).catch(() => null);
  return text === null ? null : readLog(text);
}
