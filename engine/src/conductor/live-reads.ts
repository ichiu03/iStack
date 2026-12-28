// What GitHub last showed of the PRs that may wait for the user, kept while the engine runs: a report
// asks GitHub anew, and the page, which is read every second, goes by this. See page.ts.
import type { BoardTicket } from "../api.ts";
import type { Readiness } from "./merges.ts";

/** How old a read may get before GitHub is asked again, which takes about ten calls for each PR. */
const FRESH_MS = 10 * 60_000;
/** The same for one that failed. */
const RETRY_MS = 60_000;
/** The same for one that waits for the user's label, for each that does: two are asked about a minute. */
const LABEL_MS = 30_000;
/** How many reads a check of GitHub makes old, the oldest first: it runs every two minutes. */
const MOST_CHECKED = 5;

interface Read {
  /** Null when GitHub couldn't be read. */
  now: Readiness | null;
  at: number;
  /** How the ticket stood then, by the store. */
  stood: string;
  /** GitHub has been checked since. */
  old?: true;
}

/** What a read stops counting for once it changes: where the ticket is, and what was checked of it. */
const stands = ({ state, category, pr, run }: BoardTicket): string => {
  const { review = null, ci = null, merge_wait = null } = run ?? {};
  return JSON.stringify([state, category, pr, review, ci, merge_wait]);
};

export class LiveReads {
  #reads = new Map<number, Read>();
  /** Whether somebody is asking GitHub for the page now: one at a time. */
  busy = false;

  /** Keeps what GitHub showed of `tickets`, and that it couldn't be read for the rest of `asked`. */
  keep(
    tickets: BoardTicket[],
    live: ReadonlyMap<number, Readiness>,
    now: Date,
    asked: readonly number[] = [],
  ): void {
    for (const ticket of tickets) {
      const { number } = ticket;
      const read = live.get(number) ?? null;
      if (!read && !asked.includes(number)) continue;
      this.#reads.set(number, { now: read, at: now.getTime(), stood: stands(ticket) });
    }
  }

  #of(ticket: BoardTicket): Read | undefined {
    const read = this.#reads.get(ticket.number);
    return read?.stood === stands(ticket) ? read : undefined;
  }

  /** What GitHub showed of `tickets` as they still stand. */
  live(tickets: BoardTicket[]): Map<number, Readiness> {
    return new Map(
      tickets.flatMap((ticket) => {
        const now = this.#of(ticket)?.now;
        return now ? [[ticket.number, now] as const] : [];
      }),
    );
  }

  /** The tickets GitHub hasn't been asked about as they stand. */
  unasked(tickets: BoardTicket[]): Set<number> {
    return new Set(tickets.filter((one) => !this.#of(one)).map(({ number }) => number));
  }

  /** Whoever checked GitHub's tickets wants its PRs as they are now too. What they showed counts until then. */
  checked(): void {
    const all = [...this.#reads.values()].sort((a, b) => a.at - b.at);
    for (const read of all.slice(0, MOST_CHECKED)) read.old = true;
  }

  /** Of `tickets`, all there are to ask GitHub about, those to ask about now. */
  due(tickets: BoardTicket[], now: Date): BoardTicket[] {
    const there = new Set(tickets.map(({ number }) => number));
    for (const number of this.#reads.keys()) if (!there.has(number)) this.#reads.delete(number);
    const waiting = [...this.#reads.values()].filter((read) => read.now?.label).length;
    const label = Math.min(FRESH_MS, LABEL_MS * Math.max(2, waiting));
    return tickets.filter((ticket) => {
      const read = this.#of(ticket);
      if (!read || read.old) return true;
      const fresh = read.now?.label ? label : FRESH_MS;
      return now.getTime() - read.at > (read.now ? fresh : RETRY_MS);
    });
  }
}

const ALL = new Map<string, LiveReads>();

/** This engine's reads of a repo, by its store. */
export function liveReads({ storeFile, repo }: { storeFile: string; repo: string }): LiveReads {
  const key = JSON.stringify([storeFile, repo]);
  const reads = ALL.get(key) ?? new LiveReads();
  ALL.set(key, reads);
  return reads;
}
