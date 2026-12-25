// A check that is going stops once the daily limit is reached, whoever spent the money: it can't be paused
// halfway, so it is done again from its start when there is room. What it cost counts; that it was stopped
// doesn't, for no round of fixes, failure or stop. See docs/architecture.md, "The daily money limit".
import { setTimeout as sleep } from "node:timers/promises";
import type { TicketKey } from "../api.ts";
import { dayStart } from "./day-spend.ts";
import { goingLimit, type LimitFiles, moneyLimit } from "./dispatch.ts";
import { inStore, type TicketStore } from "./store.ts";

/** Why a check isn't started again and again, each day anew. */
export const NO_DAY =
  "doesn't fit in a day: it was stopped at the daily limit two days in a row, so raise the limit or switch it off";

/**
 * Notes that the check of a commit was stopped at the daily limit; answers whether it was the day before too. It
 * would only ever spend each day's money again then, so it is the user's.
 */
export function noDayFor(store: TicketStore, of: TicketKey & { head: string }, now: Date): boolean {
  const today = dayStart(now);
  return store.limitReview(of, today, dayStart(new Date(Date.parse(today) - 1)));
}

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
    // While the store can't be read it goes on, and is looked at again.
    if (await isReached(deps).catch(() => false)) return stop();
    await sleep(LOOK_MS, undefined, { signal: over }).catch(() => {});
  }
}

/** Whether the daily limit is reached now, or can't be told; never while the user has it off. */
export async function isReached(deps: LimitWatch): Promise<boolean> {
  const over = async () => {
    const limits = await goingLimit(deps);
    const now = deps.now?.() ?? new Date();
    return inStore(deps.storeFile, (store) => moneyLimit(store, limits, now) !== null);
  };
  // Twice, as the user may have raised it or switched it off between the two reads of the first.
  return (await over()) && over();
}
