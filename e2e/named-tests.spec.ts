// The existing tests a ticket changes are on show where the user says yes to it, in every look: on the
// waiting ticket, as its issue has them now, and on Alfred's drafts.
import type { ElectronApplication, Page } from "@playwright/test";
import { alfredWorld, draft } from "../test-support/alfred-bridge-fake.ts";
import { issue } from "../test-support/github-fake.ts";
import { DOCS_TICKET } from "../test-support/worker-fake.ts";
import { engineEntry, launchApp } from "./build.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { BODY, expect, IDS, LOOKS, test } from "./window.ts";

const LONG = `engine/test/${"a-very-long-name-".repeat(9)}for-one.test.ts`;
const TESTS = [
  { path: "e2e/title.spec.ts", why: "the title ends with a number now" },
  { path: LONG, why: `the same, and ${"it says it once more, ".repeat(6)}then stops` },
];
const LINE = `**Changes tests:** ${TESTS.map(({ path, why }) => `\`${path}\`: ${why}`).join("; ")}`;
const ticket = (number: number, title: string, line: string) => ({
  ...issue(number, DOCS_TICKET, { title }),
  body: `${BODY}\n### Risk reason\nDocs. Can be undone.\n${line}\n`,
});

/** The window at its smallest, with nothing moving. */
async function small(app: ElectronApplication, page: Page): Promise<void> {
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.setContentSize(1100, 720),
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
}

/** At the smallest size it fits and reads. */
async function fitsAndReads(page: Page, where: string): Promise<void> {
  expect(await misfits(page), where).toEqual(FITS);
  await legible(page, where);
}

for (const look of LOOKS) {
  test.describe(look, () => {
    test("a waiting ticket shows each test it changes and why, or that they can't be read", async ({
      open,
    }) => {
      const issues = [
        ticket(21, "Count in the title", LINE),
        ticket(22, "Count in the menu", LINE.replace("; ", ", ")),
        ticket(23, "Fix a typo", ""),
      ];
      const s = await open({ look, issues });
      await small(s.app, s.page);
      await s.select(21);
      await expect(s.action("approve")).toBeVisible();
      await expect(s.by(IDS.test)).toHaveText(TESTS.map(({ path, why }) => `${path}: ${why}`));
      await s.shoot("named-tests");
      await s.by(IDS.test).last().scrollIntoViewIfNeeded();
      await expect(s.by(IDS.test).last()).toBeInViewport({ ratio: 0.9 });
      await fitsAndReads(s.page, "a ticket");

      await s.select(22);
      await expect(s.by(IDS.test)).toHaveCount(0);
      await expect(s.by(IDS.testsWarning)).toContainText("your yes okays none of them");
      await s.by(IDS.testsWarning).scrollIntoViewIfNeeded();
      await fitsAndReads(s.page, "a line that can't be read");
      await s.shoot("named-tests-unread");

      await s.select(23);
      await expect(s.by(IDS.done)).toHaveCount(2);
      await expect(s.by(IDS.testsWarning)).toHaveCount(0);
      await expect(s.by(IDS.ticket)).not.toContainText("Tests it changes");
    });

    test("Alfred's draft shows them before it is filed", async () => {
      const world = await alfredWorld([], `look=${look}\n`, engineEntry);
      const app = await launchApp({ ...world.env, ISTACK_NO_FOCUS: "1" });
      try {
        const page = await app.firstWindow();
        await small(app, page);
        await expect(page.getByTestId(IDS.window)).toBeVisible({ timeout: 20_000 });
        world.alfred.replies = [{ drafts: [draft("Count in the title", { tests: TESTS })] }];
        await page.getByTestId(IDS.input).fill("Count in the title");
        await page.getByTestId(IDS.input).press("Enter");
        await expect(page.getByTestId(IDS.file)).toBeEnabled();
        const shown = page.getByTestId(IDS.draft).getByTestId(IDS.test);
        await expect(shown).toHaveText(TESTS.map(({ path, why }) => `${path}: ${why}`));
        await shown.last().scrollIntoViewIfNeeded();
        await fitsAndReads(page, "a draft");
        await page.screenshot({ path: test.info().outputPath(`${look}-draft-tests.png`) });
      } finally {
        await app.close();
        await world.close();
      }
    });
  });
}
