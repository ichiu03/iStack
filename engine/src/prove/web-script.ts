// One script of a web app's own, run in a process group of its own, and the port it is to answer on: for the
// tool that opens an app for a proof (web.ts), and for "Try it" (try/web-app.ts), which runs it behind a lock.
import { spawn } from "node:child_process";
import { connect } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { Inconclusive, NotUp } from "./proof.ts";
import { SETTING } from "./web-setting.ts";

/** How long the app may take to answer on its port, and a page to open: a first build can be slow. */
export const UP_MS = 90_000;
/** The most of what it printed that is kept, and the last lines that are told. */
const PRINTED = 64 * 1024;
const LAST_LINES = 20;

/** What to add for an app that never answered on the port it was given. */
const SAY = `If it needs another script or a port of its own, say so with ${SETTING}.`;
const VITE =
  "Vite doesn't read PORT: give its vite.config server: { port: Number(process.env.PORT) || 5173, strictPort: true }.";

export const taken = (port: number) =>
  new Inconclusive(`another program is on port ${port}, which this app needs`);

/** What a script is told of its port; it opens no browser itself. */
export const portEnv = (port: number) => ({ PORT: `${port}`, BROWSER: "none" });

/** Whether something answers on a port of this machine. */
export const answers = (port: number): Promise<boolean> =>
  new Promise((done) => {
    const socket = connect({ port, host: "localhost" });
    const end = (is: boolean) => {
      socket.destroy();
      done(is);
    };
    socket.once("connect", () => end(true)).once("error", () => end(false));
  });

/** How long after its first answer an app's port has to answer again. */
const AGAIN_MS = 250;

/**
 * Whether an app's port is open for good. Vite opens its port for a moment to see whether it is free, closes it,
 * and only then opens it to serve, so one answer says too little. It isn't asked for a page instead: Vite reads
 * nothing while it only tries the port, and would wait for whoever sent something for good.
 */
async function isUp(port: number): Promise<boolean> {
  if (!(await answers(port))) return false;
  await sleep(AGAIN_MS);
  return answers(port);
}

/** Throws when another program is on the port that an app is about to need. */
export async function needs(port: number): Promise<void> {
  if (await answers(port)) throw taken(port);
}

/** A script that runs, and all it starts. */
export class Script {
  readonly #child;
  #printed = "";
  #ended: string | undefined;
  /** Settles once it has ended by itself or was; what it started may go on. */
  readonly over: Promise<void>;
  /** Settles once all it printed is read. */
  readonly #read: Promise<unknown>;

  constructor([file = "", ...args]: string[], place: { cwd: string; env: NodeJS.ProcessEnv }) {
    this.#child = spawn(file, args, {
      ...{ ...place, detached: true, stdio: ["ignore", "pipe", "pipe"] },
    });
    for (const stream of [this.#child.stdout, this.#child.stderr])
      stream?.on("data", (chunk) => {
        this.#printed = `${this.#printed}${chunk}`.slice(-PRINTED);
      });
    this.#read = new Promise((done) => this.#child.once("close", done));
    this.over = new Promise((done) => {
      const end = (how: string) => {
        this.#ended ??= how;
        done();
      };
      this.#child.once("error", (error) => end(error.message));
      this.#child.once("exit", (code, signal) => end(`it ended with ${code ?? signal}`));
    });
  }

  /** Its process group; undefined when it couldn't start. */
  get group(): number | undefined {
    return this.#child.pid;
  }

  /** The last it printed; "" for nothing. */
  get last(): string {
    const lines = stripVTControlCharacters(this.#printed).trimEnd().split("\n");
    return lines.slice(-LAST_LINES).join("\n");
  }

  /** How it ended; undefined while it runs. */
  get ended(): string | undefined {
    return this.#ended;
  }

  /** Why the app isn't up, to throw, and what to add. */
  notUp(why: string, add = SAY): NotUp {
    const printed = this.last || "(it printed nothing)";
    return new NotUp(`the app didn't come up: ${why}.${add && ` ${add}`}`, printed);
  }

  /** Waits for the last it printed, which what it started may hold open. */
  async #whole(): Promise<void> {
    await Promise.race([this.#read, sleep(1000, null, { ref: false })]);
  }

  /** Why it isn't up once its script has ended, and what it started may not have; null while it runs. */
  async #over(): Promise<NotUp | null> {
    if (!this.#ended) return null;
    await this.#whole();
    return this.notUp(
      `${this.#ended}${this.#signal(0) ? " and left what it started running" : ""}`,
    );
  }

  /** Why it isn't up when it runs and yet says nothing on its port. */
  #silent(port: number): NotUp {
    const vite = /\bVITE v?\d/i.test(this.last);
    const why = `nothing answered on port ${port}, which it was told as PORT`;
    return this.notUp(why, vite ? VITE : SAY);
  }

  /** Waits until it answers on its port. */
  async up(port: number, ms = UP_MS): Promise<void> {
    const until = Date.now() + ms;
    while (!(await isUp(port))) {
      const over = await this.#over();
      if (over) throw over;
      if (Date.now() > until) throw this.#silent(port);
      await sleep(100);
    }
    const over = await this.#over();
    // It is the script's own doing when what it started is still there; else what answers isn't this app.
    if (over) throw this.#signal(0) ? over : taken(port);
  }

  #signal(name: NodeJS.Signals | 0): boolean {
    try {
      return this.#child.pid !== undefined && process.kill(-this.#child.pid, name);
    } catch {
      return false; // nothing of it is left
    }
  }

  /** Ends it and all it started that stayed in its group. */
  async end(): Promise<void> {
    for (const name of ["SIGTERM", "SIGKILL"] as const) {
      this.#signal(name);
      for (let i = 0; i < 50 && this.#signal(0); i++) await sleep(100);
    }
    await this.#whole();
  }
}

/** Waits until the script that makes the app's sample data is done; answers the last it printed. */
export async function seeded(script: Script, name: string, ms = UP_MS): Promise<string> {
  const late = new AbortController();
  await Promise.race([script.over, sleep(ms, null, { signal: late.signal })]);
  late.abort();
  const how = script.ended ?? `it took over ${ms / 1000} seconds`;
  await script.end();
  if (how === "it ended with 0") return script.last;
  throw script.notUp(`its script ${JSON.stringify(name)}, which makes its sample data: ${how}`, "");
}
