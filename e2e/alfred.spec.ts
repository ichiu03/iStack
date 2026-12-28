// Alfred in the window's bar, in every look: from what the user says to tickets on GitHub, a
// question, Cancel, and a ticket sent back. A fake Alfred (test-support/alfred-bridge-fake.ts)
// answers in front of a real engine on a fake GitHub, in a temp world: never ~/.istack, claude or
// gh. Everything is found by the test ids each look must carry (IDS), never by a look's own words.
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { IDS } from "../app/src/window/view.ts";
import { LOOKS } from "../engine/src/api.ts";
import { alfredWorld, draft } from "../test-support/alfred-bridge-fake.ts";
import { issue } from "../test-support/github-fake.ts";
import { DOCS_TICKET } from "../test-support/worker-fake.ts";
import { engineEntry, launchApp } from "./build.ts";
import { FITS, lastYes, legible, misfits, moving } from "./checks.ts";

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
  world = await alfredWorld([waiting], `look=${look}\n`, engineEntry);
  app = await launchApp({ ...world.env, ISTACK_NO_FOCUS: "1" });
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

  test(`${look}: his panel fits the smallest window and reads, whatever he is at`, async () => {
    const page = await open(look);
    await app?.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setContentSize(1100, 720),
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    world.alfred.state = { ...world.alfred.state, public_repo: true };
    const fitsAndReads = async (where: string) => {
      expect(await misfits(page), where).toEqual(FITS);
      await legible(page, where);
    };
    const lines = "It could be either.\n\n- Inside a list\n- Across lists";

    await say(page, "Search is slow"); // with no reply planned, he keeps thinking
    await expect(messages(page)).toHaveCount(1);
    await expect(page.getByTestId(IDS.cancel)).toBeEnabled();
    expect(await moving(page)).toEqual([]);
    await fitsAndReads("thinking");

    world.alfred.replies = [{ ask: lines, choices: ["Search inside a list", "Search all lists"] }];
    await world.alfred.step();
    await expect(page.getByTestId(IDS.answer)).toHaveCount(2);
    expect(await messages(page).filter({ hasText: "either" }).innerText()).toContain(lines);
    await fitsAndReads("asking");

    const long = Array.from({ length: 6 }, (_, i) => ({
      ...{ id: `C${i}`, text: `Searching a list of ${i + 5},000 items answers as people type` },
      check: "a benchmark on the slowest Mac we support",
    }));
    const drafted = [1, 2, 3, 4].map((n) =>
      draft(`Make search number ${n} fast, on lists of any length and on the slowest Mac`, {
        ...{ reasoning: `${lines}\n\n${"People wait seconds for each letter. ".repeat(6)}` },
        done: long,
      }),
    );
    world.alfred.replies = [{ drafts: drafted }];
    await page.getByTestId(IDS.answer).first().click();
    await expect(drafts(page)).toHaveCount(4);
    expect(await drafts(page).first().innerText()).toContain(lines);
    for (const id of [IDS.publicNote, IDS.file, IDS.cancel])
      await expect(page.getByTestId(id)).toBeInViewport({ ratio: 0.99 });
    await fitsAndReads("drafted");
    await page.screenshot({ path: test.info().outputPath("long-drafts.png") });

    world.alfred.replies = [{ fail: "Alfred stopped at his time limit of 10 minutes." }];
    await say(page, "Make them shorter");
    await expect(page.getByTestId(IDS.alfredError)).toBeInViewport({ ratio: 0.99 });
    await fitsAndReads("failed");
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
    await expect(page.getByTestId(IDS.file)).toHaveText("Yes to 2 of 2");
    await lastYes(page.getByTestId(IDS.file), () => world.alfred.sent("alfredFile"));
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
    await expect(page.getByTestId(IDS.panel)).toHaveCount(0);
    await expect(needsYes(page, 21)).toContainText("Fix typos in all the docs", {
      timeout: 20_000,
    });
    await expect(page.getByTestId(IDS.goal)).toContainText(goal);
    await expect(needsYes(page, 21)).toBeFocused();
    // A works once no key was pressed for a second, so it may take more than one press, well apart.
    const approved = page.getByTestId(IDS.note).filter({ hasText: "Approved" });
    await expect(async () => {
      await page.keyboard.press("a");
      await expect(approved).toBeVisible({ timeout: 500 });
    }).toPass({ timeout: 10_000, intervals: [1_000] });
  });
}
