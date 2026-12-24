// The check of contrast itself: it hides the text for a moment to see what is behind it, and must read
// the colours the text rests at, not those of a card on its way back.

import { legible } from "./checks.ts";
import { ISSUES } from "./cloud-hub.ts";
import { expect, test } from "./window.ts";

test("text is measured at rest, though its colour changes slowly", async ({ open }) => {
  const s = await open({ look: "midnight", issues: ISSUES, reviews: false });
  const cards = s.page.locator('[data-look="midnight"] .card');
  await expect(cards).not.toHaveCount(0);
  const colours = () => cards.evaluateAll((all) => all.map((one) => getComputedStyle(one).color));
  const rest = await colours();
  await cards.evaluateAll((all) => {
    for (const one of all as HTMLElement[]) one.style.transition = "color 5s";
  });
  await legible(s.page, "slow colours");
  expect(await colours()).toEqual(rest);
});
