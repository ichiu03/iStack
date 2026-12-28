// Proves something in one command, and keeps what came of it: opens an app, does the steps in a file, films
// them and closes it; or runs one command and keeps what it printed. What every kind of app shares: iStack's
// own is .claude/skills/verify-istack/prove.ts, a web app's is prove.ts here, and README.md says how to use it.
//
//   node prove.ts <name> [--at <commit>] <steps file> [words for the app]
//   node prove.ts <name> [--at <commit>] --run <program> [words]
//
// It all happens inside this one command since an agent's sandbox on a GitHub machine ends every
// program of a command with it. `--at` does the same on the files of an earlier commit, with this
// version of the tool: how a bug is shown on the old version by the steps that show it gone.
//
// A steps file is short lines, one a step, or a script (.mjs, .js, .mts or .ts) that is given Playwright's
// `page`. A script runs here, beside the app it drives and behind whatever keeps that in.
//
// Each proof is a folder of its name in $EVIDENCE (`.verify/evidence` without it), with its files and
// `proof.json` (the type Shown), which the engine reads (engine/src/conductor/evidence.ts). All of it is the
// agent's own word: its app and its script run as this program, and could write anything there.
//
// The engine puts a copy of this folder in a run's own (conductor/prove-tool.ts), so nothing here may
// import anything but Node's own modules and its neighbours, types aside.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
} from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import type { Page } from "@playwright/test";
import type { Shown, ShownFile } from "../api.ts";
import { Film, type Frame, inTime, type Studio } from "./video.ts";
import { askId, NOT_UP } from "./web-setting.ts";

/** The most of a command's output that is kept: its end, where what went wrong is. */
const OUTPUT = 64 * 1024;
/** How long the engine may take to open the app for an agent: longer than it gives itself. */
const ASK_MS = 8 * 60_000;
/** All the steps have to end by then: before the engine closes the app, so that a page that hangs is said to. */
const STEPS_MS = 3.5 * 60_000;
const USE =
  "Use: prove.ts <name> [--at <commit>] <steps file> [words], or … --run <program> [words]";
/** What a steps file that is a script ends in. */
const SCRIPT = /^\.(?:mjs|js|mts|ts)$/;
/**
 * How it ends when nothing was shown either way, as a shell says of what never started: a fresh agent's
 * check that ends so is no failure of the change's (review/check-place.ts).
 */
const NOTHING_SHOWN = 126;

export type Verb = (...words: string[]) => Promise<string>;

/** An app that is open. */
export interface Opened {
  /** What is used and filmed. */
  readonly page: Page;
  /** What a line of a steps file can do, by its first word. `shot` answers the picture's file. */
  verbs: Record<string, Verb>;
  /** Those that close or open its window: it is another page to film after them. */
  reopens: string[];
  /** The middle of a target, as a part of the page's width and height; null when it isn't on show. */
  spot(target: string): Promise<Frame["spot"]>;
  studio(): Promise<Studio>;
  /** Closes it and takes away what it made, but for the proof. */
  close(): Promise<void>;
}

/** One kind of app, for a version of it. */
export interface App {
  /** That version's files. */
  root: string;
  /** Throws or stops when the words after the steps file aren't for it. */
  check?(words: string[]): void;
  /** Makes it ready, where the command's own sandbox may: not where the engine opens it. */
  build?(): void;
  /** What proves the same on an earlier version whose files are in `files`: a script, and its first words. */
  onOld(files: string): string[];
  /** Opens it; its pictures go in `evidence`. */
  open(name: string, evidence: string, words: string[]): Promise<Opened>;
  /** How long its steps may take in all, from the start: STEPS_MS when it doesn't say. */
  mostMs?: number;
}

/** Why an app couldn't be opened through no fault of its own, so nothing is shown either way. */
export class Inconclusive extends Error {}
/** Why an app didn't come up, with the last it printed. */
export class NotUp extends Error {
  readonly printed: string;
  constructor(why: string, printed: string) {
    super(why);
    this.printed = printed;
  }
}

/** Has the app closed when this command is stopped; an App says so before it starts anything. */
export function onStop(close: () => Promise<void>): void {
  for (const name of ["SIGINT", "SIGTERM"] as const) {
    process.once(name, () => void close().finally(() => process.exit(1)));
  }
}

export function stop(why: string, code = 1): never {
  console.error(why);
  process.exit(code);
}

/** What a command prints, or "" when it fails, as lsof and ps do when they find nothing. */
export function said(command: string, ...args: string[]): string {
  try {
    return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return "";
  }
}

/** The commands in a text, one a line: "quotes" keep words together, # starts a note. */
export const commandsIn = (text: string): string[][] =>
  text
    .split("\n")
    .filter((line) => line.trim() && !line.trim().startsWith("#"))
    .map((line) =>
      [...line.matchAll(/"([^"]*)"|(\S+)/g)].map(([, quoted, bare]) => quoted ?? bare ?? ""),
    );

/** A picture of the page as `name`.png in `folder`, with what a screen reader is told; answers its file. */
export async function picture(page: Page, folder: string, name = ""): Promise<string> {
  if (!/^[\w-]+$/.test(name)) throw new Error("a picture's name is letters, numbers and dashes");
  const file = join(folder, `${name}.png`);
  if (existsSync(file)) throw new Error(`${name} is taken`);
  await page.screenshot({ path: file, scale: "css" });
  const tree = await page.locator("body").ariaSnapshot();
  await writeFile(join(folder, `${name}.aria.txt`), `${tree}\n`);
  return file;
}

/** Words as one line, each with a space in it quoted: so two that did other things never read the same. */
const asLine = (all: string[]) =>
  all.map((one) => (/^$|[\s"]/.test(one) ? JSON.stringify(one) : one)).join(" ");
const firstLine = (error: unknown) =>
  stripVTControlCharacters(String((error as Error)?.message ?? error)).split("\n")[0] ?? "";

const git = (root: string, ...args: string[]) => said("git", "-C", root, ...args).trim();

function commitOf(root: string, ref: string): string {
  const id = git(root, "rev-parse", "--verify", `${ref}^{commit}`);
  if (!/^[0-9a-f]{40}$/.test(id)) stop(`There is no commit ${ref} here.`);
  return id;
}

/** What was asked, from the command's words. */
interface Asked {
  name: string;
  at: string | undefined;
  what: string;
  words: string[];
  /** Where the proof goes. */
  folder: string;
}

function readWords({ root }: App, [name = "", ...rest]: string[]): Asked {
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name))
    stop(`A proof's name is small letters, numbers and dashes.\n${USE}`);
  const at = rest[0] === "--at" ? rest.splice(0, 2)[1] : undefined;
  const [what = "", ...words] = rest;
  if (!what) stop(USE);
  const folder = resolve(process.env.EVIDENCE ?? join(root, ".verify/evidence"), name);
  return { name, at, what, words, folder };
}

/** Does the same on the files of `commit`, in a folder of their own with this one's packages. */
function onOldVersion(app: App, { name, what, words, folder }: Asked, commit: string): never {
  const id = commitOf(app.root, commit);
  const old = mkdtempSync(join(tmpdir(), "istack-old-"));
  const tar = join(old, "files.tar");
  const files = join(old, "repo");
  mkdirSync(files);
  execFileSync("git", ["-C", app.root, "archive", "--output", tar, id]);
  execFileSync("tar", ["-xf", tar, "-C", files]);
  const [script = "", ...first] = app.onOld(files);
  const modules = join(app.root, "node_modules");
  if (existsSync(modules)) symlinkSync(modules, join(files, "node_modules"));
  const same = what === "--run" ? [what, ...words] : [resolve(what), ...words];
  const { status } = spawnSync(process.execPath, [script, ...first, name, ...same], {
    ...{ cwd: files, stdio: "inherit" },
    env: {
      ...{ ...process.env, EVIDENCE: resolve(folder, "..") },
      ...{ PROVE_COMMIT: id, PROVE_CLONE: app.root },
    },
  });
  execFileSync("/bin/rm", ["-rf", old]);
  process.exit(status ?? 1);
}

/** Leaves an ask for the engine in `asks`; answers its name, which is made of what it says. */
async function leave(asks: string, root: string, asked: Asked): Promise<string> {
  const { name, at, what, words } = asked;
  const text = JSON.stringify({
    ...{ name, at: at ? commitOf(root, at) : null, root: realpathSync(root) },
    steps: readFileSync(what, "utf8"),
    script: SCRIPT.test(extname(what)) ? extname(what) : null,
    look: words[0] ?? null,
    once: randomUUID(),
  });
  // The app's code may write where asks are left, and could put another in its place.
  const id = askId(name, text);
  mkdirSync(asks, { recursive: true });
  await writeFile(join(asks, `${id}.part`), text);
  renameSync(join(asks, `${id}.part`), join(asks, `${id}.json`));
  return id;
}

/**
 * Has the engine open the app and do the steps, where this command's own sandbox can't: an agent's on a
 * Mac (engine/src/conductor/proof-desk.ts). What came of it is in `desk`, which this may only read.
 */
async function ask(app: App, asked: Asked, desk: string, evidence: string): Promise<never> {
  const { at, folder } = asked;
  if (!at) app.build?.(); // the engine's run may change nothing here
  const id = await leave(process.env.PROVE_ASKS ?? join(evidence, "..", "asks"), app.root, asked);
  const answer = join(desk, `${id}.json`);
  const until = Date.now() + ASK_MS;
  while (!existsSync(answer)) {
    if (Date.now() > until) stop("iStack didn't open the app in time.", NOTHING_SHOWN);
    await sleep(200);
  }
  const { status, said, late } = JSON.parse(readFileSync(answer, "utf8")) as {
    status: number;
    said: string;
    late?: boolean;
  };
  const made = existsSync(join(desk, id));
  if (made) cpSync(join(desk, id), folder, { recursive: true });
  console.log(said.trimEnd());
  if (!made || late) process.exit(NOTHING_SHOWN);
  console.log(`(iStack opened it for you: its files are in ${folder})`);
  process.exit(status);
}

/** What a command says that never got to what it was to run, and what that means. */
const NOTHING_RAN: [RegExp, string][] = [
  [
    /ERR_MODULE_NOT_FOUND|Cannot find (?:module|package) |Failed to resolve import /,
    "a module it needs isn't there",
  ],
  [/No test files found/, "it found no tests"],
  [/can't open file '|Could not find '/, "its script isn't there"],
];

type Script = (given: { page: Page; shot: unknown; step: unknown }) => unknown;

/** A script's default function, or why it has none. */
const load = (file: string): Promise<{ run?: Script; why?: string }> =>
  import(pathToFileURL(resolve(file)).href).then(
    ({ default: run }) =>
      typeof run === "function"
        ? { run }
        : {
            why: "it has no default function: export default async ({ page, shot, step }) => { … }",
          },
    (error: unknown) => ({ why: `it couldn't be loaded: ${firstLine(error)}` }),
  );

/** One proof as it is made. */
class Proof {
  readonly #app: App;
  readonly #asked: Asked;
  readonly #folder: string;
  readonly shown: Shown;
  /** How it ends when that isn't by whether the steps worked. */
  #ends?: number;
  readonly #until: number;

  constructor(app: App, asked: Asked) {
    this.#app = app;
    this.#asked = asked;
    this.#folder = asked.folder;
    this.#until = Date.now() + (app.mostMs ?? STEPS_MS);
    const old = process.env.PROVE_COMMIT;
    this.shown = {
      ...{ v: 1, name: asked.name, at: new Date().toISOString() },
      commit: old ?? git(app.root, "rev-parse", "HEAD"),
      // The proof's own folder isn't a change, wherever it is.
      changed: !old && git(app.root, "status", "--porcelain", "--", ".", ":!.verify") !== "",
      ...{ steps: [], ok: false, files: [] },
    };
  }

  #add(file: string, kind: ShownFile["kind"], says: string): void {
    this.shown.files.push({ file, kind, says });
  }

  /** On an earlier version's files: a file those words name that only the clone they came from has; else undefined. */
  #onlyInClone(words: string[]): string | undefined {
    const clone = process.env.PROVE_CLONE;
    if (!clone) return undefined;
    const there = words
      .map((one) => resolve(clone, one.replace(/^--?[\w-]+=/, "")))
      .filter(existsSync);
    const paths = there.map((one) => relative(clone, realpathSync(one)));
    const old = this.#app.root;
    return paths.find((one) => one && !one.startsWith("..") && !existsSync(join(old, one)));
  }

  /** Why a command that failed never got to what it was to run, if it didn't: its failing then shows nothing. */
  #neverRan(status: number | null, all: string, words: string[]): string | undefined {
    if (status === 126 || status === 127) return "a program wasn't found, or couldn't be started";
    const missing = this.#onlyInClone(words);
    if (missing) return `the old version has no ${missing}`;
    return NOTHING_RAN.find(([says]) => says.test(all))?.[1];
  }

  /** One command of the project's, and what it printed. */
  async command(command: string[]): Promise<void> {
    const line = asLine(command);
    const { ok, end, why, unstarted, kept } = this.#ran(command);
    await this.#output(`$ ${line}\n${kept}\n(${end})\n`, line);
    const answer = why ? `${end}: ${why}` : end;
    this.shown.steps.push({ line, ok, answer, ...(unstarted && { unstarted }) });
    this.shown.ok = ok;
    console.log(`${kept}\n(${end})`);
    if (unstarted)
      console.log(
        `It never ran: ${why ?? end}. So this shows nothing. Is every path right, and quoted? For --at, keep a new test or script outside the clone, as in the outbox.`,
      );
  }

  /** Runs it: how it ended, the end of what it printed, and whether and why it never got to what it was to run. */
  #ran(command: string[]) {
    const [program = "", ...args] = command;
    const { status, signal, error, stdout, stderr } = spawnSync(program, args, {
      ...{ cwd: this.#app.root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    });
    const all = stripVTControlCharacters(`${stdout ?? ""}${stderr ?? ""}`).trimEnd();
    const kept = all.length > OUTPUT ? `(its start is left out)\n${all.slice(-OUTPUT)}` : all;
    const ok = status === 0;
    const end = error ? error.message : `exit ${status ?? signal}`;
    const why = error || ok ? undefined : this.#neverRan(status, all, command);
    return { ok, end, why, kept, unstarted: error !== undefined || why !== undefined };
  }

  async #output(text: string, says: string): Promise<void> {
    await writeFile(join(this.#folder, "output.txt"), text);
    this.#add("output.txt", "output", says);
  }

  /** The steps, in the real app; stops at the first that fails. */
  async steps(file: string, words: string[]): Promise<void> {
    this.#app.check?.(words);
    const script = SCRIPT.test(extname(file));
    const text = readFileSync(file, "utf8");
    const commands = script ? [] : commandsIn(text);
    if (!script && !commands.length) stop(`${file} has no steps.`);
    this.#app.build?.();
    const opened = await this.#app.open(this.#asked.name, this.#folder, words);
    const film = new Film();
    try {
      await film.follow(opened.page);
      const says = script
        ? await this.#script(opened, film, file, text)
        : await this.#lines(opened, film, commands);
      // What the steps showed stands without it.
      const video = await film
        .stop()
        .then(() => film.video(() => opened.studio()))
        .catch((error: unknown) => console.error(`There is no video: ${firstLine(error)}`));
      if (video) {
        await writeFile(join(this.#folder, "video.webm"), video);
        this.#add("video.webm", "video", says);
      }
    } finally {
      await opened.close();
    }
  }

  async #lines(opened: Opened, film: Film, commands: string[][]): Promise<string> {
    const { steps } = this.shown;
    for (const [i, one] of commands.entries()) {
      if (!(await this.#line(opened, film, one, `${i + 1} of ${commands.length}: `))) break;
    }
    this.shown.ok = steps.length === commands.length && steps.every((one) => one.ok);
    return commands.map((one) => one.join(" ")).join("; ");
  }

  async #line(opened: Opened, film: Film, [verb = "", ...words]: string[], n: string) {
    const line = asLine([verb, ...words]);
    const does = opened.verbs[verb];
    const mouse = ["click", "dblclick", "type"].includes(verb);
    const spot = mouse ? await opened.spot(words[0] ?? "").catch(() => null) : null;
    const reopens = opened.reopens.includes(verb);
    if (reopens) await film.stop();
    const there = Object.keys(opened.verbs).join(", ");
    const work = () =>
      does ? does(...words) : Promise.reject(new Error(`no such verb: ${there}`));
    const did = await this.#step(opened, film, { line, n, spot }, async () => {
      const answer = await work();
      if (reopens && verb !== "quit") await film.follow(opened.page);
      if (verb !== "shot") return answer;
      this.#add(basename(answer), "picture", words[0] ?? "");
      return basename(answer);
    });
    return did.ok;
  }

  /** Does one step, filmed under its words, and notes what came of it. */
  async #step(
    opened: Opened,
    film: Film,
    { line, n = "", spot = null }: { line: string; n?: string; spot?: Frame["spot"] },
    work: () => Promise<string>,
  ): Promise<{ ok: boolean; answer: string; error?: unknown }> {
    film.say(`${n}${line}`, spot);
    // Noted as it starts, so that one within another comes after it, however either ends.
    const noted = { line, ok: false, answer: "" };
    this.shown.steps.push(noted);
    const did = await inTime(work(), this.#until - Date.now()).then(
      (answer) => ({ ok: true, answer }),
      (error: unknown) => ({ ok: false, answer: firstLine(error), error }),
    );
    film.say(`${n}${line}${did.ok ? "" : `: ${did.answer}`}`);
    if (!did.ok) {
      // An agent can look at a picture, not at a video.
      const file = await opened.verbs.shot?.("failed").catch(() => null);
      if (file) this.#add(basename(file), "picture", `where it stopped: ${line}`);
    }
    Object.assign(noted, { ok: did.ok, answer: did.answer });
    console.log(`${did.ok ? "ok  " : "FAIL"} ${line}  ->  ${did.answer}`);
    return did;
  }

  /**
   * A script of the agent's own. Its line, which has what it is by its text, comes first, so two scripts
   * never read as the same steps; then those it named, up to the first that failed.
   */
  async #script(opened: Opened, film: Film, file: string, text: string): Promise<string> {
    const hash = createHash("sha256").update(text).digest("hex").slice(0, 12);
    const whole: Shown["steps"][number] = { line: `script ${hash}`, ok: false, answer: "" };
    this.shown.steps.push(whole);
    film.say("a script of its own");
    const { run, why = "" } = await load(file);
    if (!run) {
      Object.assign(whole, { answer: why, unstarted: true });
      this.#ends = NOTHING_SHOWN;
      console.log(`The script never ran: ${why}. So this shows nothing.`);
      return whole.line;
    }
    let failed = false;
    /** Its steps all go through here, so one it swallowed the error of still counts. */
    const step = async (line: string, work: () => unknown) => {
      let given: unknown;
      const did = await this.#step(opened, film, { line: String(line) }, async () => {
        given = await work();
        return "done";
      });
      if (did.ok) return given;
      failed = true;
      throw did.error;
    };
    const shot = (name: string, page = opened.page) =>
      step(`shot ${name}`, async () => {
        const file = await picture(page, this.#folder, name);
        this.#add(basename(file), "picture", name);
      });
    try {
      await inTime(
        Promise.resolve(run({ page: opened.page, shot, step })),
        this.#until - Date.now(),
      );
      Object.assign(whole, { ok: !failed, answer: failed ? "a step of it failed" : "done" });
    } catch (error) {
      whole.answer = firstLine(error);
      console.error(error);
      if (!failed) {
        const file = await picture(opened.page, this.#folder, "failed").catch(() => null);
        if (file) this.#add(basename(file), "picture", "where the script stopped");
      }
    }
    console.log(`${whole.ok ? "ok  " : "FAIL"} the script  ->  ${whole.answer}`);
    this.shown.ok = whole.ok;
    return this.shown.steps.map(({ line }) => line).join("; ");
  }

  /** Why the app never opened, as this proof's one step. */
  async broke(error: unknown): Promise<void> {
    const none = error instanceof Inconclusive;
    if (none) this.#ends = NOTHING_SHOWN;
    const answer = `${none ? "inconclusive: " : ""}${firstLine(error)}`;
    const step = { line: "open the app", ok: false, answer };
    this.shown.steps.push({ ...step, ...(none && { unstarted: true as const }) });
    this.shown.ok = false;
    if (error instanceof NotUp) {
      this.#ends = NOT_UP;
      console.log(`${error.message}\n${error.printed}`);
      await this.#output(`${error.printed}\n(${error.message})\n`, "the last the app printed");
    } else console.error(none ? answer : error);
  }

  async keep(): Promise<never> {
    const { ok, files, name } = this.shown;
    await writeFile(join(this.#folder, "proof.json"), `${JSON.stringify(this.shown, null, 1)}\n`);
    const kept = files.map(({ file, kind }) => `${name}/${file} (${kind})`);
    console.log(
      `\n${ok ? "It worked" : "It didn't work"}. Kept in ${this.#folder}: ${kept.join(", ") || "nothing"}`,
    );
    process.exit(this.#ends ?? (ok ? 0 : 1));
  }
}

/** Does what the command's words ask, on `app`. */
export async function prove(app: App, all: string[]): Promise<never> {
  const asked = readWords(app, all);
  const { name, at, what, words, folder } = asked;
  if (existsSync(folder))
    stop(`There is a proof called ${name} already. Give this one another name.`);
  const { PROVE_DESK: desk, EVIDENCE: evidence } = process.env;
  if (desk && evidence && what !== "--run") await ask(app, asked, desk, evidence);
  if (at) onOldVersion(app, asked, at);

  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (!evidence) await writeFile(join(app.root, ".verify/.gitignore"), "*\n");
  const proof = new Proof(app, asked);
  try {
    if (what === "--run") await proof.command(words);
    else await proof.steps(resolve(what), words);
  } catch (error) {
    await proof.broke(error);
  }
  return proof.keep();
}

/** Deletes a folder something may still write in for a moment; one that stays is told, and fails nothing. */
export const dropped = (folder: string) =>
  rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(
    (error: Error) => console.error(`${folder} is still there: ${error.message}`),
  );
