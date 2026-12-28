// The most an attempt at a golden ticket, and a review of one, may take: the benchmark compares two arms
// within the same bounds, so it keeps limits of its own. iStack's own work has none but the daily limit.
import type { GoldenCase } from "./golden.ts";

/** A case's caps for the whole ticket, all attempts together. */
export interface TicketCaps {
  minutes: number;
  usd: number;
}

const ATTEMPTS: Record<string, TicketCaps> = {
  S: { minutes: 67.5, usd: 15 },
  M: { minutes: 180, usd: 37.5 },
};
const REVIEWS = { S: { minutes: 20, usd: 5 }, M: { minutes: 40, usd: 10 } };

/** The ticket's caps by its size, M's for one without; null for a size that is too big to run. */
export const ticketCaps = ({ size }: Pick<GoldenCase, "size">): TicketCaps | null =>
  ATTEMPTS[size === "unlabelled" ? "M" : size] ?? null;

/** What one review of an attempt may take. */
export const reviewCaps = ({ size }: Pick<GoldenCase, "size">): TicketCaps =>
  size === "S" ? REVIEWS.S : REVIEWS.M;
