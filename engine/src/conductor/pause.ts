// When a run that is going has to stop for a while. The daily limit is the only limit there is: once the day's
// dollars are spent, each run on this Mac is saved, stopped, and goes on by itself from there, in the same
// conversation, when there is room again. One nothing has been heard of for long is saved and started again
// too. Neither is a failed try, but for a run that goes quiet twice in a row and did nothing new in between.
// A run in the cloud can't be saved as it goes yet, so it keeps limits of its own (cloud-limits.ts). See
// docs/architecture.md, "The daily money limit".
import type { RunOutcome } from "../api.ts";
import type { MoneyLimit } from "./dispatch.ts";
import type { StartWait } from "./start-rows.ts";

const dollars = (usd: number) => `$${usd.toFixed(2)}`;

/** The minutes without a word after which its ticket says so (the window's), and after which it is stopped. */
export const QUIET_STOP = 40;

/** Why a run is stopped to go on later, and how its attempt then ends. */
export interface Halt {
  outcome: Extract<RunOutcome, "paused" | "quiet">;
  why: string;
}

export const atLimit = ({ spent, cap }: MoneyLimit): Halt => ({
  outcome: "paused",
  why: `the daily limit is reached: ${dollars(spent)} of $${cap} is spent today`,
});

export const wentQuiet = (minutes: number): Halt => ({
  outcome: "quiet",
  why: `it said nothing for ${minutes} minutes`,
});

/** What a run that goes quiet again, with nothing new done since the last time, fails for. */
export const QUIET_TWICE = "it went quiet twice in a row, and did nothing new in between";

/** What a paused run's ticket says while it waits: what is paused, that nothing is lost, and when it goes on. */
export const pausedWait = (limit?: MoneyLimit): StartWait => ({
  wait: "paused",
  why: `it is paused: ${limit ? `${dollars(limit.spent)} of the daily limit of $${limit.cap} is spent` : "the daily limit is reached"}; its work is saved and nothing is lost; it goes on from there after midnight, or as soon as you raise the limit or switch it off`,
});

/** A gap between two looks that only a Mac that slept leaves. */
const SLEPT_MS = 60_000;

/** How long a run has been quiet. The time this Mac slept is none of it: nothing could be heard then. */
export class Hearing {
  #word = Date.now();
  #looked = Date.now();

  heard(): void {
    this.#word = Date.now();
  }

  /** The milliseconds since its last word, as one look after another counts them. */
  quietMs(): number {
    const now = Date.now();
    const gap = now - this.#looked;
    if (gap > SLEPT_MS) this.#word += gap;
    this.#looked = now;
    return now - this.#word;
  }
}
