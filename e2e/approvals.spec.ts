// The Approvals screen in the redesign's look (docs/plans/app-redesign-v1.md): tickets as cards
// along the line's stations, an inspector for the selected one, and the J/K/A/S/Z shortcuts. Every
// ticket comes from a fake gh, and a run from the fake claude (test-support/fake-claude.ts), in a
// temp world: never ~/.istack/. ISTACK_PROOF_DIR, when set, also gets the screenshots
// (`docs/proof/redesign-approvals/` holds the PR's).
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { _electron, expect, type Locator, type Page, test } from "@playwright/test";
import type { RoutedTicket } from "../engine/src/api.ts";
import { openStore } from "../engine/src/conductor/store.ts";
import { readRepo } from "../engine/src/registry.ts";
import { issue, writeWorld } from "../test-support/github-fake.ts";
import { engineHealth, freePort } from "../test-support/helpers.ts";
import * as fakes from "../test-support/worker-fake.ts";

const appRoot = resolve(import.meta.dirname, "..");
let world: fakes.RunWorld;
let enginePort = 0;
let quit: (() => Promise<void>) | undefined;

test.afterEach(async () => {
  const engine = await engineHealth(enginePort);
  if (engine) process.kill(engine.pid, "SIGTERM"); // first: the app waits on the engine's pipes
  await quit?.();
  quit = undefined;
});

/** A docs ticket (claude-code, low effort), a medium feature, and one too big to route. */
const QUEUE = [
  issue(21, fakes.DOCS_TICKET, { title: "Fix a typo in the README" }),
  issue(22, ["status:triage", "type:feature", "risk:medium", "complexity:medium", "size:M"], {
    title: "Show the ledger total in the window title",
  }),
  issue(23, ["status:triage", "type:feature", "risk:medium", "size:L"], {
    title: "Rewrite the engine in another language",
  }),
];

/** Opens the app on a temp world holding `QUEUE`, presses Sync, and waits for the queue. */
async function openQueue(): Promise<Page> {
  world = await fakes.runWorld();
  enginePort = await freePort();
  const issues = join(world.dir, "world.json");
  await writeWorld(issues, ...QUEUE);
  await fakes.fakeRunGhBin(world.bin, issues, world.prsFile, await readRepo(fakes.REGISTRY));
  const launched = await _electron.launch({
    args: [appRoot, "--disable-gpu"],
    env: { ...fakes.engineEnv(world, enginePort), ISTACK_NO_FOCUS: "1" },
  });
  quit = () => launched.close();
  const page = await launched.firstWindow();
  await settled(page);
  await page.getByRole("button", { name: "Sync" }).click();
  await settled(page);
  await expect(card(page, "awaiting", 22)).toBeVisible();
  return page;
}

/** Waits until the approval view has finished what it was doing. */
const settled = (page: Page) =>
  expect(page.getByTestId("approvals")).toHaveAttribute("data-state", "ready", { timeout: 20_000 });

const card = (page: Page, list: string, number: number) =>
  page.getByTestId(list).locator(`[data-number="${number}"]`);

/** The ticket's state in the test's store, read straight from the database. */
function storedTicket(number: number): RoutedTicket | undefined {
  const store = openStore(join(world.dir, "conductor.db"));
  try {
    return store.routedTickets().find((one) => one.number === number);
  } finally {
    store.close();
  }
}

const selectedCard = (page: Page) => page.getByTestId("approvals").locator('[aria-current="true"]');

/** Whether the focused element draws a focus ring. */
const ringed = (target: Locator) =>
  target.evaluate((element) => {
    const style = getComputedStyle(element);
    return style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) >= 2;
  });

test("the inspector shows the selected ticket's reason, risk, size and effort", async () => {
  const page = await openQueue();
  const inspector = page.getByTestId("inspector");
  await expect(selectedCard(page)).toHaveAttribute("data-number", "21");
  await expect(inspector.getByTestId("inspector-title")).toHaveText("Fix a typo in the README");
  await expect(inspector.getByTestId("inspector-reason")).toHaveText(
    storedTicket(21)?.route?.reason as string,
  );
  await expect(inspector.getByTestId("inspector-why")).not.toBeEmpty(); // the plain words
  await expect(inspector.getByTestId("inspector-risk")).toHaveText("low");
  await expect(inspector.getByTestId("inspector-size")).toHaveText("S");
  await expect(inspector.getByTestId("inspector-effort")).toHaveText("low");

  await card(page, "needs-user", 23).click();
  await expect(selectedCard(page)).toHaveAttribute("data-number", "23");
  await expect(inspector.getByTestId("inspector-title")).toHaveText(
    "Rewrite the engine in another language",
  );
  await expect(inspector.getByTestId("inspector-reason")).toContainText(
    "size L: too big: split it",
  );
  await expect(inspector.getByTestId("inspector-size")).toHaveText("L");
});

test("J and K move the selection, A approves, S sends back, and Z undoes each", async () => {
  const page = await openQueue();
  const route21 = storedTicket(21)?.route;
  await expect(selectedCard(page)).toHaveAttribute("data-number", "21");

  await page.keyboard.press("j");
  await expect(card(page, "awaiting", 22)).toBeFocused();
  await expect(selectedCard(page)).toHaveAttribute("data-number", "22");
  expect(await ringed(card(page, "awaiting", 22))).toBe(true);
  await page.keyboard.press("k");
  await expect(card(page, "awaiting", 21)).toBeFocused();
  await expect(page.getByTestId("inspector-title")).toHaveText("Fix a typo in the README");

  await page.keyboard.press("a");
  await expect(card(page, "approved", 21)).toBeVisible();
  await settled(page);
  expect(storedTicket(21)?.state).toBe("approved");
  // The next ticket waiting for a yes opens, focused, ready for the next key.
  await expect(card(page, "awaiting", 22)).toBeFocused();
  await expect(page.getByRole("status")).toContainText("Approved #21");

  await page.keyboard.press("z");
  await expect(card(page, "awaiting", 21)).toBeVisible();
  await settled(page);
  expect(storedTicket(21)).toMatchObject({ state: "awaiting_approval", route: route21 });
  await expect(card(page, "awaiting", 21)).toBeFocused();

  await page.keyboard.press("j");
  await expect(card(page, "awaiting", 22)).toBeFocused();
  await page.keyboard.press("s");
  await expect(card(page, "needs-user", 22)).toBeVisible();
  await settled(page);
  expect(storedTicket(22)?.state).toBe("needs_user");

  await page.keyboard.press("z"); // requeues it, then syncs, which routes it again
  await expect(card(page, "awaiting", 22)).toBeVisible();
  await settled(page);
  expect(storedTicket(22)).toMatchObject({
    state: "awaiting_approval",
    route: { effort: "medium" },
  });
});

test("the shortcuts do nothing while typing in an input or a picker, or on a ticket not waiting", async () => {
  const page = await openQueue();
  const states = () => [21, 22, 23].map((number) => storedTicket(number)?.state);
  const before = states();

  // A text field in the view (none ships yet): typing there is text, never a shortcut.
  await page.getByTestId("approvals").evaluate((view) => {
    const field = Object.assign(document.createElement("input"), { type: "text" });
    field.setAttribute("aria-label", "Typing here");
    view.prepend(field);
  });
  const field = page.getByRole("textbox", { name: "Typing here" });
  await field.click();
  await page.keyboard.type("jkasz");
  await expect(field).toHaveValue("jkasz");
  await expect(field).toBeFocused();

  await page.getByRole("combobox", { name: "Agent for #21" }).focus();
  await page.keyboard.press("a");
  await page.getByRole("checkbox", { name: "Voice mode" }).focus();
  await page.keyboard.press("s");

  // A ticket sent to the user can't be approved or sent back.
  await card(page, "needs-user", 23).click();
  await page.keyboard.press("a");
  await page.keyboard.press("s");
  await settled(page);
  await expect(selectedCard(page)).toHaveAttribute("data-number", "23");
  await expect(page.getByTestId("awaiting").getByRole("listitem")).toHaveCount(2);
  expect(states()).toEqual(before);
});

// Contrast, as WCAG 2 defines it: relative luminance of sRGB colours, and the ratio of two.
const contrastOf = (page: Page) =>
  page.evaluate(() => {
    const parse = (text: string): number[] => {
      const numbers = (text.match(/[\d.]+/g) ?? []).map(Number);
      const srgb = text.startsWith("color(");
      const [r = 0, g = 0, b = 0] = numbers.map((n, i) => (srgb && i < 3 ? n * 255 : n));
      return [r, g, b, numbers[3] ?? 1];
    };
    const over = (top: number[], under: number[]) => {
      const a = top[3] ?? 1;
      return [0, 1, 2].map((i) => (top[i] ?? 0) * a + (under[i] ?? 0) * (1 - a)).concat(1);
    };
    /** What shows behind an element: every background from the page down, blended. */
    const behind = (element: Element | null): number[] => {
      if (!element) return [255, 255, 255, 1];
      const below = behind(element.parentElement);
      return over(parse(getComputedStyle(element).backgroundColor), below);
    };
    const lum = (rgb: number[]) => {
      const [r, g, b] = rgb.slice(0, 3).map((v) => {
        const c = v / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
    };
    const ratio = (a: number[], b: number[]) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
    };
    const view = document.getElementById("approvals-section") as HTMLElement;
    const texts = [...view.querySelectorAll("*")].filter(
      (element) =>
        (element as HTMLElement).offsetParent !== null &&
        !element.closest("[aria-hidden='true'], :disabled") &&
        [...element.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim()),
    );
    const text = texts.map((element) => {
      const back = behind(element);
      const fore = over(parse(getComputedStyle(element).color), back);
      const name = element.textContent?.trim().slice(0, 30);
      return { what: `${element.tagName.toLowerCase()} "${name}"`, ratio: ratio(fore, back) };
    });
    // The focus ring is drawn outside the card, on what is behind the card.
    const focused = document.activeElement as HTMLElement;
    const ring = parse(getComputedStyle(focused).outlineColor);
    const back = behind(focused.parentElement);
    return { text, ring: ratio(over(ring, back), back) };
  });

/** Checks every ratio, and keeps them beside the screenshots, lowest first. */
async function expectContrast(page: Page, file: string) {
  const { text, ring } = await contrastOf(page);
  const lowest = [...text].sort((a, b) => a.ratio - b.ratio);
  await writeFile(proofPath(`${file}.json`), JSON.stringify({ ring, lowest }, null, 2));
  expect(text.length, "text checked").toBeGreaterThan(10);
  for (const one of text) expect(one.ratio, `${file}: ${one.what}`).toBeGreaterThanOrEqual(4.5);
  expect(ring, `${file}: focus ring`).toBeGreaterThanOrEqual(3);
}

/** Where a screenshot goes: the test's output, or ISTACK_PROOF_DIR when set. */
function proofPath(name: string) {
  const proof = process.env.ISTACK_PROOF_DIR;
  return proof ? join(resolve(proof), name) : test.info().outputPath(name);
}

async function capture(page: Page, name: string) {
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await expectContrast(page, `contrast-${name}-${scheme}`);
    // From the top of the page, so the section links and the inspector sit where they stick.
    await page.evaluate(() => window.scrollTo(0, 0));
    const clip = await page.getByRole("region", { name: "Approvals" }).boundingBox();
    await page.screenshot({
      path: proofPath(`${name}-${scheme}.png`),
      fullPage: true,
      ...(clip ? { clip } : {}),
    });
  }
}

test("screenshots of Approvals, light and dark, with and without a running ticket, all legible", async () => {
  const page = await openQueue();
  await world.plan({ 21: ["held-pr"] });
  await page.keyboard.press("k"); // the selected card, focused by keyboard, shows its ring
  await capture(page, "approvals");

  await page.getByRole("button", { name: "Approve #21" }).click();
  await settled(page);
  await page.getByRole("button", { name: "Run #21" }).click();
  const running = card(page, "running", 21);
  // Run answers once claude has started, after a mirror fetch, a clone and its checks.
  await expect(running.getByLabel("Log for #21")).toContainText("working on #21", {
    timeout: 30_000,
  });
  await running.click();
  await expect(page.getByTestId("inspector").getByLabel("Live log for #21")).toContainText(
    "working on #21",
  );
  await page.keyboard.press("k");
  await page.keyboard.press("j"); // back on #21 by keyboard
  await expect(running).toBeFocused();
  await capture(page, "approvals-running");
  await writeFile(`${world.env.FAKE_CLAUDE_PLAN}.go`, ""); // lets the run finish
});
