// Approve, then Run: the app's engine starts a (fake) headless claude in a private clone of a temp
// origin, the view shows its log while it runs, and the ticket lands in review with its PR.
// The fake claude (test-support/fake-claude.ts) and gh are first on the PATH the engine gets.
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { _electron as electron, expect, type Page, test } from "@playwright/test";
import { readRepo } from "../engine/src/registry.ts";
import { issue, writeWorld } from "../test-support/github-fake.ts";
import { engineHealth, freePort } from "../test-support/helpers.ts";
import {
  DOCS_TICKET,
  engineEnv,
  fakeRunGhBin,
  REGISTRY,
  type RunWorld,
  runWorld,
} from "../test-support/worker-fake.ts";

const app = resolve(import.meta.dirname, "..");
let w: RunWorld;
let port: number;
let close: (() => Promise<void>) | undefined;

test.beforeEach(async () => {
  w = await runWorld();
  port = await freePort();
  const world = join(w.dir, "world.json");
  await writeWorld(world, issue(21, DOCS_TICKET, { title: "Fix a typo in the README" }));
  await fakeRunGhBin(w.bin, world, w.prsFile, await readRepo(REGISTRY));
});

test.afterEach(async () => {
  const engine = await engineHealth(port);
  if (engine) process.kill(engine.pid, "SIGTERM"); // stops its runs too
  await close?.();
});

/** The app on a temp origin, store, ledger and settings, with Sync pressed. */
async function openSynced(): Promise<Page> {
  const env = { ...engineEnv(w, port), ISTACK_NO_FOCUS: "1" };
  const electronApp = await electron.launch({ args: [app, "--disable-gpu"], env });
  close = () => electronApp.close();
  const page = await electronApp.firstWindow();
  const approvals = page.getByTestId("approvals");
  await expect(approvals).toHaveAttribute("data-state", "ready", { timeout: 20_000 });
  await page.getByRole("button", { name: "Sync" }).click();
  await expect(page.getByTestId("awaiting").locator('[data-number="21"]')).toBeVisible();
  return page;
}

test("Run starts an approved ticket headless, shows its log while it runs, then shows it in review", async () => {
  await w.plan({ 21: ["held-pr"] });
  const page = await openSynced();
  const waiting = page.getByTestId("awaiting").locator('[data-number="21"]');
  await expect(waiting.getByLabel("Issue #21 says")).toHaveText("The body of issue 21.");
  await page.getByRole("button", { name: "Approve #21" }).click();
  await page.getByRole("button", { name: "Run #21" }).click();

  const running = page.getByTestId("running").locator('[data-number="21"]');
  // Run answers once claude has started, after a mirror fetch, a clone and its checks (about ten
  // git commands): more than the default 5 s on a busy machine.
  await expect(running).toContainText("claude-code (claude-opus-5-5), effort low, attempt 1", {
    timeout: 30_000,
  });
  await expect(running).toContainText("istack/21/claude-code/1");
  await expect(running.getByLabel("Log for #21")).toContainText("working on #21");
  const view = page.getByRole("region", { name: "Approvals" });
  await view.screenshot({ path: test.info().outputPath("running.png") });

  await writeFile(`${w.env.FAKE_CLAUDE_PLAN}.go`, ""); // the fake claude asks for its PR now
  const review = page.getByTestId("in-review").locator('[data-number="21"]');
  // The end of a run sweeps for processes it left (lsof, seconds on a busy machine), then runs a
  // fetch, a dozen git checks and a push before the PR opens: more than the default 5 s.
  await expect(review).toContainText("PR #121", { timeout: 30_000 });
  await expect(review.getByLabel("Log for #21")).toContainText("ended: pr");
  await expect(page.getByTestId("running").getByRole("listitem")).toHaveCount(0);
  await view.screenshot({ path: test.info().outputPath("in-review.png") });

  const [call] = await w.calls();
  // The run's private clone beside the engine's store, never in the user's checkout.
  expect(call?.cwd?.startsWith(join(w.dir, "work"))).toBe(true);
  expect(call?.cwd).toMatch(/\/issue-21-1$/);
  expect(call?.args).toContain("--restricted");
});
