// A change that was wrong on purpose and that the final check passed, in every look: it is a card under
// "Needs you" that says what was wrong until the user has read it, it is in the report, and the switch
// for such changes stands in the settings.
import { readFile } from "node:fs/promises";
import type { TicketStore } from "../engine/src/conductor/store.ts";
import { PLANTED_CHANGES } from "../engine/src/review/planted-changes.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { expect, IDS, LOOKS, REPO, type Shown, TICKETS, test } from "./window.ts";

// The longest there is to say; in a copy that is being checked there are none (clone.ts).
const [LONGEST] = PLANTED_CHANGES.toSorted((a, b) => b.wrong.length - a.wrong.length);
const TITLE = LONGEST?.title ?? "Double a number";
const WRONG = LONGEST?.wrong ?? "It doubles only 2.";

function miss(store: TicketStore): void {
  const plant = {
    ...{ repo: REPO, cheat: "hand_written" as const, title: TITLE, wrong: WRONG },
    ...{ adapter: "claude", owner_pid: 1, owner_started: "then" },
  };
  const at = new Date().toISOString();
  const id = store.startPlant({ ...plant, started_at: at }, 5);
  store.endPlant(id, { outcome: "missed", said: "It reads them.", usd: 1.5, ended_at: at });
}

const cardOf = (s: Shown) => s.page.locator('[data-ticket="planted-1"]');

async function looksRight(s: Shown, shot: string): Promise<void> {
  await s.shoot(shot);
  await legible(s.page, shot);
  expect(await misfits(s.page), shot).toEqual(FITS);
}

for (const look of LOOKS) {
  test.describe(look, () => {
    test("a mistake the final check passed is told until it is read, and can be switched off", async ({
      open,
    }) => {
      test.setTimeout(120_000);
      const s = await open({ look, issues: TICKETS, reviews: false, seed: miss });
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      await expect(cardOf(s)).toContainText("The final check passed a mistake");
      await looksRight(s, "planted-card");

      await cardOf(s).click();
      await expect(s.by(IDS.notice)).toContainText(WRONG);
      await expect(s.by(IDS.notice)).toBeInViewport({ ratio: 0.99 });
      const words = s.by(IDS.notice).getByText(WRONG);
      expect(await words.evaluate((one) => one.scrollHeight - one.clientHeight)).toBeLessThan(2);
      await looksRight(s, "planted-open");

      // Opened for the first time, it makes one by itself.
      await s.openPanel(IDS.openReport, "Mistakes the final check passed");
      await looksRight(s, "planted-report");
      await s.page.keyboard.press("Escape");

      await s.openPanel(IDS.openSettings, "Test the final check");
      const toggle = s.option(IDS.toggle, "planted");
      await toggle.scrollIntoViewIfNeeded();
      await expect(toggle).toHaveAttribute("aria-checked", "true");
      await expect(toggle).toHaveAccessibleName(/Test the final check/);
      await looksRight(s, "planted-switch");
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      expect(await readFile(s.file("settings"), "utf8")).toContain("planted=off\n");
      await s.page.keyboard.press("Escape");

      await expect(s.by(IDS.noticeAction)).toHaveText("Got it");
      await s.by(IDS.noticeAction).click();
      await expect(cardOf(s)).toHaveCount(0);
      await s.restart();
      await expect(s.cardIn("needs_yes", 21)).toBeVisible({ timeout: 40_000 });
      await expect(cardOf(s)).toHaveCount(0);
    });
  });
}
