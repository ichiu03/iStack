// A check that is going stops once the daily limit is reached, whoever spent the money: it can't be paused
// halfway, so it is done again from its start when there is room. What it cost counts; that it was stopped
// doesn't, for no round of fixes, failure or stop. See docs/architecture.md, "The daily money limit".
import { setTimeout as sleep } from "node:timers/promises";
import { type LimitFiles, moneyLimit, startLimits } from "./dispatch.ts";
import { inStore } from "./store.ts";

/** Between two looks at what today has spent. */
const LOOK_MS = 1_000;

export interface LimitWatch extends LimitFiles {
  storeFile: string;
  now?: () => Date;
}

/** Does `work`, and calls `stop` as soon as the daily limit is reached while it goes. */
export async function untilLimit<T>(
  deps: LimitWatch,
  stop: () => void,
  work: Promise<T>,
): Promise<T> {
  const over = new AbortController();
  const watching = watchLimit(deps, over.signal, stop);
  try {
    return await work;
  } finally {
    over.abort();
    await watching;
  }
}

async function watchLimit(deps: LimitWatch, over: AbortSignal, stop: () => void): Promise<void> {
  while (!over.aborted) {
    // While the settings or the store can't be read it goes on, and is looked at again.
    if (await isReached(deps).catch(() => false)) return stop();
    await sleep(LOOK_MS, undefined, { signal: over }).catch(() => {});
  }
}

/** Whether the daily limit is reached now; never while the user has it off. */
export async function isReached(deps: LimitWatch): Promise<boolean> {
  const limits = await startLimits(deps);
  if (limits.daily_cap_usd === null) return false;
  const now = deps.now?.() ?? new Date();
  return inStore(deps.storeFile, (store) => moneyLimit(store, limits, now) !== null);
}
