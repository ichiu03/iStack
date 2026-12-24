// Overnight: while autopilot is on, looks at how far its tickets are, keeps the Mac awake for the user
// who went to bed, and once nothing is left turns it off and has the catch-up report made. What is on is
// in the store, so an engine that starts again carries on. See docs/architecture.md, "Autopilot".
import type { TicketKey } from "../api.ts";
import { turnOff } from "./autopilot.ts";
import type { Autopilot } from "./autopilot-rows.ts";
import { type Standing, standing } from "./autopilot-work.ts";
import { Awake } from "./awake.ts";
import { catchUp } from "./catch-up.ts";
import { dayStart, startLimits } from "./dispatch.ts";
import { autoMergeSetting } from "./merges.ts";
import type { Runner } from "./run.ts";
import { openStore, type TicketStore } from "./store.ts";
import { watch } from "./watch.ts";

export interface AutopilotDeps {
  /** Its store, registry, settings, gh and clock are the watch's too. */
  runner: Runner;
  repo: string;
  /** What keeps the Mac awake. */
  awake?: Awake;
  /** How often to look; shorter in tests. */
  pollMs?: number;
}

const POLL_MS = 2_000;
const HOUR = 60 * 60_000;
/** How long GitHub or CI may leave a ticket hanging before it counts as the user's. */
export const MOST_HANGING_MS = 3 * HOUR;
/** The most of that one look adds, so that hours the Mac slept through don't count. */
const MOST_STEP_MS = 60_000;
/** How long before midnight a Mac is kept awake for work that only waits for the next day's money. */
export const MOST_TO_MIDNIGHT_MS = 6 * HOUR;
/** How long after a report failed it is tried again. */
const RETRY_MS = 60_000;

const LID = "Closing its lid still puts it to sleep.";

/** Milliseconds until the daily limit starts again. */
function toMidnight(now: Date): number {
  const noon = new Date(new Date(dayStart(now)).getTime() + 36 * HOUR); // tomorrow, whatever the clocks do
  return Date.parse(dayStart(noon)) - now.getTime();
}

export class AutopilotWatch {
  readonly #deps: AutopilotDeps;
  readonly #awake: Awake;
  readonly #stop = new AbortController();
  /** How long each ticket has hung on something outside iStack, by its number. */
  readonly #hanging = new Map<number, number>();
  /** The autopilot that is about, and when it was last looked at. */
  #last: { id: string; at: number } | null = null;
  #retryAt = 0;
  #said = "";
  #loop: Promise<void> = Promise.resolve();

  constructor(deps: AutopilotDeps) {
    this.#deps = deps;
    this.#awake = deps.awake ?? new Awake({ env: deps.runner.deps.env });
  }

  start(): void {
    const { pollMs = POLL_MS } = this.#deps;
    this.#loop = watch(this.#stop.signal, pollMs, () => this.poll());
  }

  /** Lets the Mac sleep at once: the engine is stopping. */
  async stop(): Promise<void> {
    this.#stop.abort();
    this.#awake.release();
    await this.#loop;
    this.#awake.release();
  }

  /** The user has just turned it on, or off: the Mac is told at once, not at the next look. */
  turned(on: { bed: boolean } | null): void {
    if (on?.bed) this.#awake.keep();
    else this.#awake.release();
  }

  /** What becomes of the Mac, for the window; null when the user isn't going to bed. */
  mac(bed: boolean): string | null {
    if (!bed) return null;
    if (this.#awake.failed) return "iStack couldn't keep this Mac awake, so it may fall asleep.";
    return this.#awake.pid === null
      ? "Your Mac may sleep now: there is nothing to do before midnight."
      : `Your Mac stays awake until the work ends. ${LID}`;
  }

  /** One look. Never throws. */
  async poll(): Promise<void> {
    const store = openStore(this.#deps.runner.deps.storeFile);
    try {
      await this.#look(store);
      this.#said = "";
    } catch (error) {
      const said = (error as Error).message;
      if (this.#said !== said) console.error(`istack engine: autopilot: ${said}`);
      this.#said = said;
    } finally {
      store.close();
    }
  }

  async #look(store: TicketStore): Promise<void> {
    const { repo, runner } = this.#deps;
    const on = store.autopilot(repo);
    const left = on ? await this.#left(store, on) : [];
    if (this.#stop.signal.aborted) return;
    const goes = left.length > 0;
    if (on && !goes) turnOff(store, repo, "finished", runner.now(), on.id);
    // One that just ended keeps the Mac awake for its report; one the user turned off doesn't.
    const works = goes ? this.#keepsAwake(left) : on !== undefined;
    if (on?.bed && works) this.#awake.keep();
    else this.#awake.release();
    await this.#tell(store);
    if (!goes) this.#awake.release();
  }

  /** What is still going on of the tickets it covers; none once it is over. */
  async #left(store: TicketStore, on: Autopilot): Promise<Standing[]> {
    const { repo, runner } = this.#deps;
    const [limits, cloud, setting] = await Promise.all([
      startLimits(runner.deps),
      runner.cloudRoom(),
      autoMergeSetting(store, repo, runner.deps),
    ]);
    const now = runner.now();
    const facts = {
      ...{ limits, cloud, now, reviews: setting.held === null },
      merges: on.merges || setting.auto_merge === "on",
    };
    const step = this.#step(on.id, now);
    const all = store.coveredBy(on.id).flatMap((one): Standing[] => {
      const ticket = one.ended ? undefined : store.routedTicket(repo, one.number);
      return ticket ? [this.#hangs(ticket, standing(store, ticket, facts), step)] : [];
    });
    const goes = all.filter((one) => one !== "theirs");
    // Tickets that only wait for others wait for nothing once those are over.
    return goes.some((one) => one !== "behind") ? goes : [];
  }

  /** How long since the last look at the same autopilot. */
  #step(id: string, now: Date): number {
    const { id: was, at } = this.#last ?? { id: null, at: 0 };
    if (was !== id) this.#hanging.clear();
    this.#last = { id, at: now.getTime() };
    return was === id ? Math.min(Math.max(now.getTime() - at, 0), MOST_STEP_MS) : 0;
  }

  /** The same, or the user's once it has hung on something outside iStack for too long. */
  #hangs({ number }: TicketKey, now: Standing, step: number): Standing {
    if (now !== "outside") {
      this.#hanging.delete(number);
      return now;
    }
    const hung = (this.#hanging.get(number) ?? 0) + step;
    this.#hanging.set(number, hung);
    return hung >= MOST_HANGING_MS ? "theirs" : now;
  }

  #keepsAwake(left: Standing[]): boolean {
    if (left.some((one) => one === "works" || one === "outside")) return true;
    return toMidnight(this.#deps.runner.now()) <= MOST_TO_MIDNIGHT_MS;
  }

  /** Has the catch-up report made of one that went off, once, also when the engine that saw it is gone. */
  async #tell(store: TicketStore): Promise<void> {
    const { repo, runner } = this.#deps;
    const id = store.untold(repo);
    if (id === undefined || this.#stop.signal.aborted) return;
    const now = runner.now().getTime();
    if (now < this.#retryAt) return;
    this.#retryAt = now + RETRY_MS;
    const { storeFile, registryFile, settingsFile, gh } = runner.deps;
    const source = { repo, storeFile, registryFile, settingsFile, gh };
    await catchUp({ ...source, now: () => runner.now(), agents: runner.agents }, "night_end");
    store.setTold(id);
    this.#retryAt = 0;
  }
}
