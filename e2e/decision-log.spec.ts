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

/** Stops #21's run once it is held there, its outbox written: it waits for a yes again. */
async function stop(s: Shown): Promise<void> {
  await expect.poll(async () => (await s.w.pids()).length, { timeout: 40_000 }).toBe(2);
  await s.action("stop").click();
  await expect(s.cardIn("needs_yes", 21)).toContainText("You stopped it", { timeout: 30_000 });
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
    await s.w.plan({ 21: ["denied", "slow", "denied", "denied"] });
    await s.select(21);
    await expect(s.by(IDS.openDecisions).or(s.by(IDS.noDecisions))).toHaveCount(0); // no run yet

    await s.action("approve").click();
    await stop(s); // its second try, which started by itself
    const none = s.by(IDS.noDecisions);
    await expect(none).toHaveText("No decision log. The run left none.");
    await none.scrollIntoViewIfNeeded();
    await expect(none).toBeInViewport({ ratio: 0.99 });
    await readable(s, "no-decision-log");

    await leave(s);
    await s.action("approve").click();
    await expect(s.by(IDS.because)).toContainText("It failed twice", { timeout: 90_000 });
    const button = s.by(IDS.openDecisions);
    // In the middle: more is said above it by now, and "if needed" leaves its edge just past the list's.
    await button.evaluate((one) => one.scrollIntoView({ block: "center" }));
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
    await expect(s.panel("decisions").getByText("The run left none.").last()).toBeInViewport();
    await s.page.keyboard.press("Escape");
    await expect(button).toBeFocused();
  });
}

test("a ticket closed on GitHub with its log open gives way to the next one's log", async ({
  open,
}) => {
  test.setTimeout(120_000);
  const s = await open({ look: "midnight", issues: TICKETS, reviews: false });
  await s.w.plan({ 21: ["slow"] });
  await s.select(21);
  await leave(s);
  await s.action("approve").click();
  await stop(s); // so it leaves once its issue closes
  await s.by(IDS.openDecisions).click();
  const panel = s.panel("decisions");
  await expect(panel.locator(s.by(IDS.decision))).toHaveCount(12);
  await s.issues(...TICKETS.slice(1));
  // As the window checks GitHub by itself, every two minutes.
  for (const step of [ROUTES.conductorSync, ROUTES.conductorRoute]) await s.engine(step);
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText(/^#2[23] decision log$/, {
    timeout: 20_000,
  });
  await expect(panel).toContainText("No run has left a decision log yet.");
  await expect(panel.locator(s.by(IDS.decision))).toHaveCount(0);
});
