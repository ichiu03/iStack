// The watch of approvals that start the work: once a start's undo time has passed (start-rows.ts), it
// claims and starts the run, or notes what the start waits for and looks again. The rows are the
// only memory, so a restarted engine carries on where the last one stopped, and the claim checks
// its row inside its own transaction, so one approval never starts two runs. See
// docs/architecture.md, "Starts".
import { errorWords } from "../gh-words.ts";
import { plain } from "../review/plain.ts";
import { type Limit, limitReached, misfit, moneyWords, startLimits } from "./dispatch.ts";
import { launch, type Workers } from "./launch.ts";
import { routingInput } from "./route.ts";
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

const STARTS = {
  never: "it can't start while the limit is on",
  tomorrow: "it starts tomorrow",
  sooner: "it starts when there is room, or tomorrow",
};

/** A limit as what a start waits for, in plain words. */
function waitFor(limit: Limit): StartWait {
  if ("slots" in limit) {
    const going = limit.slots === 1 ? "1 run is going" : `${limit.slots} runs are going`;
    return { wait: "slot", why: `${going}, the most at once; it starts when one ends` };
  }
  const { why, room } = moneyWords(limit);
  return { wait: "daily_limit", why: `${why}; ${STARTS[room]}` };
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

  /**
   * Starts one ticket's run, or notes what it waits for. One known to wait at a limit isn't
   * launched until the limit lifts or the store shows that it no longer fits: a launch asks GitHub.
   */
  async #look(store: TicketStore, start: QueuedStart): Promise<void> {
    const now = this.#deps.runner.now().getTime();
    if ((this.#later.get(start.id) ?? 0) > now) return;
    this.#later.delete(start.id);
    try {
      const waited = start.wait === "slot" || start.wait === "daily_limit";
      if (waited && (await this.#held(store, start))) return;
      await this.#launch(store, start).catch((error) => {
        // Cancelled or sent back, its row gone; or a limit, which the claim checks last.
        if (!(error instanceof Refusal && error.status === 409)) throw error;
        return this.#held(store, start);
      });
    } catch (error) {
      this.#later.set(start.id, now + RETRY_MS);
      const why = errorWords(plain((error as Error).message), "iStack keeps trying.");
      this.#waits(store, start, { wait: "retrying", why });
    }
  }

  /** Whether a limit is all that holds a start up, as far as the store knows; notes it if so. */
  async #held(store: TicketStore, start: QueuedStart): Promise<boolean> {
    const { runner } = this.#deps;
    const { registryFile, settingsFile } = runner.deps;
    const [limits, input] = await Promise.all([
      startLimits(runner.deps),
      routingInput(registryFile, settingsFile, runner.agents),
    ]);
    const ticket = store.routedTicket(start.repo, start.number);
    const bodyHash = store.body(start.repo, start.number)?.hash ?? "";
    if (!ticket?.route?.agent || misfit(store, ticket, { input, bodyHash })) return false;
    const limit = limitReached(store, ticket.route, limits, runner.now());
    if (limit) this.#waits(store, start, waitFor(limit));
    return limit !== null;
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
