// One talk with Alfred by hand, in every look: a ticket sent back and left alone, then a new request
// up to its ticket. Nothing typed is lost, no ticket is changed by accident, and each next step is at
// hand. The same fake Alfred as alfred.spec.ts; pictures go to ISTACK_PROOF_DIR when it is set.
import { writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { alfredWorld, draft } from "../test-support/alfred-bridge-fake.ts";
import { engineEntry, launchApp } from "./build.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { IDS, LOOKS, TICKETS } from "./window.ts";

type World = Awaited<ReturnType<typeof alfredWorld>>;
let ends: (() => Promise<unknown>)[] = [];
test.afterEach(async () => {
  for (const end of ends.reverse()) await end();
  ends = [];
});

/** The app in `look` at its smallest, on the tickets of window.ts. */
async function start(
  look: string,
): Promise<{ world: World; page: Page; app: ElectronApplication }> {
  const world = await alfredWorld([...TICKETS], `look=${look}\n`, engineEntry);
  ends.push(() => world.close());
  return { world, ...(await openOn(world)) };
}

async function openOn(world: World): Promise<{ page: Page; app: ElectronApplication }> {
  const app = await launchApp({ ...world.env, ISTACK_NO_FOCUS: "1" });
  ends.push(() => app.close());
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.setContentSize(1100, 720),
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator(`[data-ticket$="#23"]`).first()).toBeVisible({ timeout: 20_000 });
  return { page, app };
}

async function snap(page: Page, look: string, name: string): Promise<void> {
  const file = `${look}-${name}.png`;
  const proof = process.env.ISTACK_PROOF_DIR;
  await page.screenshot({
    path: proof ? join(resolve(proof), file) : test.info().outputPath(file),
  });
}

/** Keeps a picture, then checks that all fits and reads; the checks may scroll what they measure. */
async function picture(page: Page, look: string, name: string): Promise<void> {
  await snap(page, look, name);
  expect(await misfits(page), name).toEqual(FITS);
  await legible(page, name);
}

const DUMP = Array.from(
  { length: 14 },
  (_, i) => `Thought ${i + 1}: search is slow on my longest list, and I wait for every letter.`,
);

for (const look of LOOKS) {
  test(`${look}: a ticket left alone after Send back, then a request up to its ticket`, async () => {
    const { world, page } = await start(look);
    const by = (id: string, more = "") => page.locator(`[data-testid="${id}"]${more}`);
    const input = by(IDS.input);
    const action = (name: string) => by(IDS.action, `[data-action="${name}"]`);
    const shown = (n: number) =>
      expect(by(IDS.ticket)).toHaveAttribute("data-ticket", `${world.repo}#${n}`);
    await by(IDS.card, `[data-ticket$="#21"]`).click();
    await action("sendBack").click();
    await expect(by(IDS.changing)).toContainText("Changing #21");
    await page.keyboard.type("add a dark theme");
    await expect(by(IDS.changing)).toBeInViewport({ ratio: 1 });
    await picture(page, look, "changing");
    const wide = async () => (await input.boundingBox())?.width ?? 0;
    const beside = await wide();
    await input.fill(DUMP.join(" ")); // too long for beside the chip: under it, across the bar
    await expect.poll(wide).toBeGreaterThan(beside + 100);
    await snap(page, look, "changing-long"); // no contrast: the chat's shadow lies over ticket text
    expect(await misfits(page)).toEqual(FITS);
    await input.fill("add a dark theme");
    await by(IDS.leaveChange).click();
    await expect(by(IDS.changing)).toHaveCount(0);
    await expect(by(IDS.panel)).toHaveCount(0);
    await expect(action("approve")).toBeEnabled({ timeout: 10_000 }); // as it was
    await shown(21);
    await page.keyboard.type(", please"); // the caret is back in the bar
    await expect(input).toHaveValue("add a dark theme, please");

    await action("sendBack").click();
    await expect(by(IDS.changing)).toBeVisible();
    await by(IDS.card, `[data-ticket$="#22"]`).click();
    await expect(by(IDS.changing)).toHaveCount(0);
    await shown(22);
    await expect(by(IDS.card, `[data-ticket$="#22"]`)).toBeFocused();
    await expect(input).toHaveValue("add a dark theme, please");
    await input.click();

    const long = draft("Dark theme", { reasoning: "People asked for it. ".repeat(60) });
    world.alfred.replies = [
      { ask: "Where?", choices: ["Everywhere", "Only in lists"] },
      { drafts: [long, draft("Dark icons")] },
    ];
    await page.keyboard.press("Enter");
    await by(IDS.answer).first().click();
    await page.keyboard.type("also at night"); // a space here once pressed a button
    await expect(input).toHaveValue("also at night");
    await expect(by(IDS.draft)).toHaveCount(2);
    await expect(by(IDS.file)).toHaveText("File all 2");
    expect(world.alfred.sent("alfredRevise")).toEqual([]);

    await by(IDS.file).click();
    await expect(by(IDS.panel)).toHaveCount(0);
    await expect(by(IDS.alfredStatus)).toHaveText("2 tickets filed: #24, #25");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("also at night");
    await shown(24);
    await expect(by(IDS.card, `[data-ticket$="#24"]`)).toBeInViewport({ ratio: 0.9 });
    await picture(page, look, "filed");
    await by(IDS.openAlfred).click();
    await by(IDS.filedTicket, `[data-id="25"]`).click();
    await expect(by(IDS.panel)).toHaveCount(0);
    await shown(25);
  });

  test(`${look}: a long brain dump can be read before it is sent, and is never lost`, async () => {
    const { world, page, app } = await start(look);
    const by = (id: string, more = "") => page.locator(`[data-testid="${id}"]${more}`);
    const input = by(IDS.input);
    const tall = async () => (await input.boundingBox())?.height ?? 0;

    const one = await tall();
    await input.click();
    await page.keyboard.type("Two things.");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("Search first.");
    await expect(input).toHaveValue("Two things.\nSearch first.");
    const two = await tall();
    expect(two).toBeGreaterThan(one + 15);
    await input.fill(DUMP.join(" "));
    const six = await tall();
    expect(six).toBeGreaterThan(two + 60);
    expect(six).toBeLessThan(200);
    const scrolls = () => input.evaluate((field) => field.scrollHeight > field.clientHeight + 20);
    expect(await scrolls()).toBe(true);
    await picture(page, look, "long-words");
    // What the tall bar lies over can be scrolled clear of it.
    await by(IDS.done)
      .last()
      .evaluate((row) => {
        for (let at = row.parentElement; at; at = at.parentElement) at.scrollTop = 9_999;
      });
    const end = await by(IDS.done).last().boundingBox();
    const top = (await by(IDS.bar).boundingBox())?.y ?? 0;
    expect((end?.y ?? 0) + (end?.height ?? 0)).toBeLessThanOrEqual(top);

    world.alfred.replies = [
      { ask: "Which list?", choices: ["The longest"] },
      { drafts: [draft("Fast search"), draft("Fast menus")] },
      { drafts: [draft("Fast search, all lists")] },
    ];
    await page.keyboard.press("Enter");
    await expect(input).toHaveValue("");
    expect(await tall()).toBeCloseTo(one, 0);
    // The panel makes room for the words, so what the user can press stays in sight.
    await input.fill(DUMP.join(" "));
    await expect(by(IDS.answer)).toHaveCount(1);
    const covered = async (id: string) => {
      const [bar, button] = [await by(IDS.bar).boundingBox(), await by(id).first().boundingBox()];
      return (button?.y ?? 0) + (button?.height ?? 0) > (bar?.y ?? 0);
    };
    await expect.poll(() => covered(IDS.answer)).toBe(false);
    expect(await covered(IDS.cancel)).toBe(false);
    await picture(page, look, "long-answer");

    await page.keyboard.press("Enter");
    await expect(by(IDS.draft)).toHaveCount(2);
    await expect(by(IDS.draft).first().locator("h2, h3").first()).toBeInViewport({ ratio: 1 });
    await picture(page, look, "drafts");

    await by(IDS.cancel).click();
    await expect(input).toHaveValue([DUMP.join(" "), DUMP.join(" ")].join("\n"));
    await input.fill("Kept over a restart.\nBoth lines.");
    await app.close();
    const again = await openOn(world);
    const field = again.page.getByTestId(IDS.input);
    await expect(field).toHaveValue("Kept over a restart.\nBoth lines.");

    // GitHub stops answering: the settings say so beside the button that asks it.
    const { ISTACK_SETTINGS = "" } = world.env as Record<string, string>;
    await writeFile(join(dirname(ISTACK_SETTINGS), "world.json"), "not json");
    await again.page.getByTestId(IDS.openSettings).click();
    await again.page.getByTestId(IDS.sync).click();
    const settings = again.page.getByTestId(IDS.panel);
    await expect(settings).toContainText("Couldn't check GitHub: ");
    await expect(settings.getByText("Couldn't check GitHub: ")).toBeInViewport({ ratio: 0.9 });
    await picture(again.page, look, "github-down");
  });
}
