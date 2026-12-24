// The practice window and what can be done to it: the verbs of drive.ts. Each uses the window as a
// person would (real clicks and keys, through Playwright), and answers one line about what it saw.
import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type ElectronApplication,
  _electron as electron,
  type Locator,
  type Page,
} from "@playwright/test";
import { IDS } from "../../../app/src/window/view.ts";
import { misfits } from "../../../e2e/checks.ts";
import { ROUTES } from "../../../engine/src/api.ts";
import { engineOf, ROOT, type Run, readActions } from "./run-files.ts";
import { electronFlags } from "./video.ts";

/** How long a wait may last: a run's start and Alfred's answer take a few seconds each. */
const WAIT_MS = 30_000;
const ACT_MS = 8_000;
const VALUES = ["action", "category", "id", "panel", "look", "proof"];

/**
 * `card:901`, `group:working/card:901`, `alfred-choice@2`: a test id, with one of its data- values,
 * inside another, or the second of several.
 */
export const selector = (target: string): string => target.split("/").map(one).join(" >> ");

function one(part: string): string {
  const [, id = "", value, nth] = /^([\w-]*)(?::([^@]*))?(?:@(\d+))?$/.exec(part) ?? [];
  if (!Object.values(IDS).includes(id as never)) {
    throw new Error(`no test id "${id || part}": see IDS in app/src/window/view.ts`);
  }
  const having = VALUES.map((name) => `[data-${name}=${JSON.stringify(value)}]`);
  const ticket = `[data-ticket$=${JSON.stringify(`#${value}`)}]`;
  const which = value === undefined ? "" : `:is(${having.join()}, ${ticket})`;
  return `[data-testid="${id}"]${which}${nth ? ` >> nth=${Number(nth) - 1}` : ""}`;
}

type Verb = (...words: string[]) => Promise<string>;

export class PracticeWindow {
  readonly run: Run;
  readonly #env: Record<string, string>;
  #app: ElectronApplication | undefined;
  #shown: Page | undefined;
  /** What went wrong inside the window, which a person wouldn't see. */
  readonly errors: string[] = [];

  constructor(run: Run, env: Record<string, string>) {
    this.run = run;
    this.#env = env;
  }

  get page(): Page {
    if (!this.#shown || this.#shown.isClosed()) throw new Error("the window is closed: use `open`");
    return this.#shown;
  }
  #file = (name: string) => join(this.run.temp, name);
  #at = (target: string): Locator => this.page.locator(selector(target));

  async open(): Promise<string> {
    if (this.#shown && !this.#shown.isClosed()) throw new Error("the window is open already");
    const own = ["--disable-gpu", ...electronFlags(), `--user-data-dir=${this.#file("window")}`];
    const args = [ROOT, ...own];
    this.#app = await electron.launch({ args, env: this.#env });
    const page = await this.#app.firstWindow();
    page.on("pageerror", (error) => this.errors.push(error.message));
    page.on("console", (said) => said.type() === "error" && this.errors.push(said.text()));
    // Links are noted, never opened in the user's own browser.
    await this.#app.evaluate(({ shell }) => {
      const opened: string[] = [];
      Object.assign(globalThis, { opened });
      shell.openExternal = async (url) => void opened.push(url);
    });
    this.#shown = page;
    await page.locator(selector("window")).waitFor({ timeout: WAIT_MS });
    await page.locator(selector("status")).waitFor({ state: "detached", timeout: WAIT_MS });
    return "open";
  }

  /** The middle of a target, as a part of the page's width and height; null when it isn't on show. */
  async spot(target: string): Promise<{ x: number; y: number } | null> {
    const at = this.#at(target).first();
    await at.scrollIntoViewIfNeeded({ timeout: ACT_MS }).catch(() => {}); // the click says why
    const box = await at.boundingBox({ timeout: ACT_MS }).catch(() => null);
    if (!box) return null;
    const { w, h } = await this.page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
    return { x: (box.x + box.width / 2) / w, y: (box.y + box.height / 2) / h };
  }

  /** Quits as Cmd+Q does, with the engine still there. */
  async quit(): Promise<string> {
    const app = this.#app;
    if (!app) return "closed already";
    const gone = new Promise<void>((done) => app.process().once("exit", () => done()));
    await app.evaluate(({ app }) => app.quit()).catch(() => {}); // it may go before it answers
    await gone;
    this.#app = undefined;
    this.#shown = undefined;
    return "the app quit; its engine is still running";
  }

  async stopEngine(): Promise<string> {
    const pid = engineOf(this.run);
    if (!pid) return "no engine was running";
    process.kill(pid, "SIGTERM");
    for (let i = 0; i < 100 && engineOf(this.run); i++)
      await new Promise((r) => setTimeout(r, 200));
    if (engineOf(this.run)) throw new Error("the engine didn't stop within 20 seconds");
    return "the engine stopped";
  }

  /** The engine goes first: the app waits until the pipes it gave the engine close. */
  async close(): Promise<void> {
    await this.stopEngine();
    await this.#app?.close();
    this.#app = undefined;
    this.#shown = undefined;
  }

  async #see(target = "", ...text: string[]): Promise<string> {
    const wanted = this.#at(target).filter(text.length ? { hasText: text.join(" ") } : {});
    await wanted.first().waitFor({ timeout: WAIT_MS });
    return this.#text(target).catch(() => "it showed, and is gone already");
  }

  async #text(target = ""): Promise<string> {
    const all = await this.#at(target).allInnerTexts();
    if (!all.length) throw new Error(`nothing on show is ${target}`);
    return all.map((one) => one.replace(/\s*\n\s*/g, " / ")).join(" || ");
  }

  /** What an attribute says, once it is `value` when one is given: a switch takes a moment to save. */
  async #attr(target = "", name = "", value?: string): Promise<string> {
    const at = this.#at(target);
    const read = () => at.getAttribute(name, { timeout: ACT_MS });
    const end = Date.now() + ACT_MS;
    while (value !== undefined && (await read()) !== value) {
      if (Date.now() > end) throw new Error(`${name} is still ${await read()}, not ${value}`);
      await this.page.waitForTimeout(100);
    }
    return String(await read());
  }

  async #shot(name = ""): Promise<string> {
    if (!/^[\w-]+$/.test(name)) throw new Error("a picture's name is letters, numbers and dashes");
    const file = join(this.run.evidence, `${name}.png`);
    if (
      await access(file).then(
        () => true,
        () => false,
      )
    )
      throw new Error(`${name} is taken`);
    await this.page.screenshot({ path: file, scale: "css" });
    const tree = await this.page.locator("body").ariaSnapshot();
    await writeFile(join(this.run.evidence, `${name}.aria.txt`), `${tree}\n`);
    return file;
  }

  async #size(width = "", height = ""): Promise<string> {
    await this.#app?.evaluate(
      ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]?.setContentSize(w, h),
      [Number(width), Number(height)] as const,
    );
    await this.page.waitForTimeout(300);
    return this.page.evaluate(() => `the window is ${innerWidth} by ${innerHeight}`);
  }

  async #fits(): Promise<string> {
    const { page, wide, outside } = await misfits(this.page);
    if (wide.length + outside.length === 0) return `everything fits at ${page.join(" by ")}`;
    throw new Error(`doesn't fit at ${page.join(" by ")}: ${[...wide, ...outside].join("; ")}`);
  }

  async #board(): Promise<string> {
    const res = await fetch(`http://127.0.0.1:${this.run.port}${ROUTES.conductorBoard}`);
    const { tickets } = (await res.json()) as {
      tickets: { number: number; state: string; category: string; title: string }[];
    };
    return tickets.map((t) => `#${t.number} ${t.category} (${t.state}) ${t.title}`).join("\n");
  }

  async #github(): Promise<string> {
    const issues = JSON.parse(await readFile(this.#file("world.json"), "utf8")) as {
      number: number;
      title: string;
      labels: string[];
    }[];
    return issues.map((one) => `#${one.number} ${one.title} [${one.labels.join(" ")}]`).join("\n");
  }

  /** What has the keyboard, and whether the user can see it. */
  #focus = (): Promise<string> =>
    this.page.evaluate(() => {
      const on = document.activeElement as HTMLElement | null;
      const { testid, ticket, id, action, panel } = on?.dataset ?? {};
      const which = [testid ?? on?.tagName, ticket ?? id ?? action ?? panel].filter(Boolean);
      const { bottom, top } = on?.getBoundingClientRect() ?? { bottom: 0, top: 0 };
      return `${which.join(":")}${bottom > 0 && top < innerHeight ? "" : " (out of sight)"}`;
    });

  /** Every verb, by the name drive.ts takes. SKILL.md's "Drive" lists them. */
  readonly verbs: Record<string, Verb> = {
    click: async (target = "") => {
      await this.#at(target).click({ timeout: ACT_MS });
      return "clicked";
    },
    dblclick: async (target = "") => {
      await this.#at(target).dblclick({ timeout: ACT_MS });
      return "double clicked";
    },
    type: async (target = "", ...text) => {
      await this.#at(target).click({ timeout: ACT_MS });
      await this.page.keyboard.type(text.join(" "));
      return `typed ${text.join(" ").length} characters`;
    },
    long: async (target = "", length = "2000") => {
      await this.#at(target).fill(
        "many words ".repeat(Number(length) / 11 + 1).slice(0, Number(length)),
      );
      return `pasted ${length} characters`;
    },
    press: async (key = "") => {
      await this.page.keyboard.press(key);
      return `pressed ${key}; the keyboard is on ${await this.#focus()}`;
    },
    see: (...words) => this.#see(...words),
    gone: async (target = "") => {
      await this.#at(target).first().waitFor({ state: "hidden", timeout: WAIT_MS });
      return "gone";
    },
    text: (target) => this.#text(target),
    count: async (target = "") => String(await this.#at(target).count()),
    attr: (target, name, value) => this.#attr(target, name, value),
    disabled: async (target = "") => String(await this.#at(target).isDisabled({ timeout: ACT_MS })),
    focus: () => this.#focus(),
    shot: (name) => this.#shot(name),
    size: (width, height) => this.#size(width, height),
    fits: () => this.#fits(),
    board: () => this.#board(),
    github: () => this.#github(),
    settings: () => readFile(this.#file("settings"), "utf8"),
    links: async () =>
      (await this.#app?.evaluate(() => (globalThis as { opened?: string[] }).opened))?.join("\n") ??
      "",
    errors: async () => this.errors.join("\n") || "none",
    finish: async () => {
      await writeFile(this.#file("plan.json.go"), "");
      return "the held run may finish";
    },
    quit: () => this.quit(),
    open: () => this.open(),
    restart: async () => {
      await this.close();
      return this.open();
    },
    "stop-engine": () => this.stopEngine(),
    log: async () =>
      readActions(this.run.evidence)
        .map((one) => one.line)
        .join("\n"),
    userdata: async () => (await this.#app?.evaluate(({ app }) => app.getPath("userData"))) ?? "",
  };
}
