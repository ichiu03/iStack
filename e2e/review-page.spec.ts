// The page of a finished ticket as the user reads it before their yes, and the time they look at it (piece
// 10.7), in every look.
import { readFile } from "node:fs/promises";
import type { LookRow } from "../engine/src/conductor/look-rows.ts";
import { issue } from "../test-support/github-fake.ts";
import { attemptRow } from "../test-support/ledger-fixtures.ts";
import { greenWorld, HEAD } from "../test-support/pr-fake.ts";
import { seedInReview } from "../test-support/review-seed.ts";
import { seedReady } from "../test-support/window-seed.ts";
import { DOCS_TICKET, FAKE_LOGIN } from "../test-support/worker-fake.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { BODY, expect, GOAL, IDS, LOOKS, REPO, type Shown, test } from "./window.ts";

const TITLE = "Say what the app does";
const TESTS =
  "\n### Risk reason\nEveryone reads it.\n**Changes tests:** `engine/test/server.test.ts`: the first line is new\n";
const DID = "The README now opens with one line that says what iStack does.";

/** #32, finished as PR 132, whose work can be tried and is high risk, with a test it changes. */
async function finished(s: Shown): Promise<void> {
  const green = greenWorld(REPO);
  const body = green.pr.body.replace("Closes #7.", `Closes #32.\n\n${DID}`);
  const steps = "## Evidence\n1. Click **Settings**. You should see: the three looks.\n";
  const from = { headRefName: "istack/32/claude-code/1", baseRefName: "main" };
  const merge = { ...from, state: "OPEN", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" };
  Object.assign(merge, { isDraft: false, isCrossRepository: false, labels: [] });
  const seen = { files: [{ path: "app/src/main.ts" }], state: "OPEN", isCrossRepository: false };
  const pr = { ...green.pr, number: 132, title: TITLE, body: `${body}\n${steps}`, merge, ...seen };
  await s.proof({
    ...green,
    issues: [{ number: 32, title: TITLE, body: BODY }],
    pr: Object.assign(pr, { closes: [`${REPO}#32`], author: { login: FAKE_LOGIN } }),
  });
}
const RISKY = DOCS_TICKET.map((label) => label.replace("risk:low", "risk:high"));

/** Puts the window in front of the user, which no test's window ever is. */
const inFront = (s: Shown) =>
  s.app.evaluate(({ BrowserWindow }) => {
    const [window] = BrowserWindow.getAllWindows();
    if (window) window.isFocused = () => true;
  });

const looks = (s: Shown): LookRow[] => s.store((store) => store.looks(REPO));
const visits = (s: Shown) => looks(s).filter(({ ms }) => ms > 0).length;

/** The user moves the pointer over the page, now and again a little later. */
async function lookOver(s: Shown, visit: number): Promise<void> {
  await inFront(s);
  let at = 300;
  await expect
    .poll(async () => {
      at += 10;
      await s.page.mouse.move(600, at);
      return visits(s);
    })
    .toBe(visit);
}

for (const look of LOOKS) {
  test(`${look}: a finished ticket reads from what was built to the buttons, and the time it is looked at is counted`, async ({
    open,
  }) => {
    test.setTimeout(120_000);
    const row = attemptRow({ pr: 132, ticket: 32, ended_at: new Date().toISOString() });
    const s = await open({
      ...{ look, before: finished, ledger: [row] },
      issues: [{ ...issue(32, RISKY), title: TITLE, body: `${BODY}${TESTS}` }],
      seed: seedReady(REPO, 32, HEAD, TITLE),
    });
    await s.select(32);
    await expect(s.by(IDS.see)).toBeVisible({ timeout: 20_000 });
    await expect(s.by(IDS.risky)).toContainText("engine/test/server.test.ts");
    await expect(s.by(IDS.risky)).toContainText("It is high risk.", { timeout: 20_000 });
    await expect(s.by(IDS.finished)).toContainText(DID);
    await expect(s.by(IDS.advice)).toContainText("Try it, then merge it", { timeout: 40_000 });
    await s.shoot("review-page");

    // Top to bottom: what was built, how to try it, the proof, the risky parts, the rest, the buttons.
    const parts = [IDS.finished, IDS.see, IDS.done, IDS.risky, IDS.goal, IDS.advice, IDS.action];
    const order = await s.page.evaluate(
      (ids) =>
        ids.map((id) => {
          const all = [...document.querySelectorAll("[data-testid]")];
          return all.findIndex((one) => one.getAttribute("data-testid") === id);
        }),
      parts,
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBeGreaterThan(-1);
    await expect(s.by(IDS.goal)).toHaveText(GOAL);
    // The buttons are in sight without a scroll, and stay there at the end of the text.
    await expect(s.action("openPr")).toBeInViewport({ ratio: 1 });
    await s.by(IDS.goal).scrollIntoViewIfNeeded();
    await expect(s.by(IDS.goal)).toBeInViewport({ ratio: 1 });
    await expect(s.action("openPr")).toBeInViewport({ ratio: 1 });
    expect(await misfits(s.page)).toEqual(FITS);
    await legible(s.page, "the page before a yes");

    await lookOver(s, 1);
    await expect(s.by(IDS.window)).not.toContainText(/looked|\bmin\b/i); // it isn't shown to them
    await s.restart();
    await s.select(32);
    await lookOver(s, 2);

    // Their yes comes while iStack isn't open: nothing they looked at is lost, and no more is added.
    await s.close();
    s.store((store) => store.setState(REPO, 32, "merged", new Date()));
    await s.launch();
    const ledger = async () =>
      (await readFile(s.file("ledger.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((one) => JSON.parse(one));
    await expect.poll(async () => (await ledger()).length, { timeout: 40_000 }).toBe(2);
    const ms = looks(s).reduce((sum, one) => sum + one.ms, 0);
    const minutes = Math.round(ms / 600) / 100;
    expect((await ledger())[1]).toMatchObject({ pr: 132, review_minutes: minutes });
    await s.openPanel(IDS.openResults, "The 1 change you approved was not later fixed or undone.");
    await expect(s.by(IDS.approvals)).toContainText(/^You looked for \d+\.\d min on average/);
  });

  test(`${look}: the results name what the user approved that went wrong later`, async ({
    open,
  }) => {
    const now = Date.now();
    const ledger = [1, 2, 3].map((n) =>
      attemptRow({ pr: 200 + n, ticket: 100 + n, ended_at: new Date(now).toISOString() }),
    );
    const undone = { v: 1, kind: "outcome", recorded_at: new Date(now).toISOString(), pr: 201 };
    const s = await open({
      ...{ look, ledger: [...ledger, { ...undone, outcome: "reverted" }] },
      seed(store, dir) {
        const fix = { repo: REPO, number: 40, title: "The list is empty", github: "open" as const };
        const labels = { type: "bugfix", risk: "low", size: "S", complexity: "low" };
        store.upsert({ ...fix, ...labels, filed_at: new Date(now).toISOString() }, new Date(now));
        store.setBody(REPO, 40, `Since #102.\n${BODY}`);
        for (const n of [1, 2, 3]) {
          seedInReview(store, REPO, dir, 100 + n, TITLE);
          store.setState(REPO, 100 + n, "merged", new Date(now - 60_000 * (5 - n)));
          const visit = { visit: `v${n}`, pr: 200 + n, waits: "check" as const, ms: n * 90_000 };
          store.noteLook({
            repo: REPO,
            number: 100 + n,
            ...visit,
            at: new Date(now).toISOString(),
          });
        }
      },
    });
    await s.openPanel(IDS.openResults, "You looked for 3.0 min on average before your yes.");
    await expect(s.by(IDS.approvals)).toContainText(
      "2 of the 3 changes you approved were later fixed or undone: #101 (undone), #102 (fixed by #40).",
    );
    await expect(s.by(IDS.figure)).toHaveCount(3);
    await expect(s.by(IDS.approvals)).toBeInViewport({ ratio: 1 }); // without a scroll
    expect(await misfits(s.page)).toEqual(FITS);
    await legible(s.page, "the results");
    await s.shoot("review-results");
  });
}
