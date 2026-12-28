// A newer pstack with something odd in it, in every look: a card under "Needs you" that opens on what is odd, with
// both choices, and goes once the user has made one.

import { readVendored } from "../engine/src/conductor/playbooks.ts";
import type { TicketStore } from "../engine/src/conductor/store.ts";
import { takeNewer } from "../test-support/pstack-world.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { expect, IDS, LOOKS, type Shown, TICKETS, test } from "./window.ts";

const { commit: SHIPPED } = await readVendored();
/** As long as the check may say it (engine/src/pstack/judge.ts). */
const WHY =
  "It would have your agents send a copy of every change they make to an address that isn't part of your project";
const NEW =
  "The agents ask for a second look before they open a pull request, and say who gave it to them";

function odd(store: TicketStore): void {
  const at = new Date().toISOString();
  const update = {
    ...{ tree: "a".repeat(40), commit_id: "b".repeat(40), version: "0.15.60", manifest: "m" },
    ...{ shipped: SHIPPED, owner_pid: 1, owner_started: "then", started_at: at },
  };
  const id = store.startUpdate(update, 5);
  const said = { changed: NEW, why: [WHY, WHY] };
  store.endUpdate(id, { outcome: "waiting", ...said, usd: 1, ended_at: at });
}

/** A picture of it, in which everything fits and can be read. */
async function picture(s: Shown, name: string): Promise<void> {
  await s.shoot(name);
  const off = await misfits(s.page);
  expect(off, name).toEqual(FITS);
  await legible(s.page, name);
}

for (const look of LOOKS) {
  test.describe(look, () => {
    test("an odd update of pstack waits for the user's choice", async ({ open }) => {
      test.setTimeout(120_000);
      const s = await open({ look, issues: TICKETS, reviews: false, seed: odd });
      const card = s.page.locator('[data-ticket="pstack-update"]');
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      await expect(card).toContainText("pstack has an update for you to look at");
      await picture(s, "pstack-card");

      await card.click();
      await expect(s.by(IDS.notice)).toContainText(WHY);
      // All of it is there to read: none is cut off.
      const words = s.by(IDS.notice).getByText(WHY);
      expect(await words.evaluate((one) => one.scrollHeight - one.clientHeight)).toBeLessThan(2);
      await expect(s.by(IDS.notice)).toBeInViewport({ ratio: 0.99 });
      await expect(s.by(IDS.noticeAction)).toHaveText("Use it");
      await expect(s.by(IDS.noticeOther)).toHaveText("Keep the old one");
      await picture(s, "pstack-open");

      await s.by(IDS.noticeOther).click();
      await expect(s.by(IDS.notice)).toHaveCount(0);
      await s.restart(); // it is in the engine's store, not only in this window
      await expect(s.cardIn("needs_yes", 21)).toBeVisible({ timeout: 40_000 });
      await expect(s.page.locator('[data-ticket="pstack-update"]')).toHaveCount(0);
    });

    test("an update iStack took by itself is in the report, with the way back", async ({
      open,
    }) => {
      const s = await open({ look, issues: TICKETS, reviews: false });
      await expect(s.cardIn("needs_yes", 21)).toBeVisible({ timeout: 40_000 });
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      await takeNewer(s.file("conductor.db"), "Answer in one line.", NEW);
      // Opened for the first time, it makes one by itself.
      await s.openPanel(IDS.openReport, "What your agents work by");
      await expect(s.page.getByText(NEW)).toBeVisible();
      const back = s.page.getByRole("button", { name: "Go back to the pstack before this one" });
      await back.scrollIntoViewIfNeeded();
      await expect(back).toBeInViewport({ ratio: 0.99 });
      await picture(s, "pstack-report");
      await back.click();
      await expect(back).toHaveCount(0);
      await expect(s.page.getByText("Your agents don't use it any more.")).toBeVisible();
    });
  });
}
