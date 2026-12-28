// A ticket that waits for another says so in every look, then starts by itself once that one has
// merged; one that never could start comes back to the user with why.
import { DOCS_TICKET, type RunIssue } from "../test-support/worker-fake.ts";
import { BODY, expect, IDS, LOOKS, REPO, test } from "./window.ts";

const ticket = (number: number, title: string, waits: string): RunIssue => ({
  ...{ number, title, labels: DOCS_TICKET, state: "OPEN", createdAt: "2026-12-01T00:00:00Z" },
  body: `${BODY}\n### Waits for\n${waits}\n`,
});
const ISSUES = [
  ticket(21, "Say what the app does", `https://github.com/${REPO}/issues/22`),
  ticket(22, "Name the app", "none"),
  ticket(23, "Draw the app", "#23"),
];

for (const look of LOOKS) {
  test(`${look}: a ticket says what it waits for, and starts by itself after it`, async ({
    open,
  }) => {
    test.setTimeout(120_000);
    const s = await open({ look, issues: ISSUES, reviews: false });
    await s.w.plan({ 21: ["held-pr"] });
    for (const number of [21, 23]) {
      await s.select(number);
      await s.action("approve").click();
      await expect(s.by(IDS.note)).toContainText("Approved");
    }
    await expect(s.by(IDS.because)).toContainText("waits for itself", { timeout: 40_000 });
    await expect(s.cardIn("needs_yes", 23)).toContainText("Stopped");
    await s.shoot("waits-for-itself");

    await s.select(21);
    await expect(s.cardIn("working", 21)).toContainText("Waiting for a ticket");
    await expect(s.by(IDS.because)).toContainText("Waiting for #22; it starts by itself");
    await s.shoot("waits-for");
    expect(await s.w.calls()).toEqual([]);

    s.store((store) => {
      for (const state of ["approved", "running", "in_review", "merged"] as const)
        store.setState(REPO, 22, state, new Date());
    });
    await expect(s.by(IDS.latest)).toContainText("working on #21", { timeout: 40_000 });
    expect(await s.w.calls()).toHaveLength(1);
  });
}
