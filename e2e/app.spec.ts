// The app around the window: how it finds or starts its engine, what the window may reach, and what
// it says when the engine or Alfred doesn't answer. No look changes any of this, so it runs in one.
import { type ChildProcess, spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { engineHealth } from "../test-support/helpers.ts";
import { seedInReview } from "../test-support/review-seed.ts";
import { expect, IDS, REPO, type Shown, TICKETS, test } from "./window.ts";

const root = resolve(import.meta.dirname, "..");
const look = "midnight";

/** Starts an engine the way a user or script would, outside the app. */
async function startEngineOutsideApp(s: Shown, entry: string): Promise<ChildProcess> {
  const engine = spawn(process.execPath, [join(root, entry)], { env: s.env, stdio: "ignore" });
  await expect.poll(async () => (await engineHealth(s.port))?.pid).toBe(engine.pid);
  return engine;
}

/** How the app got its engine, checked to be the one that answers. */
async function connection(s: Shown) {
  const state = await s.page.evaluate(() => window.istack.connection());
  if (!state.ok) throw new Error(state.error);
  expect(state.pid).toBe((await engineHealth(s.port))?.pid);
  return state;
}

test("starts the engine when none is running", async ({ open }) => {
  const s = await open({
    look,
    before: async ({ port }) => expect(await engineHealth(port)).toBeNull(),
  });
  expect(await connection(s)).toMatchObject({ source: "started" });
});

test("reuses an engine of the same build that is already running", async ({ open }) => {
  let engine: ChildProcess | undefined;
  const before = async (s: Shown) => {
    engine = await startEngineOutsideApp(s, "dist/engine/src/main.js");
  };
  const s = await open({ look, before });
  expect(await connection(s)).toMatchObject({ source: "existing", pid: engine?.pid });
});

test("replaces an engine of another build", async ({ open }) => {
  let exited: Promise<unknown> | undefined;
  // Run from the TypeScript sources, this engine reports a different build than dist/.
  const before = async (s: Shown) => {
    const outdated = await startEngineOutsideApp(s, "engine/src/main.ts");
    exited = new Promise((done) => outdated.once("exit", done));
  };
  const s = await open({ look, before });
  expect(await connection(s)).toMatchObject({ source: "replaced" });
  await exited;
});

test("the window can't navigate away, open windows, or send any other link to the browser", async ({
  open,
}) => {
  const s = await open({ look, seed: (store, dir) => seedInReview(store, REPO, dir, 32, "Mine") });
  await expect(s.card(32)).toBeVisible(); // so the board has PR 132
  const links = [
    "https://example.com/",
    "file:///etc/passwd",
    `https://github.com/${REPO}/pull/999`,
    `https://github.com/${REPO}/settings`,
    `https://github.com/${REPO}/issues/32?x=1`,
    "https://github.com.evil.example/a/b/issues/1",
  ];
  const mine = `https://github.com/${REPO}/pull/132`;
  for (const link of [...links, mine]) {
    expect(await s.page.evaluate((url) => window.open(url) === null, link)).toBe(true);
  }
  await expect.poll(s.opened).toEqual([mine]);

  const navigated = s.page.waitForURL(/example\.com/, { timeout: 2_000 });
  await s.page.evaluate(() => {
    window.location.href = "https://example.com/";
  });
  await expect(navigated).rejects.toThrow();
  // Ask Electron itself: Playwright counts the cancelled navigation as still pending, so page
  // locators would wait on it forever.
  const windows = await s.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((window) => window.webContents.getURL()),
  );
  expect(windows).toEqual([expect.stringMatching(/app\/static\/index\.html$/)]);
});

test("the window can name a ticket's log, never a file", async ({ open }) => {
  const s = await open({ look, issues: TICKETS });
  await expect(s.card(21)).toBeVisible();
  const read = (key: object) =>
    s.page.evaluate(
      (one) => window.istack.log(one as { repo: string; number: number }).catch(String),
      key,
    );
  const none = /This ticket has no log to show/;
  expect(await read({ repo: REPO, number: 21 })).toMatch(none);
  expect(await read({ repo: "/etc/passwd", number: 1, log: "/etc/passwd" })).toMatch(none);
});

test("says when the engine stops answering, keeps what it showed, and recovers", async ({
  open,
}) => {
  const s = await open({ look, issues: TICKETS });
  await expect(s.card(21)).toBeVisible();
  await s.stopEngine();
  await expect(s.by(IDS.status)).toContainText("Can't reach the engine");
  await expect(s.card(21)).toBeVisible();
  await startEngineOutsideApp(s, "dist/engine/src/main.js");
  await expect(s.by(IDS.status)).toHaveCount(0);
});

test("without Alfred's half of the engine the rest of the window works", async ({ open }) => {
  const s = await open({ look, issues: TICKETS });
  await s.app.evaluate(({ ipcMain }) => {
    for (const channel of ["alfred:get", "alfred:write"]) {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => {
        throw new Error('Engine answered 503: {"error":"no claude here"}');
      });
    }
  });
  await s.select(22);
  await s.by(IDS.input).fill("Hello");
  await s.page.evaluate(() => window.istack.sync());
  await expect(s.by(IDS.input)).toHaveValue("Hello");
  await expect(s.action("approve")).toBeEnabled();
  await s.by(IDS.send).click();
  await expect(s.panel("alfred")).toContainText("Alfred can't work right now. No claude here.");
  await expect(s.by(IDS.input)).toHaveValue("Hello"); // not lost
  await s.page.keyboard.press("Escape");
  await expect(s.action("approve")).toBeEnabled();
});
