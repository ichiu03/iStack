// What the user sees of checks, in every look: which one a finished change loosens, with its agent's
// words, and which one is switched off on GitHub, since when, and that merging waits for it.
import { issue } from "../test-support/github-fake.ts";
import { greenWorld, HEAD } from "../test-support/pr-fake.ts";
import { seedReady } from "../test-support/window-seed.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { BODY, expect, IDS, LOOKS, REPO, test } from "./window.ts";

const LABELS = ["status:triage", "type:docs", "risk:low", "complexity:low", "size:S"];
const WHY = "- biome.json: the rule flags every table of cases, so it is off for now.";
const PATCH = `@@ -10,3 +10,3 @@
       "suspicious": {
-        "noVar": "error"
+        "noVar": "off"
       }`;

for (const look of LOOKS) {
  test(`${look}: a loosened check and one that is switched off are told, and merging waits`, async ({
    open,
  }) => {
    const green = greenWorld(REPO);
    const body = `${green.pr.body.replace(/^## Test changes[^#]*/m, "")}\n\n## Test changes\n${WHY}\n`;
    const world = {
      ...{ ...green, pr: { ...green.pr, number: 132, body } },
      changed: [{ status: "modified", filename: "biome.json", patch: PATCH }],
    };
    const s = await open({
      look,
      issues: [{ ...issue(32, LABELS), body: BODY }],
      seed: seedReady(REPO, 32, HEAD, "Let the cases be a table"),
      before: (shown) => shown.proof({ ...world, switches: { required: ["check"] } }),
    });
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await s.select(32);
    const loosened = s.by(IDS.loosened);
    await expect(loosened).toContainText("Before: “error”");
    await expect(loosened).toContainText("After: “off”");
    await expect(s.by(IDS.loosenedCheck)).toHaveCount(1);
    await expect(s.by(IDS.loosenedCheck)).toContainText("biome.json");
    await expect(s.by(IDS.loosenedSays)).toContainText("“biome.json: the rule flags every table");
    await expect(s.by(IDS.notice)).toHaveCount(0); // the user merges everything: nothing waits for it

    await s.by(IDS.openSettings).click();
    await s.option(IDS.toggle, "auto_merge").click();
    await s.page.keyboard.press("Escape");
    const notice = s.by(IDS.notice);
    await expect(notice).toContainText("“test-guard” is no longer required on main", {
      timeout: 30_000,
    });
    await expect(notice).toContainText(
      /\(noticed [A-Z][a-z]{2} \d+.*\)\. Merging waits until it is/,
    );
    await expect(s.by(IDS.noticeAction)).toHaveCount(0); // iStack switches nothing on for them
    await loosened.scrollIntoViewIfNeeded();
    expect(await misfits(s.page)).toEqual(FITS);
    await legible(s.page, "checks-off");
    await s.shoot("checks-off");

    // Back on at GitHub: the window says no more of it.
    await s.proof(world);
    await expect(notice).toHaveCount(0, { timeout: 90_000 });
  });
}
