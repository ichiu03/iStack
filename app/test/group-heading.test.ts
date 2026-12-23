// The headings of the groups, in every look: a button while the group has tickets, else only text.
import { expect, it } from "vitest";
import { LOOKS } from "../../engine/src/api.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { drawView, words } from "../../test-support/markup.ts";
import { IDS } from "../src/window/view.ts";

it.each(LOOKS)("%s: a group's heading goes to its first ticket, unless it has none", (look) => {
  const view = lookViews(look).full;
  if (!view) throw new Error("no full view");
  const groups = view.groups.map((group) =>
    group.category === "working" ? { ...group, cards: [], count: 0 } : group,
  );
  const page = drawView({ ...view, groups });
  const filled = groups.filter(({ cards }) => cards.length);
  const jumps = page.by(IDS.groupJump);
  expect(jumps.map(words)).toEqual(filled.map(({ label }) => expect.stringContaining(label)));
  expect(jumps.flatMap(page.press)).toEqual(
    filled.map(({ category }) => ({ do: "openGroup", category })),
  );
  expect(jumps.length).toBeLessThan(groups.length);
});
