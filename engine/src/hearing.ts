// How long an agent that is going has said nothing, for a run (conductor/run.ts) and for one that is asked a
// single thing (review/claude.ts).

/** A gap between two looks that only a Mac that slept leaves. */
const SLEPT_MS = 60_000;

/** How long an agent has been quiet, asked now and then. The time this Mac slept is none of it: nothing could be heard then. */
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
