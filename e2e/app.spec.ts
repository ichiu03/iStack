import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "@playwright/test";
import type { EngineConnection } from "../app/src/engine-client.ts";
import type { ReportWindow } from "../engine/src/api.ts";
import { engineHealth, freePort, tempSettingsFile } from "../test-support/helpers.ts";
import { attemptRow, writeLedger } from "../test-support/ledger-fixtures.ts";

const root = resolve(import.meta.dirname, "..");
// ISTACK_APP runs the same tests against a packaged iStack.app (`pnpm e2e:mac`); by default they
// drive the repo's build.
const packagedApp = process.env.ISTACK_APP;
const target = packagedApp
  ? { executablePath: join(packagedApp, "Contents/MacOS/iStack"), args: [] }
  : { args: [root] };

let port: number;
let settingsFile: string;
let ledgerFile: string;
let env: Record<string, string>;
const apps: ElectronApplication[] = [];
const engines: ChildProcess[] = [];

test.beforeEach(async () => {
  port = await freePort();
  settingsFile = await tempSettingsFile();
  // Never the user's real ledger: a temp path, missing unless a test writes a fixture there.
  ledgerFile = join(settingsFile, "..", "ledger.jsonl");
  env = {
    ...process.env,
    ISTACK_ENGINE_PORT: String(port),
    ISTACK_SETTINGS: settingsFile,
    ISTACK_LEDGER: ledgerFile,
    ISTACK_DB: join(settingsFile, "..", "conductor.db"), // never the user's real ticket store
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

/** The settings file's text, "" until the engine first writes it (expect.poll stops on a throw). */
const savedSettings = () => readFile(settingsFile, "utf8").catch(() => "");

test("voice-mode toggle saves through the engine and survives a restart", async () => {
  const first = await launchApp();
  const toggle = first.page.getByRole("checkbox", { name: "Voice mode" });
  await expectConnected(first.page, "started");
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();

  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect.poll(savedSettings).toBe("voice=on\n");
  // Stop the engine as well (first, as in afterEach), so the relaunch starts a fresh one that can
  // only learn the state from the file.
  await stopEngine();
  await first.app.close();

  const second = await launchApp();
  await expectConnected(second.page, "started");
  const toggleAgain = second.page.getByRole("checkbox", { name: "Voice mode" });
  await expect(toggleAgain).toBeChecked();
  await toggleAgain.click();
  await expect.poll(savedSettings).toBe("voice=off\n");
});

/** Closes the app and its engine, so a relaunch can only learn its state from the file. */
async function restart(app: ElectronApplication) {
  await stopEngine();
  await app.close();
  const next = await launchApp();
  await expectConnected(next.page, "started");
  return next;
}

test("agent switches start from the registry, and a flip saves and survives a restart", async () => {
  const first = await launchApp();
  await expectConnected(first.page, "started");
  const agent = (page: Page, name: string) => page.getByRole("checkbox", { name, exact: true });
  await expect(agent(first.page, "claude-code")).toBeChecked();
  await expect(agent(first.page, "devin")).not.toBeChecked();
  const codex = agent(first.page, "codex");
  await expect(codex).toBeEnabled();
  await expect(codex).toBeChecked();

  await codex.click();
  await expect(codex).not.toBeChecked();
  await expect.poll(savedSettings).toBe("agent.codex=off\n");

  const second = await restart(first.app);
  await expect(agent(second.page, "codex")).not.toBeChecked();
  await expect(agent(second.page, "claude-code")).toBeChecked();
  await expect(agent(second.page, "devin")).not.toBeChecked();
});

test("default effort offers low, medium and high, starts at medium, and survives a restart", async () => {
  const first = await launchApp();
  await expectConnected(first.page, "started");
  const efforts = first.page.getByRole("group", { name: "Default effort" }).getByRole("radio");
  await expect(efforts).toHaveCount(3);
  expect(
    await efforts.evaluateAll((radios) => radios.map((r) => (r as HTMLInputElement).value)),
  ).toEqual(["low", "medium", "high"]);
  await expect(first.page.getByRole("radio", { name: "medium" })).toBeChecked();

  await first.page.getByRole("radio", { name: "high" }).click();
  await expect.poll(savedSettings).toBe("effort=high\n");

  const second = await restart(first.app);
  await expect(second.page.getByRole("radio", { name: "high" })).toBeChecked();
  await expect(second.page.getByRole("radio", { name: "medium" })).not.toBeChecked();
});

/** `pnpm ledger report` for the test's ledger, split into the heading and each section's rows. */
function cliReport(window: ReportWindow) {
  const cli = join(root, "engine/src/ledger/cli.ts");
  const out = execFileSync(process.execPath, [cli, "report", "--window", window], { env });
  const [heading = "", ...rest] = out.toString().trim().split("\n");
  const sections = rest
    .join("\n")
    .split("\n\n")
    .slice(1)
    .map((block) => block.split("\n").map((line) => line.split(/ {2,}/)));
  return { heading, sections };
}

async function shownReport(page: Page) {
  const report = page.getByTestId("ledger-report");
  const heading = await report.getByTestId("ledger-heading").textContent();
  const sections = await report.locator("table").evaluateAll((tables) =>
    tables.map((table) => {
      const title = table.querySelector("caption")?.textContent ?? "";
      const rows = [...table.querySelectorAll("tr")].map((tr) =>
        [...tr.children].map((cell) => cell.textContent ?? ""),
      );
      return [[title], ...rows];
    }),
  );
  return { heading, sections };
}

test("the ledger panel shows the same groups and figures as pnpm ledger report", async () => {
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  await writeLedger(ledgerFile, [
    attemptRow({
      pr: 1,
      ticket: 1,
      type: "docs",
      usd: 0.8,
      review_minutes: 3,
      ended_at: daysAgo(20),
    }),
    attemptRow({ pr: 2, ticket: 2, usd: 3.1, review_minutes: 9, ended_at: daysAgo(10) }),
    attemptRow({ pr: 3, ticket: 3, usd: 4.25, review_minutes: 12, ended_at: daysAgo(2) }),
    attemptRow({
      pr: 4,
      ticket: 4,
      type: "bugfix",
      agent: "codex",
      usd: 1.4,
      review_minutes: 5,
      ended_at: daysAgo(1),
    }),
    { v: 1, kind: "outcome", recorded_at: daysAgo(0.5), pr: 4, outcome: "reverted" },
  ]);
  const { page } = await launchApp();
  await expectConnected(page, "started");
  const report = page.getByTestId("ledger-report");
  await expect(page.getByRole("radio", { name: "Last 7 days" })).toBeChecked();
  for (const [label, window] of [
    ["Last 7 days", "7d"],
    ["Last 30 days", "30d"],
    ["All time", "all"],
  ] as const) {
    await page.getByRole("radio", { name: label }).click();
    await expect(report).toHaveAttribute("data-window", window);
    await expect(report).toHaveAttribute("data-state", "filled");
    expect(await shownReport(page)).toEqual(cliReport(window));
  }
  await page.getByRole("radio", { name: "Last 30 days" }).click();
  await expect(report).toHaveAttribute("data-window", "30d");
  await page.screenshot({ path: test.info().outputPath("ui-toggles.png"), fullPage: true });
});

test("the ledger panel says so when nothing is recorded yet", async () => {
  const { page } = await launchApp(); // no ledger file at all
  await expectConnected(page, "started");
  const report = page.getByTestId("ledger-report");
  await expect(report).toHaveAttribute("data-state", "empty");
  await expect(report).toHaveText("No attempts recorded yet");

  await writeFile(ledgerFile, "");
  await page.getByRole("radio", { name: "All time" }).click();
  await expect(report).toHaveAttribute("data-window", "all");
  await expect(report).toHaveAttribute("data-state", "empty");
  await expect(report).toHaveText("No attempts recorded yet");
});

test("a malformed ledger shows the reader's error, and the rest of the window still works", async () => {
  await writeFile(ledgerFile, `${JSON.stringify(attemptRow())}\nnot json\n`);
  const { page } = await launchApp();
  await expectConnected(page, "started");
  const report = page.getByTestId("ledger-report");
  await expect(report).toHaveAttribute("data-state", "error");
  await expect(report).toContainText("Ledger line 2: not valid JSON");
  const voice = page.getByRole("checkbox", { name: "Voice mode" });
  await voice.click();
  await expect.poll(savedSettings).toBe("voice=on\n");
});
