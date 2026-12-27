// Trying a pull request from the window: the same command as by hand (cli.ts) as a program of its own,
// one at a time. What it prints is what the user reads while they wait, and why it failed when it
// did. The engine never runs the pull request's code itself.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { extname, join } from "node:path";
import { createInterface } from "node:readline";
import type { ToSee, TryState } from "../api.ts";
import { Refusal } from "../conductor/store.ts";
import { plain } from "../review/plain.ts";
import { CLOSING, DELETED, LEFT, OPENED } from "./cli.ts";

/** This engine's own build of the command, beside this file. */
const COMMAND = join(import.meta.dirname, `cli${extname(import.meta.filename)}`);

export interface TryOptions {
  env: NodeJS.ProcessEnv;
  /** What is run with `--pr <n> --head <commit>`, when it isn't COMMAND. */
  command?: string;
  /** The repo whose pull requests these are, when that isn't iStack's own. */
  repo?: string;
}

/** Of what the command prints, what says how far it is. The rest is for a terminal. */
const PROGRESS = /^(?:Copying|Installing|Building|Starting) /;

/** The most of it that is shown: why it failed, with the last the app printed. */
const MOST_SAID = 3000;

const OVER: TryState["phase"][] = ["closed", "left", "died", "failed"];

/** One run of the command: the state it is in, and its end. */
class Try {
  readonly state: TryState;
  readonly #child: ChildProcess;
  readonly ended: Promise<unknown>;
  #why: string[] = [];
  #stopped = false;

  constructor(
    { pr, head, web }: { pr: number; head: string; web?: boolean },
    { env, command = COMMAND, repo }: TryOptions,
  ) {
    const told = [
      ...(repo === undefined ? [] : ["--repo", repo]),
      ...(web === undefined ? [] : ["--repo-is", web ? "web" : "istack"]),
    ];
    this.state = { pr, phase: "preparing", says: "Asking GitHub about its pull request …" };
    // Under Electron this keeps the engine's own ELECTRON_RUN_AS_NODE, which makes it a node. By the
    // channel it hears that this engine is gone, however it went, and closes what it opened.
    this.#child = spawn(process.execPath, [command, "--pr", String(pr), "--head", head, ...told], {
      ...{ env, stdio: ["ignore", "pipe", "pipe", "ipc"] },
    });
    const { stdout, stderr } = this.#child;
    if (stdout) createInterface({ input: stdout }).on("line", (line) => this.#hear(line));
    if (stderr) createInterface({ input: stderr }).on("line", (line) => this.#why.push(line));
    this.ended = once(this.#child, "close").then(
      ([code]) => this.#end(code),
      (error: Error) => this.#fail(error.message),
    );
  }

  get over(): boolean {
    return OVER.includes(this.state.phase);
  }

  #set(phase: TryState["phase"], says: string): void {
    Object.assign(this.state, { phase, says: plain(says, MOST_SAID, true) });
  }

  #hear(line: string): void {
    if (line.startsWith(OPENED)) this.#set("open", line);
    else if (line.startsWith(CLOSING)) this.#set("stopping", line);
    else if (PROGRESS.test(line)) this.#set("preparing", line);
  }

  #end(code: number | null): void {
    const why = this.#why.filter((line) => line.trim()).join("\n");
    // Stopped before it had made a copy (no code: the signal ended it), or once it has deleted it.
    const stopped = this.#stopped && (code === null || why.includes(DELETED));
    if (code === 0 || stopped) this.#set("closed", "It is closed, and its copy is deleted.");
    else if (why.startsWith(LEFT)) this.#set("left", why);
    else if (why && this.state.phase === "open") this.#set("died", why);
    else this.#fail(why);
  }

  #fail(why: string): void {
    this.#set("failed", why || "It stopped without saying why.");
  }

  /** Asks it to end; `ended` settles once it has, and has deleted the copy. */
  stop(): void {
    this.#stopped = true;
    this.#set("stopping", `${CLOSING} (this can take 20 seconds) …`);
    this.#child.kill("SIGTERM");
  }
}

/** The pull request of one repo being tried from the window, if any. */
export class Tries {
  readonly #options: TryOptions;
  #last: Try | null = null;
  /** For each pull request whose page was read: whether that said that its repo is a web app. */
  readonly #told = new Map<number, boolean>();
  #closed = false;

  constructor(options: TryOptions) {
    this.#options = options;
  }

  get state(): TryState | undefined {
    return this.#last?.state;
  }

  /** What the user is told by its page before they press, so what runs then is what they were told. */
  tell(pr: number, see: ToSee | undefined): void {
    if (see?.kind === "app") this.#told.set(pr, see.web === true);
  }

  /** Runs PR `pr` as it is at commit `head`, the one the user looked at, and no other. */
  start(pr: number, head: string): TryState {
    if (this.#closed) throw new Refusal(503, "iStack is closing");
    if (this.#last && !this.#last.over) {
      const { state } = this.#last;
      throw new Refusal(409, `pull request #${state.pr} is being tried now; close that one first`);
    }
    this.#last = new Try({ pr, head, web: this.#told.get(pr) }, this.#options);
    return this.#last.state;
  }

  stop(): TryState {
    if (!this.#last || this.#last.over) throw new Refusal(409, "nothing is being tried now");
    this.#last.stop();
    return this.#last.state;
  }

  /** Closes what is open, and waits until its copy is gone. */
  async end(): Promise<void> {
    if (!this.#last || this.#last.over) return;
    this.#last.stop();
    await this.#last.ended;
  }

  /** The same as the engine ends: nothing is tried after. */
  async close(): Promise<void> {
    this.#closed = true;
    await this.end();
  }
}
