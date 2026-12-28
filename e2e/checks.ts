// What the e2e tests check of any state of the window, in any look: it fits, it reads, and it keeps
// still when asked to (docs/plans/app-looks-v1.md: C1, C6).
import { expect, type Locator, type Page } from "@playwright/test";
import { contrasts } from "./contrast.ts";

/**
 * What doesn't fit: the page or the look's root scrolling, or an element with text or a control
 * reaching outside the window without an area of its own that scrolls to it.
 */
export const misfits = (page: Page) =>
  page.evaluate(() => {
    const scrolls = (element: Element | null): boolean => {
      if (!element) return false;
      const { overflowX, overflowY } = getComputedStyle(element);
      return /auto|scroll/.test(overflowX + overflowY) || scrolls(element.parentElement);
    };
    const roots = [document.documentElement, document.body, document.querySelector("#app > *")];
    // A picture may be cut off at the edge; what may not is the page moving to show the rest.
    const wide = roots.filter((root) => {
      root?.scrollTo({ left: 9_999, top: 9_999, behavior: "instant" });
      const moved = !!root && root.scrollLeft + root.scrollTop > 0;
      root?.scrollTo({ left: 0, top: 0, behavior: "instant" });
      return moved;
    });
    const outside = [...document.querySelectorAll("#app *")].filter((element) => {
      const text = [...element.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim());
      const { left, top, right, bottom, width } = element.getBoundingClientRect();
      const out = left < -1 || top < -1 || right > innerWidth + 1 || bottom > innerHeight + 1;
      return (
        width > 1 &&
        out &&
        (text || element.matches("button, input, textarea")) &&
        !scrolls(element)
      );
    });
    const name = (element: Element | null) =>
      `${element?.tagName} ${element?.getAttribute("data-testid")} ${element?.textContent?.slice(0, 40)}`;
    return { page: [innerWidth, innerHeight], wide: wide.map(name), outside: outside.map(name) };
  });

/** `misfits` of a page on which all fits, at the smallest size. */
export const FITS = { page: [1100, 720], wide: [], outside: [] };

/**
 * The parts of the page (page-order: "Needs you", who works on what, finished work) that have tickets but
 * show none of them: only a heading and a count. A ticket shows when all that its card says is in the window, with
 * nothing over it.
 */
export const onlyCounted = (page: Page) =>
  page.evaluate(() => {
    const shows = (card: Element) =>
      [...card.querySelectorAll("*")]
        .filter((one) => !one.childElementCount && one.textContent?.trim())
        .every((one) => {
          const { left, top, right, bottom } = one.getBoundingClientRect();
          const letter = Number.parseFloat(getComputedStyle(one).fontSize) / 4; // from its middle
          return [(top + bottom) / 2 - letter, (top + bottom) / 2 + letter].every((y) =>
            [left + 1, right - 1].every((x) => card.contains(document.elementFromPoint(x, y))),
          );
        });
    return [...document.querySelectorAll("section[aria-label]")]
      .map((part) => ({
        name: part.getAttribute("aria-label"),
        cards: [...part.querySelectorAll('[data-testid="card"]')],
      }))
      .filter(({ cards }) => cards.length && !cards.some(shows))
      .map(({ name }) => name);
  });

/** The last yes to several drafts: `button` ignores a press for a second after the yes before it. */
export const lastYes = (button: Locator, sent: () => unknown[]) =>
  expect
    .poll(async () => {
      if (!sent().length) await button.click({ timeout: 500 }).catch(() => {}); // gone once it counts
      return sent().length;
    })
    .toBe(1);

/** Where each text and field of the page is now. */
const places = (page: Page) =>
  page.evaluate(() => {
    const all: string[] = [];
    const add = (element: Element | null, { x, y, width, height }: DOMRect) =>
      all.push(
        `${element?.tagName}.${element?.getAttribute("class")} at ${[x, y, width, height].map(Math.round)}`,
      );
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(texts.currentNode);
      add(texts.currentNode.parentElement, range.getBoundingClientRect());
    }
    for (const field of document.querySelectorAll("input, textarea"))
      add(field, field.getBoundingClientRect());
    return all;
  });

/** How often a page may move under its measuring; one that opens gets a few late parts, not this many. */
const MOST_MOVES = 10;

/**
 * `contrasts` of a page that kept still. It takes a picture and then asks where each text is: a text
 * that moved in between, as when a notice comes in above it, is measured on what was there before.
 */
async function contrastsAtRest(page: Page, where: string) {
  let was = await places(page);
  let moved: string[] = [];
  for (let nth = 0; nth < MOST_MOVES; nth += 1) {
    const all = await contrasts(page);
    const now = await places(page);
    moved = now.filter((one, i) => one !== was[i]);
    if (!moved.length && now.length === was.length) return all;
    was = now;
  }
  throw new Error(`${where}: the page never came to rest, last moved: ${moved.join("; ")}`);
}

/** Expects all the text on show to be at least 4.5:1 on what is behind it. Needs reduced motion. */
export async function legible(page: Page, where: string): Promise<void> {
  const all = await contrastsAtRest(page, where);
  expect(all.length, `${where}: text checked`).toBeGreaterThan(5);
  expect(
    all.filter((one) => one.ratio < 4.5),
    where,
  ).toEqual([]);
}

/** Everything that moves: elements whose animation or transition takes time, and running animations. */
export const moving = (page: Page) =>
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
