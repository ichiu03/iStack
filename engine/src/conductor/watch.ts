// The loop of the engine's watches (reviews.ts, starts.ts).
import { setTimeout as sleep } from "node:timers/promises";

/** Looks now, then `ms` after each look has ended; resolves once `signal` aborts and a look isn't on. */
export async function watch(signal: AbortSignal, ms: number, look: () => Promise<void>) {
  while (!signal.aborted) {
    await look();
    await sleep(ms, undefined, { signal }).catch(() => {});
  }
}
