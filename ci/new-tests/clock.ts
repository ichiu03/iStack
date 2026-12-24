// The one time limit of the whole new-tests check, shared by all its parts, so it ends by itself and
// says what it found before GitHub ends its job and says nothing.

/** What a run cut off by it is broken by. */
export const OUT_OF_TIME = "this check's time ran out";

export class Clock {
  readonly minutes: number;
  /** Aborted when the time is up. */
  readonly ended: AbortSignal;
  /** When that is, for whoever asks before the signal, whose timer fires late in a busy process. */
  readonly #until: number;

  constructor(ms: number, ended = AbortSignal.timeout(ms)) {
    this.minutes = Math.round(ms / 60_000);
    this.ended = ended;
    this.#until = Date.now() + ms;
  }

  get over(): boolean {
    return this.ended.aborted || Date.now() >= this.#until;
  }

  /** What is left of it, in ms. */
  get left(): number {
    return this.over ? 0 : this.#until - Date.now();
  }
}
