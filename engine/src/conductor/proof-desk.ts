// Opens the real app for an agent on a Mac. Nothing in Claude Code's sandbox there may register a service
// with the system, which Electron and any browser do as they start, so the agent's own command can't.
// prove.ts asks here instead: it leaves its steps in the outbox, and the engine runs prove.ts, behind the lock
// of a tried pull request (try/lock.ts): the clone's own where the repo has one (.claude/skills/verify-istack),
// else the run's copy of the engine's (engine/src/prove), which opens a web app.
//
// What it runs is the worker's code, so it gets no login, may read the clone and change only a room of
// its own, and reaches nothing but this Mac's own ports, the engine's not among them; a web app, only the one
// port it is given, so no other run's app. Nothing is written
// where the worker could have put a link: what came of it stays in a folder the worker can only read,
// and prove.ts takes it to $EVIDENCE from there. See docs/architecture.md, "Proof on the real app".
import { spawn } from "node:child_process";
import { lstat, mkdir, readdir, realpath, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { enginePort, LOOKS } from "../api.ts";
import { askId, freePort, webSetting } from "../prove/web-setting.ts";
import { endLeft } from "../try/left.ts";
import { locked } from "../try/lock.ts";
import { preinstallEnv } from "./claude-adapter.ts";
import { outbox, RUN_TEMP_DIRS, runEnv } from "./claude-worker.ts";
import { isFolder, moveAway, removeAll } from "./delete.ts";
import { PROVE } from "./evidence.ts";
import { readOutboxFile } from "./isolation.ts";
import { writePrivate } from "./private-file.ts";
import { toolDir, toolProgram } from "./prove-tool.ts";

/** All of a run's desk, beside its log. */
const deskDir = (log: string) => log.replace(/\.log$/, ".desk");
/** Where its answers are, which its agent's commands have as $PROVE_DESK; they leave their asks in the outbox. */
export const answersDir = (log: string) => join(deskDir(log), "answers");
export const asksDir = (log: string) => join(outbox(log), "asks");
/** What the lock tells its programs by (`mark` in try/lock.ts), and the room they may change. */
const markOf = (log: string) => join(deskDir(log), "in", "mark");
const roomOf = (log: string) => join(deskDir(log), "in", "room");
/** Where the room goes once its programs are ended, which none of them may change. */
const endedOf = (log: string) => join(deskDir(log), "ended");

/** Deletes a run's desk or something in it, with what was left of an earlier go. */
const drop = (log: string, dir: string) => removeAll(dir, { in: dirname(log) });

/** How often it looks for an ask, how long one may take and may wait for a port, and how many a run may have. */
const TIMING = { lookMs: 300, mostMs: 5 * 60_000, portMs: 60_000 };
const MOST_ASKS = 60;
const ASK_BYTES = 128 * 1024;
/** The most of what it printed that is passed on. */
const SAID = 64 * 1024;

/** How long an ask waits for the browser, when it is still being fetched: less than an agent's command may take. */
const BROWSER_MS = 45_000;

/**
 * The ports of the web apps that are open, for all runs of this engine, each with its run's log: an app may
 * reach the one it has, so two that ask for the same are never open together.
 */
const HELD = new Map<number, string>();
/** Gives a run's ports back, once nothing it opened is left. */
const giveBack = (log: string): void => {
  for (const [port, whose] of HELD) if (whose === log) HELD.delete(port);
};

/**
 * What prove.ts asks: the proof's name, an earlier commit if it is on one, the steps, what the file of them
 * ends in when it is a script, the look, and the folder of the version it is for (null: the only one).
 */
interface Ask {
  name: string;
  at: string | null;
  steps: string;
  script: string | null;
  look: string | null;
  root: string | null;
}

/** Why an ask isn't done, in words its worker is told too. */
class Refused extends Error {}

/** The JSON in `text`; {} when it isn't any, whose own words may be the user's. */
function parsed(text: string | null): Record<string, unknown> {
  try {
    return JSON.parse(text ?? "") ?? {};
  } catch {
    return {};
  }
}

/** What each kind of script is kept as: one node never asks a package.json about. */
const SCRIPTS = { ".mjs": ".mjs", ".js": ".mjs", ".mts": ".mts", ".ts": ".mts" };

function readAsk(text: string | null): Ask {
  const { name, at, steps, look, script = null, root = null } = parsed(text);
  const fine =
    /^[a-z0-9][a-z0-9-]{0,39}$/.test(String(name)) &&
    (at === null || /^[0-9a-f]{40}$/.test(String(at))) &&
    (look === null || LOOKS.includes(look as never)) &&
    (script === null || Object.hasOwn(SCRIPTS, String(script))) &&
    (root === null || typeof root === "string") &&
    typeof steps === "string";
  if (!fine) throw new Refused("that is not an ask");
  return { name, at, steps, script, look, root } as Ask;
}

/** The repo's own tool in the version at `root`, a real path; throws when that has none, or something else there. */
async function ownTool(root: string): Promise<string> {
  const file = join(root, PROVE);
  const real = await realpath(file).catch(() => "");
  if (real === file && (await lstat(file)).isFile()) return file;
  throw new Refused(
    `this version has no ordinary file ${PROVE}, the repo's own tool that opens its app`,
  );
}

/** What came of an ask; `late`: it was closed at its time. */
interface Answer {
  status: number;
  said: string;
  late?: true;
}

/** Throws when an ask no longer says what its name was made of (askId). */
function sameAsk(id: string, { name }: Ask, text: string): void {
  if (id !== askId(name, text)) throw new Refused("the ask was changed after it was made");
}

export interface DeskPlaces {
  log: string;
  clone: string;
  /** Other folders with a version of the app, which an ask may name. */
  more?: string[];
  /** What opens a web app. Left out only for a repo with a prove.ts of its own (hasOwnTool), which is run instead. */
  web?: {
    /** The run's folder of playbooks, with the engine's tool in it (prove-tool.ts). */
    playbooks: string;
    /** Its temp folder, whose pnpm the app's script may run. */
    tmp: string;
    /** Has the browser fetched; answers its folder, or throws why there is none. */
    browser: () => Promise<string>;
  };
  session: string;
  /** The engine's own environment. */
  env: NodeJS.ProcessEnv;
  say: (line: string) => void;
}

/** Answers a run's asks, one after another, from `open` until `close`. */
export class Desk {
  readonly #places: DeskPlaces;
  readonly #timing: typeof TIMING;
  readonly #lock: typeof locked;
  readonly #seen = new Set<string>();
  readonly #end = new AbortController();
  #timer?: NodeJS.Timeout;
  #going: Promise<void> = Promise.resolve();
  /** The real path of each folder it opens an app from, from before its agent started. */
  readonly #roots = new Map<string, string>();
  /** The real paths of what opens a web app, from then too: the lock knows no other. */
  #tools = { playbooks: "", tmp: "" };
  /** Set once something it opened couldn't be ended: what the room is then can't be trusted again. */
  #shut = "";

  constructor(places: DeskPlaces, timing: Partial<typeof TIMING> = {}, lock = locked) {
    this.#places = places;
    this.#timing = { ...TIMING, ...timing };
    this.#lock = lock;
  }

  async open(): Promise<void> {
    const { log, clone, more = [], web } = this.#places;
    for (const one of [clone, ...more]) this.#roots.set(await realpath(one), one);
    if (web)
      this.#tools = { playbooks: await realpath(web.playbooks), tmp: await realpath(web.tmp) };
    await dropDesk(log); // what a crashed engine left there
    await mkdir(answersDir(log), { recursive: true, mode: 0o700 });
    await mkdir(join(deskDir(log), "in"), { mode: 0o700 });
    await writeFile(markOf(log), "", { flag: "wx", mode: 0o600 });
    this.#later();
  }

  /** Ends what is being done, and takes no more. */
  async close(): Promise<void> {
    this.#end.abort();
    clearTimeout(this.#timer);
    await this.#going;
  }

  #later(): void {
    if (this.#end.signal.aborted) return;
    this.#timer = setTimeout(() => {
      this.#going = this.#look().finally(() => this.#later());
    }, this.#timing.lookMs);
  }

  async #look(): Promise<void> {
    const { log } = this.#places;
    for (const dir of [outbox(log), asksDir(log)]) if (!(await isFolder(dir))) return;
    const names = await readdir(asksDir(log)).catch(() => []);
    for (const file of names.sort()) {
      const id = /^([a-z0-9-]{1,80})\.json$/.exec(file)?.[1];
      if (!id || this.#seen.has(id)) continue;
      if (this.#end.signal.aborted) return;
      this.#seen.add(id);
      const answer = await this.#answer(id).catch((error) => {
        const why = error instanceof Refused ? `: ${error.message}` : "";
        this.#places.say(`couldn't open the app for it: ${(error as Error).message}`);
        return { status: 1, said: `iStack couldn't open the app here${why}.` };
      });
      // Where it can't be written, as on a full disk, this ask alone goes without one.
      const to = join(answersDir(log), `${id}.json`);
      await writePrivate(answersDir(log), to, JSON.stringify(answer)).catch((error: Error) =>
        this.#places.say(`couldn't leave it the answer: ${error.message}`),
      );
    }
  }

  /** Throws when a folder it opens an app from has been put elsewhere. */
  async #inPlace(): Promise<void> {
    for (const [real, clone] of this.#roots) {
      if ((await realpath(clone).catch(() => "")) !== real)
        throw new Refused("the clone isn't where it was");
    }
  }

  /** What is asked, and the folder of the version it is for; throws why it won't be opened. */
  async #asked(id: string): Promise<{ ask: Ask; root: string }> {
    if (this.#seen.size > MOST_ASKS)
      throw new Refused(`a run may ask for it ${MOST_ASKS} times, and this one has`);
    if (this.#shut) throw new Refused(this.#shut);
    await this.#inPlace();
    const file = join(asksDir(this.#places.log), `${id}.json`);
    const text = await readOutboxFile(file, ASK_BYTES);
    const ask = readAsk(text);
    if (this.#places.web) sameAsk(id, ask, text ?? "");
    const roots = [...this.#roots.keys()];
    const root = ask.root ?? (roots.length === 1 ? roots[0] : undefined);
    if (!root || !roots.includes(root)) throw new Refused("it doesn't say for which version");
    return { ask, root };
  }

  async #answer(id: string): Promise<Answer> {
    const { log, say } = this.#places;
    const { ask, root } = await this.#asked(id);
    const room = roomOf(log);
    await drop(log, room);
    for (const dir of ["", ...RUN_TEMP_DIRS, "evidence"])
      await mkdir(join(room, dir), { recursive: true, mode: 0o700 });
    const { command, vars } = await this.#command(ask, root);
    say(`opens the app for it: ${ask.name}`);
    const ran = await this.#run(command, vars, root).catch((error: Error) => error);
    const left = await endLeft(markOf(log));
    if (left) {
      say(left);
      this.#shut = "something it opened before couldn't be closed";
    } else giveBack(log);
    if (ran instanceof Error) throw ran;
    if (left) return ran;
    await this.#take(ask.name, id);
    return ran;
  }

  /** What opens the app in `root` and does what is asked, behind the lock, and its environment. */
  async #command(ask: Ask, root: string) {
    const { log, session, env } = this.#places;
    const room = roomOf(log);
    const ends = ask.script === null ? ".txt" : SCRIPTS[ask.script as keyof typeof SCRIPTS];
    const steps = join(deskDir(log), "in", `steps${ends}`);
    await drop(log, steps);
    await writeFile(steps, ask.steps, { mode: 0o600, flag: "wx" });
    const { web: its } = this.#places;
    const web = its ? await this.#web(root, its) : null;
    const base = preinstallEnv(runEnv(env, room, root, session), room);
    const vars: NodeJS.ProcessEnv = {
      ...base,
      ...{ EVIDENCE: join(room, "evidence"), ISTACK_NO_FOCUS: "1", GIT_OPTIONAL_LOCKS: "0" },
      GIT_ALLOW_PROTOCOL: "file", // the samples' pretend GitHub is a folder in the room
      SANDBOX_RUNTIME: "1", // Chromium's own sandbox can't start inside another (prove/video.ts)
      ...web?.vars,
      ...(web && { PATH: `${web.bin}:${base.PATH}` }),
    };
    const tool = web ? [web.tool, "--dir", root] : [await ownTool(root)];
    const how = [...(ask.at ? ["--at", ask.at] : []), steps, ...(ask.look ? [ask.look] : [])];
    // No signal from the app beside it opens a debugger on what says whether it works.
    const command = this.#lock(["node", "--disable-sigusr1", ...tool, ask.name, ...how], {
      ...{ env: { ...env, PATH: vars.PATH }, own: [room], read: [steps] },
      ...{ fixed: [root, ...(web?.reads ?? [])], mark: markOf(log), local: true },
      ...(web && { only: web.port }),
    });
    return { command, vars };
  }

  /**
   * What the engine's own tool needs for the web app in `root`: the one port it may have, which its
   * package.json may name, and the browser, or why there is none, which the proof then says.
   */
  async #web(root: string, web: NonNullable<DeskPlaces["web"]>) {
    const { env } = this.#places;
    const { playbooks, tmp } = this.#tools;
    const text = await readOutboxFile(join(root, "package.json"), 1024 * 1024);
    // What is wrong with it the tool says, with the proof.
    const said = await Promise.resolve(text ?? "{}")
      .then(webSetting)
      .catch(() => null);
    if (said?.port && said.port === enginePort(env))
      throw new Refused(`port ${said.port} is iStack's own`);
    const late = "it is still being downloaded: ask again in a few minutes";
    const found = await Promise.race([
      web.browser().then(
        async (dir) => ({ PROVE_BROWSER: await realpath(dir) }),
        ({ message }: Error) => ({ PROVE_NO_BROWSER: message }),
      ),
      sleep(BROWSER_MS, { PROVE_NO_BROWSER: late }, { ref: false, signal: this.#end.signal }),
    ]);
    const bin = join(tmp, "bin");
    const port = await this.#hold(said?.port ?? null); // last: whoever has it gives it back
    return {
      ...{ port, bin, tool: toolProgram(playbooks) },
      vars: { PROVE_PORT: `${port}`, ...found },
      reads: [
        ...[toolDir(playbooks), bin, join(tmp, "npm")],
        ...("PROVE_BROWSER" in found ? [found.PROVE_BROWSER] : []),
      ],
    };
  }

  /** Takes the port its app has to have, once no other run's app is on it, or any that is free. */
  async #hold(fixed: number | null): Promise<number> {
    const until = Date.now() + this.#timing.portMs;
    for (;;) {
      const port = fixed ?? (await freePort());
      if (!HELD.has(port) && port !== enginePort(this.#places.env)) {
        HELD.set(port, this.#places.log);
        return port;
      }
      if (Date.now() > until)
        throw new Refused(`another run's app is on port ${port}: ask again in a few minutes`);
      await sleep(this.#timing.lookMs, null, { signal: this.#end.signal });
    }
  }

  /**
   * Puts the proof it made with its answer. The app may put a link in place of its room and of anything
   * in it, so the room is moved where nothing of the app's can change it, and only then looked at.
   */
  async #take(name: string, id: string): Promise<void> {
    const { log } = this.#places;
    const ended = endedOf(log);
    await drop(log, ended);
    await moveAway(roomOf(log), ended);
    const made = join(ended, "evidence", name);
    let real = true;
    for (const dir of [ended, dirname(made), made]) real &&= await isFolder(dir);
    if (real) await rename(made, join(answersDir(log), id));
    await drop(log, ended);
  }

  /** Runs it to its end, its time limit, or the desk's; answers what it printed. */
  #run(command: string[], env: NodeJS.ProcessEnv, cwd: string): Promise<Answer> {
    const [file = "", ...args] = command;
    const signal = AbortSignal.any([this.#end.signal, AbortSignal.timeout(this.#timing.mostMs)]);
    return new Promise((resolve, reject) => {
      const stdio: ["ignore", "pipe", "pipe"] = ["ignore", "pipe", "pipe"];
      const child = spawn(file, args, { cwd, env, stdio, detached: true });
      let said = "";
      for (const stream of [child.stdout, child.stderr])
        stream.on("data", (chunk) => {
          said = `${said}${chunk}`.slice(-SAID);
        });
      const kill = () => {
        try {
          if (child.pid) process.kill(-child.pid, "SIGKILL");
        } catch {
          // It has just ended by itself.
        }
      };
      signal.addEventListener("abort", kill, { once: true });
      if (signal.aborted) kill();
      child.once("error", reject);
      // At its exit: what it left may hold its output open, and is ended next.
      child.once("exit", (code) => {
        signal.removeEventListener("abort", kill);
        const all = stripVTControlCharacters(said);
        // What it did until then shows nothing, and prove.ts says so.
        if (signal.aborted)
          resolve({
            ...{ status: code ?? 1, late: true },
            said: `${all}\nIt took too long, so iStack closed it.`,
          });
        else resolve({ status: code ?? 1, said: all });
      });
    });
  }
}

/** Deletes a run's desk, once whatever still runs from it is ended. Throws why it can't. */
export async function dropDesk(log: string): Promise<void> {
  // The room is made for the first ask, so without one nothing was ever started from here.
  if (await lstat(roomOf(log)).catch(() => null)) {
    const left = await endLeft(markOf(log));
    if (left) throw new Error(left);
  }
  giveBack(log);
  await drop(log, deskDir(log));
}
