// One talk with Alfred by hand, in every look: a ticket sent back and left alone, then a new request
// up to its ticket. Nothing typed is lost, no ticket is changed by accident, and each next step is at
// hand. The same fake Alfred as alfred.spec.ts; pictures go to ISTACK_PROOF_DIR when it is set.
import { join, resolve } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { IDS } from "../app/src/window/view.ts";
import { LOOKS } from "../engine/src/api.ts";
import { alfredWorld, draft } from "../test-support/alfred-bridge-fake.ts";
import { issue } from "../test-support/github-fake.ts";
import { DOCS_TICKET } from "../test-support/worker-fake.ts";
import { engineEntry, launchApp } from "./build.ts";
import { FITS, legible, misfits } from "./checks.ts";

type World = Awaited<ReturnType<typeof alfredWorld>>;
let ends: (() => Promise<unknown>)[] = [];
test.afterEach(async () => {
  for (const end of ends.reverse()) await end();
  ends = [];
});

const TITLES = ["Fix a typo in the README", "Say what the app does", "Show the total"];

/** The app in `look` at its smallest, with #21 and on waiting for a yes. */
async function start(
  look: string,
): Promise<{ world: World; page: Page; app: ElectronApplication }> {
  const tickets = TITLES.map((title, i) => issue(21 + i, DOCS_TICKET, { title }));
  const world = await alfredWorld(tickets, `look=${look}\n`, engineEntry);
  ends.push(() => world.close());
  const app = await launchApp({ ...world.env, ISTACK_NO_FOCUS: "1" });
  ends.push(() => app.close());
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.setContentSize(1100, 720),
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator(`[data-ticket$="#23"]`).first()).toBeVisible({ timeout: 20_000 });
  return { world, page, app };
}

for (const look of LOOKS) {
  test(`${look}: a ticket left alone after Send back, then a request up to its ticket`, async () => {
    const { world, page } = await start(look);
    const by = (id: string, more = "") => page.locator(`[data-testid="${id}"]${more}`);
    const input = by(IDS.input);
    const action = (name: string) => by(IDS.action, `[data-action="${name}"]`);
    const shown = (n: number) =>
      expect(by(IDS.ticket)).toHaveAttribute("data-ticket", `${world.repo}#${n}`);
    const picture = async (name: string) => {
      expect(await misfits(page), name).toEqual(FITS);
      await legible(page, name);
      const file = `${look}-${name}.png`;
      const proof = process.env.ISTACK_PROOF_DIR;
      await page.screenshot({
        path: proof ? join(resolve(proof), file) : test.info().outputPath(file),
      });
    };

    await by(IDS.card, `[data-ticket$="#21"]`).click();
    await action("sendBack").click();
    await expect(by(IDS.changing)).toContainText("Changing #21");
    await page.keyboard.type("add a dark theme");
    await expect(by(IDS.changing)).toBeInViewport({ ratio: 1 });
    await picture("changing");
    await by(IDS.leaveChange).click();
    await expect(by(IDS.changing)).toHaveCount(0);
    await expect(by(IDS.panel)).toHaveCount(0);
    await expect(action("approve")).toBeEnabled({ timeout: 10_000 }); // as it was
    await shown(21);
    await page.keyboard.type(", please"); // the caret is back in the bar
    await expect(input).toHaveValue("add a dark theme, please");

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
    await picture("filed");
    await by(IDS.openAlfred).click();
    await by(IDS.filedTicket, `[data-id="25"]`).click();
    await expect(by(IDS.panel)).toHaveCount(0);
    await shown(25);
  });
}
