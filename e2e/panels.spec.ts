// Settings, the results, proof and the looks (docs/plans/app-looks-v1.md: C4, C7), in every look.
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { attemptRow } from "../test-support/ledger-fixtures.ts";
import { greenWorld, HEAD } from "../test-support/pr-fake.ts";
import { seedReady } from "../test-support/window-seed.ts";
import { startWork } from "./start-work.ts";
import { BODY, expect, IDS, LOOKS, REPO, type Shown, TICKETS, test } from "./window.ts";

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const LEDGER = [
  attemptRow({ pr: 1, ticket: 1, usd: 0.8, review_minutes: 3, ended_at: daysAgo(40) }),
  attemptRow({ pr: 2, ticket: 2, usd: 3.1, review_minutes: 9, ended_at: daysAgo(10) }),
  attemptRow({ pr: 3, ticket: 3, usd: 4.25, review_minutes: 12, ended_at: daysAgo(2) }),
  attemptRow({ pr: 4, ticket: 4, usd: 1.4, review_minutes: 5, ended_at: daysAgo(1) }),
  { v: 1, kind: "outcome", recorded_at: daysAgo(0.5), pr: 4, outcome: "reverted" },
];

/** The Overall row of `pnpm ledger report` on the test's ledger: attempts, shipped, minutes, dollars, reverts. */
function overall(s: Shown, window: string): string[] {
  const cli = resolve(import.meta.dirname, "../engine/src/ledger/cli.ts");
  const out = execFileSync(process.execPath, [cli, "report", "--window", window], { env: s.env });
  const row =
    out
      .toString()
      .split("\n")
      .find((line) => /^all /i.test(line)) ?? "";
  return row.split(/ {2,}/).slice(1);
}

const settings = (s: Shown) => readFile(s.file("settings"), "utf8");

for (const look of LOOKS) {
  test.describe(look, () => {
    test("another look takes over at once, keeping the ticket and half-typed text, and survives a restart", async ({
      open,
    }) => {
      const next = LOOKS[(LOOKS.indexOf(look) + 1) % LOOKS.length] ?? look;
      const s = await open({ look, issues: TICKETS });
      await s.select(22);
      await s.by(IDS.input).fill("Make the search");
      await s.by(IDS.openSettings).click();
      await expect(s.panel("settings")).toBeVisible();
      await expect(s.by(IDS.openSettings)).toHaveAttribute("aria-expanded", "true");
      await s.option(IDS.look, next).click();
      await expect(s.by(IDS.window)).toHaveAttribute("data-look", next);
      await expect(s.page.locator("html")).toHaveAttribute("data-look", next);
      await expect(s.option(IDS.look, next)).toHaveAttribute("aria-pressed", "true");
      await expect(s.option(IDS.look, next)).toBeFocused();
      await expect(s.by(IDS.ticket)).toHaveAttribute("data-ticket", `${REPO}#22`);
      await expect(s.by(IDS.input)).toHaveValue("Make the search");
      await expect.poll(() => settings(s)).toContain(`look=${next}\n`);

      await s.close();
      await s.launch(next);
      await expect(s.by(IDS.window)).toHaveAttribute("data-look", next);
    });

    test("voice, agents and default effort save through the engine and survive a restart", async ({
      open,
    }) => {
      const s = await open({ look });
      await s.by(IDS.openSettings).click();
      const toggle = (id: string) => s.option(IDS.toggle, id);
      await expect(toggle("claude-code")).toHaveAttribute("aria-checked", "true");
      await expect(toggle("claude-code")).toHaveAccessibleName(/Claude Code/);
      await expect(toggle("devin")).toHaveAttribute("aria-checked", "false");
      await expect(toggle("voice")).toHaveAttribute("aria-checked", "false");
      await expect(s.option(IDS.defaultEffort, "medium")).toHaveAttribute("aria-pressed", "true");
      await s.shoot("settings");

      await toggle("voice").click();
      await expect(toggle("voice")).toHaveAttribute("aria-checked", "true");
      await expect(toggle("voice")).toBeEnabled();
      await toggle("codex").click();
      await expect(toggle("codex")).toHaveAttribute("aria-checked", "false");
      await expect(toggle("codex")).toBeEnabled();
      await s.option(IDS.defaultEffort, "high").click();
      await expect(s.option(IDS.defaultEffort, "high")).toHaveAttribute("aria-pressed", "true");
      expect((await settings(s)).split("\n").sort()).toEqual(
        ["", "agent.codex=off", "effort=high", `look=${look}`, "voice=on"].sort(),
      );

      await s.restart();
      await s.by(IDS.openSettings).click();
      await expect(toggle("voice")).toHaveAttribute("aria-checked", "true");
      await expect(toggle("codex")).toHaveAttribute("aria-checked", "false");
      await expect(s.option(IDS.defaultEffort, "high")).toHaveAttribute("aria-pressed", "true");
    });

    test("the results match pnpm ledger report, window by window", async ({ open }) => {
      const s = await open({ look, ledger: LEDGER });
      await s.by(IDS.openResults).click();
      await expect(s.option(IDS.resultsWindow, "30d")).toHaveAttribute("aria-pressed", "true");
      await expect(s.by(IDS.figure)).toHaveCount(4);
      await s.shoot("results");
      for (const window of ["7d", "30d", "all"]) {
        await s.option(IDS.resultsWindow, window).click();
        await expect(s.option(IDS.resultsWindow, window)).toHaveAttribute("aria-pressed", "true");
        const [, shipped = "", minutes = "", dollars = ""] = overall(s, window).map(
          (cell) => cell.split(" ")[0] ?? "",
        );
        expect(shipped).toMatch(/^\d+$/);
        await expect(s.option(IDS.figure, "shipped")).toContainText(shipped);
        await expect(s.option(IDS.figure, "cost")).toContainText(dollars);
        await expect(s.option(IDS.figure, "review")).toContainText(minutes);
      }
      await expect(s.option(IDS.figure, "undone")).toContainText("1 of 4");
    });

    test("the results say so when nothing is recorded, and when the ledger can't be read", async ({
      open,
    }) => {
      const s = await open({ look });
      await s.by(IDS.openResults).click();
      await expect(s.by(IDS.resultsEmpty)).toContainText("Nothing recorded");
      await expect(s.by(IDS.figure)).toHaveCount(0);

      const broken = await open({ look, ledger: [attemptRow(), { not: "a row" }] });
      await broken.by(IDS.openResults).click();
      await expect(broken.by(IDS.resultsEmpty)).toContainText("Ledger line 2");
      await broken.page.keyboard.press("Escape");
      await expect(broken.by(IDS.panel)).toHaveCount(0);
      await expect(broken.by(IDS.openResults)).toBeFocused();
    });

    test("a ready ticket shows each done item's proof, and what isn't proven says so", async ({
      open,
    }) => {
      const issues = [{ ...TICKETS[0], number: 32, body: BODY } as (typeof TICKETS)[number]];
      const seed = seedReady(REPO, 32, HEAD, "Say what the app does");
      const s = await open({ look, issues, seed });
      const done = s.by(IDS.done);
      await expect(s.cardIn("ready", 32)).toBeVisible();
      await s.select(32);
      // GitHub doesn't know that PR yet: the window says so, claims nothing, and offers a retry.
      await expect(s.by(IDS.notice)).toContainText("Couldn't read the proof of #32");
      await expect(done.first()).toHaveAttribute("data-proof", "unproven");
      await expect(done.first()).toContainText("Not proven");

      const world = greenWorld(REPO);
      world.pr = { ...world.pr, number: 132, closes: [`${REPO}#32`] };
      world.pr.body = world.pr.body.replace(/^- C1 .*$/m, "- C1 I checked by hand.");
      world.issues = [{ number: 32, title: "Say what the app does", body: BODY }];
      await s.proof(world);
      await s.by(IDS.noticeAction).click();
      await expect(done.nth(1)).toHaveAttribute("data-proof", "proved", { timeout: 20_000 });
      await expect(done.nth(1)).toContainText("answer.png");
      await expect(done.first()).toHaveAttribute("data-proof", "unproven");
      await expect(done.first()).toContainText("Not proven");
      await expect(s.by(IDS.notice)).toHaveCount(0);
      await s.action("openPr").click();
      await expect.poll(s.opened).toEqual([`https://github.com/${REPO}/pull/132`]);
      await s.shoot("ready");
    });

    test("Start work starts a ticket approved before", async ({ open }) => {
      const s = await open({ look, issues: TICKETS });
      await startWork(s, 21);
      expect(s.stored(21)?.state).toBe("running");
      expect(await s.w.calls()).toHaveLength(1);
      await expect(s.action("run")).toHaveCount(0);
    });

    test("a ticket's reasoning keeps its paragraphs and list", async ({ open }) => {
      const why = "New people can't tell.\n\n- One asked.\n- Two left.";
      const body = BODY.replace("New people can't tell what it is for.", why);
      const s = await open({ look, issues: [{ ...TICKETS[0], body } as (typeof TICKETS)[number]] });
      await s.select(21);
      expect(await s.by(IDS.reasoning).innerText()).toBe(why); // as drawn, not as in the markup
    });
  });
}
