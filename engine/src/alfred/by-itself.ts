// What Alfred's work by himself has in common, with nobody waiting on it: drafts of what agents report
// (problems/) and rough versions (rough/). Each piece has a row with the engine at it, its process and
// its private temp folder, so the next engine can end what this one left.
import { mkdir } from "node:fs/promises";
import { sweep } from "../conductor/claude-adapter.ts";
import { claudeTemp } from "../conductor/claude-worker.ts";
import { moneyLimit, moneyWords, type Owner, startLimits } from "../conductor/dispatch.ts";
import { stopLeft } from "../conductor/reviews.ts";
import { ownerRuns, processStart } from "../conductor/run.ts";
import { inStore, type TicketStore } from "../conductor/store.ts";
import { watch } from "../conductor/watch.ts";
import type { Gh } from "../gh.ts";
import { type AdapterAnswer, ReviewFailure } from "../review/port.ts";
import type { AlfredDeps } from "./alfred.ts";
import type { FilingRun } from "./filing.ts";
import { clearFolder, removeFolder } from "./leftovers.ts";
import { readRules } from "./rules.ts";
import { claudeFailure, log, Shown } from "./words.ts";

/** The part of a row that says who is at it; see AlfredRequest. */
export interface OwnWork {
  work: string | null;
  pid: number | null;
  pid_started: string | null;
  dir: string | null;
  owner_pid: number;
  owner_started: string;
}

/** Fewer dollars than this left are too little for another answer. */
const LEAST_USD = 0.05;

/**
 * The rows whose work nobody does any more, each once its processes are stopped and its folder is gone:
 * an engine's that is gone, or this one's (`me`) that it couldn't write the end of. `running`: what this
 * one is at.
 */
export async function* leftBehind<T extends OwnWork>(
  rows: T[],
  running: ReadonlyMap<string, unknown>,
  me: Owner,
): AsyncGenerator<T> {
  for (const left of rows.filter(({ work }) => work && !running.has(work))) {
    const mine = left.owner_pid === me.pid && left.owner_started === me.started;
    if (!mine && (await ownerRuns(left))) continue;
    await stopLeft(left);
    if (left.dir) {
      // What claude started may have outlived it, in a group of its own.
      await sweep([left.dir, claudeTemp(left.work as string)]).catch(log);
      await clearFolder(left.dir).catch(log);
    }
    yield left;
  }
}

/** Changes the row of a piece of work, while it is still at it. */
type Note = (change: (now: OwnWork) => Partial<OwnWork>) => void;

/** Does `work` in the private temp folder `dir`, its processes noted for the next engine to stop. */
export async function inFolder<T>(
  deps: Pick<AlfredDeps, "gh" | "env" | "rulesDir">,
  { dir, signal, note }: { dir: string; signal: AbortSignal; note: Note },
  work: (run: FilingRun) => Promise<T>,
): Promise<T> {
  const noting: Promise<void>[] = [];
  const started = (pid: number) => {
    note(() => ({ pid, pid_started: null }));
    const began = (at: string | null) =>
      note((now) => (now.pid === pid ? { pid_started: at } : {}));
    noting.push(processStart(pid).then(began).catch(log));
  };
  const gh: Gh = (args, stop) => deps.gh(args, stop, started);
  await mkdir(dir, { mode: 0o700, recursive: true });
  try {
    const rules = await readRules(deps.rulesDir);
    return await work({ dir, rules, gh, env: deps.env, signal, started });
  } finally {
    await Promise.all(noting);
    await removeFolder(dir).catch(log);
  }
}

/** What a piece of work may cost, counted under `key`; `over`: what to say once that is used up. */
export interface Purse {
  key: string;
  usd: number;
  over: string;
}

/** Runs claude with what a purse has left, counted toward the daily limit however it ends. */
export function payFrom(
  deps: Pick<AlfredDeps, "storeFile" | "registryFile" | "settingsFile">,
  { key, usd: most, over: usedUp }: Purse,
  signal: AbortSignal,
  now: () => Date,
) {
  const at = () => now().toISOString();
  return async (ask: (usd: number) => Promise<AdapterAnswer>): Promise<unknown> => {
    const day = await startLimits(deps);
    signal.throwIfAborted();
    const { usd, run } = inStore(deps.storeFile, (store) =>
      store.transaction(() => {
        const usd = most - store.alfredSpend(key).charged;
        if (usd < LEAST_USD) throw new Shown(usedUp);
        const over = moneyLimit(store, usd, day, now());
        if (over) throw new Shown(`${moneyWords(over).why}.`);
        return { usd, run: store.startAlfredRun(key, usd, at()) };
      }),
    );
    let cost: number | null = null;
    try {
      const answer = await ask(usd);
      cost = answer.costUsd;
      return answer.raw;
    } catch (error) {
      if (error instanceof ReviewFailure) cost = error.costUsd;
      throw signal.aborted ? error : claudeFailure(error);
    } finally {
      inStore(deps.storeFile, (store) => store.endAlfredRun(run, cost, at()));
    }
  };
}

const POLL_MS = 1_000;

/** Looks each second for the next piece of work, and is at what it began until that has ended. */
export abstract class ByItself {
  readonly #deps: Pick<AlfredDeps, "storeFile" | "now">;
  protected readonly closing = new AbortController();
  /** What this engine is at, by its work. */
  protected readonly running = new Map<string, { abort: AbortController; end: Promise<void> }>();
  #loop: Promise<void> = Promise.resolve();
  /** The last failure of a whole look, so one that keeps failing is logged once. */
  #said = "";

  constructor(deps: Pick<AlfredDeps, "storeFile" | "now">) {
    this.#deps = deps;
  }

  /** One look at what there is to do. */
  protected abstract round(): Promise<void>;

  protected now = () => this.#deps.now?.() ?? new Date();

  protected transact = <T>(work: (store: TicketStore) => T): T =>
    inStore(this.#deps.storeFile, (store) => store.transaction(() => work(store)));

  /** Looks now, and each second from then on, until it is stopped. */
  start(): void {
    this.#loop = watch(this.closing.signal, POLL_MS, () => this.poll());
  }

  /** Starts nothing more from this call on, stops what is under way, and resolves once that has ended. */
  async stop(): Promise<void> {
    this.closing.abort();
    for (const { abort } of this.running.values()) abort.abort();
    await this.#loop;
    await this.idle();
  }

  /** Resolves once nothing is under way. */
  async idle(): Promise<void> {
    for (const { end } of this.running.values()) await end;
  }

  async poll(): Promise<void> {
    try {
      await this.round();
      this.#said = "";
    } catch (error) {
      const what = (error as Error).message;
      if (this.#said !== what) log(error);
      this.#said = what;
    }
  }

  /** Is at `work` until `make` has ended, which is stopped after `ms`; it goes on after this answers. */
  protected begin(work: string, ms: number, make: (signal: AbortSignal) => Promise<void>): void {
    const abort = new AbortController();
    const end = make(AbortSignal.any([abort.signal, AbortSignal.timeout(ms)]))
      .catch(log)
      .finally(() => this.running.delete(work));
    this.running.set(work, { abort, end });
  }
}
