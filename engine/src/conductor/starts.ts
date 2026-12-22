// The watch of approvals that start the work: once a start's undo time has passed (start-rows.ts), it
// claims and starts the run, or notes what the start waits for and looks again. The rows are the
// only memory, so a restarted engine carries on where the last one stopped, and the claim checks
// its row inside its own transaction, so one approval never starts two runs. See
// docs/architecture.md, "Starts".
import { readRunLimits } from "../registry.ts";
import { plain } from "../review/plain.ts";
import { type Limit, limitReached } from "./dispatch.ts";
import { launch, type Workers } from "./launch.ts";
import type { QueuedStart, StartWait } from "./start-rows.ts";
import { openStore, Refusal, type TicketStore } from "./store.ts";
import { watch } from "./watch.ts";

export interface StartsDeps extends Workers {
  /** The GitHub repo the conductor works on. */
  repo: string;
}

const POLL_MS = 1_000;
/** How long after a failure, such as gh being offline, a start is tried again. */
const RETRY_MS = 30_000;

/** A limit as what a start waits for, in plain words. */
function waitFor(limit: Limit): StartWait {
  if ("slots" in limit) {
    const going = limit.slots === 1 ? "1 run is going" : `${limit.slots} runs are going`;
    return { wait: "slot", why: `${going}, the most at once; it starts when one ends` };
  }
  const spent = `$${limit.spent.toFixed(2)} is spent today and the daily limit is $${limit.cap}`;
  return { wait: "daily_limit", why: `${spent}; it starts tomorrow` };
}

export class Starts {
  readonly #deps: StartsDeps;
  readonly #stop = new AbortController();
  /** The runs claimed here that are still starting. */
  readonly #starting = new Set<Promise<void>>();
  /** When to try each start that failed again, by its id. */
  readonly #later = new Map<string, number>();
  /** The last failure of a whole look, so one that keeps failing is logged once. */
  #said = "";
  #loop: Promise<void> = Promise.resolve();

  constructor(deps: StartsDeps) {
    this.#deps = deps;
  }

  /** Looks now, then every second, until `stop`. */
  start(): void {
    this.#loop = watch(this.#stop.signal, POLL_MS, () => this.poll());
  }

  /** Claims nothing more from this call on; resolves once what it was doing has ended. */
  async stop(): Promise<void> {
    this.#stop.abort();
    await this.#loop;
    await this.idle();
  }

  /** Resolves once every run claimed here has started, or been recorded as one that couldn't. */
  async idle(): Promise<void> {
    while (this.#starting.size > 0) await Promise.all([...this.#starting]);
  }

  /** One look at the starts that are due, first come first. Never throws. */
  async poll(): Promise<void> {
    try {
      const store = openStore(this.#deps.runner.deps.storeFile);
      try {
        for (const start of store.dueStarts(this.#deps.repo, this.#deps.runner.now())) {
          if (this.#stop.signal.aborted) return;
          await this.#look(store, start);
        }
      } finally {
        store.close();
      }
      this.#said = "";
    } catch (error) {
      this.#say((error as Error).message);
    }
  }

  #say(what: string): void {
    if (this.#said !== what) console.error(`istack engine: starting approved tickets: ${what}`);
    this.#said = what;
  }

  /** Starts one ticket's run, or notes what it waits for. */
  async #look(store: TicketStore, start: QueuedStart): Promise<void> {
    const now = this.#deps.runner.now().getTime();
    if ((this.#later.get(start.id) ?? 0) > now) return;
    this.#later.delete(start.id);
    try {
      const wait = await this.#limit(store, start);
      if (wait) this.#waits(store, start, wait);
      else await this.#launch(store, start);
    } catch (error) {
      // Cancelled, sent back, or a limit reached meanwhile: its row, if it has one, is looked at next.
      if (error instanceof Refusal && error.status === 409) return;
      this.#later.set(start.id, now + RETRY_MS);
      this.#waits(store, start, { wait: "retrying", why: plain((error as Error).message) });
    }
  }

  /** The limit that holds a start up, asked before GitHub is; the claim checks it again. */
  async #limit(store: TicketStore, { repo, number }: QueuedStart): Promise<StartWait | null> {
    const { runner } = this.#deps;
    const limits = await readRunLimits(runner.deps.registryFile);
    const agent = store.routedTicket(repo, number)?.route?.agent ?? "";
    const limit = limitReached(store, agent, limits, runner.now());
    return limit && waitFor(limit);
  }

  #waits(store: TicketStore, { id, ...was }: QueuedStart, wait: StartWait): void {
    if (was.wait !== wait.wait || was.why !== wait.why) store.setStartWait(id, wait);
  }

  async #launch(store: TicketStore, { id, repo, number }: QueuedStart): Promise<void> {
    const { runner } = this.#deps;
    const { signal } = this.#stop;
    const run = await launch(
      store,
      { repo, number },
      { ...runner.deps, ...this.#deps },
      { start: id, signal },
    );
    if (!run) return;
    // Not awaited: setting a run up takes minutes, and the next start mustn't wait for it.
    const starting = runner
      .start(run.attempt, run.ticket, run.body)
      .catch((error) => this.#say((error as Error).message))
      .finally(() => this.#starting.delete(starting));
    this.#starting.add(starting);
  }
}
