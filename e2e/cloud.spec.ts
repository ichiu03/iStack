// The window with the cloud switched on: a card says "Cloud" or "Mac" and where its run is, in every
// look, a ticket GitHub won't run says once that it runs here after all, and a Stop says how far it got.
import { rm, writeFile } from "node:fs/promises";
import { busyFile, deafFile, hubRuns } from "../test-support/cloud-github.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { approve, hubOf, ISSUES, pretend, SOON } from "./cloud-hub.ts";
import { expect, IDS, LOOKS, REPO, type Shown, test } from "./window.ts";

const place = (s: Shown, category: string, n: number) =>
  s.cardIn(category, n).locator(`[data-testid="${IDS.cardPlace}"]`);

for (const look of LOOKS) {
  test(`${look}: a card says where its run is, from GitHub's queue to its pull request`, async ({
    open,
  }) => {
    test.setTimeout(240_000);
    const s = await open({
      look,
      issues: ISSUES,
      reviews: false,
      before: (s) => pretend(s, `look=${look}\n`),
    });
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await writeFile(busyFile(hubOf(s)), "");

    await s.by(IDS.openSettings).click();
    const cloud = s.option(IDS.toggle, "cloud");
    await expect(cloud).toHaveAttribute("aria-checked", "false");
    await expect(s.panel("settings")).toContainText("Every ticket runs on this Mac");
    await cloud.click();
    await expect(cloud).toHaveAttribute("aria-checked", "true");
    await expect(s.panel("settings")).toContainText(
      "A run in the cloud ends at 180 minutes or $37.50",
    );
    await s.shoot("cloud-setting");
    await s.page.keyboard.press("Escape");

    await approve(s, 22);
    await approve(s, 21);
    await expect(place(s, "working", 22)).toHaveText("Mac", SOON);
    await expect(place(s, "working", 21)).toHaveText("Cloud", SOON);
    await expect(s.cardIn("working", 21)).toContainText("Waiting for GitHub");
    await expect(s.by(IDS.place)).toHaveText("In the cloud, on GitHub's machines");
    await expect(s.by(IDS.spent)).toContainText("counts as $37.50, its whole budget");
    expect(await misfits(s.page)).toEqual(FITS);
    await legible(s.page, "cloud-waiting");
    await s.shoot("cloud-waiting");

    await rm(busyFile(hubOf(s)));
    await expect(s.cardIn("working", 21)).toContainText("Running on GitHub", SOON);
    await s.shoot("cloud-running");

    await writeFile(s.file("go"), "");
    await expect(s.cardIn("working", 21)).toContainText("In review", SOON);
    await expect(place(s, "working", 21)).toHaveText("Cloud");
    await s.shoot("cloud-finished");
    expect(hubRuns(hubOf(s))).toHaveLength(1);
  });

  test(`${look}: a ticket GitHub won't run says that it runs on the Mac, and why`, async ({
    open,
  }) => {
    test.setTimeout(120_000);
    const before = async (s: Shown) => {
      await pretend(s, `look=${look}\ncloud=on\n`);
      await writeFile(s.file("hub/off"), "");
    };
    const s = await open({ look, issues: ISSUES, reviews: false, before });
    await approve(s, 21);
    await expect(place(s, "working", 21)).toHaveText("Mac", SOON);
    await expect(s.by(IDS.place)).toHaveText(
      "On this Mac, because GitHub said no: it has no such workflow or run, or none this login may use.",
    );
    await s.shoot("cloud-refused");
    expect(s.store((store) => store.attempts(REPO, 21))).toHaveLength(1);
  });

  test(`${look}: a Stop that GitHub doesn't hear yet says so, and goes on being asked for`, async ({
    open,
  }) => {
    test.setTimeout(180_000);
    const before = (s: Shown) => pretend(s, `look=${look}\ncloud=on\n`);
    const s = await open({ look, issues: ISSUES, reviews: false, before });
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await approve(s, 21);
    await expect(s.cardIn("working", 21)).toContainText("Running on GitHub", SOON);
    await writeFile(deafFile(hubOf(s)), "");
    await s.action("stop").click();
    await expect(s.cardIn("working", 21)).toContainText("Stopping: iStack keeps asking GitHub");
    await expect(s.action("stop")).toHaveCount(0);
    expect(await misfits(s.page)).toEqual(FITS);
    // Slower than any look's: what is measured is the colour a card rests at, not one on its way there.
    await s.page.getByTestId(IDS.card).evaluateAll((cards) => {
      for (const card of cards as HTMLElement[]) {
        card.style.setProperty("transition", "color 5s", "important");
      }
    });
    await legible(s.page, "cloud-stopping");
    await s.shoot("cloud-stopping");
    await rm(deafFile(hubOf(s)));
    await expect(s.by(IDS.because)).toContainText("You stopped it.", SOON);
    expect(hubRuns(hubOf(s))).toMatchObject([{ conclusion: "cancelled" }]);
  });
}
