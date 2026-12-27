// The window for the e2e tests: the built app on a temp world (a fake gh and claude, its own store,
// ledger, settings and port; never ~/.istack), opened in one look, and found only by view.ts's IDS,
// so the same tests run in every look.

import { execFile } from "node:child_process";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  test as base,
  type ElectronApplication,
  expect,
  type Locator,
  type Page,
} from "@playwright/test";
import { IDS } from "../app/src/window/view.ts";
import { LOOKS, type Look } from "../engine/src/api.ts";
import { openStore, type TicketStore } from "../engine/src/conductor/store.ts";
import { readRepo } from "../engine/src/registry.ts";
import { issue, writeWorld } from "../test-support/github-fake.ts";
import { engineHealth, freePort } from "../test-support/helpers.ts";
import { writeLedger } from "../test-support/ledger-fixtures.ts";
import { NOBODYS, withNobodysRule } from "../test-support/nobodys-rule.ts";
import { greenWorld, type PrWorld } from "../test-support/pr-fake.ts";
import { switchReviews } from "../test-support/review-world.ts";
import { windowGhBin } from "../test-support/window-gh-cli.ts";
import * as fakes from "../test-support/worker-fake.ts";
import { launchApp } from "./build.ts";

export { expect, IDS, LOOKS };

/** The repo the engine works on, so the fake GitHub holds that one. */
export const REPO = await readRepo(fakes.REGISTRY);

export const GOAL = "The README opens with what the app does.";
export const BODY = `### Goal
${GOAL}

### Why
New people can't tell what it is for.

### Done criteria
- [ ] The first line says it. Check: \`engine/test/answer.test.ts\`
- [ ] The window shows it. Check: an e2e test with a screenshot
`;
/** A docs ticket with all its sections, for a test that needs its own. */
export const docsIssue = (n: number, title: string): fakes.RunIssue => ({
  ...issue(n, fakes.DOCS_TICKET, { title }),
  body: BODY,
});
const FEATURE = ["status:triage", "type:feature", "risk:medium"];
/** A docs ticket with all its sections, a feature with none, and one that no agent can take. */
export const TICKETS: fakes.RunIssue[] = [
  { ...issue(21, fakes.DOCS_TICKET, { title: "Say what the app does" }), body: BODY },
  issue(22, [...FEATURE, "complexity:medium", "size:M"], { title: "Show the total in the title" }),
  issue(23, NOBODYS, { title: "Rewrite the engine in another language" }),
];

export interface Setup {
  look: Look;
  issues?: fakes.RunIssue[];
  /** Puts tickets in the store before the app opens. */
  seed?: (store: TicketStore, dir: string) => void;
  /** Automatic reviews on or off; on when not said. */
  reviews?: boolean;
  ledger?: object[];
  /** Runs just before the app opens. */
  before?: (shown: Shown) => Promise<void>;
}

/** How long a close takes before it says what it waits for: longer than an engine may take to end (main.ts). */
const LATE_MS = 40_000;

/** An app window and what a test needs around it. */
export class Shown {
  readonly look: Look;
  readonly w: fakes.RunWorld;
  readonly port: number;
  readonly env: Record<string, string>;
  /** What the app is opened with besides. */
  readonly args: string[] = [];
  app!: ElectronApplication;
  page!: Page;

  constructor(look: Look, w: fakes.RunWorld, port: number, env: Record<string, string>) {
    this.look = look;
    this.w = w;
    this.port = port;
    this.env = env;
  }

  file = (name: string) => join(this.w.dir, name);
  by = (id: string, more = ""): Locator => this.page.locator(`[data-testid="${id}"]${more}`);
  card = (n: number) => this.by(IDS.card, `[data-ticket="${REPO}#${n}"]`);
  group = (category: string) => this.by(IDS.group, `[data-category="${category}"]`);
  /** The ticket's card, in that group. */
  cardIn = (category: string, n: number) => this.group(category).locator(this.card(n));
  action = (name: string) => this.by(IDS.action, `[data-action="${name}"]`);
  panel = (name: string) => this.by(IDS.panel, `[data-panel="${name}"]`);
  option = (id: string, value: string) => this.by(id, `[data-id="${value}"]`);

  /** Presses one of the settings' switches. */
  async toggle(name: string): Promise<void> {
    await this.by(IDS.openSettings).click();
    await this.option(IDS.toggle, name).click();
    await this.page.keyboard.press("Escape");
  }

  /** Opens a ticket and waits until it is the one on show. */
  async select(n: number): Promise<void> {
    await this.card(n).click();
    await expect(this.by(IDS.ticket)).toHaveAttribute("data-ticket", `${REPO}#${n}`);
  }

  /**
   * Opens a panel by its button and waits for `answer`, words the engine answers it with. They come
   * after the panel; amid a contrast check, they would be measured on a picture taken before them.
   */
  async openPanel(button: string, answer: string): Promise<void> {
    await this.by(button).click();
    await expect(this.by(IDS.panel)).toBeVisible();
    await expect(this.by(IDS.panel)).toContainText(answer, { timeout: 40_000 }); // as a report's may
  }

  /** What GitHub's issues are from now on; the window sees it at its next check. */
  issues = (...issues: fakes.RunIssue[]) => writeWorld(this.file("world.json"), ...issues);
  proof = (world: PrWorld) => writeFile(this.file("proof.json"), JSON.stringify(world));

  store<T>(read: (store: TicketStore) => T): T {
    const store = openStore(this.file("conductor.db"));
    try {
      return read(store);
    } finally {
      store.close();
    }
  }
  stored = (n: number) => this.store((store) => store.routedTicket(REPO, n));

  /** Opens the app; `look` is the one it should come up in. */
  async launch(look = this.look): Promise<void> {
    this.app = await launchApp(this.env, this.args);
    this.page = await this.app.firstWindow();
    // Links are recorded, never opened in a real browser.
    await this.app.evaluate(({ shell, BrowserWindow }) => {
      const opened: string[] = [];
      Object.assign(globalThis, { opened });
      shell.openExternal = async (url) => void opened.push(url);
      BrowserWindow.getAllWindows()[0]?.setContentSize(1100, 720);
    });
    await expect(this.by(IDS.window)).toHaveAttribute("data-look", look);
    await expect(this.by(IDS.status)).toHaveCount(0, { timeout: 20_000 }); // the engine starts
  }

  /** A write straight to the engine, as another client would make it. */
  async engine(path: string): Promise<void> {
    const headers = { "content-type": "application/json" };
    const url = `http://127.0.0.1:${this.port}${path}`;
    const answer = await fetch(url, { method: "POST", headers, body: "{}" });
    expect(answer.ok).toBe(true);
  }

  opened = () => this.app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened);

  async stopEngine(): Promise<void> {
    const engine = await engineHealth(this.port);
    if (engine) process.kill(engine.pid, "SIGTERM");
    await expect.poll(() => engineHealth(this.port), { timeout: 30_000 }).toBeNull();
  }

  /**
   * The engine goes first: the app waits until the pipes it gave the engine close. A close that takes long
   * is still waited for, and what it waits for is written down: a test that runs out of time says nothing.
   */
  async close(): Promise<void> {
    let pid: number | undefined;
    let at = "the engine to answer";
    const late = setTimeout(() => void this.#sayLate(at, pid), LATE_MS);
    try {
      pid = (await engineHealth(this.port))?.pid;
      at = "the engine to stop listening";
      await this.stopEngine();
      at = "the app to quit";
      await this.app?.close();
    } finally {
      clearTimeout(late);
    }
  }

  /** The app's process, or that there is none to ask for: Playwright throws once it has closed. */
  #appPid(): number | string {
    try {
      return this.app?.process().pid ?? "gone";
    } catch {
      return "gone";
    }
  }

  async #sayLate(at: string, engine: number | undefined): Promise<void> {
    const log = await readFile(this.file("engine.log"), "utf8").catch(String);
    const { stdout } = await promisify(execFile)("ps", [
      "-A",
      "-o",
      "pid,ppid,pgid,stat,etime,args",
    ]);
    const pids = `the engine was ${engine ?? "not answering"}, the app is ${this.#appPid()}`;
    const all = stdout.split("\n").map((line) => line.slice(0, 200));
    console.error(`closing waits for ${at}; ${pids}\n${log}\n${all.join("\n")}`);
  }

  async restart(): Promise<void> {
    await this.close();
    await this.launch();
  }

  /** Where a test's screenshot goes: its output, or ISTACK_PROOF_DIR when set. */
  #picture(name: string): string {
    const proof = process.env.ISTACK_PROOF_DIR;
    const file = `${this.look}-${name}.png`;
    return proof ? join(resolve(proof), file) : test.info().outputPath(file);
  }

  async shoot(name: string): Promise<void> {
    await this.page.screenshot({ path: this.#picture(name) });
  }

  /** The same of a window whose text is zoomed, of which Playwright's own picture shows only a part. */
  async shootZoomed(name: string): Promise<void> {
    const png = await this.app.evaluate(async ({ BrowserWindow }) => {
      const shot = await BrowserWindow.getAllWindows()[0]?.webContents.capturePage();
      return shot?.toPNG().toString("base64") ?? "";
    });
    await writeFile(this.#picture(name), Buffer.from(png, "base64"));
  }
}

async function open(setup: Setup): Promise<Shown> {
  const w = await fakes.runWorld();
  const port = await freePort();
  const registry = join(w.dir, "agents.yaml");
  const text = await readFile(fakes.REGISTRY, "utf8");
  await writeFile(registry, withNobodysRule(switchReviews(text, setup.reviews ?? true)));
  await copyFile(join(dirname(fakes.REGISTRY), "prices.yaml"), join(w.dir, "prices.yaml"));
  const env = { ...fakes.engineEnv(w, port), ISTACK_NO_FOCUS: "1", ISTACK_REGISTRY: registry };
  const shown = new Shown(setup.look, w, port, env);
  await writeFile(shown.file("settings"), `look=${setup.look}\n`);
  await shown.issues(...(setup.issues ?? []));
  await shown.proof(greenWorld(REPO));
  const files = {
    issues: shown.file("world.json"),
    prs: w.prsFile,
    proof: shown.file("proof.json"),
  };
  await windowGhBin(w.bin, files, REPO);
  if (setup.ledger) await writeLedger(shown.file("ledger.jsonl"), setup.ledger);
  shown.store((store) => setup.seed?.(store, w.dir));
  return shown;
}

/** `open` gives a window that is closed, with its engine, when the test ends. */
export const test = base.extend<{ open: (setup: Setup) => Promise<Shown> }>({
  open: async ({ browserName: _ }, use) => {
    const all: Shown[] = [];
    await use(async (setup) => {
      const shown = await open(setup);
      all.push(shown);
      await setup.before?.(shown);
      await shown.launch();
      return shown;
    });
    await Promise.all(all.map((shown) => shown.close()));
  },
});
