// The keyboard, focus and motion (docs/plans/app-looks-v1.md: C6), in every look.
import type { Page } from "@playwright/test";
import { expect, IDS, LOOKS, REPO, TICKETS, test } from "./window.ts";

/**
 * What has focus, by test id, and whether it shows: it, what it is in or what it holds has an
 * outline, shadow or border that goes when focus does. Needs reduced motion, so styles don't lag.
 */
const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement as HTMLElement;
    const around = [element, element.parentElement, element.parentElement?.parentElement];
    const drawn = () =>
      [...around, ...element.querySelectorAll("*")].flatMap((one) =>
        [null, "::before", "::after"].map((pseudo) => {
          if (!one) return "";
          const { outline, boxShadow, borderColor, borderWidth } = getComputedStyle(one, pseudo);
          return [outline, boxShadow, borderColor, borderWidth].join();
        }),
      );
    const on = drawn().join("|");
    element.blur();
    const off = drawn().join("|");
    element.focus();
    return { what: element.dataset.testid ?? element.tagName, ring: on !== off };
  });

/** Everything that moves: elements whose animation or transition takes time, and running animations. */
const moving = (page: Page) =>
  page.evaluate(() => {
    const takesTime = (list: string) => list.split(",").some((one) => Number.parseFloat(one) > 0);
    const styled = [...document.querySelectorAll("*")].flatMap((element) =>
      [null, "::before", "::after"]
        .map((pseudo) => getComputedStyle(element, pseudo))
        .filter((one) => takesTime(one.animationDuration) || takesTime(one.transitionDuration))
        .map(() => `${element.tagName}.${element.getAttribute("class")}`),
    );
    const running = document.getAnimations().filter((one) => one.playState === "running");
    return [...styled, ...running.map(() => "a running animation")];
  });

for (const look of LOOKS) {
  test.describe(look, () => {
    test("J and K move, A approves, S sends back, and Z undoes each", async ({ open }) => {
      const s = await open({ look, issues: TICKETS });
      const press = (key: string) => s.page.keyboard.press(key);
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      const shown = (n: number) =>
        expect(s.by(IDS.ticket)).toHaveAttribute("data-ticket", `${REPO}#${n}`);
      await shown(21);
      await press("j");
      await shown(22);
      await expect(s.card(22)).toBeFocused();
      expect((await focused(s.page)).ring).toBe(true);
      await press("k");
      await shown(21);

      await press("a");
      await expect(s.cardIn("working", 21)).toBeVisible();
      await expect(s.action("undo")).toBeEnabled();
      await expect(s.card(21)).toBeFocused(); // it moved to another list, and focus with it
      await press("k"); // the user has moved on; Z still undoes #21
      await press("z");
      await expect(s.cardIn("needs_yes", 21)).toBeVisible();
      await shown(21);
      expect(s.stored(21)?.state).toBe("awaiting_approval");

      await expect(s.action("sendBack")).toBeEnabled();
      await press("s");
      await expect(s.by(IDS.note)).toContainText("Sent back.");
      expect(s.stored(21)?.state).toBe("needs_user");
      // Alfred asks what to change, so typing goes to him; Escape goes back to the ticket.
      await expect(s.panel("alfred")).toBeVisible();
      await expect(s.by(IDS.input)).toBeFocused();
      await press("Escape");
      await expect(s.card(21)).toBeFocused();
      await press("z");
      await expect(s.action("approve")).toBeEnabled();
      expect(s.stored(21)?.state).toBe("awaiting_approval");
    });

    test("J brings each card into view", async ({ open }) => {
      const many = Array.from({ length: 12 }, (_, i) => ({ ...TICKETS[0], number: 40 + i }));
      const s = await open({ look, issues: many as typeof TICKETS });
      await s.select(40);
      await expect(s.card(51)).toBeAttached();
      for (let n = 41; n <= 51; n++) {
        await s.page.keyboard.press("j");
        await expect(s.card(n)).toBeFocused();
        await expect(s.card(n)).toBeInViewport({ ratio: 0.9 });
      }
    });

    test("the keys are text while typing, and do nothing behind a panel or on a ticket past them", async ({
      open,
    }) => {
      const s = await open({ look, issues: TICKETS });
      const input = s.by(IDS.input);
      await s.select(21);
      await input.click();
      await s.page.keyboard.type("jkasz");
      await expect(input).toHaveValue("jkasz");
      await s.by(IDS.openSettings).click();
      await expect(s.by(IDS.panelClose)).toBeFocused();
      for (const key of ["a", "s"]) await s.page.keyboard.press(key);
      await s.page.evaluate(() => (document.activeElement as HTMLElement).blur());
      for (const key of ["a", "s"]) await s.page.keyboard.press(key);
      await s.page.keyboard.press("Escape");
      await expect(s.by(IDS.openSettings)).toBeFocused();
      await s.select(23);
      for (const key of ["a", "s", "z"]) await s.page.keyboard.press(key);
      await expect(s.by(IDS.ticket)).toHaveAttribute("data-ticket", `${REPO}#23`);
      expect([21, 22, 23].map((n) => s.stored(n)?.state)).toEqual([
        "awaiting_approval",
        "awaiting_approval",
        "needs_user",
      ]);
    });

    test("typing, the caret, focus and scroll survive a refresh", async ({ open }) => {
      const many = Array.from({ length: 12 }, (_, i) => ({ ...TICKETS[0], number: 40 + i }));
      const s = await open({ look, issues: many as typeof TICKETS });
      await expect(s.card(51)).toBeAttached();
      await s.card(51).scrollIntoViewIfNeeded();
      const top = () => s.card(51).evaluate((card) => card.getBoundingClientRect().top);
      const before = await top();
      await s.by(IDS.input).fill("Make the search faster");
      await s.page.keyboard.press("Home");
      // A new ticket arrives, so the board is read and drawn anew.
      await s.issues(...(many as typeof TICKETS), { ...(TICKETS[1] as (typeof TICKETS)[number]) });
      await s.page.evaluate(() => window.istack.sync());
      await expect(s.card(22)).toBeAttached();
      await expect(s.by(IDS.input)).toBeFocused();
      await s.page.keyboard.type("Please: ");
      await expect(s.by(IDS.input)).toHaveValue("Please: Make the search faster");
      const moved = (await top()) - before;
      const row = await s.card(51).evaluate((card) => card.getBoundingClientRect().height);
      expect(Math.abs(moved)).toBeLessThan(row * 2); // at most the new card's own height
    });

    test("focus shows on everything Tab reaches, and Reduce Motion stops all motion", async ({
      open,
    }) => {
      const s = await open({ look, issues: TICKETS });
      await expect(s.card(23)).toBeVisible();
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      const seen = new Set<string>();
      for (let step = 0; step < 25; step++) {
        await s.page.keyboard.press("Tab");
        const { what, ring } = await focused(s.page);
        if (what === "BODY") continue; // past the last one, before the first
        expect(ring, `no focus ring on ${what}`).toBe(true);
        seen.add(what);
      }
      for (const id of [IDS.card, IDS.action, IDS.why, IDS.input, IDS.dictate, IDS.openSettings])
        expect([...seen]).toContain(id);

      await s.page.emulateMedia({ reducedMotion: "no-preference" });
      expect(await moving(s.page)).not.toEqual([]);
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      for (const id of [IDS.openSettings, IDS.openResults]) {
        await s.by(id).click();
        await expect(s.by(IDS.panel)).toBeVisible();
        expect(await moving(s.page)).toEqual([]);
        await s.page.keyboard.press("Escape");
      }
    });
  });
}
