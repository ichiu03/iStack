// What a run on this Mac has used so far, read from the transcripts Claude Code writes as it goes: its own and
// each of its helpers'. What claude prints says less: a message as it opens, before it is written, and little of
// a helper's. The same reader counts the run once it is over (ledger/claude-code.ts), so the two agree.
import { open } from "node:fs/promises";
import { type Entry, findTranscript, Totals, withSubagents } from "../ledger/claude-code.ts";

/** The most of one file taken in at one look; the rest waits for the next. */
const MOST_BYTES = 16 * 1024 * 1024;

export class LiveSpend {
  readonly #projects: string;
  readonly #session: string;
  /** How much of each file is counted: up to the end of a line. */
  readonly #read = new Map<string, number>();
  #transcript?: string | undefined;
  readonly totals: Totals;

  /** `without`: the messages of an earlier run, whose conversation this one goes on with. */
  constructor(projects: string, session: string, without?: ReadonlySet<string>) {
    this.#projects = projects;
    this.#session = session;
    this.totals = new Totals(without);
  }

  /** Counts what was written since the last look; answers whether anything was. */
  async look(): Promise<boolean> {
    this.#transcript ??= await findTranscript(this.#projects, this.#session);
    if (!this.#transcript) return false;
    let grew = false;
    for (const file of await withSubagents(this.#transcript)) {
      const lines = await this.#newLines(file);
      grew ||= lines.length > 0;
      for (const line of lines) this.#count(line);
    }
    return grew;
  }

  /** The whole lines a file has gained. One still being written waits for the next look. */
  async #newLines(path: string): Promise<string[]> {
    const from = this.#read.get(path) ?? 0;
    const file = await open(path).catch(() => null);
    if (!file) return [];
    try {
      const { size } = await file.stat();
      if (size <= from) return [];
      const bytes = Buffer.alloc(Math.min(size - from, MOST_BYTES));
      const { bytesRead } = await file.read(bytes, 0, bytes.length, from);
      const end = bytes.lastIndexOf("\n", bytesRead - 1) + 1;
      if (end === 0) return [];
      this.#read.set(path, from + end);
      return bytes
        .toString("utf8", 0, end)
        .split("\n")
        .filter((line) => line.trim());
    } finally {
      await file.close();
    }
  }

  /** Counts a line; one that can't be is left to the count at the end, which says why. */
  #count(line: string): void {
    try {
      this.totals.add(JSON.parse(line) as Entry);
    } catch {
      // Such as a message in fast mode, which has no price here.
    }
  }
}
