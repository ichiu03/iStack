// Overnight: while autopilot is on, looks at how far its tickets are, keeps the Mac awake for the user
// who went to bed, and once nothing is left turns it off and has the catch-up report made. What is on is
// in the store, so an engine that starts again carries on. See docs/architecture.md, "Autopilot".
import type { RoutedTicket } from "../api.ts";
import { readReviewSettings, reviewBudget } from "../registry.ts";
import { readAutoMerge } from "../settings.ts";
import { turnOff } from "./autopilot.ts";
import type { Autopilot } from "./autopilot-rows.ts";
import {
  type Got,
  merged,
  progress,
  type Standing,
  standing,
  type WorkFacts,
} from "./autopilot-work.ts";
import { Awake } from "./awake.ts";
import { catchUp } from "./catch-up.ts";
import { dayStart, startLimits } from "./dispatch.ts";
import { nextCost } from "./group.ts";
import { reviewsHold } from "./merges.ts";
import type { Runner } from "./run.ts";
import { openStore, type TicketStore } from "./store.ts";
import { mainHolds, mainStands, ON_GITHUB } from "./undo-words.ts";
import { watch } from "./watch.ts";

/** Whether the default branch holds every merge, and whose it is to end that; null while it doesn't. */
function mainFor(store: TicketStore, repo: string, now: Date, undoes: boolean): WorkFacts["main"] {
  if (mainHolds(store, repo, now) === null) return null;
  const stand = mainStands(store, repo, now, undoes);
  if (!stand?.yours) return "outside";
  // What GitHub has against an undo passes by itself as a rule, as a check that hasn't reported yet does.
  const { state, stuck, why } = stand.row;
  const github = undoes && state === "broke" && !stuck && why?.endsWith(ON_GITHUB);
  return github ? "outside" : "theirs";
}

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
/**
 * How long a ticket may hang on GitHub, CI or a review that never comes before it counts as the user's,
 * and how long looks may go wrong before the Mac may sleep.
 */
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

/** What a ticket may hang on for no longer than that. */
const HANGS: readonly Standing[] = ["outside", "perhaps"];

/** What the time between two looks counts for. */
const stepOf = (ms: number) => Math.min(Math.max(ms, 0), MOST_STEP_MS);

export class AutopilotWatch {
  readonly #deps: AutopilotDeps;
  readonly #awake: Awake;
  readonly #stop = new AbortController();
  /**
   * How long each ticket has hung where it got to, by its number; and once that was too long, the review
   * that ran then ("none" for none), which may still finish.
   */
  readonly #hanging = new Map<number, { to: string; ms: number; last: string | null }>();
  /** Since when looks have gone wrong, one after the other, and for how long. */
  #failing: { at: number; ms: number } | null = null;
  /** The last look let the Mac sleep though there is work left. */
  #sleeps = false;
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
    this.#awake.release();
    this.#stop.abort();
    await this.#loop;
    this.#awake.release();
  }

  /** The user has just turned it on, or off: the Mac is told at once, not at the next look. */
  turned(bed: boolean): void {
    this.#sleeps = false;
    if (bed) this.#awake.keep();
    else this.#awake.release();
  }

  /** What becomes of the Mac, for the window; null when the user isn't going to bed. */
  mac(bed: boolean): string | null {
    if (!bed) return null;
    if (this.#awake.failed) return "iStack couldn't keep this Mac awake, so it may fall asleep.";
    return this.#sleeps
      ? "Your Mac may sleep now: there is nothing iStack can do for some hours."
      : `Your Mac stays awake until the work ends. ${LID}`;
  }

  /** One look. Never throws. */
  async poll(): Promise<void> {
    let store: TicketStore | undefined;
    try {
      store = openStore(this.#deps.runner.deps.storeFile);
      await this.#look(store);
      this.#said = "";
      this.#failing = null;
    } catch (error) {
      const said = (error as Error).message;
      if (this.#said !== said) console.error(`istack engine: autopilot: ${said}`);
      this.#said = said;
      this.#fails();
    } finally {
      store?.close();
    }
  }

  /** A look went wrong: when they all do for hours, nothing tells what the Mac is kept awake for. */
  #fails(): void {
    const at = this.#deps.runner.now().getTime();
    const { at: last, ms } = this.#failing ?? { at, ms: 0 };
    this.#failing = { at, ms: ms + stepOf(at - last) };
    if (this.#failing.ms < MOST_HANGING_MS) return;
    this.#sleeps = true;
    this.#awake.release();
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
    this.#sleeps = !works;
    if (on?.bed && works) this.#awake.keep();
    else this.#awake.release();
    await this.#tell(store);
    if (!goes) this.#awake.release();
  }

  /** What is still going on of the tickets it covers; none once it is over. */
  async #left(store: TicketStore, on: Autopilot): Promise<Standing[]> {
    const { repo, runner } = this.#deps;
    const [limits, cloud, setting, held, review] = await Promise.all([
      startLimits(runner.deps),
      runner.cloudRoom(repo),
      readAutoMerge(runner.deps.settingsFile),
      reviewsHold(store, repo, runner.deps.registryFile),
      readReviewSettings(runner.deps.registryFile),
    ]);
    const now = runner.now();
    const facts = {
      ...{ limits, cloud, now, reviews: held === null },
      main: mainFor(store, repo, now, setting === "on"),
      reviewUsd: (one: RoutedTicket) => nextCost(store, one, reviewBudget(review, one.size)),
      pieceUsd: (one: RoutedTicket) => reviewBudget(review, one.size).usd,
      undoes: setting === "on",
      merges: on.merges || setting === "on",
    };
    const step = this.#step(on.id, now);
    const all = store.coveredBy(on.id).flatMap((one): Standing[] => {
      const ticket = store.routedTicket(repo, one.number);
      if (!ticket) return [];
      // What its merge does to the default branch is still looked at once its issue, closed by it, ended it.
      const now = one.ended ? merged(store, ticket, facts) : standing(store, ticket, facts);
      const got = progress(store, ticket, review.concurrency);
      return [this.#hangs(one.number, now, got, step)];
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
    return was === id ? stepOf(now.getTime() - at) : 0;
  }

  /**
   * The same, or the user's once it has hung for too long where it got to. A review's time counts too, as
   * one that fails is tried again for ever; but the one that runs when the time is up may finish.
   */
  #hangs(number: number, now: Standing, { to, review, queued }: Got, step: number): Standing {
    const had = this.#hanging.get(number);
    const was = had?.to === to ? had : { ms: 0, last: null };
    const hangs = HANGS.includes(now) || review !== null;
    const counts = hangs && !queued;
    const ms = was.ms + Number(counts) * step;
    const over = hangs && ms >= MOST_HANGING_MS;
    const last = was.last ?? (over ? (review ?? "none") : null);
    this.#hanging.set(number, { to, ms, last });
    if (!over || review === last) return now;
    return now === "perhaps" ? "tomorrow" : "theirs";
  }

  #keepsAwake(left: Standing[]): boolean {
    if (left.some((one) => one === "works" || HANGS.includes(one))) return true;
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
