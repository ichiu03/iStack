// A question whose answers can all be true, in every look: the user ticks what applies, by keyboard and
// as a screen reader names it, and all of it goes to Alfred as one answer. A fake Alfred
// (test-support/alfred-bridge-fake.ts) in front of a real engine, in a temp world.
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { IDS } from "../app/src/window/view.ts";
import { LOOKS } from "../engine/src/api.ts";
import { alfredWorld, draft, type FakeAlfred } from "../test-support/alfred-bridge-fake.ts";
import { engineEntry, launchApp } from "./build.ts";
import { FITS, legible, misfits } from "./checks.ts";

const CHOICES = ["Inside a list", "Across lists", "In the archive", "In what is deleted"];
const LONG = "People who keep years of lists search the ones they no longer see, too. ".repeat(2);
const RECOMMENDED = ["Inside a list", "Across lists"];

let alfred: FakeAlfred;
let app: ElectronApplication | undefined;
let clean = async () => {};
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await clean();
});

/** The app in `look` at its smallest, with Alfred asking where search should work. */
async function asked(look: string, choices = CHOICES): Promise<Page> {
  const world = await alfredWorld([], `look=${look}\n`, engineEntry);
  clean = () => world.close();
  alfred = world.alfred;
  alfred.replies = [
    { ask: "Where should search work?", choices, kind: "tick_all", recommended: RECOMMENDED },
    { drafts: [draft("Search")] },
  ];
  app = await launchApp({ ...world.env, ISTACK_NO_FOCUS: "1" });
  const page = await app.firstWindow();
  const shows = page.locator(`[data-testid="${IDS.window}"][data-look="${look}"]`);
  await expect(shows).toBeVisible({ timeout: 20_000 });
  const smallest = { width: 1100, height: 720 };
  await app.evaluate(({ BrowserWindow }, { width, height }) => {
    for (const one of BrowserWindow.getAllWindows()) one.setContentSize(width, height);
  }, smallest);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByTestId(IDS.input).fill("Make search work");
  await page.getByTestId(IDS.input).press("Enter");
  await expect(page.getByTestId(IDS.tick)).toHaveCount(choices.length);
  return page;
}

/** Waits until the window has read him, and drawn, a few times more. */
async function refreshed() {
  const reads = () => alfred.sent("alfred").length;
  const before = reads();
  await expect.poll(reads, { timeout: 30_000 }).toBeGreaterThan(before + 2);
}

for (const look of LOOKS) {
  test(`${look}: all that applies is ticked by keyboard, kept through a refresh, and sent as one answer`, async () => {
    const page = await asked(look);
    const group = page.getByRole("group", { name: "Tick all that apply, then press Send" });
    const box = (name: string) => group.getByRole("checkbox", { name, exact: true });
    await expect(page.getByTestId(IDS.answer)).toHaveCount(0);
    await expect(group.getByRole("checkbox", { checked: true })).toHaveCount(0);
    await expect(box("Inside a list Recommended")).toBeVisible();
    await expect(page.getByTestId(IDS.send)).toBeDisabled();

    await box("Across lists Recommended").focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("Tab");
    await expect(box("In the archive")).toBeFocused();
    await page.keyboard.press("Space");
    await group.getByText("Inside a list").click(); // its label
    await box("In the archive").focus();
    const ticked = async () => {
      await expect(box("In the archive")).toBeFocused();
      await expect(box("Inside a list Recommended")).toBeChecked();
      await expect(box("Across lists Recommended")).toBeChecked();
      await expect(box("In the archive")).toBeChecked();
      await expect(box("In what is deleted")).not.toBeChecked();
    };
    await ticked();
    await refreshed();
    // A redraw that changes the talk around them, as a new line of his would.
    const { state } = alfred;
    const [first] = state.messages;
    if (!first) throw new Error("nothing was said");
    alfred.state = { ...state, messages: [first, ...state.messages], public_repo: true };
    await expect(page.getByTestId(IDS.message)).toHaveCount(3);
    await ticked();

    await page.getByTestId(IDS.input).fill("and make it fast");
    await page.screenshot({ path: test.info().outputPath("checklist.png") });
    expect(await misfits(page)).toEqual(FITS);
    await legible(page, "ticked");
    await box("Across lists Recommended").focus();
    await page.keyboard.press("Space"); // no, not that one
    await page.keyboard.press("Enter");
    await expect(page.getByTestId(IDS.draft)).toHaveCount(1);
    await expect(page.getByTestId(IDS.input)).toHaveValue("");
    expect(alfred.sent("alfredSend")).toEqual([
      { text: "Make search work" },
      {
        ...{ request: state.request, question: state.question?.id, text: "and make it fast" },
        ticked: ["Inside a list", "In the archive"],
      },
    ]);
  });

  test(`${look}: long choices fit the smallest window, and Send takes ticks alone`, async () => {
    const page = await asked(
      look,
      CHOICES.map((choice) => `${choice}: ${LONG}`.slice(0, 120)),
    );
    const boxes = page.getByTestId(IDS.tick);
    await boxes.last().click();
    await boxes.last().scrollIntoViewIfNeeded();
    await expect(boxes.last()).toBeInViewport({ ratio: 0.99 });
    await expect(page.getByTestId(IDS.message).last()).toBeInViewport();
    expect(await misfits(page)).toEqual(FITS);
    await legible(page, "long choices");
    await page.screenshot({ path: test.info().outputPath("checklist-long.png") });
    await page.getByTestId(IDS.send).click();
    await expect(page.getByTestId(IDS.draft)).toHaveCount(1);
    expect(alfred.sent("alfredSend").at(-1)).toMatchObject({
      ...{ text: "", ticked: [expect.stringMatching(/^In what is deleted/)] },
    });
  });
}
