// What a run decided is read from its ticket, for one that failed too, and a ticket whose run left no
// log says so. A real engine and a fake claude, in every look, at 1100×720.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ROUTES } from "../engine/src/api.ts";
import { PSTACK } from "../engine/src/conductor/playbooks.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { expect, IDS, LOOKS, type Shown, TICKETS, test } from "./window.ts";

const TEMPLATE = "skills/show-me-your-work/references/decision-log-template.tsv";
const DECISIONS = [
  ["plan", "Say it in one line", "The README opens with a list now", "README.md:1", ""],
  [
    "build",
    "Keep the old heading",
    "Two pages link to it",
    "docs/a.md:12",
    "Both links still work",
  ],
  ["check", "Stop here", "The page can't be fetched from here", "It was refused", "Not done"],
];

/** Has the next runs leave this log. */
async function leave(s: Shown): Promise<void> {
  const box = s.file("plan.json.outbox");
  await mkdir(box);
  const rows = Array.from({ length: 12 }, (_, i) => {
    const at = new Date(Date.UTC(2026, 11, 21, 9, i)).toISOString();
    return `${[at, ...(DECISIONS[i % 3] ?? [])].join("\t")}\n`;
  });
  const header = await readFile(join(PSTACK, TEMPLATE), "utf8");
  await writeFile(join(box, "decisions.tsv"), header + rows.join(""));
}

/** Approves #21 and waits until its run has failed `times`. */
async function fail(s: Shown, times: string): Promise<void> {
  await s.action("approve").click();
  await expect(s.by(IDS.because)).toContainText(times, { timeout: 40_000 });
}

async function readable(s: Shown, where: string): Promise<void> {
  expect(await misfits(s.page), where).toEqual(FITS);
  await legible(s.page, where);
  await s.shoot(where);
}

for (const look of LOOKS) {
  test(`${look}: a failed run's decisions are read from its ticket, or it says there are none`, async ({
    open,
  }) => {
    test.setTimeout(120_000);
    const s = await open({ look, issues: TICKETS, reviews: false });
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await s.w.plan({ 21: ["denied", "denied"] });
    await s.select(21);
    await expect(s.by(IDS.openDecisions).or(s.by(IDS.noDecisions))).toHaveCount(0); // no run yet

    await fail(s, "Failed once");
    const none = s.by(IDS.noDecisions);
    await expect(none).toHaveText("No decision log. The run left none.");
    await none.scrollIntoViewIfNeeded();
    await expect(none).toBeInViewport({ ratio: 0.99 });
    await readable(s, "no-decision-log");

    await leave(s);
    await fail(s, "It failed twice");
    const button = s.by(IDS.openDecisions);
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeInViewport({ ratio: 0.99 });
    await readable(s, "decision-log-button");
    await button.click();
    const rows = s.panel("decisions").locator(s.by(IDS.decision));
    await expect(rows).toHaveCount(12);
    await expect(rows.first()).toBeInViewport({ ratio: 0.99 }); // it opens at the start
    for (const says of ["Keep the old heading", "Two pages link to it", "docs/a.md:12"])
      await expect(rows.nth(1)).toContainText(says);
    await readable(s, "decision-log");
    await s.by(IDS.decisions).focus();
    await s.page.keyboard.press("End");
    await expect(s.panel("decisions")).toContainText("Run 1");
    await expect(s.panel("decisions").getByText("The run left none.")).toBeInViewport();
    await s.page.keyboard.press("Escape");
    await expect(button).toBeFocused();

    // Closed on GitHub with its log open: another ticket takes its place, and its own log with it.
    await button.click();
    await expect(rows).toHaveCount(12);
    await s.issues(...TICKETS.slice(1));
    await s.engine(ROUTES.conductorSync);
    const title = s.panel("decisions").getByText(/^#2[23] decision log$/);
    await expect(title).toBeVisible({ timeout: 20_000 });
    await expect(rows).toHaveCount(0);
  });
}
