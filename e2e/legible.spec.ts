// What the tests say of how a text reads (checks.ts, `legible`) is of the page as it was in the
// picture. A ticket that opens can still get a notice above it, which moves all its texts down: now and
// then that came between the picture and the measuring. Here it comes there every time.
import { HEAD } from "../test-support/pr-fake.ts";
import { SEEDED_AT } from "../test-support/review-seed.ts";
import { seedReady } from "../test-support/window-seed.ts";
import { legible } from "./checks.ts";
import { expect, IDS, REPO, type Setup, type Shown, test } from "./window.ts";

const seed: Setup["seed"] = (store, dir) => {
  seedReady(REPO, 33, HEAD, "Show the date on each item")(store, dir);
  store.setState(REPO, 33, "merged", SEEDED_AT);
};

const UNREAD = "Couldn't read the proof of #33";

/** The ticket on show in midnight, where a notice moves it, while its proof is read once more. */
async function reading(open: (setup: Setup) => Promise<Shown>): Promise<Shown> {
  const s = await open({ look: "midnight", seed });
  await s.page.emulateMedia({ reducedMotion: "reduce" });
  await s.select(33);
  await expect(s.by(IDS.notice)).toContainText(UNREAD); // the fake GitHub has no such pull request
  await s.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("evidence:get");
    ipcMain.handle("evidence:get", async () => {
      await new Promise((unread) => Object.assign(globalThis, { unread }));
      throw new Error("GitHub couldn't be reached.");
    });
  });
  await s.by(IDS.noticeAction).click();
  await expect(s.by(IDS.notice)).toBeHidden();
  return s;
}

/** GitHub doesn't answer after all: the page says so above the ticket. */
async function unread(s: Shown): Promise<void> {
  await s.app.evaluate(() => (globalThis as unknown as { unread: () => void }).unread());
  await expect(s.by(IDS.notice)).toContainText(UNREAD);
}

/** Does this right after each picture of the page, before what is on it can be measured. */
function afterPicture({ page }: Shown, then: (nth: number) => Promise<unknown>): void {
  const take = page.screenshot.bind(page);
  let nth = 0;
  page.screenshot = async (options) => {
    const picture = await take(options);
    nth += 1;
    await then(nth);
    return picture;
  };
}

test("a page that moves right after the picture is measured as it is then", async ({ open }) => {
  const s = await reading(open);
  afterPicture(s, async (nth) => nth === 1 && unread(s));
  await legible(s.page, "moved");
});

test("a text that is hard to read still fails on a page that moved, and only that text", async ({
  open,
}) => {
  const s = await reading(open);
  afterPicture(s, async (nth) => nth === 1 && unread(s));
  // Its colour on its own: every other text of the page is measured as it always is.
  await s.by(IDS.why).evaluate((button: HTMLElement) => button.style.setProperty("color", "#333"));
  const found = await legible(s.page, "hard to read").catch(String);
  expect(found).toContain('BUTTON.why \\"Why this model\\"');
  expect(found?.match(/"what":/g)).toHaveLength(1);
});

test("a page that never comes to rest fails, whatever was measured", async ({ open }) => {
  const s = await reading(open);
  const why = s.by(IDS.why);
  afterPicture(s, (nth) =>
    why.evaluate((button: HTMLElement, by) => {
      button.style.setProperty("translate", `${by}px`);
    }, nth % 2),
  );
  await expect(legible(s.page, "restless")).rejects.toThrow(
    /restless: the page never came to rest, last moved: BUTTON\.why at /,
  );
});
