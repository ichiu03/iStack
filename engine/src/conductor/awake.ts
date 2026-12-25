// Keeps the Mac awake while autopilot works overnight, with macOS's own `caffeinate`. It is told to end
// with this engine's process (`-w`), so an engine that crashes leaves nothing awake, and it is stopped by
// the process id kept here, never by its name. A Mac whose lid is closed sleeps all the same.
import { type ChildProcess, spawn } from "node:child_process";

export interface AwakeDeps {
  env: NodeJS.ProcessEnv;
  /** The program that does it; another in tests. */
  command?: string;
}

/** Tries that ended by themselves before iStack says that it can't. */
const MOST_ENDS = 3;

export class Awake {
  readonly #deps: AwakeDeps;
  #child: ChildProcess | null = null;
  /** How often in a row it ended without being stopped. */
  #ends = 0;

  constructor(deps: AwakeDeps) {
    this.#deps = deps;
  }

  /** The program's process id while it runs. */
  get pid(): number | null {
    return this.#child?.pid ?? null;
  }

  /** Whether it was asked to and can't. */
  get failed(): boolean {
    return this.#child === null && this.#ends >= MOST_ENDS;
  }

  /** Starts it unless it runs; asked again at each look, so one that ended is started again. */
  keep(): void {
    if (this.#child || this.failed) return;
    const { command = "caffeinate", env } = this.#deps;
    // -i: the Mac doesn't fall asleep by itself; its screen may.
    const child = spawn(command, ["-i", "-w", String(process.pid)], { env, stdio: "ignore" });
    this.#child = child;
    const ended = () => {
      if (this.#child !== child) return; // stopped here
      this.#child = null;
      this.#ends += 1;
    };
    child.once("error", ended);
    child.once("exit", ended);
  }

  /** Stops it, by the id it was started with. */
  release(): void {
    const child = this.#child;
    this.#child = null;
    this.#ends = 0;
    if (child?.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      process.kill(child.pid, "SIGTERM");
    }
  }
}
