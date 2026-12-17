import { describe, expect, it } from "vitest";
import { attemptResult, syntheticRun } from "../../test-support/bench-fixtures.ts";
import { compare, decide, type Ratio } from "../src/bench/compare.ts";
import type { AttemptResult } from "../src/bench/results.ts";
import { bootstrap, seededRandom, signTest } from "../src/bench/stats.ts";

const FAST = { seed: 7, resamples: 2000 };

describe("bootstrap", () => {
  it("is reproducible from its seed and changes with it", () => {
    const random = seededRandom(5);
    const data = Array.from({ length: 12 }, () => random() * 10);
    const mean = (picks: number[]) => picks.reduce((s, i) => s + (data[i] ?? 0), 0) / picks.length;
    const a = bootstrap(data.length, mean, { seed: 1 });
    expect(bootstrap(data.length, mean, { seed: 1 })).toEqual(a);
    expect(bootstrap(data.length, mean, { seed: 2 })).not.toEqual(a);
    expect(a).toMatchObject({ level: 0.9, resamples: 10_000, dropped: 0 });
    expect(a.low).toBeLessThan(a.high);
  });

  it("leaves undefined resamples out and counts them", () => {
    const interval = bootstrap(4, (picks) => (picks.includes(0) ? Number.NaN : 1), FAST);
    expect(interval.dropped).toBeGreaterThan(0);
    expect(interval).toMatchObject({ low: 1, high: 1 });
  });
});

describe("exact sign test", () => {
  it("gives the exact two-sided binomial p-value", () => {
    expect(signTest(0, 0)).toMatchObject({ n: 0, p: 1, significant: false });
    expect(signTest(7, 3).p).toBeCloseTo(352 / 1024, 12);
    expect(signTest(3, 7).p).toBeCloseTo(352 / 1024, 12);
    expect(signTest(6, 0)).toMatchObject({ p: 0.03125, significant: true, canBeSignificant: true });
  });

  it("says when too few tickets are discordant for any result to be significant", () => {
    expect(signTest(5, 0)).toMatchObject({
      p: 0.0625,
      significant: false,
      canBeSignificant: false,
    });
    expect(signTest(3, 3)).toMatchObject({ canBeSignificant: true, significant: false });
  });
});

const ratio = (value: number, high: number): Ratio => ({
  treatment: value,
  reference: 1,
  ratio: value,
  interval: { low: value / 2, high, level: 0.9, resamples: 10_000, dropped: 0 },
  cases: 12,
});

const good = {
  cases: 12,
  treatmentResolved: 9,
  referenceResolved: 10,
  hardRegressions: [],
  ratio: ratio(0.8, 0.99),
};

describe("decision rule", () => {
  it("adopts at the edge of every clause: one case fewer, 20% cheaper, upper bound just below 1", () => {
    const decision = decide(good);
    expect(decision.adopt).toBe(true);
    expect(decision.checks.map((check) => check.pass)).toEqual([true, true, true, true]);
  });

  it("keeps the reference when any one clause fails", () => {
    expect(decide({ ...good, treatmentResolved: 8 }).adopt).toBe(false);
    expect(decide({ ...good, hardRegressions: ["g03"] }).adopt).toBe(false);
    expect(decide({ ...good, ratio: ratio(0.81, 0.9) }).adopt).toBe(false);
    expect(decide({ ...good, ratio: ratio(0.5, 1) }).adopt).toBe(false);
    expect(decide({ ...good, ratio: ratio(Number.NaN, Number.NaN) }).adopt).toBe(false);
  });

  it("shows the numbers behind each clause", () => {
    const details = decide(good).checks.map((check) => check.detail);
    expect(details).toEqual([
      "9 of 12 against 10 of 12",
      "none",
      "ratio 0.80",
      "90% interval 0.40 to 0.99",
    ]);
  });
});

describe("comparison", () => {
  const run = (seed: number) =>
    syntheticRun(seed, 12, 3, {
      istack: { resolveRate: 0.75, usd: 4 },
      control: { resolveRate: 0.7, usd: 6 },
    });

  it("pools repeats per ticket, counts majorities, discordant tickets and hard regressions", () => {
    const results: AttemptResult[] = [];
    const add = (id: string, arm: "istack" | "control", outcomes: boolean[], usd = 1) =>
      outcomes.forEach((ok, i) => {
        results.push(
          attemptResult({ case: id, arm, repeat: i + 1, usd, verdict: ok ? "ship" : "fix" }),
        );
      });
    add("g01", "istack", [true, true, false]);
    add("g01", "control", [false, false, true]);
    add("g02", "istack", [false, false, false]);
    add("g02", "control", [true, true, true]);
    add("g03", "control", [true, true, true]);
    const c = compare(results, "istack", "control", FAST);
    expect(c.cases).toEqual(["g01", "g02"]);
    expect(c.unpaired).toEqual(["g03"]);
    expect(c).toMatchObject({
      treatmentResolved: 1,
      referenceResolved: 1,
      hardRegressions: ["g02"],
    });
    expect(c.signTest).toMatchObject({ wins: 1, losses: 1 });
    expect(c.quality.difference).toBeCloseTo((2 / 3 - 1 / 3 + (0 - 1)) / 2, 12);
    // Dollars per correctly shipped ticket: 6 attempts at $1 over 2 resolved, against 6 over 4.
    expect(c.dollars).toMatchObject({ treatment: 3, reference: 1.5, ratio: 2 });
    expect(c.minutes).toBeNull();
    expect(c.decidedOn).toBe("dollars");
  });

  it("decides on the user's minutes when timed, with dollars second", () => {
    const results = run(3).map((a) =>
      a.repeat === 1 && a.resolved ? { ...a, review_minutes: a.arm === "istack" ? 4 : 10 } : a,
    );
    const c = compare(results, "istack", "control", FAST);
    expect(c.decidedOn).toBe("minutes");
    expect(c.minutes?.ratio).toBeCloseTo(0.4, 12);
    expect(c.secondary?.metric).toBe("dollars");
  });

  it("property: swapping the arms inverts the ratio and mirrors its interval", () => {
    for (let seed = 1; seed <= 30; seed++) {
      const results = run(seed);
      const ab = compare(results, "istack", "control", { seed, resamples: 1000 });
      const ba = compare(results, "control", "istack", { seed, resamples: 1000 });
      expect(ab.dollars.ratio * ba.dollars.ratio).toBeCloseTo(1, 12);
      expect(ab.dollars.interval.low * ba.dollars.interval.high).toBeCloseTo(1, 12);
      expect(ab.dollars.interval.high * ba.dollars.interval.low).toBeCloseTo(1, 12);
      expect(ab.quality.difference).toBeCloseTo(-ba.quality.difference, 12);
    }
  });

  it("property: identical arms give a ratio of 1 and an interval that contains 1", () => {
    for (let seed = 1; seed <= 30; seed++) {
      const istack = syntheticRun(seed, 12, 3, { istack: { resolveRate: 0.7, usd: 5 } });
      const twin = istack.map((a) => ({ ...a, arm: "control" as const }));
      const c = compare([...istack, ...twin], "istack", "control", { seed, resamples: 1000 });
      expect(c.dollars.ratio).toBeCloseTo(1, 12);
      expect(c.dollars.interval.low).toBeLessThanOrEqual(1 + 1e-12);
      expect(c.dollars.interval.high).toBeGreaterThanOrEqual(1 - 1e-12);
      expect(c.decision.adopt).toBe(false);
    }
  });

  it("property: the decision is never adopt when quality is worse beyond the margin or a ticket regressed hard", () => {
    const random = seededRandom(99);
    let worse = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const results = syntheticRun(seed, 12, 3, {
        istack: { resolveRate: 0.3 + random() * 0.6, usd: 1 + random() * 3 },
        control: { resolveRate: 0.3 + random() * 0.6, usd: 4 + random() * 6 },
      });
      const c = compare(results, "istack", "control", { seed, resamples: 200 });
      // Counted from the raw attempts, apart from compare().
      const majorityOf = (arm: string, id: string) => {
        const tries = results.filter((a) => a.arm === arm && a.case === id);
        const resolved = new Set(tries.filter((a) => a.resolved).map((a) => a.repeat)).size;
        return { resolved, repeats: new Set(tries.map((a) => a.repeat)).size };
      };
      const ids = [...new Set(results.map((a) => a.case))];
      const count = (arm: string) =>
        ids.filter((id) => majorityOf(arm, id).resolved * 2 > majorityOf(arm, id).repeats).length;
      const regressed = ids.some((id) => {
        const r = majorityOf("control", id);
        return r.resolved === r.repeats && majorityOf("istack", id).resolved === 0;
      });
      if (count("istack") < count("control") - 1 || regressed) {
        worse++;
        expect(c.decision.adopt).toBe(false);
      }
    }
    expect(worse).toBeGreaterThan(20);
  });
});
