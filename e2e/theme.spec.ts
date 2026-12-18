// The redesign's look (docs/plans/app-redesign-v1.md): the shared design tokens load and follow the
// system's light or dark, Reduce Motion stops every animation and transition, and the shell,
// Settings and Ledger are captured in both themes. ISTACK_PROOF_DIR, when set, also gets the
// screenshots (`docs/proof/redesign-shell/` holds the PR's).
import { writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { _electron, type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { readRepo } from "../engine/src/registry.ts";
import { fakeGhBin, issue, writeWorld } from "../test-support/github-fake.ts";
import { engineHealth, freePort, tempSettingsFile } from "../test-support/helpers.ts";
import { attemptRow, writeLedger } from "../test-support/ledger-fixtures.ts";

const repoRoot = resolve(import.meta.dirname, "..");
let electronApp: ElectronApplication | undefined;
let enginePort = 0;

test.afterEach(async () => {
  const engine = await engineHealth(enginePort);
  if (engine) process.kill(engine.pid, "SIGTERM"); // first: the app waits on the engine's pipes
  await electronApp?.close();
  electronApp = undefined;
});

/** Opens the app on a temp folder (never ~/.istack/) and waits until the engine answers it. */
async function openApp(prepare?: (folder: string, env: Record<string, string>) => Promise<void>) {
  enginePort = await freePort();
  const folder = dirname(await tempSettingsFile());
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    ISTACK_ENGINE_PORT: String(enginePort),
    ISTACK_SETTINGS: join(folder, "settings"),
    ISTACK_LEDGER: join(folder, "ledger.jsonl"),
    ISTACK_DB: join(folder, "conductor.db"),
    ISTACK_NO_FOCUS: "1",
  };
  await prepare?.(folder, env);
  const packaged = process.env.ISTACK_APP;
  electronApp = await _electron.launch({
    ...(packaged ? { executablePath: join(packaged, "Contents/MacOS/iStack") } : {}),
    args: [...(packaged ? [] : [repoRoot]), "--disable-gpu"],
    env,
  });
  const page = await electronApp.firstWindow();
  await expect(page.getByTestId("engine-status")).toHaveAttribute("data-state", "connected");
  return page;
}

const token = (page: Page, name: string) =>
  page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
const background = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);

test("the design tokens load, and light and dark follow the system", async () => {
  const page = await openApp();
  for (const name of ["--sans", "--text-md", "--s4", "--r", "--shadow", "--ease", "--dur-base"]) {
    expect(await token(page, name), name).not.toBe("");
  }
  await page.emulateMedia({ colorScheme: "light" });
  expect(await token(page, "--accent")).toBe("#bb3e0b");
  expect(await background(page)).toBe("rgb(244, 242, 238)");
  await page.emulateMedia({ colorScheme: "dark" });
  expect(await token(page, "--accent")).toBe("#ff8f57");
  expect(await background(page)).toBe("rgb(22, 20, 18)");
});

/**
 * Everything on the page that moves: each element, ::before or ::after whose animation or
 * transition lasts longer than 0.1 ms, then each animation still running.
 */
const moving = (page: Page) =>
  page.evaluate(() => {
    const longest = (list: string) =>
      Math.max(
        ...list
          .split(",")
          .map((one) => (Number.parseFloat(one) || 0) / (/ms$/.test(one) ? 1000 : 1)),
      );
    const lasts = (style: CSSStyleDeclaration) =>
      Math.max(longest(style.animationDuration), longest(style.transitionDuration)) > 0.0001;
    const styled = [...document.querySelectorAll("*")].flatMap((element) =>
      [null, "::before", "::after"]
        .filter((pseudo) => lasts(getComputedStyle(element, pseudo)))
        .map(
          (pseudo) =>
            `${element.tagName.toLowerCase()}#${element.id}.${element.className}${pseudo ?? ""}`,
        ),
    );
    const running = document
      .getAnimations()
      .filter((animation) => animation.playState === "running")
      .map((animation) => `running ${(animation as CSSAnimation).animationName ?? "transition"}`);
    return [...styled, ...running];
  });

test("Reduce Motion turns off every animation and transition", async () => {
  const page = await openApp();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(page.getByRole("checkbox", { name: "Voice mode" })).toBeEnabled();
  expect(await moving(page)).not.toEqual([]); // the switches slide, the connected light pulses
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(() => moving(page)).toEqual([]);
});

test("the section links scroll to each section and mark it, and the URL stays put", async () => {
  const page = await openApp();
  const url = page.url();
  const links = page.getByRole("navigation", { name: "Sections" }).getByRole("link");
  await expect(links).toHaveText(["Approvals", "Settings", "Ledger"]);
  for (const name of ["Ledger", "Settings", "Approvals"]) {
    await links.filter({ hasText: name }).click();
    await expect(links.filter({ hasText: name })).toHaveAttribute("aria-current", "true");
    await expect(links.and(page.locator("[aria-current]"))).toHaveCount(1);
    await expect(page.getByRole("heading", { name, level: 2 })).toBeFocused();
    await expect(page.getByRole("heading", { name, level: 2 })).toBeInViewport();
  }
  expect(page.url()).toBe(url);
});

/**
 * The focus ring on what has keyboard focus: its own outline, or for a switch or a segmented
 * choice (an invisible input), the outline of the track or pill drawn next to it.
 */
const focusRing = (page: Page) =>
  page.evaluate(() => {
    const focused = document.activeElement as HTMLElement;
    const drawn = focused.matches(".sw input, .seg input") ? focused.nextElementSibling : focused;
    const style = getComputedStyle(drawn as Element);
    const name = focused.getAttribute("aria-label") ?? focused.textContent?.trim() ?? "";
    const label = focused.closest("label")?.textContent?.trim();
    return {
      what: `${focused.tagName.toLowerCase()} ${label ?? name}`.trim(),
      ring: style.outlineStyle !== "none" && style.outlineWidth !== "0px",
    };
  });

test("keyboard focus is visible on every control the Tab key reaches", async () => {
  const page = await openApp();
  await expect(page.getByRole("checkbox", { name: "Voice mode" })).toBeEnabled();
  await expect(page.getByRole("checkbox", { name: "devin" })).toBeEnabled();
  // Sync is disabled until the approval queue loads; wait, so the first pass reaches it.
  await expect(page.getByTestId("approvals")).toHaveAttribute("data-state", "ready");
  const seen: string[] = [];
  for (let step = 0; step < 14; step++) {
    await page.keyboard.press("Tab");
    const { what, ring } = await focusRing(page);
    expect(ring, `no focus ring on ${what}`).toBe(true);
    seen.push(what);
  }
  for (const control of [
    "a Settings",
    "button Sync",
    "input Voice mode",
    "input codex",
    "input Last 7 days",
  ])
    expect(seen).toContain(control);
});

/** Where a screenshot goes: the test's output, or ISTACK_PROOF_DIR when set. */
function shot(name: string) {
  const proof = process.env.ISTACK_PROOF_DIR;
  return proof ? join(resolve(proof), name) : test.info().outputPath(name);
}

test("screenshots of the shell, Settings and Ledger, light and dark", async () => {
  const page = await openApp(async (folder, env) => {
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    await writeLedger(env.ISTACK_LEDGER as string, [
      attemptRow({ pr: 30, ticket: 30, usd: 5.41, review_minutes: 6, ended_at: daysAgo(1) }),
      attemptRow({
        pr: 29,
        ticket: 29,
        type: "docs",
        usd: 0.9,
        review_minutes: 2,
        ended_at: daysAgo(3),
      }),
      attemptRow({
        pr: 28,
        ticket: 28,
        agent: "codex",
        usd: 1.2,
        review_minutes: 4,
        ended_at: daysAgo(9),
      }),
    ]);
    // GitHub is a fake gh answering from a world file; a no-op claude stands in for any worker.
    const bin = join(folder, "bin");
    const world = join(folder, "world.json");
    await fakeGhBin(bin, world, await readRepo(join(repoRoot, ".istack", "agents.yaml")));
    await writeWorld(
      world,
      issue(21, ["status:triage", "type:docs", "risk:low", "complexity:low", "size:S"], {
        title: "Fix a typo in the README",
      }),
      issue(23, ["status:triage", "type:feature", "risk:medium", "size:L"], {
        title: "Rewrite the engine in another language",
      }),
    );
    await writeFile(join(bin, "claude"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    env.PATH = `${bin}:${process.env.PATH}`;
  });
  await expect(page.getByTestId("ledger-report")).toHaveAttribute("data-state", "filled");
  // Sync once the queue has loaded, then wait for the sync itself to finish.
  const queueReady = () =>
    expect(page.getByTestId("approvals")).toHaveAttribute("data-state", "ready");
  await queueReady();
  await page.getByRole("button", { name: "Sync" }).click();
  await queueReady();
  await expect(page.getByTestId("awaiting").getByRole("listitem")).toHaveCount(1);
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await page.evaluate(() => window.scrollTo(0, 0)); // the links stick to the top, not mid-page
    await page.screenshot({ path: shot(`shell-${scheme}.png`), fullPage: true });
    await page.getByTestId("settings").screenshot({ path: shot(`settings-${scheme}.png`) });
    await page.getByTestId("ledger").screenshot({ path: shot(`ledger-${scheme}.png`) });
  }
  // A focus ring, reached by keyboard so it shows as it does for the user.
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.getByRole("checkbox", { name: "Voice mode" }).focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await page.getByTestId("settings").screenshot({ path: shot("focus-light.png") });
});
