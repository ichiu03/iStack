import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "@playwright/test";
import type { Health } from "../engine/src/api.ts";

const root = resolve(import.meta.dirname, "..");

// Every test gets its own port and settings file, so the real ~/.istack is never touched.
let port: number;
let settingsFile: string;
let env: Record<string, string>;
const enginePids = new Set<number>();
const apps: ElectronApplication[] = [];

test.beforeEach(async () => {
  const probe = createServer().listen(0, "127.0.0.1");
  await new Promise((done) => probe.once("listening", done));
  port = (probe.address() as { port: number }).port;
  await new Promise((done) => probe.close(done));
  settingsFile = join(await mkdtemp(join(tmpdir(), "istack-e2e-")), "settings");
  env = {
    ...process.env,
    ISTACK_ENGINE_PORT: String(port),
    ISTACK_SETTINGS: settingsFile,
    ISTACK_NO_FOCUS: "1", // never pull the user off the window they're in
  } as Record<string, string>;
});

// Engines go first: on Linux an engine the app spawned inherits Playwright's pipes to Electron,
// and app.close() waits until every one of them closes.
test.afterEach(async () => {
  for (const pid of enginePids) process.kill(pid, "SIGTERM");
  enginePids.clear();
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

async function health(): Promise<Health> {
  return (await fetch(`http://127.0.0.1:${port}/health`)).json() as Promise<Health>;
}

async function launchApp() {
  // No GPU: on headless CI (xvfb) Chromium's GPU process crashes at start-up and can swallow a
  // click or screenshot. Same flag everywhere, so local runs match CI.
  const app = await electron.launch({ args: [root, "--disable-gpu"], env });
  apps.push(app);
  const page = await app.firstWindow();
  return { app, page };
}

async function expectConnected(page: Page, source: "started" | "existing") {
  const status = page.getByTestId("engine-status");
  await expect(status).toHaveAttribute("data-state", "connected");
  await expect(status).toHaveAttribute("data-source", source);
  await expect(status).toContainText("Connected");
  const { pid } = await health();
  enginePids.add(pid);
  await expect(status).toHaveAttribute("data-pid", String(pid));
  return pid;
}

async function killEngine(pid: number) {
  process.kill(pid, "SIGTERM");
  enginePids.delete(pid);
  await expect
    .poll(() =>
      health().then(
        () => "up",
        () => "down",
      ),
    )
    .toBe("down");
}

test("starts the engine when none is running and shows it connected", async () => {
  await expect(health()).rejects.toThrow();
  const { page } = await launchApp();
  const pid = await expectConnected(page, "started");
  expect(pid).not.toBe(process.pid);
  await page.screenshot({ path: test.info().outputPath("connected-started.png") });
});

test("reuses an engine that is already running", async () => {
  const engine: ChildProcess = spawn(process.execPath, [join(root, "engine/src/main.ts")], {
    env,
    stdio: "ignore",
  });
  if (engine.pid) enginePids.add(engine.pid);
  await expect
    .poll(() =>
      health().then(
        (h) => h.pid,
        () => 0,
      ),
    )
    .toBe(engine.pid);
  const { page } = await launchApp();
  expect(await expectConnected(page, "existing")).toBe(engine.pid);
  await page.screenshot({ path: test.info().outputPath("connected-existing.png") });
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
  await killEngine((await health()).pid);
  await first.app.close();

  const second = await launchApp();
  await expectConnected(second.page, "started");
  const toggleAgain = second.page.getByRole("checkbox", { name: "Voice mode" });
  await expect(toggleAgain).toBeChecked();
  await toggleAgain.click();
  await expect.poll(() => readFile(settingsFile, "utf8")).toBe("voice=off\n");
});
