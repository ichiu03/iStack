// What is in the store for the e2e tests of the whole page: a bit of everything, and a lot.
import { seedInReview } from "./review-seed.ts";
import { type Seed, seedPassed, seedShipped } from "./window-seed.ts";

/** The title of the one that passed, #32. */
export const PASSED = "Say when a list was last changed";

export const numbers = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => from + i);

/** Two at work, one that passed and two shipped. */
export const seedBusy =
  (repo: string): Seed =>
  (store, dir) => {
    seedInReview(store, repo, dir, 30, "Remember the last list");
    seedInReview(store, repo, dir, 31, "Show the date on each item");
    seedPassed(repo, 32, PASSED)(store, dir);
    seedShipped(repo, 33, "Sort lists by name")(store, dir);
    seedShipped(repo, 34, "Print a list")(store, dir);
  };

/** Seventeen at work, #90 and from #200, and sixteen shipped, from #300. */
export const seedMany =
  (repo: string, title: string): Seed =>
  (store, dir) => {
    for (const n of [90, ...numbers(200, 16)]) seedInReview(store, repo, dir, n, title);
    for (const n of numbers(300, 16)) seedShipped(repo, n, title)(store, dir);
  };
