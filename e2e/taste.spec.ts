// A question of taste in the real app: its agent finishes with an answer of its own, the user picks
// another, and the same pull request changes; on shipped work the pick is a draft for a new ticket.
// In every look, at 1100×720.
import { writeFile } from "node:fs/promises";
import { issue } from "../test-support/github-fake.ts";
import { TASTE } from "../test-support/taste-file.ts";
import { seedReady, seedShipped } from "../test-support/window-seed.ts";
import { DOCS_TICKET } from "../test-support/worker-fake.ts";
import { readable } from "./readable.ts";
import { BODY, expect, IDS, LOOKS, REPO, type Shown, test } from "./window.ts";

const TICKET = { ...issue(31, DOCS_TICKET, { title: "Give Save a button" }), body: BODY };
const LONG = { timeout: 60_000 };

/** The questions in sight, whole and readable. */
async function seen(s: Shown, where: string) {
  await s.by(IDS.taste).scrollIntoViewIfNeeded();
  await readable(s, where);
}

for (const look of LOOKS) {
  test(`${look}: finished work asks a question of taste, and changes to what the user picks`, async ({
    open,
  }) => {
    test.setTimeout(150_000);
    const s = await open({
      ...{ look, issues: [TICKET], reviews: false },
      async before({ w }) {
        await w.plan({ 31: ["taste-pr"] });
        await writeFile(`${w.prsFile}.view`, ""); // GitHub says that its PR is open
      },
    });
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await s.select(31);
    await s.action("approve").click();
    await expect(s.action("openPr")).toBeVisible(LONG); // it finished: nothing waited
    const taste = s.by(IDS.taste);
    await expect(taste).toContainText(TASTE.question);
    await expect(s.by(IDS.tasteNow)).toContainText("Blue");
    for (const kept of ["octocat", "src/", "**", "<b>"])
      await expect(taste).not.toContainText(kept);
    await seen(s, "taste");

    await taste.getByRole("button", { name: "Green" }).focus();
    await s.page.keyboard.press("Enter");
    await expect(s.by(IDS.note)).toContainText("Your pick is kept. The change starts in");
    await expect(s.by(IDS.tasteNext)).toContainText("Green");
    await seen(s, "taste-picked");
    await s.page.keyboard.press("z");
    await expect(s.action("openPr")).toBeVisible();
    await expect(s.by(IDS.tasteNow)).toContainText("Blue");
    await expect(s.by(IDS.tasteNext)).toHaveCount(0);

    await taste.getByRole("button", { name: "Red" }).click();
    await expect(s.by(IDS.tasteNow)).toContainText("Red", LONG);
    await expect(s.by(IDS.tasteNow)).toContainText("Your pick");
    await expect(s.action("openPr")).toBeVisible();
    const runs = s.store((store) => store.attempts(REPO, 31));
    expect(runs.map(({ outcome, pr }) => [outcome, pr])).toEqual([
      ["pr", runs[0]?.pr],
      ["pr", runs[0]?.pr],
    ]);
  });

  test(`${look}: a pick that couldn't be made waits for the user, who may keep it as it is`, async ({
    open,
  }) => {
    const key = { repo: REPO, number: 33 };
    const s = await open({
      ...{ look, reviews: false },
      seed(store, dir) {
        seedReady(REPO, 33, "a".repeat(40), "Give Save a button")(store, dir);
        store.keepTastes({ ...key, attempt: 1 }, [TASTE]);
        store.setOthers(key, true);
        const [one] = store.tastes(REPO, 33);
        if (one) store.pickTaste(key, one, 1, "queued");
        store.missTastes(key, "Its agent says: “There is no green here.”");
      },
    });
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await expect(s.cardIn("needs_yes", 33)).toContainText("Your pick");
    await s.select(33);
    await expect(s.by(IDS.because)).toContainText(
      "It isn't merged until you pick again or keep it",
    );
    await expect(s.by(IDS.tasteNote)).toContainText("There is no green here.");
    await expect(s.by(IDS.tasteSays)).toContainText("commits iStack didn't make");
    await seen(s, "taste-missed");
    await s.action("keep").click();
    await expect(s.cardIn("needs_yes", 33)).toContainText("Ready to try"); // the user's to merge
    await expect(s.action("keep")).toHaveCount(0);
    await expect(s.by(IDS.tasteNote)).toHaveCount(0);
    await expect(s.panel("alfred")).toHaveCount(0);
    expect(s.stored(33)?.state).toBe("in_review");
  });

  test(`${look}: a pick on shipped work is a draft for a new ticket, which waits for a yes`, async ({
    open,
  }) => {
    const s = await open({
      ...{ look, reviews: false },
      seed(store, dir) {
        seedShipped(REPO, 32, "Give Save a button")(store, dir);
        store.keepTastes({ repo: REPO, number: 32, attempt: 1 }, [TASTE]);
      },
    });
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await s.select(32);
    await expect(s.by(IDS.tasteSays)).toContainText("Alfred drafts a new ticket for it");
    await s.by(IDS.openReport).click();
    const entry = s.by(IDS.reportEntry);
    await expect(entry).toContainText(`own words: “${TASTE.question}” Its pick: “Blue”`, LONG);
    await expect(entry).toContainText("Nothing waits for you here.");
    await s.shoot("taste-report");
    await entry.locator(s.by(IDS.reportButton)).first().click(); // "Show ticket #32"
    await seen(s, "taste-shipped");
    await s.by(IDS.taste).getByRole("button", { name: "Green" }).click();
    await expect(s.panel("alfred")).toBeVisible();
    await expect(s.by(IDS.draft)).toContainText('Change "Blue" to "Green"');
    await s.shoot("taste-draft");
    expect(s.stored(32)?.state).toBe("merged");
    expect(s.store((store) => store.tickets()).length).toBe(1); // nothing is filed yet
  });
}
