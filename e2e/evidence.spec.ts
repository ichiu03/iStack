// The evidence view, driven in the built app against a fake GitHub (a fake gh on the engine's
// PATH, answering from a world file the test rewrites).
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type ElectronApplication, _electron as electron, expect, test } from "@playwright/test";
import { readRepo } from "../engine/src/registry.ts";
import { engineHealth, freePort, tempSettingsFile } from "../test-support/helpers.ts";
import { type PrWorld, prFakeBin, greenWorld as world } from "../test-support/pr-fake.ts";

const root = resolve(import.meta.dirname, "..");
// The engine works on the registry's repo, so the fake GitHub holds that one.
const REPO = await readRepo(join(root, ".istack", "agents.yaml"));
const greenWorld = () => world(REPO);
const HOSTILE = '<img src=x onerror="document.title=1"> [click](https://evil.example) @someone';

// Two checks in a test, each about seven fake gh processes: room for a heavily loaded machine.
test.describe.configure({ timeout: 120_000 });

let app: ElectronApplication | undefined;
let port = 0;

test.afterEach(async () => {
  const engine = await engineHealth(port);
  if (engine) process.kill(engine.pid, "SIGTERM");
  await app?.close();
});

/** The app on a fresh port and settings, with the fake gh answering from `world`. */
async function open(world: PrWorld) {
  port = await freePort();
  const settings = await tempSettingsFile();
  const dir = join(settings, "..");
  const worldFile = join(dir, "pr-world.json");
  await prFakeBin(join(dir, "bin"), worldFile, world);
  const env = {
    ...process.env,
    PATH: `${join(dir, "bin")}:${process.env.PATH}`,
    ISTACK_ENGINE_PORT: String(port),
    ISTACK_SETTINGS: settings,
    ISTACK_LEDGER: join(dir, "ledger.jsonl"),
    ISTACK_DB: join(dir, "conductor.db"),
    ISTACK_NO_FOCUS: "1",
  } as Record<string, string>;
  const executable = process.env.ISTACK_APP;
  app = await electron.launch({
    ...(executable ? { executablePath: join(executable, "Contents/MacOS/iStack") } : {}),
    args: [...(executable ? [] : [root]), "--disable-gpu"],
    env,
  });
  const page = await app.firstWindow();
  const check = async (pr: number) => {
    await page.getByRole("spinbutton", { name: "PR" }).fill(String(pr));
    await page.getByRole("button", { name: "Check" }).click();
    // Each fake gh call is a fresh node process, about seven of them, so allow a busy machine time.
    await expect(page.getByTestId("evidence")).not.toHaveAttribute("data-state", /loading|idle/, {
      timeout: 30_000,
    });
  };
  return { page, check, rewrite: (next: PrWorld) => writeFile(worldFile, JSON.stringify(next)) };
}

test("the evidence view shows a PR's criteria, proof, gates and result, PR text as text", async () => {
  const world = greenWorld();
  world.pr.body = world.pr.body.replace(
    "- C2 The window shows it:",
    `- C2 ${HOSTILE} The window shows it:`,
  );
  world.pr.body = world.pr.body.replace("- C1 The engine answers:", "- C1 I checked by hand.");
  world.pr.body = world.pr.body.replace(
    "`engine/test/answer.test.ts` failed before, passes now.",
    "",
  );
  const { page, check } = await open(world);
  await check(5);

  const view = page.getByTestId("evidence");
  await expect(view).toHaveAttribute("data-state", "unreviewed");
  await expect(page.getByTestId("evidence-result")).toHaveText("Gates pass, not reviewed");
  const criteria = page.getByTestId("evidence-criteria");
  await expect(criteria.locator('[data-criterion="C1"]')).toHaveAttribute(
    "data-status",
    "unproven",
  );
  await expect(criteria.locator('[data-criterion="C2"]')).toHaveAttribute("data-status", "proven");
  await expect(page.getByTestId("evidence-flags")).toContainText("C1 is unproven");
  await expect(page.getByTestId("evidence-reasons")).toContainText("no review verdict yet");
  await expect(view).toContainText("CI: success run 900 concluded success");
  await expect(view).toContainText("test-guard: success No existing tests or checks changed.");

  // The hostile row is shown as text: no image, and no link but the engine's own.
  await expect(criteria.locator('[data-criterion="C2"]')).toContainText(HOSTILE);
  await expect(view.locator("img")).toHaveCount(0);
  const hrefs = await view
    .locator("a")
    .evaluateAll((links) => links.map((a) => a.getAttribute("href")));
  expect(hrefs.length).toBeGreaterThan(4);
  for (const href of hrefs) expect(href?.startsWith(`https://github.com/${REPO}/`)).toBe(true);
  await expect(view.getByRole("link", { name: "answer.png" })).toHaveAttribute(
    "href",
    `https://github.com/${REPO}/actions/runs/900/artifacts/77`,
  );
  await page
    .getByRole("region", { name: "Evidence" })
    .screenshot({ path: test.info().outputPath("evidence.png") });
});

test("a PR whose CI failed shows not done, with the reason, after GitHub changes", async () => {
  const world = greenWorld();
  const { page, check, rewrite } = await open(world);
  await check(5);
  await expect(page.getByTestId("evidence-result")).toHaveText("Gates pass, not reviewed");

  Object.assign(world.runs[0] as object, { conclusion: "failure" });
  await rewrite(world);
  await check(5);
  await expect(page.getByTestId("evidence")).toHaveAttribute("data-state", "not-done");
  await expect(page.getByTestId("evidence-result")).toHaveText("Not done");
  await expect(page.getByTestId("evidence-reasons")).toContainText(
    "CI hasn't passed on the head: run 900 concluded failure",
  );
});

test("a PR GitHub doesn't have shows the engine's error", async () => {
  const { page, check } = await open(greenWorld());
  await check(99);
  await expect(page.getByTestId("evidence")).toHaveAttribute("data-state", "error");
  await expect(page.getByTestId("evidence")).toContainText("Couldn't check PR #99");
});
