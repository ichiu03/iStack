// What the user sees of checks, in every look: each line a finished change makes to them, with its
// agent's words, and which one is switched off on GitHub, since when, and that merging waits for it.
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

const LONG = `@@ -1,20 +0,0 @@\n${Array.from({ length: 20 }, (_, i) => `-line ${i}`).join("\n")}`;

for (const look of LOOKS) {
  test(`${look}: a changed check and one that is switched off are told, and merging waits`, async ({
    open,
  }) => {
    const green = greenWorld(REPO);
    const said = `## Test changes
${WHY}
`;
    const body = green.pr.body.replace("#7", "#32").replace(/## Test changes[^#]*/, said);
    const world = {
      ...{ ...green, pr: { ...green.pr, number: 132, body, closes: [`${REPO}#32`] } },
      issues: [{ number: 32, title: "Let the cases be a table", body: BODY }],
      changed: [
        { status: "modified", filename: "biome.json", patch: PATCH },
        { status: "removed", filename: "e2e/long.spec.ts", patch: LONG },
      ],
    };
    const s = await open({
      look,
      issues: [{ ...issue(32, LABELS), body: BODY }],
      seed: seedReady(REPO, 32, HEAD, "Let the cases be a table"),
      before: (shown) => shown.proof({ ...world, switches: { required: ["check"] } }),
    });
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await s.select(32);
    const changed = s.by(IDS.checks);
    await expect(changed.locator(".checks-file").first().locator("pre")).toHaveText([
      ...['      "suspicious": {', '        "noVar": "error"', '        "noVar": "off"'],
      "      }",
    ]);
    await expect(changed).toContainText(`as of commit ${HEAD.slice(0, 7)}.`);
    await s.by(IDS.checksLink).click();
    await expect.poll(s.opened).toEqual([`https://github.com/${REPO}/pull/132/files`]);
    const [config, long] = [s.by(IDS.checksFile).first(), s.by(IDS.checksFile).last()];
    await expect(s.by(IDS.checksFile)).toHaveCount(2);
    await expect(config).toContainText("biome.json");
    await expect(s.by(IDS.checksSays)).toContainText("“biome.json: the rule flags every table");
    await expect(long).toContainText("e2e/long.spec.ts");
    await expect(long.locator("pre")).toBeHidden();
    await long.getByText("Show its 20 changed lines").click();
    await expect(long.locator("pre")).toBeVisible();
    await expect(long.locator("pre")).toContainText("line 19");
    await expect(s.by(IDS.notice)).toHaveCount(0); // the user merges everything: nothing waits for it

    await s.toggle("auto_merge");
    const notice = s.by(IDS.notice);
    await expect(notice).toContainText("“test-guard” is no longer required on main", {
      timeout: 30_000,
    });
    await expect(notice).toContainText(
      /\(noticed [A-Z][a-z]{2} \d+.*\)\. Nothing merges by itself until it is back on\./,
    );
    await expect(notice).toContainText(
      "That is under Settings, Rules. You can still merge there yourself.",
    );
    await expect(s.by(IDS.noticeAction)).toHaveCount(0); // iStack switches nothing on for them
    await config.evaluate((one) => one.scrollIntoView({ block: "start" })); // no line half out of view
    expect(await misfits(s.page)).toEqual(FITS);
    await s.shoot("checks-off");
    await legible(s.page, "checks-off");
  });
}
