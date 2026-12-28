// Whose clash is settled next, by the store alone: one at a time, and none before an answer the user picked.
// Apart from clash-run.ts, which a run's adapter loads: `taste.ts` leads back to the adapters. See
// docs/architecture.md, "Settling a clash".
import type { TicketKey } from "../api.ts";
import { CLASH } from "../review/result.ts";
import type { TicketStore } from "./store.ts";
import { queuedTastes } from "./taste.ts";

type State = "approved" | "running";

/** Whether the ticket's next run, or the one going on, settles a clash of its PR. */
export function settles(store: TicketStore, { repo, number }: TicketKey): boolean {
  if (store.lastLook(repo, number)) return false; // it changes nothing
  if (queuedTastes(store, { repo, number }).length) return false; // the user's pick goes first
  return store.pendingFix(repo, number)?.review.adapter === CLASH;
}

/** Whether only the daily limit holds a ticket's approved run back, so that nobody should wait for it. */
export const lacksRoom = (store: TicketStore, { repo, number }: TicketKey): boolean =>
  ["daily_limit", "paused"].includes(store.start(repo, number)?.wait ?? "");

/**
 * The other ticket whose clash is being settled, as why this one's waits; null when none is. One at a
 * time, so that no two redo each other's work. One that waits for the user, or for room in the daily
 * limit, holds up nobody.
 */
export function settledFirst(
  store: TicketStore,
  { repo, number }: TicketKey,
  states: readonly State[] = ["approved", "running"],
): string | null {
  const other = store
    .tickets()
    .filter((one) => one.repo === repo && one.number !== number)
    .filter((one) => !lacksRoom(store, one))
    .find((one) => states.some((state) => state === one.state) && settles(store, one));
  return other
    ? `ticket #${other.number}'s clash is being settled, and iStack settles one at a time`
    : null;
}
