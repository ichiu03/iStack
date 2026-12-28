// Today's own daily limit in the window, in every look and by keyboard alone: the ticket that waited at the limit
// goes on by itself once a higher one is typed, what can't be one is refused beside the box, it is still there
// after a restart, and the usual one is a press away.
import { readFile, rm, writeFile } from "node:fs/promises";
import type { TicketStore } from "../engine/src/conductor/store.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { expect, IDS, LOOKS, type Shown, TICKETS, test } from "./window.ts";

const SOON = { timeout: 40_000 };
const saved = (s: Shown) => readFile(s.file("settings"), "utf8").catch(() => "");
const enter = (s: Shown) => s.page.keyboard.press("Enter");

/** Today has cost all of its $200. */
function full(store: TicketStore) {
  const at = new Date().toISOString();
  store.endAlfredRun(store.startAlfredRun("earlier", 0, at), 200, at);
}

/** Approves #21, which then waits at the limit, and keeps working once it has begun. */
async function waits(s: Shown) {
  await s.w.plan({ 21: ["held-pr"] });
  await s.select(21);
  await s.action("approve").click();
  await expect(s.cardIn("working", 21)).toContainText("At the daily limit", SOON);
}

/** The box and all about it can be read, whatever it says. */
async function readable(s: Shown, shot: string) {
  await s.by(IDS.limit).scrollIntoViewIfNeeded();
  await s.shoot(shot);
  await legible(s.page, shot);
  expect(await misfits(s.page), shot).toEqual(FITS);
}

/** Opens the settings of the window that is there now; answers the box in them, which says `amount`. */
async function openBox(s: Shown, amount: string) {
  await s.page.emulateMedia({ reducedMotion: "reduce" });
  await s.by(IDS.openSettings).click();
  const box = s.by(IDS.limitInput);
  await expect(box).toHaveValue(amount);
  return box;
}

for (const look of LOOKS) {
  test(`${look}: today's own limit lets work go on, and goes back to the usual one`, async ({
    open,
  }) => {
    test.setTimeout(120_000);
    const s = await open({ look, issues: TICKETS, reviews: false, seed: full });
    await waits(s);
    let box = await openBox(s, "200");
    const [hint, back] = [s.by(IDS.limitHint), s.by(IDS.usualLimit)];
    await expect(box).toHaveAccessibleName("Today’s limit, in dollars");
    await expect(hint).toHaveText(
      "Today it is $200.00, as usual. It is reached, so work waits. Another amount counts for today only.",
    );
    await expect(hint).toHaveRole("status"); // VoiceOver says it once another amount counts
    await expect(back).toHaveCount(0);

    await box.fill("50");
    await s.page.keyboard.press("Escape");
    await openBox(s, "50");
    await expect(hint).toContainText("Today it is $200.00, as usual.");
    await expect(hint).toContainText("The amount in the box isn't saved yet.");
    expect(await saved(s)).not.toContain("limit_today");

    await box.fill("5000");
    await enter(s);
    const error = s.by(IDS.limitError);
    await expect(error).toHaveText(
      "Couldn't save: today's limit has to be a whole number of dollars from 0 to 1000, such as 300",
    );
    await expect(error).toHaveRole("alert");
    await expect(error).toBeInViewport({ ratio: 0.99 });
    await expect(box).toBeFocused();
    await expect(box).toHaveValue("5000");
    expect(await saved(s)).not.toContain("limit_today");
    await readable(s, "limit-today-refused");

    await s.page.keyboard.press("ControlOrMeta+a");
    await s.page.keyboard.type("300");
    await expect(error).toHaveCount(0);
    await enter(s);
    await expect(hint).toHaveText("Today it is $300.00. From tomorrow it is $200.00 again.");
    await expect(s.by(IDS.panel)).toContainText("of $300.00 spent today");
    await expect(box).toBeFocused();
    expect(await saved(s)).toMatch(/^limit_today=\d{4}-\d\d-\d\d 300$/m);
    await readable(s, "limit-today-raised");
    await expect.poll(() => s.stored(21)?.state, SOON).toBe("running");

    await s.restart();
    box = await openBox(s, "300");
    await box.fill("100");
    await enter(s);
    await expect(s.by(IDS.limitHint)).toHaveText(
      "Today it is $100.00. It is reached, so work waits. From tomorrow it is $200.00 again.",
    );
    await s.page.keyboard.press("Tab");
    await expect(s.by(IDS.usualLimit)).toBeFocused();
    await expect(s.by(IDS.usualLimit)).toHaveText("Back to $200.00");
    await enter(s);
    await expect(box).toHaveValue("200");
    await expect(box).toBeFocused();
    await expect(s.by(IDS.usualLimit)).toHaveCount(0);
    expect(await saved(s)).toMatch(/^limit_today=$/m);

    // The answer to a save that takes a while leaves the keyboard where the user has gone meanwhile.
    await box.fill("400");
    await enter(s);
    await expect(s.by(IDS.usualLimit)).toBeVisible();
    const lock = `${s.file("settings")}.lock`; // as another writer of the settings holds them up
    await writeFile(lock, "");
    await s.by(IDS.usualLimit).click();
    await expect(s.by(IDS.usualLimit)).toBeDisabled();
    const login = s.by(IDS.outsiderInput);
    await login.click();
    await s.page.keyboard.type("ma");
    await rm(lock);
    await expect(box).toHaveValue("200");
    await s.page.keyboard.type("ry");
    await expect(login).toHaveValue("mary");
    await expect(login).toBeFocused();
  });
}
