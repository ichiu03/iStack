// The app opens again on the ticket the user last turned to, in every look.
import { expect, IDS, LOOKS, REPO, TICKETS, test } from "./window.ts";

for (const look of LOOKS) {
  test(`${look}: a restart opens the ticket that was open`, async ({ open }) => {
    const s = await open({ look, issues: TICKETS });
    const shown = s.by(IDS.ticket);
    await expect(shown).toHaveAttribute("data-ticket", `${REPO}#23`); // the most urgent
    await s.select(22);
    await s.restart();
    // The new window's, not `shown`, which is the closed one's.
    await expect(s.by(IDS.ticket)).toHaveAttribute("data-ticket", `${REPO}#22`);
    await expect(s.card(22)).toBeInViewport({ ratio: 0.9 });
    expect(await s.page.evaluate(() => document.activeElement === document.body)).toBe(true);
  });
}
