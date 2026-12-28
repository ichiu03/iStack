// What a ticket that is ready to check says was done, and how far that was checked.
import { describe, expect, it } from "vitest";
import { type Board, type BoardTicket, type EvidencePage, LOOKS } from "../../engine/src/api.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { drawView, words } from "../../test-support/markup.ts";
import { pageLists } from "../../test-support/page-lists.ts";
import { firstState, proofKey } from "../src/window/core-state.ts";
import { buildView } from "../src/window/core-view.ts";
import { IDS } from "../src/window/view.ts";

const REVIEW = { verdict: "ship", done: true, notes: [], head: "abc", round: 1 };
const DONE = [
  { id: "C1", text: "It opens" },
  { id: "C2", text: "It closes" },
];
const PAGE = {
  pr: { number: 70, title: "Open on the list you left", head: "abc", link: "" },
  ...{
    done: true,
    reasons: [],
    criteria: DONE.map((one) => ({ ...one, status: "proven", proof: [] })),
  },
};

function says(page: object | null, more: object = {}, review: object | null = REVIEW) {
  const ticket = {
    ...{ repo: "octo/demo", number: 7, title: "Remember the list", state: "in_review", pr: 70 },
    ...{ category: "ready", github: "open", model: "Opus 5.5", start: null, waiting: null },
    ...{
      route: null,
      reason: "docs",
      brief: { goal: "G", reasoning: "R", done: DONE, text: null },
    },
    ...{
      run: { review, ci: review ? null : { passed: true, head: "abc" }, attempt: { model: "m" } },
    },
    ...more,
  } as unknown as BoardTicket;
  const reviews = { state: "on" as const, why: null };
  const board: Board = {
    repo: "octo/demo",
    tickets: [ticket],
    ...pageLists([ticket]),
    shipped: 0,
    choices: [],
    reviews,
  };
  const state = { ...firstState(), status: null, board };
  const read = page && ({ ...PAGE, ...page } as unknown as EvidencePage);
  if (read) {
    const proof = { state: "read" as const, page: read, error: null, at: 0 };
    state.proofs.set(proofKey(ticket) ?? "", proof);
  }
  return buildView(state, { bar: {}, alfred: {} } as never, 0).ticket?.finished;
}

describe("a ticket that is ready to check", () => {
  it("says what its run did and that everything passed", () => {
    expect(says({})).toBe("Open on the list you left. Its checks and its review passed.");
  });

  it("claims no more than was seen while GitHub hasn't answered", () => {
    expect(says(null)).toBe("Its checks and its review passed when iStack last looked.");
  });

  it("says what isn't proven", () => {
    const [first, second] = PAGE.criteria;
    const one = [first, { ...second, status: "unproven", why: "nothing" }];
    expect(says({ done: false, criteria: one })).toBe(
      "Open on the list you left. Its review passed, but 1 of 2 parts of the definition of done isn't proven.",
    );
    const none = one.map((each) => ({ ...each, status: "unproven", why: "nothing" }));
    expect(says({ done: false, criteria: none })).toContain("2 of 2 parts");
    expect(says({ done: false, reasons: ["CI failed", "no review verdict yet"] })).toMatch(
      /Its review passed, but CI failed\.$/,
    );
  });

  it("doesn't say all passed over an item that isn't proven, done or not", () => {
    const criteria = PAGE.criteria.map((one, i) => (i ? one : { ...one, status: "unproven" }));
    expect(says({ done: true, criteria })).toContain("Its review passed, but 1 of 2 parts");
  });

  it("says nothing of a review that nobody did, nor its own title twice", () => {
    expect(says({}, {}, null)).toBe("Open on the list you left.");
    expect(says({ pr: { ...PAGE.pr, title: "Remember the list" } }, {}, null)).toBeNull();
  });

  it("says what changed in the pull request's own words, after a title that isn't the ticket's", () => {
    const changed = "The app opens on the list you left.";
    const own = (title: string) => says({ pr: { ...PAGE.pr, title, changed } });
    const passed = "Its checks and its review passed.";
    expect(own("Remember the list")).toBe(`${changed} ${passed}`);
    expect(own("Remember the list.")).toBe(`${changed} ${passed}`);
    expect(own("Keep it.")).toBe(`Keep it. ${changed} ${passed}`);
    expect(own("Open on the list you left")).toBe(
      `Open on the list you left. ${changed} ${passed}`,
    );
    expect(own("the app opens on the list you left")).toBe(`${changed} ${passed}`); // said once
  });

  it("says it only then", () => {
    expect(says({}, { category: "working" })).toBeNull();
  });
});

it.each(LOOKS)("%s shows it on the ticket, and nothing when there is none", (look) => {
  const view = lookViews(look).ready;
  if (!view?.ticket) throw new Error("no ready ticket");
  const drawn = (finished: string | null) =>
    drawView({ ...view, ticket: { ...view.ticket, finished } as never });
  expect(drawn("It opens there. Its checks passed.").by(IDS.finished).map(words)).toEqual([
    "It opens there. Its checks passed.",
  ]);
  expect(drawn(null).by(IDS.finished)).toEqual([]);
});
