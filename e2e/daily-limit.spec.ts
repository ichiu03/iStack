// The daily money limit on a real run, in every look: the ticket it holds up says so, and the switch in
// the settings lets it start, also after the window was closed.
import { readFile } from "node:fs/promises";
import { FITS, legible, misfits } from "./checks.ts";
import { expect, IDS, LOOKS, type Shown, TICKETS, test } from "./window.ts";

const limit = (s: Shown) => s.option(IDS.toggle, "daily_limit");
const saved = (s: Shown) => readFile(s.file("settings"), "utf8");
const PLAN = "Claude plan usage at API prices, not a charge";

/** Opens the settings at the switch, which says `words`, and checks that all of them can be read. */
async function openAt(s: Shown, words: string, shot: string) {
  await s.openPanel(IDS.openSettings, words);
  await limit(s).scrollIntoViewIfNeeded();
  await expect(limit(s)).toBeInViewport({ ratio: 0.99 });
  expect(await misfits(s.page), shot).toEqual(FITS);
  await legible(s.page, shot);
  await s.shoot(shot);
}

for (const look of LOOKS) {
  test.describe(look, () => {
    test("the daily money limit holds a ticket up, saying so, until the switch turns it off", async ({
      open,
    }) => {
      test.setTimeout(120_000);
      const today = new Date().toISOString();
      const s = await open({
        ...{ look, issues: TICKETS, reviews: false },
        seed: (store) =>
          store.endAlfredRun(store.startAlfredRun("earlier", 200, today), 200, today),
      });
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      await s.w.plan({ 21: ["held-pr"] }); // it keeps working until told to go on
      await s.select(21);
      await s.action("approve").click();
      await expect(s.cardIn("working", 21)).toContainText("At the daily limit", {
        timeout: 40_000,
      });
      await expect(s.by(IDS.because)).toHaveText(
        /^\$200\.00 is spent today and the daily limit is \$200; it starts tomorrow\.?$/,
      );
      expect(await misfits(s.page), "held up").toEqual(FITS);
      await legible(s.page, "held up");
      await s.shoot("limit-ticket");

      await openAt(s, `$200.00 of $200.00 spent today. ${PLAN}`, "limit-on");
      await expect(limit(s)).toHaveAttribute("aria-checked", "true");
      await expect(limit(s)).toHaveAccessibleName(/Daily money limit/);
      expect(s.stored(21)?.state).toBe("approved");

      await limit(s).click();
      await expect(limit(s)).toHaveAttribute("aria-checked", "false");
      expect(await saved(s)).toContain("daily_limit=off\n");
      await s.page.keyboard.press("Escape");
      await expect(s.by(IDS.latest)).toContainText("working on #21", { timeout: 40_000 });
      expect(s.stored(21)?.state).toBe("running");

      await s.restart();
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      await openAt(s, "Off: nothing waits at $200.00. $200.0", "limit-off");
      await expect(limit(s)).toHaveAttribute("aria-checked", "false");
      await limit(s).click();
      await expect(limit(s)).toHaveAttribute("aria-checked", "true");
      expect(await saved(s)).toContain("daily_limit=on\n");
    });
  });
}
