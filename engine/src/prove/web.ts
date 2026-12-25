// A web app, opened for a proof: its files copied, its own script started on one port, and Playwright's
// headless browser on the page. The repo brings only the app. What it may say of itself is in its
// package.json, `"istack": { "script": "dev", "port": 5173 }`; without that its `dev` script is run, else
// `start`, on a free port that it is told as PORT. No other port is ever guessed: it could be another
// run's app.
import { constants, existsSync, lstatSync, realpathSync } from "node:fs";
import { cp, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import type { Browser, BrowserType, Locator, Page } from "@playwright/test";
import { dropped, Inconclusive, NotUp, type Opened, onStop, picture, type Verb } from "./proof.ts";
import { inTime, STUDIO } from "./video.ts";
import { answers, portEnv, Script, seeded, taken, UP_MS } from "./web-script.ts";
import { freePort, type WebSetting, webSetting } from "./web-setting.ts";

/** How long a page may take to open, and what it does once it has. */
const WAIT_MS = 30_000;
const ACT_MS = 8_000;

/**
 * The app's files in a folder of the proof's own, as dev servers write beside what they serve, and the
 * worker's clone isn't theirs to change. Without git's folder and earlier proofs. An old version's packages
 * are a link to the clone's, so those come along whole. Nothing but files, folders and links: an agent's
 * sandbox on a GitHub machine puts a device nobody may read in place of what it guards, such as `.idea`.
 */
async function copyApp(root: string, to: string): Promise<void> {
  const how = { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE };
  const left = [".git", ".verify", "node_modules"];
  const filter = (path: string) => {
    const is = lstatSync(path);
    const plain = is.isFile() || is.isDirectory() || is.isSymbolicLink();
    return plain && !left.includes(relative(root, path));
  };
  await cp(root, to, { ...how, filter });
  const modules = join(root, "node_modules");
  if (existsSync(modules)) await cp(realpathSync(modules), join(to, "node_modules"), how);
}

/** What the app's scripts are given: what the tool has, but for what is the proof's. */
const scriptEnv = (port: number) => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(?:PROVE_|EVIDENCE$)/.test(name)),
  ),
  ...portEnv(port),
});

/** The roles a target may name; Playwright takes any, and a word that is none would never be found. */
const ROLES = [
  ...["alert", "alertdialog", "button", "cell", "checkbox", "combobox", "dialog", "form", "grid"],
  ...["group", "heading", "img", "link", "list", "listbox", "listitem", "main", "menu", "menuitem"],
  ...["navigation", "option", "progressbar", "radio", "region", "row", "searchbox", "slider"],
  ...["spinbutton", "status", "switch", "tab", "table", "tabpanel", "textbox", "treeitem"],
];
const KINDS: Record<string, (page: Page, what: string) => Locator> = {
  label: (page, what) => page.getByLabel(what),
  text: (page, what) => page.getByText(what),
  testid: (page, what) => page.getByTestId(what),
  css: (page, what) => page.locator(what),
};

/** `button:Save`, `label:Email`, `status`, `link:Edit@2`: what a person or a screen reader finds it by. */
export function find(page: Page, target: string): Locator {
  const [, kind = "", what, nth] = /^([a-z]+)(?::(.*?))?(?:@(\d+))?$/.exec(target) ?? [];
  const by = what ? KINDS[kind] : undefined;
  if (!by && !ROLES.includes(kind))
    throw new Error(
      `no target "${target}": say ${Object.keys(KINDS).join(":…, ")}:…, or a role, as button:Save`,
    );
  const at = by
    ? by(page, what ?? "")
    : page.getByRole(kind as "button", what ? { name: what } : {});
  return nth ? at.nth(Number(nth) - 1) : at;
}

/** What a line of a steps file can do on a page. */
export function webVerbs(page: Page, url: string, evidence: string): Record<string, Verb> {
  const at = (target = "") => find(page, target);
  const wait = { timeout: WAIT_MS };
  const act = { timeout: ACT_MS };
  return {
    go: async (path = "/") => {
      if (!path.startsWith("/")) throw new Error("go takes a path of the app, as /settings");
      const answer = await page.goto(new URL(path, url).href, { timeout: UP_MS });
      return `${path} answered ${answer?.status() ?? "nothing"}`;
    },
    see: async (target, ...words) => {
      const wanted = at(target).filter(words.length ? { hasText: words.join(" ") } : {});
      await wanted.first().waitFor(wait);
      const text = await wanted.first().innerText(act);
      return text.replace(/\s*\n\s*/g, " / ") || "it shows";
    },
    gone: async (target) => {
      await at(target)
        .first()
        .waitFor({ ...wait, state: "hidden" });
      return "gone";
    },
    click: async (target) => {
      await at(target).click(act);
      return "clicked";
    },
    type: async (target, ...text) => {
      await at(target).click(act);
      await inTime(page.keyboard.type(text.join(" ")), WAIT_MS);
      return `typed ${text.join(" ").length} characters`;
    },
    press: async (key = "") => {
      await inTime(page.keyboard.press(key), WAIT_MS);
      return `pressed ${key}`;
    },
    shot: (name) => picture(page, evidence, name),
  };
}

/** The middle of a target, as a part of the page's width and height; null when it isn't on show. */
async function spotOn(page: Page, target: string) {
  const at = find(page, target).first();
  await at.scrollIntoViewIfNeeded({ timeout: ACT_MS }); // else the click says why
  const box = await at.boundingBox({ timeout: ACT_MS });
  const size = page.viewportSize();
  if (!box || !size) return null;
  return { x: (box.x + box.width / 2) / size.width, y: (box.y + box.height / 2) / size.height };
}

/**
 * Playwright and its headless browser, where the engine put them (conductor/browser.ts) and says so as
 * PROVE_BROWSER; why there are none is PROVE_NO_BROWSER. Without them nothing can be shown, and it is no fault
 * of the app's.
 */
async function startBrowser(): Promise<Browser> {
  const { PROVE_BROWSER: dir = "", PROVE_NO_BROWSER: why, SANDBOX_RUNTIME } = process.env;
  const executablePath = join(dir, "browser", "chrome-headless-shell");
  if (!dir || !existsSync(executablePath)) {
    const said = dir && (await readFile(join(dir, "why.txt"), "utf8").catch(() => ""));
    const none = why || said || "iStack gets one on a Mac and on GitHub's machines only";
    throw new Inconclusive(`there is no browser here to open it in: ${none}`);
  }
  const { chromium } = (await import(
    pathToFileURL(join(dir, "playwright-core", "index.mjs")).href
  )) as { chromium: BrowserType };
  // The page's network is this machine alone, so no proxy: an agent's sandbox names one for its programs.
  // Chromium's own sandbox can't start inside another, which sets SANDBOX_RUNTIME.
  const args = ["--no-proxy-server", ...(SANDBOX_RUNTIME ? ["--no-sandbox"] : [])];
  return chromium.launch({ executablePath, args }).catch((error: Error) => {
    console.error(error.message);
    throw new Inconclusive("the browser didn't start");
  });
}

/** What the version in `root` says of its app; one with a package.json that says nothing usable can't be started. */
async function settingOf(root: string): Promise<WebSetting> {
  const text = await readFile(join(root, "package.json"), "utf8").catch(() => null);
  try {
    return webSetting(text ?? "{}");
  } catch (error) {
    throw text === null ? error : new NotUp((error as Error).message, "");
  }
}

/** Opens the app in `root`; its pictures go in `evidence`. */
export async function openWeb(root: string, evidence: string): Promise<Opened> {
  const setting = await settingOf(root);
  // The one the engine's lock lets it have, when it is opened behind that.
  const port = Number(process.env.PROVE_PORT) || setting.port || (await freePort());
  if (await answers(port)) throw taken(port);
  const temp = await mkdtemp(join(tmpdir(), "istack-web-"));
  let server: Script | undefined;
  let browser: Browser | undefined;
  const close = async () => {
    await browser?.close().catch(() => {}); // it may have crashed
    await server?.end();
    await dropped(temp);
  };
  onStop(close);
  try {
    browser = await startBrowser();
    await copyApp(root, join(temp, "app"));
    if (await answers(port)) throw taken(port); // since: a browser and a copy take a while
    const place = { cwd: join(temp, "app"), env: scriptEnv(port) };
    const run = (script: string) => {
      server = new Script([process.execPath, "--run", script], place);
      return server;
    };
    if (setting.seed) await seeded(run(setting.seed), setting.seed);
    const app = run(setting.script);
    await app.up(port);
    const own = browser;
    const url = `http://localhost:${port}/`;
    // Not the browser's own newPage: a script can open no other tab beside such a page.
    const used = await own.newContext({ viewport: { width: 1100, height: 720 } });
    const page = await used.newPage();
    await page.goto(url, { timeout: UP_MS }).catch((error: Error) => {
      throw app.notUp(error.message.split("\n")[0] ?? "");
    });
    return {
      ...{ page, verbs: webVerbs(page, url, evidence), reopens: [], close },
      spot: (target) => spotOn(page, target),
      studio: async () => {
        const made = await (await own.newContext()).newPage();
        await made.goto(pathToFileURL(STUDIO).href);
        return { page: made, close: () => made.close() };
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
