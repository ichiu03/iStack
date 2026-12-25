// What a ticket shows and what the user can do with it (docs/plans/app-looks-v1.md: C2, C5, C8),
// the same in every look.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { toUser } from "../engine/src/conductor/route.ts";
import { SEEDED_AT, seedInReview } from "../test-support/review-seed.ts";
import { BODY, expect, GOAL, IDS, LOOKS, REPO, type Shown, TICKETS, test } from "./window.ts";

/** Ids as the engine and the registry write them, which the window never shows. */
const RAW = /claude-|codex\/|devin\/|hard_design|\/default/;
const onScreen = (s: Shown) => s.page.evaluate(() => document.body.textContent);

for (const look of LOOKS) {
  test.describe(look, () => {
    test("a ticket says its goal, reasoning, done list and plain model, and why only when asked", async ({
      open,
    }) => {
      const s = await open({ look, issues: TICKETS });
      await s.select(21);
      await expect(s.by(IDS.ticketTitle)).toContainText("Say what the app does");
      await expect(s.by(IDS.where)).toContainText("Needs you");
      await expect(s.by(IDS.goal)).toContainText(GOAL);
      await expect(s.by(IDS.reasoning)).toContainText("New people can't tell what it is for.");
      await expect(s.by(IDS.done)).toHaveCount(2);
      await expect(s.by(IDS.done).first()).toContainText("The first line says it.");
      await expect(s.by(IDS.done).first()).toHaveAttribute("data-proof", "none");
      await expect(s.by(IDS.model)).toContainText("Opus 5.6, medium effort");
      await expect(s.by(IDS.text)).toHaveCount(0);

      await expect(s.by(IDS.why)).toHaveAttribute("aria-expanded", "false");
      await expect(s.by(IDS.whyText)).toHaveCount(0);
      expect(await onScreen(s)).not.toMatch(RAW);
      await s.by(IDS.why).click();
      await expect(s.by(IDS.why)).toHaveAttribute("aria-expanded", "true");
      await expect(s.by(IDS.whyText)).toContainText("Opus 5.6");
      expect(await onScreen(s)).not.toMatch(RAW);
      await s.shoot("ticket");

      // Another ticket starts closed again; one without the sections shows its text instead.
      await s.select(22);
      await expect(s.by(IDS.why)).toHaveAttribute("aria-expanded", "false");
      await expect(s.by(IDS.text)).toContainText("The body of issue 22.");
      await expect(s.by(IDS.goal)).toHaveCount(0);
      await s.select(23);
      await expect(s.cardIn("needs_yes", 23)).toContainText("Stopped");
      await expect(s.by(IDS.because)).toContainText("no agent available");
      expect(await onScreen(s)).not.toMatch(RAW);
      await s.by(IDS.openIssue).click();
      await expect.poll(s.opened).toEqual([`https://github.com/${REPO}/issues/23`]);
    });

    test("changing the model or the effort goes to the ticket, and says so in plain words", async ({
      open,
    }) => {
      const s = await open({ look, issues: TICKETS });
      await s.select(21);
      await s.by(IDS.why).click();
      await s.option(IDS.effort, "high").click();
      await expect(s.by(IDS.model)).toContainText("Opus 5.6, high effort");
      await expect(s.option(IDS.effort, "high")).toHaveAttribute("aria-pressed", "true");
      await s.option(IDS.choice, "claude-code/hard_design").click();
      await expect(s.by(IDS.model)).toContainText("Fable 5.2, high effort");
      expect(s.stored(21)?.route).toMatchObject({ model: "claude-fable-5-2", effort: "high" });
      expect(await onScreen(s)).not.toMatch(RAW);
    });

    test("nothing runs without a yes, and an undo in time means no run", async ({ open }) => {
      const s = await open({ look, issues: TICKETS });
      await s.select(21);
      await s.action("approve").click();
      await expect(s.by(IDS.note)).toContainText(/Work starts in [1-6] seconds?/);
      await expect(s.cardIn("working", 21)).toBeVisible();
      await s.action("undo").click();
      await expect(s.cardIn("needs_yes", 21)).toBeVisible();
      await expect(s.action("approve")).toBeEnabled();
      // The engine starts only what is queued in its store, and nothing is.
      expect(s.store((store) => store.start(REPO, 21))).toBeUndefined();
      expect(s.stored(21)?.state).toBe("awaiting_approval");
      expect(s.stored(22)?.state).toBe("awaiting_approval");
      expect(await s.w.calls()).toEqual([]);
    });

    test("a double-click on Undo undoes, whatever button takes its place", async ({ open }) => {
      const s = await open({ look, issues: TICKETS });
      await s.select(21);
      await s.action("approve").click();
      await expect(s.action("undo")).toBeEnabled();
      const box = await s.action("undo").boundingBox();
      if (!box) throw new Error("Undo isn't on screen");
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      await s.page.mouse.click(x, y);
      await expect(s.action("approve")).toBeEnabled(); // it may be under the pointer now
      await s.page.mouse.down({ clickCount: 2 });
      await s.page.mouse.up({ clickCount: 2 });
      await s.engine("/conductor/sync"); // time for a second press to have gone through
      expect(s.stored(21)?.state).toBe("awaiting_approval");
      await expect(s.action("approve")).toBeEnabled();
    });

    test("one approval starts one run, across an engine restart, and it ends as a pull request", async ({
      open,
    }) => {
      test.setTimeout(120_000);
      const s = await open({ look, issues: TICKETS, reviews: false });
      await s.w.plan({ 21: ["held-pr"] });
      await s.select(21);
      await s.action("approve").click();
      await expect(s.by(IDS.note)).toContainText("Approved");
      await s.restart();
      await s.select(21);
      await expect(s.by(IDS.latest)).toContainText("working on #21", { timeout: 40_000 });
      await expect(s.cardIn("working", 21)).toBeVisible();
      expect(await onScreen(s)).not.toMatch(RAW);
      await s.by(IDS.openLog).click();
      await expect(s.panel("log").locator(s.by(IDS.logText))).toContainText("working on #21");
      await s.shoot("log");
      await s.page.keyboard.press("Escape");
      await expect(s.by(IDS.panel)).toHaveCount(0);

      await writeFile(`${s.w.env.FAKE_CLAUDE_PLAN}.go`, ""); // the fake claude asks for its PR now
      await expect(s.by(IDS.because)).toContainText("pull request is open", { timeout: 40_000 });
      expect(await s.w.calls()).toHaveLength(1);
      expect((await s.w.calls())[0]?.cwd.startsWith(join(s.w.dir, "work"))).toBe(true);
      await s.action("openPr").click();
      await expect.poll(s.opened).toEqual([`https://github.com/${REPO}/pull/121`]);
    });

    test("send back stops a ticket with why, undo brings it back, and so does try again", async ({
      open,
    }) => {
      const s = await open({ look, issues: TICKETS });
      await s.by(IDS.input).fill("Half typed");
      await s.select(22);
      await s.action("sendBack").click();
      await expect(s.by(IDS.because)).toHaveText("You sent this back.");
      await expect(s.by(IDS.note)).toContainText("Sent back.");
      expect(s.stored(22)?.state).toBe("needs_user");
      await expect(s.panel("alfred")).toBeVisible(); // he asks what to change
      await expect(s.by(IDS.input)).toHaveAttribute("placeholder", "What should change?");
      await expect(s.by(IDS.changing)).toContainText("Changing #22");
      await s.page.keyboard.press("Escape");
      await s.action("undo").click();
      await expect(s.action("approve")).toBeEnabled();
      await expect(s.by(IDS.input)).toHaveValue("Half typed");
      await expect(s.by(IDS.input)).toHaveAttribute("placeholder", "Tell Alfred what you want");
      expect(s.stored(22)?.state).toBe("awaiting_approval");

      await s.action("sendBack").click();
      await expect(s.panel("alfred")).toBeVisible();
      await s.page.keyboard.press("Escape");
      await s.action("tryAgain").click(); // there once the undo time has gone
      await expect(s.action("approve")).toBeEnabled();
      expect(s.stored(22)?.state).toBe("awaiting_approval");
    });

    test("what an issue says is shown as text, never as markup", async ({ open }) => {
      const markup = '<img src="x" onerror="document.title=1"><b>bold</b>';
      const base = TICKETS[0] as (typeof TICKETS)[number];
      const s = await open({
        look,
        issues: [{ ...base, title: markup, body: BODY.replace(GOAL, markup) }],
      });
      await s.select(21);
      await expect(s.by(IDS.ticketTitle)).toContainText(markup);
      await expect(s.by(IDS.goal)).toContainText(markup);
      await expect(s.page.locator("#app img[src='x']")).toHaveCount(0);
      await expect(s.page.locator("#app b", { hasText: /^bold$/ })).toHaveCount(0);
      expect(await s.page.title()).toBe("iStack");
    });

    test("a ticket being routed again stays on show, so the keys never reach another", async ({
      open,
    }) => {
      const s = await open({ look, issues: TICKETS });
      await s.select(23);
      await s.app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler("conductor:sync"); // GitHub is slow to answer
        ipcMain.handle("conductor:sync", () => new Promise(() => {}));
      });
      await s.action("tryAgain").click();
      await expect.poll(() => s.stored(23)?.state).toBe("new"); // so the board leaves it out
      // Another ticket's new title shows the board has been read again since.
      await s.issues({ ...(TICKETS[0] as (typeof TICKETS)[number]), title: "Renamed" });
      await s.engine("/conductor/sync");
      await expect(s.card(21)).toContainText("Renamed");
      await expect(s.by(IDS.ticket)).toHaveAttribute("data-ticket", `${REPO}#23`);
      await expect(s.action("tryAgain")).toBeDisabled();
    });

    test("a refused change says why until it is dismissed, and changes nothing", async ({
      open,
    }) => {
      const s = await open({ look, issues: TICKETS });
      await s.select(21);
      await expect(s.action("approve")).toBeEnabled();
      // The ticket moves on while the window still shows the board from before.
      const board = await s.page.evaluate(() => window.istack.board());
      await s.app.evaluate(({ ipcMain }, old) => {
        ipcMain.removeHandler("conductor:board");
        ipcMain.handle("conductor:board", () => old);
      }, board);
      await s.page.evaluate((key) => window.istack.sendBack(key), { repo: REPO, number: 21 });
      await s.action("approve").click();
      await expect(s.by(IDS.notice)).toContainText("Couldn't approve #21: ");
      await expect(s.by(IDS.notice)).not.toContainText(/Error|Engine answered|\{/);
      await s.by(IDS.noticeAction).click();
      await expect(s.by(IDS.notice)).toHaveCount(0);
      expect(s.stored(21)?.state).toBe("needs_user");
    });

    test("a stopped ticket with a pull request can be reviewed again, and paused reviews resumed", async ({
      open,
    }) => {
      const s = await open({
        look,
        seed(store, dir) {
          seedInReview(store, REPO, dir, 32, "A ticket whose review was blocked");
          toUser(store, { repo: REPO, number: 32 }, "the review of PR #132 was blocked", SEEDED_AT);
          store.pauseReviews(REPO, "claude ended: Please run /login", SEEDED_AT.toISOString());
        },
      });
      await s.select(32);
      await expect(s.by(IDS.because)).toContainText("the review of PR #132 was blocked");
      await expect(s.by(IDS.notice)).toContainText(
        "Automatic reviews are paused: claude ended: Please run /login",
      );
      // gh here can't show the PR, so this proves the button asks the engine and says what it said.
      await s.action("reviewAgain").click();
      await expect(s.by(IDS.notice)).toContainText("Couldn't review #32");
      expect(s.stored(32)?.state).toBe("needs_user");
      await s.by(IDS.noticeAction).click();
      await expect(s.by(IDS.notice)).toContainText("paused");
      await s.by(IDS.noticeAction).click();
      await expect(s.by(IDS.notice)).toHaveCount(0);
    });

    test("tickets come from GitHub by themselves, and a check that fails can be tried again", async ({
      open,
    }) => {
      const s = await open({ look, issues: TICKETS.slice(0, 1) });
      await expect(s.cardIn("needs_yes", 21)).toBeVisible(); // nothing was pressed
      await writeFile(s.file("world.json"), "not json"); // GitHub stops answering
      await s.by(IDS.openSettings).click();
      await s.by(IDS.sync).click();
      await expect(s.by(IDS.notice)).toContainText("Couldn't check GitHub");
      await s.issues(...TICKETS);
      await s.page.keyboard.press("Escape");
      await s.by(IDS.noticeAction).click();
      await expect(s.cardIn("needs_yes", 22)).toBeVisible();
      await expect(s.by(IDS.notice)).toHaveCount(0);
      await expect(s.group("needs_yes").locator(s.by(IDS.groupCount))).toHaveText(/^\D*3\D*$/);
    });
  });
}
