// Autopilot in the real window, in every look: the settings say in a sentence what the press would do;
// while it is on the header says for which tickets, with the button that stops it; a ticket approved later
// isn't covered; and a high-risk one that only one fresh agent passed says why it still waits. The Mac's caffeinate is a pretend one.
import type { MergeProof } from "../engine/src/api.ts";
import { fakeCaffeinate } from "../test-support/caffeinate-fake.ts";
import { issue } from "../test-support/github-fake.ts";
import { greenWorld, HEAD } from "../test-support/pr-fake.ts";
import { seedReady, seedShipped } from "../test-support/window-seed.ts";
import { DOCS_TICKET } from "../test-support/worker-fake.ts";
import * as checks from "./checks.ts";
import * as win from "./window.ts";

const { expect, IDS, REPO } = win;

const RISKY = DOCS_TICKET.map((label) => (label.startsWith("risk:") ? "risk:high" : label));
const TITLE = "Change what a yes covers";
const NO_GROUP =
  "it is high risk, and no whole group of fresh agents has passed it as it is now, so it waits for you";

/** A finished high-risk ticket the user approved. */
const seed: win.Setup["seed"] = (store, dir) => {
  const key = { repo: REPO, number: 32 };
  seedReady(REPO, 32, HEAD, TITLE)(store, dir);
  const {
    state: _,
    route: __,
    created_at: ___,
    updated_at: ____,
    ...facts
  } = store.routedTicket(REPO, 32) ?? {};
  store.upsert({ ...facts, risk: "high" } as Parameters<typeof store.upsert>[0], new Date());
  store.setBody(REPO, 32, win.BODY);
  store.approveBody(REPO, 32);
  store.keepYes(key);

  // And one it merged on a night before.
  seedShipped(REPO, 33, "Lock the settings")(store, dir);
  const proof = {
    done: [],
    review: { verdict: "ship", summary: "Fine.", findings: [] },
    notes: [],
  };
  store.putMerge({
    ...{ repo: REPO, number: 33, pr: 133, head: HEAD, state: "merged", why: null, tries: 0 },
    proof: { ...proof, autopilot: { merge: true, plan: true } } as MergeProof,
    ...{ next_at: "2099-01-01T00:00:00Z", claimed_at: null },
  });
};

/** GitHub has its pull request, with nothing in the way of a merge but its risk. */
const before: win.Setup["before"] = (s) => {
  const world = greenWorld(REPO);
  const merge = {
    ...{ mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", state: "OPEN", labels: [] },
    ...{ isDraft: false, isCrossRepository: false, baseRefName: "main" },
    headRefName: "istack/32/claude-code/1",
  };
  const closes = [`${REPO}#32`];
  const body = world.pr.body.replace("Closes #7", "Closes #32");
  world.pr = { ...world.pr, number: 132, body, closes, merge };
  world.issues = [{ number: 32, title: TITLE, body: win.BODY }];
  return s.proof(world);
};

const press = (s: win.Shown, action: string) =>
  s.by(IDS.autopilotAction, `[data-action="${action}"]`);

async function check(s: win.Shown, shot: string) {
  expect(await checks.misfits(s.page), shot).toEqual(checks.FITS);
  await checks.legible(s.page, shot);
  await s.shoot(shot);
}

for (const look of win.LOOKS) {
  win.test(
    `${look}: autopilot says what it covers before and while it is on, and stops at a press`,
    async ({ open }) => {
      win.test.setTimeout(120_000);
      const risky = { ...issue(32, RISKY, { title: TITLE }), body: win.BODY };
      const s = await open({ look, issues: [...win.TICKETS, risky], seed, before });
      const caffeinate = await fakeCaffeinate(s.w.bin);
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      await expect(s.by(IDS.autopilotPill)).toHaveCount(0);
      await s.w.plan({ 21: ["held-pr", "held-pr"], 22: ["held-pr"] }); // both runs keep working until told to go on
      await s.select(21);
      await s.action("approve").click();
      await expect(s.cardIn("working", 21)).toContainText("working on #21", { timeout: 40_000 });

      await s.openPanel(IDS.openSettings, "#21 merges without you");
      await expect(s.by(IDS.autopilot)).toHaveAttribute("data-on", "false");
      await expect(s.by(IDS.autopilotSays)).toHaveText(
        "Autopilot covers #21 and #32 and no ticket you approve later: #21 merges without you once every check and review has passed, #32 (high risk) merges without you once a whole group of fresh agents has passed it too, whatever turns out to be high risk needs a whole group of fresh agents to pass it, and whatever can't be undone or changes existing tests waits for you.",
      );
      await s.by(IDS.autopilot).scrollIntoViewIfNeeded();
      await check(s, "autopilot-offer");
      await expect(async () => {
        if (await press(s, "bed").isVisible()) await press(s, "bed").click(); // not in the offer's first second
        await expect(s.by(IDS.autopilot)).toHaveAttribute("data-on", "true", { timeout: 1_500 });
      }).toPass();
      const { pid } = await caffeinate.running();
      await expect(s.by(IDS.autopilot)).toContainText("Your Mac stays awake until the work ends.");
      await expect(press(s, "bed")).toHaveCount(0);
      await expect(s.by(IDS.panel)).toContainText("but for those autopilot is on for");
      await check(s, "autopilot-on-settings");
      await s.page.keyboard.press("Escape");

      const pill = () => s.by(IDS.autopilotPill); // the window is another after a restart
      await expect(pill()).toContainText("Autopilot is on for #21 and #32");
      await expect(pill().locator(s.by(IDS.autopilotOff))).toBeInViewport({ ratio: 0.99 });
      await s.select(32);
      await expect(s.by(IDS.because)).toContainText(`Not merged: ${NO_GROUP}.`, {
        timeout: 20_000,
      });
      await check(s, "autopilot-on");

      // Approved later, so not covered; the same list after iStack was closed and opened again.
      await s.select(22);
      await s.action("approve").click();
      await expect.poll(() => s.stored(22)?.state, { timeout: 20_000 }).toBe("running");
      expect(s.store((store) => store.isCovered({ repo: REPO, number: 22 }))).toBe(false);
      // Without its engine the header has the engine's state too, and all of it still fits.
      await s.stopEngine();
      await expect(s.by(IDS.status)).toBeVisible({ timeout: 20_000 });
      await expect(pill().locator(s.by(IDS.autopilotOff))).toBeInViewport({ ratio: 0.99 });
      await check(s, "autopilot-no-engine");
      await s.restart();
      await s.page.emulateMedia({ reducedMotion: "reduce" });
      await expect(pill()).toContainText("Autopilot is on for #21", { timeout: 20_000 });
      await expect(pill()).not.toContainText("#22");
      await caffeinate.gone(pid);
      const again = await caffeinate.running();

      // A double-click, whose second press comes once the button that turns it on has taken its place.
      await expect.poll(() => s.stored(21)?.state, { timeout: 20_000 }).toBe("running");
      await s.openPanel(IDS.openSettings, "Autopilot is on");
      await press(s, "off").scrollIntoViewIfNeeded();
      await press(s, "off").click();
      await expect(press(s, "on")).toBeEnabled();
      await expect(s.by(IDS.notice)).toContainText("Autopilot is off."); // all of it is drawn
      await press(s, "on").hover();
      await s.page.mouse.down({ clickCount: 2 });
      await s.page.mouse.up({ clickCount: 2 });
      await expect(s.by(IDS.autopilot)).not.toContainText("ress again"); // it wasn't even refused
      await expect(s.by(IDS.autopilot)).toHaveAttribute("data-on", "false");
      await s.by(IDS.autopilot).scrollIntoViewIfNeeded();
      await check(s, "autopilot-off-settings");
      await s.page.keyboard.press("Escape");
      await expect(s.by(IDS.notice)).toContainText(
        "Autopilot is off. #21 is still being built, and that goes on until you press Stop there.",
      );
      await check(s, "autopilot-off");
      await s.by(IDS.noticeAction).click();
      await expect(s.by(IDS.notice)).toHaveCount(0);
      await expect(pill()).toHaveCount(0);
      await caffeinate.gone(again.pid);
      expect(s.store((store) => store.autopilot(REPO))).toBeUndefined();

      await s.select(33);
      await expect(s.by(IDS.because)).toHaveText(
        "Merged on autopilot: you okayed neither its plan nor this merge.",
      );
      await expect(s.by(IDS.notice)).toContainText("read the proof of #33");
      await check(s, "autopilot-merged");
    },
  );
}
