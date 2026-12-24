// Opens the real app for a worker on a Mac. Nothing in Claude Code's sandbox there may register a service
// with the system, which Electron does as it starts, so the worker's own command can't. prove.ts
// (.claude/skills/verify-istack) asks here instead: it leaves its steps in the outbox, and the engine runs
// the same prove.ts, from the worker's clone, behind the lock of a tried pull request (try/lock.ts).
//
// What it runs is the worker's code, so it gets no login, may read the clone and change only a room of
// its own, and reaches nothing but this Mac's own ports, the engine's not among them. Nothing is written
// where the worker could have put a link: what came of it stays in a folder the worker can only read,
// and prove.ts takes it to $EVIDENCE from there. See docs/architecture.md, "Proof on the real app".
import { spawn } from "node:child_process";
import { lstat, mkdir, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { LOOKS } from "../api.ts";
import { endLeft } from "../try/left.ts";
import { locked } from "../try/lock.ts";
import { preinstallEnv } from "./claude-adapter.ts";
import { outbox, RUN_TEMP_DIRS, runEnv } from "./claude-worker.ts";
import { dropTree } from "./drop-tree.ts";
import { PROVE } from "./evidence.ts";
import { readOutboxFile } from "./isolation.ts";
import { writePrivate } from "./private-file.ts";

/** All of a run's desk, beside its log. */
const deskDir = (log: string) => log.replace(/\.log$/, ".desk");
/** Where its answers are, which the worker's commands have as $PROVE_DESK; they leave their asks in the outbox. */
export const answersDir = (log: string) => join(deskDir(log), "answers");
const asksDir = (log: string) => join(outbox(log), "asks");
/** What the lock tells its programs by (`mark` in try/lock.ts), and the room they may change. */
const markOf = (log: string) => join(deskDir(log), "in", "mark");
const roomOf = (log: string) => join(deskDir(log), "in", "room");

/** How often it looks for an ask, how long one may take, and how many a run may have. */
const TIMING = { lookMs: 300, mostMs: 5 * 60_000 };
const MOST_ASKS = 60;
const ASK_BYTES = 128 * 1024;
/** The most of what it printed that is passed on. */
const SAID = 64 * 1024;

/** What prove.ts asks: the proof's name, an earlier commit if it is on one, the steps, and the look. */
interface Ask {
  name: string;
  at: string | null;
  steps: string;
  look: string | null;
}

function readAsk(text: string | null): Ask {
  const { name, at, steps, look } = JSON.parse(text ?? "null") as Record<string, unknown>;
  const fine =
    /^[a-z0-9][a-z0-9-]{0,39}$/.test(String(name)) &&
    (at === null || /^[0-9a-f]{40}$/.test(String(at))) &&
    (look === null || LOOKS.includes(look as never)) &&
    typeof steps === "string";
  if (!fine) throw new Error("not an ask");
  return { name, at, steps, look } as Ask;
}

export interface DeskPlaces {
  log: string;
  clone: string;
  session: string;
  /** The engine's own environment. */
  env: NodeJS.ProcessEnv;
  say: (line: string) => void;
}

/** Answers a run's asks, one after another, from `open` until `close`. */
export class Desk {
  readonly #places: DeskPlaces;
  readonly #timing: typeof TIMING;
  readonly #seen = new Set<string>();
  readonly #end = new AbortController();
  #timer?: NodeJS.Timeout;
  #going: Promise<void> = Promise.resolve();

  constructor(places: DeskPlaces, timing: Partial<typeof TIMING> = {}) {
    this.#places = places;
    this.#timing = { ...TIMING, ...timing };
  }

  async open(): Promise<void> {
    const { log } = this.#places;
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
    const names = await readdir(asksDir(log)).catch(() => []);
    for (const file of names.sort()) {
      const id = /^([a-z0-9-]{1,80})\.json$/.exec(file)?.[1];
      if (!id || this.#seen.has(id) || this.#seen.size >= MOST_ASKS) continue;
      if (this.#end.signal.aborted) return;
      this.#seen.add(id);
      const answer = await this.#answer(id).catch((error) => {
        this.#places.say(`couldn't open the app for it: ${(error as Error).message}`);
        return { status: 1, said: "iStack couldn't open the app here." };
      });
      await writePrivate(
        answersDir(log),
        join(answersDir(log), `${id}.json`),
        JSON.stringify(answer),
      );
    }
  }

  async #answer(id: string): Promise<{ status: number; said: string }> {
    const { log, clone, session, env, say } = this.#places;
    const text = await readOutboxFile(join(asksDir(log), `${id}.json`), ASK_BYTES);
    const ask = readAsk(text);
    const room = roomOf(log);
    await dropTree(room);
    for (const dir of ["", ...RUN_TEMP_DIRS, "evidence"])
      await mkdir(join(room, dir), { recursive: true, mode: 0o700 });
    const steps = join(deskDir(log), "in", "steps.txt");
    await writeFile(steps, ask.steps, { mode: 0o600 });
    const vars: NodeJS.ProcessEnv = {
      ...preinstallEnv(runEnv(env, room, clone, session), room),
      ...{ EVIDENCE: join(room, "evidence"), ISTACK_NO_FOCUS: "1", GIT_OPTIONAL_LOCKS: "0" },
      GIT_ALLOW_PROTOCOL: "file", // the samples' pretend GitHub is a folder in the room
      SANDBOX_RUNTIME: "1", // Chromium's own sandbox can't start inside another (video.ts)
    };
    const how = [...(ask.at ? ["--at", ask.at] : []), steps, ...(ask.look ? [ask.look] : [])];
    const command = locked(["node", join(clone, PROVE), ask.name, ...how], {
      ...{ env: { ...env, PATH: vars.PATH }, own: [room], read: [clone, steps] },
      ...{ mark: markOf(log), local: true },
    });
    say(`opens the app for it: ${ask.name}`);
    const ran = await this.#run(command, vars);
    const left = await endLeft(markOf(log));
    if (left) say(left);
    const made = join(room, "evidence", ask.name);
    if ((await lstat(made).catch(() => null))?.isDirectory())
      await rename(made, join(answersDir(log), id));
    return ran;
  }

  /** Runs it to its end, its time limit, or the desk's; answers what it printed. */
  #run(command: string[], env: NodeJS.ProcessEnv): Promise<{ status: number; said: string }> {
    const [file = "", ...args] = command;
    const signal = AbortSignal.any([this.#end.signal, AbortSignal.timeout(this.#timing.mostMs)]);
    return new Promise((resolve, reject) => {
      const stdio: ["ignore", "pipe", "pipe"] = ["ignore", "pipe", "pipe"];
      const child = spawn(file, args, { cwd: this.#places.clone, env, stdio, detached: true });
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
        const late = signal.aborted ? "\nIt took too long, so iStack closed it." : "";
        resolve({ status: code ?? 1, said: `${stripVTControlCharacters(said)}${late}` });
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
  await dropTree(deskDir(log));
}
