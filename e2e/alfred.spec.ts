// Alfred in the window's bar, in every look: from what the user says to tickets on GitHub, a
// question, Cancel, and a ticket sent back. A fake Alfred (test-support/alfred-bridge-fake.ts)
// answers in front of a real engine on a fake GitHub, in a temp world: never ~/.istack, claude or
// gh. Everything is found by the test ids each look must carry (IDS), never by a look's own words.
import { resolve } from "node:path";
import { _electron, type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { IDS } from "../app/src/window/view.ts";
import { LOOKS } from "../engine/src/api.ts";
import { alfredWorld, draft } from "../test-support/alfred-bridge-fake.ts";
import { issue } from "../test-support/github-fake.ts";
import { DOCS_TICKET } from "../test-support/worker-fake.ts";

const appRoot = resolve(import.meta.dirname, "..");
let world: Awaited<ReturnType<typeof alfredWorld>>; // unset only when it failed to start
let app: ElectronApplication | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await world?.close();
});

/** The app in `look`, with ticket #21 waiting for a yes. */
async function open(look: string): Promise<Page> {
  const body = "### Goal\n\nThe README has no typos.\n\n### Why\n\nIt reads badly.\n";
  const waiting = { ...issue(21, DOCS_TICKET, { title: "Fix a typo in the README" }), body };
  world = await alfredWorld([waiting], `look=${look}\n`);
  const env = { ...world.env, ISTACK_NO_FOCUS: "1" };
  app = await _electron.launch({ args: [appRoot, "--disable-gpu"], env });
  const page = await app.firstWindow();
  await expect(page.getByTestId(IDS.window)).toBeVisible({ timeout: 20_000 });
  await expect(needsYes(page, 21)).toBeVisible({ timeout: 20_000 });
  return page;
}

/** A ticket's card in "Needs your yes". */
const needsYes = (page: Page, number: number) =>
  page
    .locator(`[data-testid="${IDS.group}"][data-category="needs_yes"]`)
    .locator(`[data-testid="${IDS.card}"][data-ticket="${world.repo}#${number}"]`);

async function say(page: Page, text: string) {
  await page.getByTestId(IDS.input).fill(text);
  await page.getByTestId(IDS.input).press("Enter");
  await expect(page.getByTestId(IDS.input)).toHaveValue(""); // the engine took it
}

const messages = (page: Page) => page.getByTestId(IDS.message);
const drafts = (page: Page) => page.getByTestId(IDS.draft);
const status = (page: Page) => page.getByTestId(IDS.alfredStatus);
const titles = () => world.issues.map((one) => one.title);

for (const look of LOOKS) {
  test(`${look}: a clear request becomes a ticket once the user says File it`, async () => {
    const page = await open(look);
    const html = "<b>Fast</b> search"; // shown as text, never as markup
    world.alfred.replies = [{ drafts: [draft(html)] }];
    await say(page, "Make search inside a list fast");
    await expect(page.getByTestId(IDS.cancel)).toBeEnabled();
    await expect(messages(page)).toContainText(["Make search inside a list fast"]);

    await expect(drafts(page)).toHaveCount(1);
    for (const part of [html, `${html}, so it helps.`, "People asked for it.", `${html} works`]) {
      await expect(drafts(page)).toContainText(part);
    }
    expect(titles()).toEqual(["Fix a typo in the README"]); // nothing is filed yet
    await page.screenshot({ path: test.info().outputPath("drafted.png") });

    await page.getByTestId(IDS.file).dblclick();
    await expect(status(page)).toContainText("1 ticket filed: #22");
    await expect(needsYes(page, 22)).toBeVisible({ timeout: 20_000 }); // on its own
    await expect(needsYes(page, 22)).toContainText(html);
    expect(titles()).toEqual(["Fix a typo in the README", html]);
    expect(world.alfred.sent("alfredFile")).toHaveLength(1);
  });

  test(`${look}: a vague request gets one question at a time`, async () => {
    const page = await open(look);
    const choices = ["Search inside a list", "Search across lists"];
    world.alfred.replies = [
      { ask: "Which search is slow?", choices },
      { ask: "How fast should it be?" },
      { drafts: [draft("Fast search")] },
    ];
    await say(page, "Search is slow");
    await expect(messages(page)).toContainText(["Search is slow", "Which search is slow?"]);
    await expect(page.getByTestId(IDS.answer)).toHaveCount(2);
    await page.screenshot({ path: test.info().outputPath("asking.png") });
    await page.getByTestId(IDS.answer).filter({ hasText: "Search across lists" }).click();

    // An open question, as in voice mode: no buttons, so the answer is typed.
    await expect(messages(page).last()).toContainText("How fast should it be?");
    await expect(page.getByTestId(IDS.answer)).toHaveCount(0);
    await say(page, "Under 100 ms");
    await expect(drafts(page)).toHaveCount(1);
    expect(world.alfred.sent("alfredSend")).toMatchObject([
      { text: "Search is slow" },
      { text: "Search across lists", question: expect.any(String) },
      { text: "Under 100 ms", question: expect.any(String) },
    ]);
  });

  test(`${look}: Cancel drops the drafts, and nothing is filed`, async () => {
    const page = await open(look);
    world.alfred.replies = [{ drafts: [draft("Fast search")] }];
    await say(page, "Make search fast");
    await expect(page.getByTestId(IDS.file)).toBeEnabled();
    await page.getByTestId(IDS.cancel).click();
    await expect(status(page)).toContainText("Cancelled");
    await expect
      .poll(() => page.getByTestId(IDS.file).and(page.locator(":enabled")).count())
      .toBe(0);
    expect(world.alfred.sent("alfredFile")).toEqual([]);
    expect(titles()).toEqual(["Fix a typo in the README"]);
  });

  test(`${look}: a failure part-way says what was filed, and filing again does the rest`, async () => {
    const page = await open(look);
    world.alfred.replies = [{ drafts: [draft("Fast search"), draft("Fast menus")] }];
    world.alfred.refuse.add("Fast menus");
    await say(page, "Make search and menus fast");
    await page.getByTestId(IDS.file).click();
    await expect(page.getByTestId(IDS.alfredError)).toContainText("Fast menus");
    await expect(status(page)).toContainText("Filed so far: #22");
    await page.getByTestId(IDS.file).click();
    await expect(status(page)).toContainText("2 tickets filed: #22, #23");
    expect(titles()).toEqual(["Fix a typo in the README", "Fast search", "Fast menus"]);
  });

  test(`${look}: Send back asks what to change, then updates that ticket on a yes`, async () => {
    const page = await open(look);
    await needsYes(page, 21).click();
    await page.locator(`[data-testid="${IDS.action}"][data-action="sendBack"]`).click();
    await expect(messages(page)).toContainText(["What should change in #21?"]);
    const goal = "Every page of the docs has no typos.";
    const changed = draft("Fix typos in all the docs", { number: 21, goal });
    world.alfred.replies = [{ drafts: [changed] }];
    await say(page, "All the docs, not just the README");
    await expect(drafts(page)).toContainText(goal);
    expect(titles()).toEqual(["Fix a typo in the README"]); // not before the yes

    await page.getByTestId(IDS.file).click();
    await expect(status(page)).toContainText("#21 is updated");
    expect(world.issues).toHaveLength(1);
    await page.getByTestId(IDS.panelClose).click();
    await expect(needsYes(page, 21)).toContainText("Fix typos in all the docs", {
      timeout: 20_000,
    });
    await needsYes(page, 21).click();
    await expect(page.getByTestId(IDS.goal)).toContainText(goal);
  });
}
