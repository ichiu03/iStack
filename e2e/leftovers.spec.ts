// What a real run leaves on this Mac, in every look: its ticket asks what becomes of a copy that holds
// work which is nowhere else, a copy the user gives up goes, and one they keep goes only by "Clean up
// old leftovers", with their yes to it.
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { readable } from "./readable.ts";
import { expect, IDS, LOOKS, REPO, type Shown, TICKETS, test } from "./window.ts";

/** The engine looks after itself this often, so what the user gave up goes within that. */
const WITHIN = { timeout: 45_000 };

/** Where the copy of a try is; the try has to have begun. */
function copyOf(s: Shown, attempt: number): string {
  const run = s.store((store) => store.attempts(REPO, 21).find((one) => one.attempt === attempt));
  if (!run) throw new Error(`try ${attempt} hasn't begun`);
  return run.worktree;
}
const question = (s: Shown, attempt: number) => s.option(IDS.copy, String(attempt));
const say = (s: Shown, attempt: number, choice: string) =>
  question(s, attempt).locator(s.option(IDS.copyChoice, choice)).click();

for (const look of LOOKS) {
  test.describe(look, () => {
    test("a copy with unsaved work stays until the user says, and what they kept is cleaned up on a yes", async ({
      open,
    }) => {
      test.setTimeout(180_000);
      const temp = await mkdtemp("/tmp/left-"); // its own, so nothing of another iStack is listed
      const s = await open({
        ...{ look, issues: TICKETS, reviews: false },
        before: async ({ env }) => void Object.assign(env, { TMPDIR: temp }),
      });
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      // Its commits hold what looks like a secret, so the engine pushes and saves none of them.
      await s.w.plan({ 21: ["secret", "secret", "secret"] });
      await s.select(21);
      await s.action("approve").click();
      await expect(question(s, 1)).toContainText(
        /is on GitHub: .* holds 2 commits\. Keep that copy, or delete it for good\?/,
        {
          timeout: 60_000,
        },
      );
      await expect(s.cardIn("needs_yes", 21)).toBeVisible(WITHIN);
      // Try 1 asks as soon as it ends, before try 2 has begun and has a copy at all.
      const second = "the copy that try 2 worked in holds";
      await expect(question(s, 2)).toContainText(second, WITHIN);
      const [kept, given] = [copyOf(s, 1), copyOf(s, 2)];
      expect([existsSync(kept), existsSync(given)]).toEqual([true, true]);
      await question(s, 2).scrollIntoViewIfNeeded();
      await readable(s, "copy-asked");

      await say(s, 1, "keep");
      await expect(question(s, 1)).toHaveCount(0);
      await say(s, 2, "delete");
      await expect(question(s, 2)).toHaveCount(0, WITHIN);
      expect([existsSync(kept), existsSync(given)]).toEqual([true, false]);

      await s.by(IDS.openSettings).click();
      await s.by(IDS.findLeftovers).click();
      const mine = s.by(IDS.leftover).filter({ hasText: kept });
      await expect(mine).toContainText("You chose to keep it. Not on GitHub: 2 commits", WITHIN);
      await s.by(IDS.findLeftovers).scrollIntoViewIfNeeded();
      await readable(s, "leftovers");
      await mine.locator(s.by(IDS.leftoverTick)).check();
      await s.by(IDS.cleanLeftovers).click();
      await expect(mine).toHaveCount(0, WITHIN);
      await expect(s.by(IDS.leftoversSaid)).toContainText(/^Deleted \d+, which freed /);
      expect(existsSync(kept)).toBe(false);
      await readable(s, "leftovers-gone");
      await s.close();
      await rm(temp, { recursive: true, force: true });
    });
  });
}
