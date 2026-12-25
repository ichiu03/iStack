// The watch of approvals that start the work: once a start's undo time has passed (start-rows.ts), it
// claims and starts the run, or notes what the start waits for and looks again. The rows are the
// only memory, so a restarted engine carries on where the last one stopped, and the claim checks
// its row inside its own transaction, so one approval never starts two runs. See
// docs/architecture.md, "Starts".
import type { RoutedTicket } from "../api.ts";
import { errorWords } from "../gh-words.ts";
import type { Holds } from "../repos.ts";
import { plain } from "../review/plain.ts";
import {
  type Limit,
  limitReached,
  type MoneyLimit,
  misfit,
  moneyLimit,
  moneyWords,
  NEVER_FITS,
  startLimits,
  waitsItsTurn,
} from "./dispatch.ts";
import { launch, type Workers } from "./launch.ts";
import { pausedWait } from "./pause.ts";
import { ownWait, pickLate } from "./questions.ts";
import { routingInput } from "./route.ts";
import type { QueuedStart, StartWait } from "./start-rows.ts";
import { openStore, Refusal, type TicketStore } from "./store.ts";
import { askDue, isAboutOthers, judgeWaits } from "./waits.ts";
import { watch } from "./watch.ts";
import type { Saved } from "./worker.ts";

export interface StartsDeps extends Workers {
  /** The GitHub repo the conductor works on. */
  repo: string;
  /** What keeps new work from that repo; nothing when left out. */
  holds?: Holds;
}

const POLL_MS = 1_000;
/** How long after a failure, such as gh being offline, a start is tried again. */
const RETRY_MS = 30_000;
/** How often it looks for what an engine that is gone left, and for conversations no longer needed. */
const TIDY_MS = 30_000;
/** How many starts are tried aside at once: each asks GitHub, in processes of its own. */
const MOST_ASIDE = 4;

const STARTS = {
  never: `it ${NEVER_FITS}`,
  tomorrow: "it starts tomorrow",
  righted: "it starts once that is put right",
};

/** A limit as what a start waits for, in plain words, beside `paused` when the daily limit stopped its last run. */
function waitFor(limit: Limit, paused?: { saved: Saved | undefined }): StartWait {
  if ("slots" in limit) {
    const where = limit.cloud ? " in the cloud" : "";
    const going =
      limit.slots === 1 ? `1 run is going${where}` : `${limit.slots} runs are going${where}`;
    return { wait: "slot", why: `${going}, the most at once; it starts when one ends` };
  }
  if (paused) return pausedWait(paused.saved, limit);
  const { why, room } = moneyWords(limit);
  return { wait: "daily_limit", why: `${why}; ${STARTS[room]}` };
}

export class Starts {
  readonly #deps: StartsDeps;
  readonly #stop = new AbortController();
  /** The runs claimed here that are still starting, and the starts tried aside. */
  readonly #starting = new Set<Promise<void>>();
  /** The starts being tried aside, or waiting their turn to be, by their ids. */
  readonly #aside = new Set<string>();
  /** How many of them are being tried, and what lets each of the others go. */
  #trying = 0;
  readonly #turns: (() => void)[] = [];
  /** When to try each start that failed again, by its id. */
  readonly #later = new Map<string, number>();
  /** When it last tidied. */
  #tidied = Number.NEGATIVE_INFINITY;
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
    this.#tidy();
    try {
      const store = openStore(this.#deps.runner.deps.storeFile);
      try {
        const since = this.#deps.runner.now();
        pickLate(store, this.#deps.repo, since);
        for (const start of store.dueStarts(this.#deps.repo, since)) {
          if (this.#stop.signal.aborted) return;
          await this.#look(store, start, since);
        }
      } finally {
        store.close();
      }
      this.#said = "";
    } catch (error) {
      this.#say((error as Error).message);
    }
  }

  /**
   * Now and then, and without holding up a start: a run whose engine is gone is taken over by any
   * engine still here, so its ticket goes on; and the conversations of tickets that are over go.
   */
  #tidy(): void {
    const { runner } = this.#deps;
    const now = runner.now().getTime();
    if (now - this.#tidied < TIDY_MS) return;
    this.#tidied = now;
    this.#track(
      runner
        .recover()
        .then(() => runner.dropConversations())
        .then(() => runner.tidyEvidence()),
    );
  }

  #say(what: string): void {
    if (this.#said !== what) console.error(`istack engine: starting approved tickets: ${what}`);
    this.#said = what;
  }

  /**
   * Starts one ticket's run, or notes what it waits for. One known to wait at a limit, or for other
   * tickets, isn't launched until that is over, the store shows that it no longer fits, or it is time
   * to ask GitHub again: a launch does. `since` is when the whole look began.
   */
  async #look(store: TicketStore, start: QueuedStart, since: Date): Promise<void> {
    if ((this.#later.get(start.id) ?? 0) > since.getTime()) return;
    this.#later.delete(start.id);
    await this.#orLater(store, start, async () => {
      const waited = start.wait !== null && start.wait !== "retrying";
      if (waited && (await this.#held(store, start))) return;
      const ticket = store.ticket(start.repo, start.number);
      if (ticket && isAboutOthers(store, ticket)) this.#tryAside(start, since);
      else await this.#try(store, start, since);
    });
  }

  /**
   * Tries a start that names other tickets without holding up the next: GitHub is asked about each of
   * them. One try at a time per start, and a few in all; the claim is what keeps it to one run.
   */
  #tryAside(start: QueuedStart, since: Date): void {
    if (this.#aside.has(start.id)) return;
    this.#aside.add(start.id);
    const work = this.#inTurn(async () => {
      if (this.#stop.signal.aborted) return;
      const store = openStore(this.#deps.runner.deps.storeFile);
      try {
        await this.#orLater(store, start, () => this.#try(store, start, since));
      } finally {
        store.close();
      }
    });
    this.#track(work.finally(() => this.#aside.delete(start.id)));
  }

  /** Does `work` once fewer than MOST_ASIDE others are going, first come first. */
  async #inTurn(work: () => Promise<void>): Promise<void> {
    if (this.#trying < MOST_ASIDE) this.#trying++;
    else await new Promise<void>((go) => this.#turns.push(go));
    try {
      await work();
    } finally {
      const next = this.#turns.shift(); // takes this one's place
      if (next) next();
      else this.#trying--;
    }
  }

  /** Has `idle` wait for work that the next start doesn't. */
  #track(work: Promise<unknown>): void {
    const tracked = work
      .then(() => {})
      .catch((error) => this.#say((error as Error).message))
      .finally(() => this.#starting.delete(tracked));
    this.#starting.add(tracked);
  }

  async #try(store: TicketStore, start: QueuedStart, since: Date): Promise<void> {
    await this.#launch(store, start, since).catch((error) => {
      // Cancelled or sent back, its row gone; or a limit, which the claim checks last.
      if (!(error instanceof Refusal && error.status === 409)) throw error;
      return this.#held(store, start);
    });
  }

  /** Does `work` on a start, or notes why it failed and leaves it for later. */
  async #orLater(store: TicketStore, start: QueuedStart, work: () => Promise<void>) {
    try {
      await work();
    } catch (error) {
      this.#later.set(start.id, this.#deps.runner.now().getTime() + RETRY_MS);
      const why = errorWords(plain((error as Error).message), "iStack keeps trying.");
      this.#waits(store, start, { wait: "retrying", why });
    }
  }

  /**
   * Whether other tickets or a limit are all that hold a start up, as far as the store knows; notes it
   * if so. Not when GitHub should be asked about those tickets again.
   */
  async #held(store: TicketStore, start: QueuedStart): Promise<boolean> {
    const { runner } = this.#deps;
    const { registryFile, settingsFile } = runner.deps;
    const [limits, cloud, input] = await Promise.all([
      startLimits(runner.deps),
      runner.cloudRoom(start.repo),
      routingInput(registryFile, settingsFile, runner.agents),
    ]);
    const ticket = store.routedTicket(start.repo, start.number);
    const bodyHash = store.body(start.repo, start.number)?.hash ?? "";
    if (!ticket?.route?.agent || misfit(store, ticket, { input, bodyHash })) return false;
    const others = heldByOthers(
      store,
      ticket,
      moneyLimit(store, limits, runner.now()),
      runner.now(),
    );
    if (others === "ask") return false;
    if (others) {
      this.#waits(store, start, others);
      return true;
    }
    const limit = limitReached(store, ticket, { limits, cloud }, runner.now());
    const last = store.lastAttempt(start.repo, start.number);
    const paused = last?.outcome === "paused" ? { saved: store.savedBy(last) } : undefined;
    if (limit) this.#waits(store, start, waitFor(limit, paused));
    return limit !== null;
  }

  #waits(store: TicketStore, { id, ...was }: QueuedStart, wait: StartWait): void {
    if (was.wait !== wait.wait || was.why !== wait.why) store.setStartWait(id, wait);
  }

  async #launch(store: TicketStore, { id, repo, number }: QueuedStart, since: Date) {
    const { runner } = this.#deps;
    const { signal } = this.#stop;
    const run = await launch(
      store,
      { repo, number },
      { ...runner.deps, ...this.#deps },
      { start: id, since, signal },
    );
    if (!run) return;
    // Not awaited: setting a run up takes minutes, and the next start mustn't wait for it.
    this.#track(runner.start(run.attempt, run.ticket, run.body));
  }
}

/**
 * What holds a start up besides the limits: its ticket's own small pull requests, whose check `limit` may hold
 * up, the user's answer, or other tickets; "ask" when GitHub has to be asked about those again. Null for nothing.
 */
function heldByOthers(
  store: TicketStore,
  ticket: RoutedTicket,
  limit: MoneyLimit | null,
  now: Date,
): StartWait | "ask" | null {
  const own = ownWait(store, ticket, limit);
  if (own) return own;
  const waits = judgeWaits(store, ticket);
  if (waits) {
    if (waits.stuck || askDue(store, ticket, now)) return "ask";
    return { wait: "ticket", why: waits.why };
  }
  const turn = waitsItsTurn(store, ticket);
  return turn ? { wait: "ticket", why: turn } : null;
}
