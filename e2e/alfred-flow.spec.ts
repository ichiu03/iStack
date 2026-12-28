// One talk with Alfred by hand, in every look: a ticket sent back and left alone, then a new request
// up to its ticket. Nothing typed is lost, no ticket is changed by accident, and each next step is at
// hand. The same fake Alfred as alfred.spec.ts; pictures go to ISTACK_PROOF_DIR when it is set.
import { writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import { alfredWorld, draft } from "../test-support/alfred-bridge-fake.ts";
import { engineEntry, launchApp } from "./build.ts";
import { FITS, lastYes, legible, misfits } from "./checks.ts";
import { IDS, LOOKS, TICKETS } from "./window.ts";

type World = Awaited<ReturnType<typeof alfredWorld>>;
let ends: (() => Promise<unknown>)[] = [];
test.afterEach(async () => {
  for (const end of ends.reverse()) await end();
  ends = [];
});

/** The app in `look` at its smallest, on the tickets of window.ts or on `issues`. */
async function start(
  look: string,
  issues = [...TICKETS],
): Promise<{ world: World; page: Page; app: ElectronApplication }> {
  // A copy: filing changes the fake GitHub's issues in place, and every spec shares TICKETS.
  const world = await alfredWorld(structuredClone(issues), `look=${look}\n`, engineEntry);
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

/** How many boxes in the open panel have more in them than they show, with a scrollbar for it. */
const scrollers = (page: Page) =>
  page.getByTestId(IDS.panel).evaluate((panel) => {
    const all = [...panel.querySelectorAll("*")].filter(
      (one) => one.scrollHeight > one.clientHeight + 1,
    );
    return all.filter((one) => /auto|scroll/.test(getComputedStyle(one).overflowY)).length;
  });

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
    await expect(by(IDS.file)).toHaveText("Yes to 1 of 2");
    expect(await scrollers(page)).toBe(1); // one over the other looks like two lists
    expect(world.alfred.sent("alfredRevise")).toEqual([]);

    await by(IDS.file).dblclick(); // one yes, however often it is pressed
    await expect(by(IDS.file)).toHaveText("Yes to 2 of 2");
    await expect(by(IDS.alfredStatus)).toContainText(
      "Nothing is filed yet. Ticket 2 of 2: Dark icons.",
    );
    expect(world.alfred.sent("alfredFile")).toEqual([]);
    await expect(by(IDS.draft).nth(1)).toBeInViewport({ ratio: 0.5 }); // the one it asks about
    await picture(page, look, "second-yes");
    await lastYes(by(IDS.file), () => world.alfred.sent("alfredFile"));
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

  test(`${look}: words left before Send back stay out of that ticket, and come back after it`, async () => {
    const { world, page, app } = await start(look);
    const on =
      (at: Page) =>
      (id: string, more = "") =>
        at.locator(`[data-testid="${id}"]${more}`);
    const by = on(page);
    const input = by(IDS.input);
    const action = (name: string) => by(IDS.action, `[data-action="${name}"]`);
    const sendBack = async (words: string) => {
      await input.fill(words);
      await expect(action("approve")).toBeEnabled({ timeout: 10_000 });
      await action("sendBack").click();
      await expect(by(IDS.changing)).toContainText("Changing #21");
      await expect(input).toHaveValue("");
    };
    await by(IDS.card, `[data-ticket$="#21"]`).click();

    // Cancel on the question keeps what was typed since, and what was there before.
    await sendBack("Before.");
    await page.keyboard.type("Since.");
    await by(IDS.cancel).click();
    await expect(by(IDS.changing)).toHaveCount(0);
    await expect(input).toHaveValue("Before. Since.");
    await snap(page, look, "cancel-keeps");

    // While Alfred is at the change, Enter has nothing to send but words for it.
    world.alfred.replies = [{ ask: "How small?" }, { drafts: [draft("Smaller", { number: 21 })] }];
    await sendBack("For later.");
    await page.keyboard.type("Smaller");
    await page.keyboard.press("Enter");
    await expect(by(IDS.message).last()).toContainText("How small?");
    await expect(input).toHaveValue("");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Half");
    await page.keyboard.press("Enter");
    await expect(by(IDS.file)).toHaveText("Update #21");
    await expect(by(IDS.changing)).toContainText("Changing #21");
    await expect(input).toHaveValue("");
    await snap(page, look, "set-aside");

    // Nor after a restart; once the change is on GitHub, they are back.
    await app.close();
    const again = on((await openOn(world)).page);
    await expect(again(IDS.changing)).toContainText("Changing #21");
    await expect(again(IDS.input)).toHaveValue("");
    await again(IDS.file).click();
    await expect(again(IDS.alfredStatus).last()).toContainText("#21 is updated on GitHub.");
    await expect(again(IDS.input)).toHaveValue("For later.");
    await expect(again(IDS.changing)).toHaveCount(0);
    expect(world.alfred.sent("alfredRevise")).toMatchObject([{ number: 21, text: "Smaller" }]);
    expect(world.alfred.sent("alfredSend")).toMatchObject([{ text: "Half" }]);
  });

  test(`${look}: a long brain dump can be read before it is sent, and is never lost`, async () => {
    const { world, page, app } = await start(look);
    const by = (id: string, more = "") => page.locator(`[data-testid="${id}"]${more}`);
    const input = by(IDS.input);
    await by(IDS.card, `[data-ticket$="#21"]`).click(); // the one with done items
    const tall = async () => (await input.boundingBox())?.height ?? 0;

    const one = await tall();
    await input.click();
    await page.keyboard.type("Two things.");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("Search first.");
    await expect(input).toHaveValue("Two things.\nSearch first.");
    await expect.poll(tall).toBeGreaterThan(one + 15); // it grows a moment after the click
    const two = await tall();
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

/** #21 with more text than its page has room for, so its buttons stand low and its foot scrolls. */
const FULL = TICKETS.map((one) =>
  one.number === 21
    ? {
        ...one,
        body: one.body?.replace("### Why\n", `### Why\n${"People ask what it does. ".repeat(60)}`),
      }
    : one,
);

/**
 * Presses with the real mouse in the middle of `button`, which nothing may cover. It must not move
 * between the press and the release, however the page changes as the bar loses the keyboard.
 */
async function press(page: Page, button: Locator): Promise<void> {
  const middle = async () => {
    const box = await button.boundingBox();
    if (!box) throw new Error("It isn't on screen");
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  await expect(button).toBeEnabled();
  await button.evaluate((one) => one.scrollIntoView({ block: "nearest" }));
  const { x, y } = await middle();
  const onTop = await button.evaluate(
    (one, at) => one.contains(document.elementFromPoint(at.x, at.y)),
    { x, y },
  );
  expect(onTop, "covered").toBe(true);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.evaluate(
    () => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))),
  );
  const now = await middle();
  expect(Math.hypot(now.x - x, now.y - y)).toBeLessThan(5); // a pressed button may sink a little
  await page.mouse.up();
}

for (const look of LOOKS) {
  /** The app at 1280 by 720, where the tall bar once covered the buttons. */
  async function wide() {
    const { page, app, world } = await start(look, FULL);
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 720),
    );
    const by = (id: string, more = "") => page.locator(`[data-testid="${id}"]${more}`);
    const input = by(IDS.input);
    await by(IDS.card, `[data-ticket$="#21"]`).click();
    const tall = async () => Math.round((await by(IDS.bar).boundingBox())?.height ?? 0);
    const one = await tall();
    return {
      ...{ world, page, app, by, input, tall, one },
      action: (name: string) => by(IDS.action, `[data-action="${name}"]`),
      /** The user clicks on the page's empty corner: the bar is one line tall, and has all its words. */
      async turnAway(words: string) {
        await page.mouse.click(4, 716);
        await expect.poll(tall).toBe(one);
        await expect(input).toHaveValue(words);
      },
    };
  }
  const WORDS = DUMP.slice(0, 9).join(" ");

  test(`${look}: with six lines in the bar, the ticket's buttons can be pressed`, async () => {
    const { page, by, input, tall, one, action, turnAway } = await wide();
    for (const away of [false, true]) {
      const type = async () => {
        await input.fill(WORDS);
        await expect.poll(tall).toBeGreaterThan(one + 80);
        if (away) await turnAway(WORDS);
      };
      await type();
      await press(page, action("approve"));
      await expect(by(IDS.note)).toContainText("Approved");
      await expect.poll(tall).toBe(one);
      await expect(input).toHaveValue(WORDS);
      await press(page, action("undo"));
      await expect(action("approve")).toBeEnabled({ timeout: 10_000 });

      await type();
      await press(page, action("sendBack"));
      await expect(by(IDS.changing)).toContainText("Changing #21");
      await expect(input).toHaveValue(""); // set aside
      await press(page, by(IDS.leaveChange));
      await expect(input).toHaveValue(WORDS);
      await expect(action("approve")).toBeEnabled({ timeout: 10_000 });
    }

    await press(page, by(IDS.why));
    for (const effort of ["high", "low"]) {
      await input.click();
      await expect.poll(tall).toBeGreaterThan(one + 80);
      const button = by(IDS.effort, `[data-id="${effort}"]`);
      await press(page, button);
      await expect(button).toHaveAttribute("aria-pressed", "true");
    }
  });

  test(`${look}: a bar left with six lines is one line tall, and what is pressed in it lands`, async () => {
    const { world, page, app, by, input, tall, one, action, turnAway } = await wide();
    await input.fill(WORDS);
    await input.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(9, 9));
    await turnAway(WORDS);
    await snap(page, look, "short-bar");
    expect(await misfits(page)).toEqual({ ...FITS, page: [1280, 720] });
    await legible(page, "short-bar");
    await page.evaluate(
      (id) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.focus(),
      IDS.input,
    );
    await expect.poll(tall).toBeGreaterThan(one + 80);
    await page.keyboard.type("!"); // the caret is where it was
    const changed = `${WORDS.slice(0, 9)}!${WORDS.slice(9)}`;
    await expect(input).toHaveValue(changed);

    await turnAway(changed);
    await press(page, input);
    await expect.poll(tall).toBeGreaterThan(one + 80);
    const picked = await input.evaluate((field: HTMLTextAreaElement) => [
      field.selectionStart === field.selectionEnd,
      field.scrollTop,
    ]);
    expect(picked).toEqual([true, 0]);

    // The microphone's button, with what it asks of the Mac only written down.
    const safe = await app.evaluate(({ Menu }) => {
      const asked: string[] = [];
      const ask = (what: string) => void asked.push(what);
      Object.assign(globalThis, { asked });
      Object.assign(Menu, { sendActionToFirstResponder: ask });
      Object.defineProperty(process, "platform", { value: "darwin" }); // CI is Linux
      return Menu.sendActionToFirstResponder === ask;
    });
    expect(safe).toBe(true); // else a press would start real dictation
    const asked = () => app.evaluate(() => (globalThis as unknown as { asked: string[] }).asked);
    await press(page, by(IDS.dictate));
    await expect.poll(asked).toHaveLength(1);
    expect(await tall()).toBeGreaterThan(one + 80);
    await turnAway(changed);
    await press(page, by(IDS.dictate));
    await expect.poll(asked).toHaveLength(2);
    await expect(input).toBeFocused();
    await expect.poll(tall).toBeGreaterThan(one + 80);

    // The chip, on a line of its own over long words, stands beside them in the short bar.
    await action("sendBack").click();
    await expect(by(IDS.changing)).toBeVisible();
    await input.fill(WORDS);
    await turnAway(WORDS);
    await snap(page, look, "short-bar-changing");
    await press(page, by(IDS.leaveChange));
    await expect(by(IDS.changing)).toHaveCount(0);
    await expect(action("approve")).toBeEnabled({ timeout: 10_000 });

    await input.fill(WORDS);
    await turnAway(WORDS);
    world.alfred.replies = [{ ask: "Which list?" }];
    await press(page, by(IDS.send));
    await expect(input).toHaveValue("");
    expect(world.alfred.sent("alfredSend")).toEqual([{ text: WORDS }]);
    await input.fill(WORDS);
    await expect(by(IDS.alfredStatus).or(by(IDS.message)).last()).toBeVisible();
    await expect(by(IDS.send)).toBeEnabled({ timeout: 10_000 });
    await press(page, by(IDS.send)); // from the tall one
    await expect.poll(() => world.alfred.sent("alfredSend")).toHaveLength(2);
  });

  test(`${look}: every hint in an empty bar is on one line, beside the chip too`, async () => {
    const { by, input, tall, one, action } = await wide();
    /** How many pixels of the hint are cut off; the field itself doesn't say. */
    const hint = () =>
      input.evaluate((field: HTMLTextAreaElement) => {
        const { font, paddingLeft, paddingRight } = getComputedStyle(field);
        const pen = document.createElement("canvas").getContext("2d");
        if (!pen) throw new Error("no canvas to measure on");
        pen.font = font;
        const room =
          field.clientWidth - Number.parseFloat(paddingLeft) - Number.parseFloat(paddingRight);
        return pen.measureText(field.placeholder).width - room;
      });
    await action("sendBack").click();
    await expect(by(IDS.changing)).toContainText("Changing #21");
    await expect(input).toHaveAttribute("placeholder", "What should change?");
    expect(await tall()).toBe(one);
    expect(await hint()).toBeLessThanOrEqual(0);
  });
}
