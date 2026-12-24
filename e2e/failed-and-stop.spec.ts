// A run that failed is tried again by itself, says why once it has failed twice, and is then tried again
// with one press; and one that is going can be stopped,
// with a real process behind it. In every look, at 1100×720.
import type { Look } from "../engine/src/api.ts";
import { isAlive } from "../test-support/alive.ts";
import type { Behaviour } from "../test-support/fake-claude.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { expect, IDS, LOOKS, REPO, type Setup, type Shown, TICKETS, test } from "./window.ts";

/** Opens the window with #21 on show, whose runs go as `runs` say. */
async function openWith(open: (setup: Setup) => Promise<Shown>, look: Look, ...runs: Behaviour[]) {
  test.setTimeout(120_000);
  const s = await open({ look, issues: TICKETS, reviews: false });
  await s.page.emulateMedia({ reducedMotion: "reduce" });
  await s.w.plan({ 21: runs });
  await s.select(21);
  return s;
}

/** Says yes to #21 and waits until its undo time is over and the engine has its run. */
async function approve(s: Shown) {
  await s.action("approve").click();
  await expect(s.by(IDS.note)).toContainText("Approved");
}

/** The box that says why the ticket waits. */
const box = (s: Shown) => s.by(IDS.because).locator("..");

async function readable(s: Shown, where: string) {
  expect(await misfits(s.page), where).toEqual(FITS);
  await legible(s.page, where);
  await s.shoot(where);
}

const attempts = (s: Shown) => s.store((store) => store.attempts(REPO, 21));

for (const look of LOOKS) {
  test.describe(look, () => {
    test("a failed run is tried again by itself, saying who, which try and why", async ({
      open,
    }) => {
      const s = await openWith(open, look, "denied", "slow");
      await approve(s);
      await expect(s.cardIn("working", 21)).toContainText("Try 2 of 2", { timeout: 40_000 });
      await expect(s.by(IDS.because)).toHaveText(
        "Try 2 of 2. The same agent is fixing its own work. It tried something it isn't allowed to do.",
        { timeout: 40_000 },
      );
      await expect(box(s)).toHaveClass(/calm/); // nothing for the user to do
      await readable(s, "again");
      await s.action("stop").click();
      await expect(s.cardIn("needs_yes", 21)).toContainText("You stopped it", { timeout: 30_000 });
      expect(attempts(s)).toMatchObject([{ outcome: "failed" }, { outcome: "stopped" }]);
      expect(s.store((store) => store.start(REPO, 21))).toBeUndefined();
    });

    test("one that failed twice comes back with why and its cost, and is tried again by one press", async ({
      open,
    }) => {
      const s = await openWith(open, look, "denied", "denied", "denied");
      await approve(s);
      const denied = "It tried something it isn't allowed to do\\.";
      await expect(s.by(IDS.because)).toHaveText(
        new RegExp(
          `^It failed twice, so it came back to you\\. Try 1: ${denied} Try 2: ${denied} Its agent couldn't say what they took for granted\\. The last one cost \\$0\\.0\\d\\.$`,
        ),
        { timeout: 90_000 },
      );
      expect(attempts(s).map(({ outcome }) => outcome)).toEqual(["failed", "failed", "looked"]);
      await expect(box(s)).not.toHaveClass(/calm/);
      await expect(s.by(IDS.openLog)).toBeInViewport({ ratio: 0.99 });
      await readable(s, "failed");
      await s.by(IDS.openLog).click();
      await expect(s.by(IDS.logText)).toContainText("DENIED: Bash curl -s https://example.com");
      await s.page.keyboard.press("Escape");
      await expect(s.by(IDS.openLog)).toBeFocused();

      await s.action("tryAgain").click();
      await expect(s.action("approve")).toBeVisible();
      expect(attempts(s)).toHaveLength(3);
    });

    test("Stop ends a run and everything it started, and it doesn't start again by itself", async ({
      open,
    }) => {
      const s = await openWith(open, look, "slow");
      await approve(s);
      await expect(s.by(IDS.latest)).toContainText("working on #21", { timeout: 40_000 });
      await expect(s.by(IDS.spent)).toHaveText(/^Under a minute, \$0\.\d\d so far$/);
      await expect.poll(async () => (await s.w.pids()).length).toBe(2);
      const pids = await s.w.pids();
      expect(pids.map(isAlive)).toEqual([true, true]);
      await readable(s, "working");

      await s.action("stop").focus();
      await s.page.keyboard.press("Enter");
      await expect(s.cardIn("needs_yes", 21)).toContainText("You stopped it", { timeout: 30_000 });
      await expect(s.by(IDS.because)).toHaveText(/^You stopped it\. It cost \$0\.\d\d\.$/);
      await expect(box(s)).toHaveClass(/calm/); // their own doing: no alarm
      await expect(s.action("approve")).toContainText("Try again");
      expect(pids.map(isAlive)).toEqual([false, false]);
      expect(attempts(s)).toMatchObject([{ outcome: "stopped", pr: null }]);
      expect(s.store((store) => store.start(REPO, 21))).toBeUndefined();
      await readable(s, "stopped");

      await approve(s); // Try again has the undo that Approve has
      await s.action("undo").click();
      await expect(s.action("approve")).toContainText("Try again");
      expect(attempts(s)).toHaveLength(1);
      expect(s.store((store) => store.start(REPO, 21))).toBeUndefined();
    });
  });
}
