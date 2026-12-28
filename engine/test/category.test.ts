// C3: every ticket state lands in exactly one of the window's four categories. And the plain names
// the window shows in place of model and agent ids (C2).
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CATEGORIES,
  type Category,
  modelName,
  plainName,
  TICKET_STATES,
  type TicketState,
  ticketCategory,
} from "../src/api.ts";
import { readRoutingTable } from "../src/registry.ts";

const REGISTRY = join(import.meta.dirname, "..", "..", ".istack", "agents.yaml");
const REVIEWS = ["on", "off", "paused"] as const;
const REVIEW = [null, { done: null }, { done: false }, { done: true }];
const CI = [null, { head: "a", passed: true }, { head: "a", passed: false }];

/** The categories a state can be in, over every way its review and CI can stand. */
function reached(state: TicketState): Set<Category | null> {
  const all = REVIEWS.flatMap((reviews) =>
    REVIEW.flatMap((review) => CI.map((ci) => ticketCategory({ state, reviews, review, ci }))),
  );
  return new Set(all);
}

describe("ticketCategory", () => {
  const expected: Record<TicketState, (Category | null)[]> = {
    new: [null], // not shown until it is routed
    awaiting_approval: ["needs_yes"],
    needs_user: ["needs_yes"],
    approved: ["working"],
    running: ["working"],
    in_review: ["working", "ready"],
    merged: ["shipped"],
  };

  it.each(TICKET_STATES)("puts %s where the plan says, whatever its review and CI", (state) => {
    expect([...reached(state)].sort()).toEqual([...expected[state]].sort());
  });

  it("uses all four categories", () => {
    const used = TICKET_STATES.flatMap((state) => [...reached(state)]).filter(Boolean);
    expect(new Set(used)).toEqual(new Set(CATEGORIES));
  });

  const review = (done: boolean | null) => ({ done });
  const finished = (passed: boolean) => ({ head: "a", passed });
  it.each([
    ["the done check passes", "on", review(true), null, "ready"],
    ["the done check passes and reviews are off since", "off", review(true), null, "ready"],
    ["the done check says no", "on", review(false), null, "working"],
    ["the review still runs", "on", review(null), null, "working"],
    ["it waits for its review, CI finished", "on", null, finished(true), "working"],
    ["reviews are paused, which isn't off", "paused", null, finished(true), "working"],
    ["reviews are off and CI goes on", "off", null, null, "working"],
    ["reviews are off and CI passed", "off", null, finished(true), "ready"],
    ["reviews are off and CI failed", "off", null, finished(false), "ready"],
  ] as const)("in review, when %s", (_, reviews, view, ci, category) => {
    expect(ticketCategory({ state: "in_review", reviews, review: view, ci })).toBe(category);
  });
});

describe("modelName", () => {
  it("names every model in the registry without its id", async () => {
    const { models } = await readRoutingTable(REGISTRY);
    const names = Object.values(models).flatMap((of) =>
      Object.values(of).map((id) => [id, modelName(id)]),
    );
    expect(Object.fromEntries(names)).toEqual({
      "claude-opus-5-6": "Opus 5.6",
      "claude-fable-5-2": "Fable 5.2",
      astra: "Astra",
      sol: "Sol",
      devin: "Devin",
    });
  });

  it.each([
    ["claude-sonnet-5-6-20260901", "Sonnet 5.6"],
    ["claude-opus-6", "Opus 6"],
    ["gpt-6-3-mini", "GPT 6.3 Mini"],
    ["some_new.model", "Some New.model"],
  ])("puts an unknown id, %s, in words", (id, name) => {
    expect(modelName(id)).toBe(name);
  });

  it("names an agent too", () => {
    expect(plainName("claude-code")).toBe("Claude Code");
  });
});
