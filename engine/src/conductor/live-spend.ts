// What a run on this Mac has used so far, read from the transcripts Claude Code writes as it goes: its own and
// each of its helpers'. What claude prints says less: a message as it opens, before it is written, and little of
// a helper's. The same reader counts the run once it is over (ledger/claude-code.ts), so the two agree.
import { open } from "node:fs/promises";
import { type Entry, findTranscript, Totals, withSubagents } from "../ledger/claude-code.ts";

/** The most of one file taken in at one look; the rest waits for the next. A line longer than this isn't counted. */
const MOST_BYTES = 16 * 1024 * 1024;

export class LiveSpend {
  readonly #projects: string;
  readonly #session: string;
  /** How much of each file is counted: up to the end of a line. */
  readonly #read = new Map<string, number>();
  /** The files read up to the middle of a line that is too long: the rest of it is passed over. */
  readonly #tooLong = new Set<string>();
  #transcript?: string | undefined;
  readonly totals: Totals;

  /** `without`: the messages of an earlier run, whose conversation this one goes on with. */
  constructor(projects: string, session: string, without?: ReadonlySet<string>) {
    this.#projects = projects;
    this.#session = session;
    this.totals = new Totals(without, true);
  }

  /** Counts what was written since the last look; answers whether anything was. */
  async look(): Promise<boolean> {
    this.#transcript ??= await findTranscript(this.#projects, this.#session);
    if (!this.#transcript) return false;
    let grew = false;
    for (const file of await withSubagents(this.#transcript)) {
      const lines = await this.#newLines(file);
      grew ||= lines !== null;
      for (const line of lines ?? []) this.#count(line);
    }
    return grew;
  }

  /** The whole lines a file has gained; null for nothing yet. One still being written waits for the next look. */
  async #newLines(path: string): Promise<string[] | null> {
    const from = this.#read.get(path) ?? 0;
    const file = await open(path).catch(() => null);
    if (!file) return null;
    try {
      const { size } = await file.stat();
      if (size <= from) return null;
      const buffer = Buffer.alloc(Math.min(size - from, MOST_BYTES));
      const { bytesRead } = await file.read(buffer, 0, buffer.length, from);
      const { read, lines } = this.#wholeLines(path, buffer.subarray(0, bytesRead));
      this.#read.set(path, from + read);
      return read ? lines : null;
    } finally {
      await file.close();
    }
  }

  /** The whole lines in what was read of a file, and how much of it needs no other look. */
  #wholeLines(path: string, bytes: Buffer): { read: number; lines: string[] } {
    const end = bytes.lastIndexOf("\n") + 1;
    if (end === 0) {
      if (bytes.length === MOST_BYTES) this.#tooLong.add(path);
      return { read: this.#tooLong.has(path) ? bytes.length : 0, lines: [] };
    }
    const begin = this.#tooLong.delete(path) ? bytes.indexOf("\n") + 1 : 0;
    const lines = bytes.toString("utf8", begin, end).split("\n");
    return { read: end, lines: lines.filter((line) => line.trim()) };
  }

  /** Counts a line; one that can't be is left to the count at the end, which says why. */
  #count(line: string): void {
    try {
      this.totals.add(JSON.parse(line) as Entry);
    } catch {
      // Such as a token count that isn't one.
    }
  }
}
