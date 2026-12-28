// When a run that is going has to stop for a while. The daily limit is the only limit there is: once the day's
// dollars are spent, each run on this Mac is saved, stopped, and goes on by itself from there, in the same
// conversation, when there is room again. One nothing has been heard of for long is saved and started again
// too. Neither is a failed try, but for a run that goes quiet twice in a row and did nothing new in between.
// This Mac can't pause a run in the cloud, and only that run's agent says what it used, so it has one limit of
// its own (cloud-limits.ts). See docs/architecture.md, "The daily money limit".
import type { RunOutcome, TicketKey } from "../api.ts";
import { LIFT } from "../settings.ts";
import { type MoneyLimit, moneyWords } from "./dispatch.ts";
import { filesLeft } from "./left-out.ts";
import type { StartWait } from "./start-rows.ts";
import type { TicketStore } from "./store.ts";
import type { Saved } from "./worker.ts";

const dollars = (usd: number) => `$${usd.toFixed(2)}`;

/** The minutes without a word after which its ticket says so (the window's), and after which it is stopped. */
export const QUIET_STOP = 40;

/** Why a run is stopped to go on later, and how its attempt then ends. */
export interface Halt {
  outcome: Extract<RunOutcome, "paused" | "quiet">;
  why: string;
}

/** The limit is reached, or iStack can't tell that it isn't. */
const isSpent = ({ cap, unknown }: MoneyLimit) => unknown === undefined && cap > 0;

export const atLimit = (limit: MoneyLimit): Halt => ({
  outcome: "paused",
  why: isSpent(limit)
    ? `the daily limit is reached: ${dollars(limit.spent)} of $${limit.cap} is spent today`
    : moneyWords(limit).why,
});

export const wentQuiet = (minutes: number): Halt => ({
  outcome: "quiet",
  why: `it said nothing for ${minutes} minutes`,
});

/** How a run ended that goes on from there. */
export const isHalt = (outcome: RunOutcome | undefined) =>
  outcome === "paused" || outcome === "quiet";

/**
 * The run of a ticket that its next one goes on from, however long that takes: its last, when that was paused or
 * went quiet. What is left of it on this Mac is still in use, so it isn't a leftover (cleanup.ts).
 */
export function haltedRun(store: Pick<TicketStore, "lastAttempt">, { repo, number }: TicketKey) {
  const last = store.lastAttempt(repo, number);
  return isHalt(last?.outcome) ? last : undefined;
}

/** What a run that goes quiet again, with nothing new done since the last time, fails for. */
export const QUIET_TWICE = "it went quiet twice in a row, and did nothing new in between";

/** What is kept of a paused run's work: that nothing is lost only where nothing was left out. */
function keptWords(saved: Saved | undefined): string {
  if (!saved) return "nothing is lost";
  if (saved.kept) return "not all of its work is saved yet, and iStack keeps trying";
  if (saved.lost !== null) return "not all of its work could be saved";
  const left = filesLeft(saved.left ?? [], true);
  return left ? `its work is saved, but for ${left}` : "its work is saved and nothing is lost";
}

function goesOnWords(limit: MoneyLimit | undefined): string {
  const room = limit && moneyWords(limit).room;
  if (room === "righted") return "once that is put right";
  const lifted = `as soon as you ${LIFT}`;
  return room === "never" ? lifted : `after midnight, or ${lifted}`;
}

/** What a paused run's ticket says while it waits: what is paused, what is kept of its work, and when it goes on. */
export function pausedWait(saved: Saved | undefined, limit?: MoneyLimit): StartWait {
  const spent = (at: MoneyLimit) =>
    `${dollars(at.spent)} of the daily limit of $${at.cap} is spent`;
  const reached = limit && (isSpent(limit) ? spent(limit) : moneyWords(limit).why);
  const why = `it is paused: ${reached ?? "the daily limit is reached"}`;
  return {
    wait: "paused",
    why: `${why}; ${keptWords(saved)}; it goes on from there ${goesOnWords(limit)}`,
  };
}
