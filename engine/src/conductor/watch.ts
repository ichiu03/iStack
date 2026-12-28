// The loop of the engine's watches (reviews.ts, starts.ts).
import { setTimeout as sleep } from "node:timers/promises";

/** Looks now, then `ms` after each look has ended; resolves once `signal` aborts and a look isn't on. */
export async function watch(signal: AbortSignal, ms: number, look: () => Promise<void>) {
  while (!signal.aborted) {
    await look();
    await sleep(ms, undefined, { signal }).catch(() => {});
  }
}

/** A watch that looks every `pollMs`, for merges.ts and undo.ts: started once, and stopped for good. */
export abstract class Watch<Deps extends { pollMs?: number }> {
  protected readonly deps: Deps;
  readonly #everyMs: number;
  readonly #stop = new AbortController();
  #going: Promise<void> = Promise.resolve();

  constructor(deps: Deps, everyMs: number) {
    this.deps = deps;
    this.#everyMs = deps.pollMs ?? everyMs;
  }

  /** One look. Never throws. */
  abstract poll(): Promise<void>;

  /** Whether it was stopped: it asks nothing new of GitHub from then on. */
  protected get stopped(): boolean {
    return this.#stop.signal.aborted;
  }

  /** Looks now, then every `pollMs`, until `stop`. */
  start(): void {
    this.#going = watch(this.#stop.signal, this.#everyMs, () => this.poll());
  }

  /** Starts nothing on GitHub from this call on; resolves once what is already with it has ended. */
  async stop(): Promise<void> {
    this.#stop.abort();
    await this.#going;
  }
}
