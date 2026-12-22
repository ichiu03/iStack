// Merging by itself and "What you missed": the switch, the report the user asks for, and the one made
// as the app quits, in every look.
import { appendFile, readFile } from "node:fs/promises";
import type { TicketStore } from "../engine/src/conductor/store.ts";
import { HEAD } from "../test-support/pr-fake.ts";
import { SEEDED_AT, seedInReview } from "../test-support/review-seed.ts";
import { seedReady, seedShipped } from "../test-support/window-seed.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { expect, IDS, LOOKS, REPO, type Setup, type Shown, TICKETS, test } from "./window.ts";

const WAITING = TICKETS.slice(0, 1);
const LONG =
  "Let the weekly summary email leave out projects nobody has touched since the last one";
const merging = (s: Shown) => s.option(IDS.toggle, "auto_merge");
const entries = (s: Shown, group: string) =>
  s.option(IDS.reportGroup, group).locator(s.by(IDS.reportEntry));
const enginePid = async (s: Shown): Promise<number> =>
  (await fetch(`http://127.0.0.1:${s.port}/health`).then((res) => res.json())).pid;
const lastReport = (s: Shown) => s.store((store) => store.lastCatchUp(REPO));
const switchedOn = (s: Shown) => appendFile(s.file("settings"), "auto_merge=on\n");

/** A ticket whose PR (`number + 100`) the engine merged by itself, and what it went by. */
function seedMerged(store: TicketStore, dir: string, number: number) {
  seedReady(REPO, number, HEAD, LONG)(store, dir);
  const at = SEEDED_AT.toISOString();
  store.putMerge({
    ...{ repo: REPO, number, pr: number + 100, head: HEAD, state: "merged", why: null, tries: 0 },
    ...{ next_at: at, claimed_at: at },
    proof: {
      done: [{ id: "C1", text: "The date shows", status: "proven", why: "", proof: [] }],
      review: { verdict: "ship", summary: "Small and clear.", findings: [] },
      notes: [],
    },
  });
  store.setState(REPO, number, "merged", SEEDED_AT);
}

/** Quits, or closes the window, with the engine still there, and answers how long it took, in ms. */
async function quit(s: Shown, how: "quit" | "close" = "quit"): Promise<number> {
  const gone = new Promise((done) => s.app.process().once("exit", done));
  const from = performance.now();
  const leave = s.app.evaluate(({ app, BrowserWindow }, by) => {
    if (by === "quit") app.quit();
    else BrowserWindow.getAllWindows()[0]?.close();
  }, how);
  await leave.catch(() => {}); // it may go before it answers
  await gone;
  return performance.now() - from;
}

for (const look of LOOKS) {
  test.describe(look, () => {
    test("merging by itself is off until switched on, by key or mouse, and a restart keeps it", async ({
      open,
    }) => {
      const s = await open({ look, issues: WAITING });
      await s.by(IDS.openSettings).click();
      await expect(merging(s)).toHaveAttribute("aria-checked", "false");
      await expect(s.panel("settings")).toContainText("You merge each pull request");
      await merging(s).focus();
      await s.page.keyboard.press("Space");
      await expect(merging(s)).toHaveAttribute("aria-checked", "true");
      await expect(s.panel("settings")).toContainText("Merges what passed every check");
      expect(await readFile(s.file("settings"), "utf8")).toContain("auto_merge=on\n");
      expect(await misfits(s.page)).toEqual(FITS);
      await s.shoot("merge-on");

      await s.restart();
      await s.by(IDS.openSettings).click();
      await expect(merging(s)).toHaveAttribute("aria-checked", "true");
      await merging(s).click();
      await expect(merging(s)).toHaveAttribute("aria-checked", "false");
      // Killed, not stopped: a stopping engine still answers a connection the window has open.
      process.kill(await enginePid(s), "SIGKILL");
      await merging(s).click();
      await expect(s.by(IDS.settingsError)).toBeInViewport({ ratio: 0.99 });
      await expect(s.by(IDS.settingsError)).toContainText("the engine isn't answering. Quit and");
      await expect(merging(s)).toHaveAttribute("aria-checked", "false");
    });

    test("the report the user asks for says what waits, what merged and why, and is read in place", async ({
      open,
    }) => {
      const s = await open({
        ...{ look, issues: WAITING },
        seed(store, dir) {
          seedMerged(store, dir, 300);
          for (const n of [301, 302, 303]) seedShipped(REPO, n, LONG)(store, dir);
        },
      });
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      await expect(s.cardIn("needs_yes", 21)).toBeVisible();
      await expect(s.by(IDS.reportNew)).toHaveCount(0);
      await s.by(IDS.input).fill("Half typed");
      await s.by(IDS.openReport).click();
      await expect(s.by(IDS.reportSummary)).toContainText("1 merged by iStack", {
        timeout: 40_000,
      });
      await expect(entries(s, "waiting")).toContainText(["#21"]);
      await expect(entries(s, "waiting").locator(s.by(IDS.reportTodo))).toContainText("Say yes");
      await expect(entries(s, "waiting")).toContainText("It is ready to start"); // not its route
      await expect(entries(s, "shipped")).toHaveCount(3);
      await expect(s.option(IDS.reportGroup, "stopped")).toHaveCount(0);
      expect(await misfits(s.page)).toEqual(FITS);
      await legible(s.page, "the report");
      await s.shoot("report");

      // A merge's proof is folded away, opens by keyboard, and stays open while the window redraws.
      const proof = entries(s, "merged").getByText("Small and clear.");
      await expect(proof).toBeHidden();
      await s.by(IDS.reportProof).focus();
      await s.page.keyboard.press("Enter");
      await expect(proof).toBeVisible();
      await s.issues(...TICKETS);
      await s.engine("/conductor/sync");
      await s.engine("/conductor/route");
      await expect(s.card(22)).toHaveCount(1);
      await expect(proof).toBeVisible();
      await legible(s.page, "a merge's proof");
      await s.shoot("report-proof");

      await entries(s, "merged").locator(s.option(IDS.reportButton, "merged-0-pr")).click();
      await expect.poll(s.opened).toEqual([`https://github.com/${REPO}/pull/400`]);
      await expect.poll(() => lastReport(s)?.seen).toBe(true);

      await s.option(IDS.reportButton, "waiting-0-ticket").click();
      await expect(s.by(IDS.panel)).toHaveCount(0);
      await expect(s.by(IDS.ticket)).toHaveAttribute("data-ticket", `${REPO}#21`);
      await expect(s.card(21)).toBeFocused();
      await s.by(IDS.openReport).click();
      await expect(entries(s, "merged")).toHaveCount(1); // the same report still
      await s.page.keyboard.press("Escape");
      await expect(s.by(IDS.openReport)).toBeFocused();
      await expect(s.by(IDS.input)).toHaveValue("Half typed");

      // Seen by now, so this is a new one: only the tickets that came since are news in it.
      await s.by(IDS.openReport).click();
      const summary = s.by(IDS.reportSummary);
      await expect(summary).toContainText("1 stopped", { timeout: 40_000 });
      await expect(entries(s, "merged")).toHaveCount(0);
      await expect.poll(() => lastReport(s)?.seen).toBe(true);
      await s.by(IDS.makeReport).click();
      await expect(summary).toContainText("Nothing new since you last looked", { timeout: 40_000 });
      await expect(s.by(IDS.reportGroup)).toHaveCount(1);
    });

    test("what waited follows the board: reviews resumed from it, in place, and a merge since", async ({
      open,
    }) => {
      const s = await open({
        look,
        seed(store, dir) {
          seedInReview(store, REPO, dir, 32, LONG);
          store.pauseReviews(REPO, "claude ended: Please run /login", SEEDED_AT.toISOString());
        },
      });
      await s.by(IDS.openReport).click();
      const waits = entries(s, "waiting");
      await expect(waits).toContainText("Resume the automatic reviews", { timeout: 40_000 });
      await s.option(IDS.reportButton, "waiting-0-resume").focus();
      await s.page.keyboard.press("Enter");
      await expect(s.option(IDS.reportButton, "waiting-0-resume")).toHaveCount(0);
      await expect(s.option(IDS.reportButton, "waiting-0-ticket")).toBeFocused();
      s.store((store) => store.setState(REPO, 32, "merged", new Date()));
      await expect(waits).toContainText("Merged since this report.");
      await expect(waits.locator(s.by(IDS.reportTodo))).toHaveCount(0);
      await s.shoot("report-since");
    });

    test("closing the window with it on leaves a report that the next window offers, without being asked", async ({
      open,
    }) => {
      const s = await open({ look, issues: WAITING, before: switchedOn });
      await expect(s.cardIn("needs_yes", 21)).toBeVisible();
      expect(lastReport(s)).toBeUndefined();
      expect(await quit(s, "close")).toBeLessThan(8_000);
      const made = lastReport(s);
      expect(made).toMatchObject({ reason: "session_end", seen: false, empty: false });

      await s.restart();
      await expect(s.by(IDS.reportNew)).toBeInViewport({ ratio: 0.99 });
      await expect(s.by(IDS.openReport)).toHaveAccessibleName("What you missed, new report");
      await expect(s.by(IDS.notice)).toContainText("new report of what you missed");
      await expect(s.by(IDS.panel)).toHaveCount(0);
      expect(await s.page.evaluate(() => document.activeElement === document.body)).toBe(true);
      expect(await misfits(s.page)).toEqual(FITS);
      await s.shoot("report-new");
      await s.by(IDS.noticeAction).click();
      await expect(entries(s, "waiting")).toContainText(["#21"]);
      await expect(s.by(IDS.reportNew)).toHaveCount(0);
      await expect(s.by(IDS.notice)).toHaveCount(0);
      await expect.poll(() => lastReport(s)).toMatchObject({ id: made?.id, seen: true });
    });

    test("quitting with it off makes no report", async ({ open }) => {
      const s = await open({ look, issues: WAITING });
      await expect(s.cardIn("needs_yes", 21)).toBeVisible();
      await quit(s);
      expect(lastReport(s)).toBeUndefined();
      await s.restart();
      await expect(s.cardIn("needs_yes", 21)).toBeVisible();
      await expect(s.by(IDS.reportNew)).toHaveCount(0);
      await expect(s.by(IDS.notice)).toHaveCount(0);
    });
  });
}

/** A window with merging by itself on and a ticket that waits, once it is there. */
async function openOn(open: (setup: Setup) => Promise<Shown>): Promise<Shown> {
  const s = await open({ look: "midnight", issues: WAITING, before: switchedOn });
  await expect(s.cardIn("needs_yes", 21)).toBeVisible();
  return s;
}

/** Freezes the engine while `run` goes on: it takes what it is asked, and answers only after. */
async function frozen(s: Shown, run: () => Promise<void>): Promise<void> {
  const pid = await enginePid(s);
  process.kill(pid, "SIGSTOP");
  try {
    await run();
  } finally {
    process.kill(pid, "SIGCONT");
  }
}

const hidden = (s: Shown) => {
  const visible = () =>
    s.app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((window) => window.isVisible()),
    );
  return expect.poll(visible, { timeout: 2_000 }).toBe(false);
};

test("an engine that hangs holds a quit up for about 6 seconds, out of sight, and no longer", async ({
  open,
}) => {
  const s = await openOn(open);
  await frozen(s, async () => {
    const took = quit(s);
    await hidden(s);
    expect(await took).toBeGreaterThan(4_000);
    expect(await took).toBeLessThan(9_000);
  });
});

test("a shutdown isn't held up, though merging by itself is on and the engine hangs", async ({
  open,
}) => {
  const s = await openOn(open);
  await frozen(s, async () => {
    await s.app.evaluate(({ powerMonitor }) => void powerMonitor.emit("shutdown"));
    expect(await quit(s)).toBeLessThan(4_000);
  });
});

test("the switch counts for the very next quit: off makes no report, on makes one", async ({
  open,
}) => {
  const s = await open({ look: "midnight", issues: WAITING, before: switchedOn });
  const flip = async (on: boolean) => {
    await expect(s.cardIn("needs_yes", 21)).toBeVisible();
    await s.by(IDS.openSettings).click();
    await merging(s).click();
    await expect(merging(s)).toHaveAttribute("aria-checked", String(on));
    await quit(s);
  };
  await flip(false);
  expect(lastReport(s)).toBeUndefined();
  await s.restart();
  await flip(true);
  expect(lastReport(s)).toMatchObject({ reason: "session_end", seen: false, empty: false });
});

/** Has the app wait with the next report the user asks for, until the function it gives is called. */
async function holdReport(s: Shown): Promise<() => Promise<void>> {
  await s.engine("/catch-up");
  await s.app.evaluate(({ ipcMain }, report) => {
    const give = new Promise<void>((done) => Object.assign(globalThis, { giveReport: done }));
    ipcMain.removeHandler("catch-up:make");
    ipcMain.handle("catch-up:make", () => give.then(() => ({ report })));
  }, lastReport(s));
  return () =>
    s.app.evaluate(() => (globalThis as unknown as { giveReport: () => void }).giveReport());
}

test("a report that comes once the app is quitting stays new, and the next window offers it", async ({
  open,
}) => {
  const s = await openOn(open);
  const give = await holdReport(s);
  await s.by(IDS.openReport).click();
  await expect(s.by(IDS.reportWaiting)).toBeVisible();
  const color = () => s.by(IDS.makeReport).evaluate((button) => getComputedStyle(button).color);
  const dimmed = await color(); // it can't be pressed now, and looks it
  let took = Promise.resolve(0);
  await frozen(s, async () => {
    took = quit(s);
    await hidden(s);
    await give();
    await expect(s.by(IDS.reportSummary)).toContainText("waits for you");
    expect(await color()).not.toBe(dimmed);
  });
  expect(await took).toBeLessThan(9_000);
  expect(lastReport(s)).toMatchObject({ seen: false, empty: false });
  await s.restart();
  await expect(s.by(IDS.reportNew)).toBeVisible();
  await expect(s.by(IDS.notice)).toContainText("new report of what you missed");
});
