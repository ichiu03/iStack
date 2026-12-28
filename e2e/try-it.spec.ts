// A finished ticket shows what its pull request did, and tries it with one press, in every look
// (docs/architecture.md, "Trying a pull request"). The press runs the real command, which builds a
// pull request's own version from a local repository and opens it on its sample data.
import { existsSync } from "node:fs";
import { type FileHandle, mkdir, open as openFile, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { issue } from "../test-support/github-fake.ts";
import { greenWorld, HEAD, type PrWorld } from "../test-support/pr-fake.ts";
import { CHANGED, DEVTOOLS, npmToTry, originToTry } from "../test-support/try-world.ts";
import { seedReady } from "../test-support/window-seed.ts";
import { DOCS_TICKET, FAKE_LOGIN } from "../test-support/worker-fake.ts";
import { FITS, legible, misfits } from "./checks.ts";
import { BODY, expect, IDS, LOOKS, REPO, type Setup, type Shown, test } from "./window.ts";

const TITLE = "Say what the app does";
const STEPS = "1. Click **Settings**. You should see: the three looks.\n";
const COMMAND =
  "**After:**\n```text\n$ pnpm ledger report --window 7d\nLast 7 days: 3 shipped, 0 undone\n```\n";
const CHECK =
  "**Before:**\n```text\n$ pnpm test engine/test/answer.test.ts\n1 failed\n```\n" +
  "**After:**\n```text\n$ pnpm test engine/test/answer.test.ts\n1 passed\n```\n";

/** GitHub with the pull request of ticket #32: its evidence, the files it changes and its commit. */
function world(evidence: string, file: string, head = HEAD, author = FAKE_LOGIN): PrWorld {
  const green = greenWorld(REPO);
  const body = `${green.pr.body.replace("Closes #7.", "Closes #32.")}\n## Evidence\n${evidence}`;
  const more = { state: "OPEN", isCrossRepository: false, author: { login: author } };
  const pr = { ...green.pr, number: 132, title: TITLE, body, headRefOid: head };
  return {
    ...{ ...green, issues: [{ number: 32, title: TITLE, body: BODY }] },
    runs: green.runs.map((run) => ({ ...run, head_sha: head })),
    pr: Object.assign(pr, { closes: [`${REPO}#32`], files: [{ path: file }], ...more }),
  };
}

const ready = (look: Setup["look"], before: (s: Shown) => Promise<void>): Setup => ({
  ...{ look, before, issues: [{ ...issue(32, DOCS_TICKET), body: BODY }] },
  seed: seedReady(REPO, 32, HEAD, TITLE),
});

/** The part of the ticket on show for seeing it for oneself, scrolled to. */
async function seen(s: Shown) {
  const see = s.by(IDS.see);
  await expect(see).toBeVisible({ timeout: 20_000 });
  await see.scrollIntoViewIfNeeded();
  return see;
}

async function fits(s: Shown, name: string) {
  expect(await misfits(s.page), name).toEqual(FITS);
  await legible(s.page, name);
  await s.shoot(name);
}

for (const look of LOOKS) {
  test(`${look}: a finished ticket says what to click, and why its version didn't open`, async ({
    open,
  }) => {
    const theirs = world(STEPS, "app/src/main.ts", HEAD, "someone-else");
    const s = await open(ready(look, (shown) => shown.proof(theirs)));
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await s.select(32);
    const see = await seen(s);
    await expect(see).toContainText("Click Settings");
    await expect(see).toContainText("You should see: The three looks.");
    await expect(see).toContainText("Its pull request says to do this");
    await expect(see).toContainText("code an agent wrote, on this Mac");
    await expect(s.action("tryIt")).toHaveText("Try it");
    await expect(s.action("tryIt")).toBeInViewport({ ratio: 0.99 });
    await fits(s, "try-it");

    const [first] = await s.by(IDS.done).all();
    await expect(first ?? s.by(IDS.done)).toContainText("Proved by engine/test/answer.test.ts");
    const result = s.by(IDS.doneResults, '[data-id="C1"]');
    await expect(result).toContainText("GitHub ran “pnpm test”");
    await expect(result).toContainText("failed before, passes now");
    // Its first line in the middle: what is before it must not be half behind the list's edge.
    await result.evaluate((one) => one.firstElementChild?.scrollIntoView({ block: "center" }));
    await expect(result).toBeInViewport();
    await fits(s, "try-it-proof");
    // The picture that proves the other part is under it, and shows.
    const picture = s
      .by(IDS.doneResults, '[data-id="C2"]')
      .locator("li", { hasText: "answer.png: GitHub took this" });
    await expect(picture.locator("img")).toHaveJSProperty("naturalWidth", 240);
    // With the line after it in the middle: that must not be half behind the list's edge, where text fades.
    await picture.evaluate((one) => one.nextElementSibling?.scrollIntoView({ block: "center" }));
    await expect(picture.locator("img")).toBeInViewport();
    await fits(s, "try-it-picture");

    await s.action("tryIt").click();
    const trying = s.by(IDS.trying);
    await expect(trying).toContainText("opened by another account", { timeout: 20_000 });
    await expect(trying).toHaveAttribute("data-tone", "problem");
    await expect(s.action("tryIt")).toBeEnabled();
    await trying.scrollIntoViewIfNeeded();
    await fits(s, "try-it-failed");
  });

  test(`${look}: without an app to try, it shows the command or the check, shipped or not`, async ({
    open,
  }) => {
    const command = world(COMMAND, "engine/src/ledger/report.ts");
    const s = await open(ready(look, (shown) => shown.proof(command)));
    await s.page.emulateMedia({ reducedMotion: "reduce" });
    await s.select(32);
    const see = await seen(s);
    await expect(see).toContainText("Its pull request says to type this");
    await expect(see.locator("code")).toHaveText("pnpm ledger report --window 7d");
    await expect(see.locator("pre")).toHaveText("Last 7 days: 3 shipped, 0 undone");
    await expect(s.action("tryIt")).toHaveCount(0);
    await fits(s, "try-it-command");

    await s.proof(world(CHECK, "engine/src/answer.ts"));
    s.store((store) => store.setState(REPO, 32, "merged", new Date()));
    await expect(s.cardIn("shipped", 32)).toBeVisible();
    await expect(see.locator("pre")).toHaveText(["1 failed", "1 passed"], { timeout: 20_000 });
    await expect(s.by(IDS.done).first()).toContainText("Proved by engine/test/answer.test.ts");
    await expect(s.by(IDS.doneResults)).toHaveCount(2);
    await see.scrollIntoViewIfNeeded();
    await fits(s, "try-it-check");
  });
}

test("a pull request that changed since the user looked isn't run", async ({ open }) => {
  const mine = (head: string) => world(STEPS, "app/src/main.ts", head);
  const s = await open(ready("midnight", (shown) => shown.proof(mine(HEAD))));
  await s.select(32);
  await expect(await seen(s)).toContainText("Click Settings");
  await s.proof(mine("b".repeat(40))); // an agent pushes
  await s.action("tryIt").click();
  const trying = s.by(IDS.trying);
  await expect(trying).toContainText("changed since you looked, so it wasn't run", {
    timeout: 20_000,
  });
});

const MAC = process.platform === "darwin";

/** What became of the sample app a test opened: told when the test fails. */
let sampleApp: (() => Promise<string>) | null = null;
test.afterEach(async ({ browserName: _ }, info) => {
  if (sampleApp && info.status !== info.expectedStatus) console.error(await sampleApp());
  sampleApp = null;
});

// On a Mac this is the proof that the app still opens behind the lock, with its real packages.
test("one press opens the pull request's own version on sample data, and closing it deletes the copy", async ({
  open,
}) => {
  test.setTimeout(MAC ? 900_000 : 180_000);
  const s = await open(
    ready("midnight", async (shown) => {
      const { url, head } = await originToTry(shown.w.dir, 132);
      if (!MAC) await npmToTry(shown.w.bin);
      const temp = shown.file("tmp");
      await mkdir(temp);
      Object.assign(shown.env, { ISTACK_REMOTE_URL: url, TMPDIR: temp });
      await shown.proof(world(STEPS, "app/src/main.ts", head));
    }),
  );
  const mine = async () => ({
    settings: await readFile(s.file("settings"), "utf8"),
    tickets: s.store((store) => store.routedTicket(REPO, 32)),
  });
  await expect(s.card(32)).toContainText("Issue 32"); // GitHub was read: its title is that one's
  const before = await mine();
  await s.select(32);
  await s.action("tryIt").click();
  const trying = s.by(IDS.trying);
  const copies = async () => (await readdir(s.file("tmp"))).filter((one) => /^try-/.test(one));
  // Held open, as it goes with the copy once the app dies. A second name for it, outside the copy, is no way:
  // behind the lock the newest macOS then keeps the app from its own log, and it crashes as it ends.
  const held: { log?: FileHandle | null } = {};
  const log = async () => {
    const [copy = ""] = held.log ? [] : await copies();
    held.log ??= await openFile(join(s.file("tmp"), copy, "app.log")).catch(() => null);
    if (!held.log) return "";
    const { size } = await held.log.stat();
    return (await held.log.read(Buffer.alloc(size), 0, size, 0)).buffer.toString();
  };
  sampleApp = async () => {
    const says = await trying.textContent({ timeout: 5000 }).catch(String);
    const printed = await log();
    const ended = /^closed \(.*\)$/m.exec(printed); // practice.ts, as the app ends
    const state = ended ? `ended: ${ended[0]}` : printed ? "still runs" : "printed nothing yet";
    await held.log?.close();
    return `The sample app ${state}. iStack says: ${says}\nThe last it printed:\n${printed.slice(-8000)}`;
  };
  await expect(trying).toContainText("takes a few minutes");
  await expect(trying).toContainText("The sample app is open", {
    timeout: MAC ? 720_000 : 120_000,
  });
  await expect(s.action("closeTry")).toBeVisible();
  await s.shoot("try-it-open");

  const [copy = ""] = await copies();
  await expect.poll(log, { timeout: 60_000 }).toMatch(DEVTOOLS);
  const [, address] = DEVTOOLS.exec(await log()) ?? [];
  const sample = await chromium.connectOverCDP(`http://${address}`);
  const context = sample.contexts()[0];
  const page = context?.pages()[0] ?? (await context?.waitForEvent("page"));
  if (!page) throw new Error("the sample app has no window");
  const by = (id: string) => page.locator(`[data-testid="${id}"]`);
  await expect(by(IDS.window)).toHaveAttribute("data-look", "midnight");
  // Its own code, and the sample tickets: not the ones in the window it was opened from.
  await expect(by(IDS.group).filter({ hasText: CHANGED })).toBeVisible({ timeout: 30_000 });
  await expect(by(IDS.card).filter({ hasText: "Fix a typo in the README" })).toBeVisible();
  await expect(by(IDS.card).filter({ hasText: TITLE })).toHaveCount(0);
  // Its ready ticket shows a check, as the user's own do.
  await by(IDS.card).filter({ hasText: "Remember the last open list" }).click();
  await expect(by(IDS.see).locator("pre")).toHaveText(["1 failed", "1 passed"]);
  await expect(by(IDS.doneResults).first()).toContainText("GitHub ran “pnpm test”");
  expect(existsSync(join(s.file("tmp"), copy, "clone/package.json"))).toBe(true);
  if (process.env.ISTACK_PROOF_DIR) {
    await page.screenshot({ path: join(process.env.ISTACK_PROOF_DIR, "sample-app.png") });
  }

  await page.close(); // as its red button does
  await expect(trying).toContainText("It is closed, and its copy is deleted.", { timeout: 60_000 });
  expect(await copies()).toEqual([]);
  await expect(s.action("tryIt")).toBeEnabled();
  expect(await mine()).toEqual(before);
  await sample.close();
  await held.log?.close();
});
