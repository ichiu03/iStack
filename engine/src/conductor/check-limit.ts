// A check that is going stops once the daily limit is reached, whoever spent the money: it can't be paused
// halfway, so it is done again from its start when there is room. What it cost counts; that it was stopped
// doesn't, for no round of fixes, failure or stop. See docs/architecture.md, "The daily money limit".
import { setTimeout as sleep } from "node:timers/promises";
import type { TicketKey } from "../api.ts";
import { LIFT } from "../settings.ts";
import { dayStart } from "./day-spend.ts";
import { goingLimit, type LimitFiles, type MoneyLimit, moneyLimit } from "./dispatch.ts";
import { inStore, type TicketStore } from "./store.ts";

/** Why a check isn't started again and again, each day anew. */
export const NO_DAY = `doesn't fit in a day: it was stopped at the daily limit two days in a row, so ${LIFT}`;

/**
 * Notes that the check of a commit was stopped at the daily limit; answers whether it was the day before too. It
 * would only ever spend each day's money again then, so it is the user's. A limit the user lowered for that day
 * says nothing of what fits in one, so a stop at it doesn't count.
 */
export function noDayFor(
  store: TicketStore,
  of: TicketKey & { head: string },
  { cap, usual = cap }: MoneyLimit,
  now: Date,
): boolean {
  if (cap < usual) return false;
  const today = dayStart(now);
  return store.limitReview(of, today, dayStart(new Date(Date.parse(today) - 1)));
}

/** Between two looks at what today has spent. */
const LOOK_MS = 1_000;

export interface LimitWatch extends LimitFiles {
  storeFile: string;
  now?: () => Date;
}

/** Told of the limit that ends a check. */
type Stop = (at: MoneyLimit) => void;

/** Does `work`, and calls `stop` as soon as the daily limit is reached while it goes. */
export async function untilLimit<T>(deps: LimitWatch, stop: Stop, work: Promise<T>): Promise<T> {
  const over = new AbortController();
  const watching = watchLimit(deps, over.signal, stop);
  try {
    return await work;
  } finally {
    over.abort();
    await watching;
  }
}

async function watchLimit(deps: LimitWatch, over: AbortSignal, stop: Stop): Promise<void> {
  while (!over.aborted) {
    // While the store can't be read it goes on, and is looked at again.
    const at = await limitNow(deps).catch(() => null);
    if (at) return stop(at);
    await sleep(LOOK_MS, undefined, { signal: over }).catch(() => {});
  }
}

/** The daily limit that is reached now, or can't be told; null while there is room or the user has it off. */
async function limitNow(deps: LimitWatch): Promise<MoneyLimit | null> {
  const over = async () => {
    const limits = await goingLimit(deps);
    const now = deps.now?.() ?? new Date();
    return inStore(deps.storeFile, (store) => moneyLimit(store, limits, now));
  };
  // Twice, as the user may have switched it off between the two reads of the first.
  return (await over()) && over();
}

export const isReached = async (deps: LimitWatch): Promise<boolean> =>
  (await limitNow(deps)) !== null;
