// The main page in every look: four parts in one order, "Needs you" being the catch-up's own list, and
// all of it within reach and still while the user reads or types.
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { callIn, draftText } from "../test-support/call-fake.ts";
import { numbers, PASSED, seedBusy, seedMany } from "../test-support/page-seeds.ts";
import { FITS, legible, misfits, onlyCounted } from "./checks.ts";
import {
  docsIssue,
  expect,
  IDS,
  LOOKS,
  REPO,
  type Setup,
  type Shown,
  TICKETS,
  test,
} from "./window.ts";

const PARTS = ["Needs you", "Working", "Finished work to try"];
const FORMING = "Tickets forming, from your calls and your agents";
const LONG =
  "Let the weekly summary email leave out projects nobody has touched since the previous summary went out, and say how many it left out";

/** Some of everything: three to answer, two at work, one passed and two shipped. */
const BUSY: Pick<Setup, "issues" | "seed" | "before"> = {
  issues: [...TICKETS, docsIssue(32, PASSED)],
  seed: seedBusy(REPO),
  before: async (s) => appendFile(s.file("settings"), "auto_merge=on\n"),
};

/** Fifty tickets with long titles: seventeen to answer, seventeen at work and sixteen shipped. */
const FIFTY: Pick<Setup, "issues" | "seed"> = {
  issues: numbers(100, 17).map((n) => docsIssue(n, LONG)),
  seed: seedMany(REPO, LONG),
};

/** The page's parts as a screen reader lists them: the named regions, in order. */
const regions = (s: Shown) =>
  s.page.evaluate(() =>
    [...document.querySelectorAll("section[aria-label]")]
      .filter((one) => one.getClientRects().length || getComputedStyle(one).display === "contents")
      .map((one) => one.getAttribute("aria-label")),
  );

/** The tickets of a group on show, in order. */
const cards = (s: Shown, category: string) =>
  s
    .group(category)
    .locator(s.by(IDS.card))
    .evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.ticket?.split("#")[1]));

const resize = async (s: Shown, width: number, height: number) => {
  await s.app.evaluate(
    ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]?.setContentSize(w ?? 0, h ?? 0),
    [width, height],
  );
  await expect.poll(() => s.page.evaluate(() => innerWidth)).toBe(width);
};

/** What must be in reach whatever the size of the text: the parts' headings, the ticket's buttons, the bar. */
const CONTROLS = [
  ...["needs_yes", "working", "ready", "shipped"],
  ...[IDS.openIssue, "approve", "sendBack"],
  ...[IDS.input, IDS.send, IDS.dictate, IDS.openReport, IDS.openSettings],
];
const CORNERS = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
] as const;

/** Scrolls the page to a corner as a person does: with the wheel, over a place where no list is. */
async function toCorner(s: Shown, [x, y]: readonly [number, number]) {
  await s.page.mouse.move(3, 3);
  await s.page.mouse.wheel(x * 5_000, 0);
  await s.page.mouse.wheel(0, y * 5_000);
  const at = () => s.page.evaluate(() => [scrollX, scrollY].join());
  let before = "";
  await expect
    .poll(async () => {
      const last = before;
      before = await at();
      return before === last;
    })
    .toBe(true);
}

/** Which of the headings and controls are on show as a whole, with nothing over their middle. */
const inSight = (s: Shown) =>
  s.page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("h2, button, textarea, input")]
      .filter((one) => {
        const { x, y, width, height } = one.getBoundingClientRect();
        const whole =
          x >= -1 && y >= -1 && x + width < innerWidth + 1 && y + height < innerHeight + 1;
        const top = document.elementFromPoint(x + width / 2, y + height / 2);
        return whole && !!top && one.contains(top);
      })
      .map((one) => {
        const { action, testid } = one.dataset;
        const group = one.closest("h2")?.closest<HTMLElement>("[data-category]");
        return action ?? group?.dataset.category ?? testid ?? "";
      }),
  );

const SIZES = [
  [1100, 720],
  [1440, 900],
] as const;

/** Its picture at both sizes, and that all of it fits in each, with a ticket of every part that has any. */
async function pictures(s: Shown, name: string) {
  for (const [width, height] of SIZES) {
    await resize(s, width, height);
    expect(await misfits(s.page), `${width}`).toEqual({ ...FITS, page: [width, height] });
    expect(await onlyCounted(s.page), `${width}: parts that show no ticket`).toEqual([]);
    await s.shoot(`page-${name}-${width}`);
  }
}

/** What the ticket on show says to do, and the one button that stands out, if any does. */
async function told(s: Shown) {
  const main = s.by(IDS.action, "[data-main]");
  expect(await main.count(), "one button stands out at most").toBeLessThanOrEqual(1);
  return s.by(IDS.advice).locator("b").textContent();
}

/** Where each card is, and the list's own scrolling. */
const places = (s: Shown) =>
  s.by(IDS.card).evaluateAll((all) =>
    all.map((one) => {
      const { x, y } = one.getBoundingClientRect();
      return [(one as HTMLElement).dataset.ticket, Math.round(x), Math.round(y)].join(" ");
    }),
  );

for (const look of LOOKS) {
  test.describe(look, () => {
    test("a busy page has its four parts in order, each a named region", async ({ open }) => {
      const s = await open({ look, ...BUSY });
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      await expect(s.cardIn("ready", 32)).toHaveCount(1);
      expect((await regions(s)).filter((one) => PARTS.includes(one ?? ""))).toEqual(PARTS);
      await pictures(s, "busy");
      const call = await callIn(REPO, s.file("settings"));
      await call.typedAnswers();
      await call.save("2026-12-24-theme", {
        "open.md": "## Dark theme\n- Which screens first?\n",
        "01-dark.md": draftText("Add a dark theme", "Every screen."),
      });
      await expect(s.by(IDS.callDraft)).toBeVisible({ timeout: 5_000 });
      const all = [...PARTS, FORMING];
      expect((await regions(s)).filter((one) => all.includes(one ?? ""))).toEqual(all);
      await pictures(s, "busy-call");
      await resize(s, 1100, 720);
      await legible(s.page, "busy");
    });

    test("an empty page says so in a few words", async ({ open }) => {
      const s = await open({ look, issues: [] });
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      expect((await regions(s)).filter((one) => PARTS.includes(one ?? ""))).toEqual(PARTS);
      await expect(s.by(IDS.call)).toHaveCount(0);
      await pictures(s, "empty");
    });

    test("what needs the user is the catch-up's list, order and picks, one button each", async ({
      open,
    }) => {
      const s = await open({ look, ...BUSY });
      const listed = await cards(s, "needs_yes");
      const picks: (string | null)[] = [];
      expect(await s.by(IDS.ticket).getAttribute("data-ticket")).toBe(`${REPO}#${listed[0]}`);
      for (const n of listed) {
        await s.select(Number(n));
        picks.push(await told(s));
      }
      await s.by(IDS.openReport).click();
      const waits = s.option(IDS.reportGroup, "waiting").locator(s.by(IDS.reportEntry));
      await expect(waits).toHaveCount(listed.length, { timeout: 40_000 });
      const report = await waits.evaluateAll((all) =>
        all.map((one) => /#(\d+)/.exec(one.textContent ?? "")?.[1]),
      );
      expect(listed).toEqual(report);
      expect(listed.length).toBe(3);
      const advice = waits.locator(s.by(IDS.reportAdvice)).locator("b");
      expect(picks).toEqual(await advice.allTextContents());
    });

    test("fifty tickets with long titles are all in reach, and hold still while one comes in", async ({
      open,
    }) => {
      const s = await open({ look, ...FIFTY });
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      await expect(s.by(IDS.card)).toHaveCount(50);
      expect(await misfits(s.page)).toEqual(FITS);
      expect(await onlyCounted(s.page)).toEqual([]);
      for (const n of [116, 215, 300]) {
        await s.select(n);
        await expect(s.card(n)).toBeInViewport({ ratio: 0.9 });
      }
      await s.select(110);
      await s.by(IDS.input).fill("Half a sen");
      await s.page.mouse.move(400, 300);
      const [before, order] = [await places(s), await cards(s, "needs_yes")];
      s.store((store) => {
        for (const n of [104, 109]) store.setState(REPO, n, "needs_user", new Date());
        store.setState(REPO, 90, "needs_user", new Date()); // the lowest number, and most urgent
      });
      await expect(s.cardIn("needs_yes", 90)).toHaveCount(1, { timeout: 10_000 });
      expect(await cards(s, "needs_yes")).toEqual([...order, "90"]);
      const inPlace = (all: string[]) => all.filter((one) => / /.test(one) && /#1\d\d /.test(one));
      expect(inPlace(await places(s))).toEqual(inPlace(before));
      await expect(s.by(IDS.input)).toBeFocused();
      await s.page.keyboard.type("tence");
      await expect(s.by(IDS.input)).toHaveValue("Half a sentence");
      await expect(s.by(IDS.ticket)).toHaveAttribute("data-ticket", `${REPO}#110`);
      await s.shoot("page-fifty");
    });

    test("with the text at 150% in the smallest window, everything can still be reached", async ({
      open,
    }) => {
      const s = await open({
        ...{ look, ...BUSY },
        async before(shown) {
          await BUSY.before?.(shown);
          // Its own profile: Electron keeps a zoom for every window after it.
          shown.args.push(`--user-data-dir=${join(shown.w.dir, "profile")}`);
        },
      });
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      await s.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1.5),
      );
      await expect.poll(() => s.page.evaluate(() => innerWidth)).toBeLessThan(740);
      await s.select(21);
      const seen = new Set<string>();
      for (const corner of CORNERS) {
        await toCorner(s, corner);
        for (const one of await inSight(s)) seen.add(one);
      }
      expect(CONTROLS.filter((one) => !seen.has(one))).toEqual([]);
      const all = s.by(IDS.card);
      for (let i = 0; i < (await all.count()); i++) {
        await all.nth(i).scrollIntoViewIfNeeded();
        await expect(all.nth(i)).toBeInViewport({ ratio: 0.9 }); // no list is cut down to a strip
      }
      await s.action("approve").click();
      await expect(s.action("undo")).toBeEnabled();
      await s.page.evaluate(() => scrollTo(0, 0));
      await s.shootZoomed("page-large-text");
    });
  });
}
