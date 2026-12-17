import { type ChildProcess, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "@playwright/test";
import type { EngineConnection } from "../app/src/engine-client.ts";
import { engineHealth, freePort, tempSettingsFile } from "../test-support/helpers.ts";

const root = resolve(import.meta.dirname, "..");
// ISTACK_APP runs the same tests against a packaged iStack.app (`pnpm e2e:mac`); by default they
// drive the repo's build.
const packagedApp = process.env.ISTACK_APP;
const target = packagedApp
  ? { executablePath: join(packagedApp, "Contents/MacOS/iStack"), args: [] }
  : { args: [root] };

let port: number;
let settingsFile: string;
let env: Record<string, string>;
const apps: ElectronApplication[] = [];
const engines: ChildProcess[] = [];

test.beforeEach(async () => {
  port = await freePort();
  settingsFile = await tempSettingsFile();
  env = {
    ...process.env,
    ISTACK_ENGINE_PORT: String(port),
    ISTACK_SETTINGS: settingsFile,
    ISTACK_NO_FOCUS: "1", // never pull the user off the window they're in
  } as Record<string, string>;
});

// Engines go first, whatever state the test failed in: on Linux an engine the app spawned
// inherits Playwright's pipes to Electron, and app.close() waits until every one closes.
test.afterEach(async () => {
  const running = await engineHealth(port);
  if (running) process.kill(running.pid, "SIGTERM");
  for (const engine of engines.splice(0)) engine.kill();
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

async function launchApp() {
  // No GPU: on headless CI (xvfb) Chromium's GPU process crashes at start-up and can swallow a
  // click or screenshot. Same flag everywhere, so local runs match CI.
  const app = await electron.launch({ ...target, args: [...target.args, "--disable-gpu"], env });
  apps.push(app);
  const page = await app.firstWindow();
  return { app, page };
}

/** Starts an engine the way a user or script would, outside the app. */
async function startEngineOutsideApp(entry: string): Promise<ChildProcess> {
  const engine = spawn(process.execPath, [join(root, entry)], { env, stdio: "ignore" });
  engines.push(engine);
  await expect.poll(async () => (await engineHealth(port))?.pid).toBe(engine.pid);
  return engine;
}

async function expectConnected(page: Page, source: EngineConnection["source"]) {
  const status = page.getByTestId("engine-status");
  await expect(status).toHaveAttribute("data-state", "connected");
  await expect(status).toHaveAttribute("data-source", source);
  await expect(status).toContainText("Connected");
  const pid = (await engineHealth(port))?.pid;
  await expect(status).toHaveAttribute("data-pid", String(pid));
  return pid;
}

async function stopEngine() {
  const running = await engineHealth(port);
  if (running) process.kill(running.pid, "SIGTERM");
  await expect.poll(() => engineHealth(port)).toBeNull();
}

test("starts the engine when none is running and shows it connected", async () => {
  expect(await engineHealth(port)).toBeNull();
  const { page } = await launchApp();
  const pid = await expectConnected(page, "started");
  expect(pid).not.toBe(process.pid);
  await page.screenshot({ path: test.info().outputPath("connected-started.png") });
});

test("the window can't navigate away or open new windows", async () => {
  const { app, page } = await launchApp();
  await expectConnected(page, "started");
  expect(await page.evaluate(() => window.open("https://example.com/") === null)).toBe(true);
  const navigated = page.waitForURL(/example\.com/, { timeout: 2_000 });
  await page.evaluate(() => {
    window.location.href = "https://example.com/";
  });
  await expect(navigated).rejects.toThrow();
  // Ask Electron itself: Playwright counts the cancelled navigation as still pending, so page
  // locators would wait on it forever.
  const windows = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((window) => window.webContents.getURL()),
  );
  expect(windows).toEqual([expect.stringMatching(/app\/static\/index\.html$/)]);
});

test("reuses an engine of the same build that is already running", async () => {
  const engine = await startEngineOutsideApp("dist/engine/src/main.js");
  const { page } = await launchApp();
  expect(await expectConnected(page, "existing")).toBe(engine.pid);
  await page.screenshot({ path: test.info().outputPath("connected-existing.png") });
});

test("replaces an engine of another build", async () => {
  // Run from the TypeScript sources, this engine reports a different build than dist/.
  const outdated = await startEngineOutsideApp("engine/src/main.ts");
  const exited = new Promise((done) => outdated.once("exit", done));
  const { page } = await launchApp();
  expect(await expectConnected(page, "replaced")).not.toBe(outdated.pid);
  await exited;
});

test("voice-mode toggle saves through the engine and survives a restart", async () => {
  const first = await launchApp();
  const toggle = first.page.getByRole("checkbox", { name: "Voice mode" });
  await expectConnected(first.page, "started");
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();

  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect.poll(() => readFile(settingsFile, "utf8")).toBe("voice=on\n");
  // Stop the engine as well (first, as in afterEach), so the relaunch starts a fresh one that can
  // only learn the state from the file.
  await stopEngine();
  await first.app.close();

  const second = await launchApp();
  await expectConnected(second.page, "started");
  const toggleAgain = second.page.getByRole("checkbox", { name: "Voice mode" });
  await expect(toggleAgain).toBeChecked();
  await toggleAgain.click();
  await expect.poll(() => readFile(settingsFile, "utf8")).toBe("voice=off\n");
});
