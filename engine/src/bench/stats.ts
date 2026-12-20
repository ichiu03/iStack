// The benchmark's statistics, with no dependency (docs/plans/benchmark-v1.md, Procedure): a seeded
// bootstrap over tickets, and the exact sign test (the exact McNemar test on discordant pairs).

/** A seeded pseudo-random number generator (mulberry32): the same seed gives the same draws. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Interval {
  low: number;
  high: number;
  /** The confidence level, e.g. 0.9. */
  level: number;
  resamples: number;
  /** Resamples whose statistic was undefined (NaN), left out of the interval. */
  dropped: number;
}

export interface BootstrapOptions {
  seed: number;
  resamples?: number;
  level?: number;
}

export const RESAMPLES = 10_000;
export const LEVEL = 0.9;

/**
 * A percentile bootstrap interval over `n` units (tickets): each resample draws n units with
 * replacement and computes `statistic` on the units drawn (their indices). The bounds are order
 * statistics at mirrored ranks, without interpolation, so a statistic and its reciprocal give
 * mirrored intervals.
 */
export function bootstrap(
  n: number,
  statistic: (picks: number[]) => number,
  { seed, resamples = RESAMPLES, level = LEVEL }: BootstrapOptions,
): Interval {
  const random = seededRandom(seed);
  const values: number[] = [];
  const picks = new Array<number>(n);
  for (let r = 0; r < resamples; r++) {
    for (let i = 0; i < n; i++) picks[i] = Math.floor(random() * n);
    const value = statistic(picks);
    if (!Number.isNaN(value)) values.push(value);
  }
  values.sort((a, b) => a - b);
  const dropped = resamples - values.length;
  if (values.length === 0) return { low: Number.NaN, high: Number.NaN, level, resamples, dropped };
  const k = Math.floor((values.length * (1 - level)) / 2);
  const low = values[k] as number;
  const high = values[values.length - 1 - k] as number;
  return { low, high, level, resamples, dropped };
}

export interface SignTest {
  /** Discordant tickets the treatment resolved and the reference didn't, and the reverse. */
  wins: number;
  losses: number;
  n: number;
  /** Two-sided exact p-value: twice the smaller binomial tail at one half, capped at 1. */
  p: number;
  /** Whether any split of n discordant tickets could reach `alpha`; false below 6 at 0.05. */
  canBeSignificant: boolean;
  significant: boolean;
}

export const SIGN_TEST_ALPHA = 0.05;

function tail(k: number, n: number): number {
  let term = 0.5 ** n; // C(n, 0) / 2^n
  let total = 0;
  for (let i = 0; i <= k; i++) {
    total += term;
    term = (term * (n - i)) / (i + 1);
  }
  return total;
}

export function signTest(wins: number, losses: number, alpha = SIGN_TEST_ALPHA): SignTest {
  const n = wins + losses;
  const p = Math.min(1, 2 * tail(Math.min(wins, losses), n));
  const best = Math.min(1, 2 * tail(0, n));
  return { wins, losses, n, p, canBeSignificant: best < alpha, significant: p < alpha };
}

/** Fisher-Yates from a seeded generator, so an order is reproducible from its seed. */
export function shuffle<T>(list: T[], random: () => number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}
