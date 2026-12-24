// A high-risk ticket in the real app: approved, planned by its agent, changed at the user's word, okayed,
// and only then built. In every look, at 1100×720.
import { issue } from "../test-support/github-fake.ts";
import { DOCS_TICKET } from "../test-support/worker-fake.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { BODY, expect, IDS, LOOKS, REPO, type Shown, test } from "./window.ts";

const labels = DOCS_TICKET.map((one) => one.replace("risk:low", "risk:high"));
const HIGH = { ...issue(31, labels, { title: "Encrypt the saved settings on disk" }), body: BODY };
const FIRST = { timeout: 60_000 };

const attempts = (s: Shown) =>
  s.store((store) => store.attempts(REPO, 31)).map(({ outcome }) => outcome);

/** Takes a picture first, so one that doesn't fit shows how. */
async function readable(s: Shown, where: string) {
  await s.shoot(where);
  await legible(s.page, where);
  expect(await misfits(s.page), where).toEqual(FITS);
}

for (const look of LOOKS) {
  test(`${look}: a high-risk ticket is planned, changed, okayed and then built`, async ({
    open,
  }) => {
    test.setTimeout(180_000);
    const s = await open({ look, issues: [HIGH], reviews: false });
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await s.select(31);
    await expect(s.by(IDS.planSays)).toHaveText(
      "This is high risk. Nothing is built before you okay a plan.",
    );
    await readable(s, "plan-first");
    await s.action("approve").click();
    await expect(s.by(IDS.note)).toContainText("Approved. Its plan starts in");

    const okay = s.action("approve");
    await expect(okay).toContainText("Okay the plan", FIRST);
    await expect(s.cardIn("needs_yes", 31)).toContainText("Plan ready");
    await expect(s.by(IDS.planPart)).toHaveCount(3);
    await expect(s.option(IDS.planPart, "breaks")).toContainText(
      "A file from before can't be read any more. You would notice at once.",
    );
    const plan = s.by(IDS.plan);
    for (const kept of ["octocat", "/Users", "engine/src", "**", "<b>"]) {
      await expect(plan).not.toContainText(kept);
    }
    expect(attempts(s)).toEqual(["planned"]);
    await readable(s, "plan-waits");

    const box = plan.getByRole("textbox", { name: "What to change in the plan" });
    const send = plan.getByRole("button", { name: "Ask for this change" });
    await expect(send).toBeDisabled();
    await box.click();
    await s.page.keyboard.type("Ask me as you go, and keep a copy."); // A and S are letters here
    await expect(box).toHaveValue("Ask me as you go, and keep a copy.");
    await send.scrollIntoViewIfNeeded();
    await readable(s, "plan-change");
    await s.page.keyboard.press("Tab");
    await s.page.keyboard.press("Enter");
    await expect(s.by(IDS.note)).toContainText("Your change is kept. A new plan starts in");
    await expect(s.by(IDS.planAsked)).toHaveText("You asked: Ask me as you go, and keep a copy.");

    await expect(okay).toContainText("Okay the plan", FIRST);
    expect(attempts(s)).toEqual(["planned", "planned"]);
    await expect(box).toHaveValue("");
    await okay.click();
    await expect(s.by(IDS.planSays)).toContainText("You okayed this plan.");
    await expect(s.action("openPr")).toBeVisible(FIRST);
    await expect(plan).toHaveCount(0); // it is built
    expect(attempts(s)).toEqual(["planned", "planned", "pr"]);
  });
}
