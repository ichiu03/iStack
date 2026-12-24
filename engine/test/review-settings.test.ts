// The `review:` section of .istack/agents.yaml: which reviewer runs, and its limits.
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { switchReviews } from "../../test-support/review-world.ts";
import { REGISTRY } from "../../test-support/worker-fake.ts";
import { parseReviewSettings, reviewBudget } from "../src/registry.ts";

const text = await readFile(REGISTRY, "utf8");

describe("the review settings", () => {
  it("in this repo: Claude, two fix rounds, and a budget by the ticket's size", () => {
    const settings = parseReviewSettings(text);
    expect(settings).toMatchObject({
      adapter: "claude",
      max_review_rounds: 2,
      concurrency: 1,
    });
    expect(reviewBudget(settings, "S")).toEqual({ minutes: 20, usd: 5 });
    expect(reviewBudget(settings, "M")).toEqual({ minutes: 40, usd: 10 });
    expect(reviewBudget(settings, null)).toEqual({ minutes: 40, usd: 10 });
  });

  it("say whether reviews are on", () => {
    expect(parseReviewSettings(switchReviews(text, true)).enabled).toBe(true);
    expect(parseReviewSettings(switchReviews(text, false)).enabled).toBe(false);
  });

  it.each([
    ["no adapter", /^ {2}adapter: claude.*$/m, ""],
    ["an on or off that is neither", /^review:\n {2}enabled: \w+/m, "review:\n  enabled: maybe"],
    ["a count that isn't one", "max_review_rounds: 2", "max_review_rounds: lots"],
    ["no review section", /^review:/m, "reviewing:"],
  ])("refuses %s", (_name, from, to) => {
    const changed = text.replace(from, to);
    expect(changed).not.toBe(text);
    expect(() => parseReviewSettings(changed)).toThrow(/review/);
  });
});
