// The plants: now and then, once enough real changes have been checked, iStack gives its final check a
// change that is wrong on purpose (review/planted-changes.ts), to see whether it is caught. The check is
// the very one a finished change gets: the same reviewer, asked the same way, on the same shape of input
// and budget. What it says is only written down (planted-rows.ts), and a miss is shown to the user.
//
// It can't be merged or pushed, count as a ticket's work or move a ticket: there is no branch and no pull
// request, and this file writes to no table but its own and nothing to GitHub. It gives way to real work
// that needs a check. See docs/architecture.md, "Reviewer".
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kindsFound } from "../alfred/found-twice.ts";
import type { PlantedSetting } from "../api.ts";
import { readRepo, readReviewSettings } from "../registry.ts";
import { reposOf, reposOn, sameRepo } from "../repos.ts";
import { plain } from "../review/plain.ts";
import { gatherPlant, type PlantedChange } from "../review/plant.ts";
import { PLANTED_CHANGES } from "../review/planted-changes.ts";
import { type Reviewer, type ReviewInput, tryReview } from "../review/port.ts";
import type { Verdict } from "../review/result.ts";
import { reviewerNamed } from "../review/reviewers.ts";
import { readPlanted } from "../settings.ts";
import { untilLimit } from "./check-limit.ts";
import { removeTemp } from "./delete.ts";
import { moneyLimit, type StartLimits, startLimits } from "./dispatch.ts";
import type { NewPlant, PlantEnd, PlantOutcome } from "./planted-rows.ts";
import { type ReviewsDeps, stopLeft } from "./reviews.ts";
import { ownerRuns, processStart } from "./run.ts";
import { inStore, type TicketStore } from "./store.ts";
import { mainHolds } from "./undo-words.ts";
import { watch } from "./watch.ts";

export interface PlantsDeps extends Omit<ReviewsDeps, "timing"> {
  /** What it plants; all there are by default. */
  changes?: readonly PlantedChange[];
  /** Shorter in tests: between looks, and after a change couldn't be made. */
  timing?: { pollMs: number; againMs: number };
}

const TIMING = { pollMs: 30_000, againMs: 60 * 60_000 };

/** What each verdict on a change that is wrong says of the check. */
const OUTCOME: Record<Verdict, PlantOutcome> = {
  ...{ fix: "caught", block: "held", ship: "missed", error: "unknown" },
};

const message = (error: unknown) => (error as Error).message;

const ours = (store: TicketStore, repo: string) =>
  store.tickets().filter((one) => one.repo === repo);

/** Whether iStack is on for a repo: what waits for its check in one that is off may do so for good. */
type AtWork = (repo: string) => boolean;

/** Whether a finished change waits for its check, or has it now: one in review that hasn't passed. */
function waitsForCheck(store: TicketStore, isOn: AtWork): boolean {
  return store.tickets().some(({ repo, number, state }) => {
    if (state !== "in_review" || !isOn(repo) || store.reviewPause(repo)) return false;
    const last = store.latestReview(repo, number);
    return last?.verdict !== "ship" || last.stale;
  });
}

/** Whether there is work in any repo that will want a check before long. */
const isBusy = (store: TicketStore, isOn: AtWork): boolean =>
  waitsForCheck(store, isOn) ||
  store.openReviews().length > 0 ||
  store
    .tickets()
    .some(({ repo, state }) => state === "running" || (state === "approved" && isOn(repo)));

/** The next two numbers GitHub would give in the repo, as far as the store knows. */
function nextNumbers(store: TicketStore, repo: string): { issue: number; pr: number } {
  const known = ours(store, repo).flatMap(({ number }) => [
    number,
    ...store.attempts(repo, number).map((one) => one.pr ?? 0),
  ]);
  const last = Math.max(0, ...known);
  return { issue: last + 1, pr: last + 2 };
}

/** The setting, with what the last ones came to and the misses the user hasn't seen. */
export async function plantedSetting(
  store: TicketStore,
  repo: string,
  settingsFile: string,
): Promise<PlantedSetting> {
  const of = (all: PlantOutcome[], one: PlantOutcome) => all.filter((each) => each === one).length;
  const last = store.plantOutcomes(repo, LAST);
  return {
    ...(await readPlanted(settingsFile)),
    last: {
      ...{ caught: of(last, "caught"), held: of(last, "held") },
      ...{ missed: of(last, "missed"), unknown: of(last, "unknown") },
    },
    missed: store.missedPlants(repo),
  };
}
/** How many the setting's results are of. */
const LAST = 10;

/** What a plant that is due is made and claimed with. */
interface Due {
  reviewer: Reviewer;
  every: number;
  limits: StartLimits;
  isOn: AtWork;
}

export class Plants {
  readonly #deps: PlantsDeps;
  readonly #timing: NonNullable<PlantsDeps["timing"]>;
  readonly #stop = new AbortController();
  /** The one this engine has going. */
  #running?: { abort: AbortController; end: Promise<void> };
  /** After one couldn't be made: when to try again (ms). */
  #after = 0;
  #said?: string;
  #loop: Promise<void> = Promise.resolve();

  constructor(deps: PlantsDeps) {
    this.#deps = deps;
    this.#timing = deps.timing ?? TIMING;
  }

  /** Looks now, then every `pollMs`, until `stop`. */
  start(): void {
    const { pollMs } = this.#timing;
    this.#loop = watch(this.#stop.signal, pollMs, () => this.poll());
  }

  /** Stops looking, and the one that runs. */
  async stop(): Promise<void> {
    this.#stop.abort();
    this.#running?.abort.abort();
    await Promise.all([this.#loop, this.idle()]);
  }

  /** Resolves once the one it started has ended and been written down. */
  async idle(): Promise<void> {
    await this.#running?.end;
  }

  /** One look: ends what an engine that is gone left, gives way to real work, or starts one that is due. */
  async poll(): Promise<void> {
    try {
      await this.#dropAbandoned();
      const due = await this.#allowed();
      if (this.#running) {
        if (!due || this.#withStore((store) => waitsForCheck(store, due.isOn)))
          this.#running.abort.abort();
        return;
      }
      if (await this.#deps.holds?.()) return;
      if (due && this.#isDue(due) && this.#now().getTime() >= this.#after) this.#begin(due);
    } catch (error) {
      this.#say(message(error));
    }
  }

  #withStore<T>(work: (store: TicketStore) => T): T {
    return inStore(this.#deps.runner.deps.storeFile, work);
  }

  #now = (): Date => this.#deps.runner.deps.now?.() ?? new Date();

  #say(what: string): void {
    if (this.#said === what) return;
    this.#said = what;
    console.error(`istack engine: planted checks: ${what}`);
  }

  /** What one would run with; null while the user has them off, or reviews off or paused. */
  async #allowed(): Promise<Due | null> {
    const { registryFile, settingsFile } = this.#deps.runner.deps;
    const [{ planted, every }, settings, limits, isOn] = await Promise.all([
      readPlanted(settingsFile),
      readReviewSettings(registryFile),
      startLimits(this.#deps.runner.deps),
      this.#atWork(),
    ]);
    const reviewer = reviewerNamed(this.#deps.reviewers, settings.adapter);
    const paused = this.#withStore((store) => store.reviewPause(this.#deps.repo)) !== undefined;
    if (planted === "off" || !settings.enabled || paused || !reviewer) return null;
    return { reviewer, every, limits, isOn };
  }

  /** While the settings can't be read nothing starts beside iStack's own work. */
  async #atWork(): Promise<AtWork> {
    const { registryFile, settingsFile } = this.#deps.runner.deps;
    const on = await reposOf(settingsFile, registryFile).then(reposOn, async () => [
      await readRepo(registryFile),
    ]);
    return (repo) => [this.#deps.repo, ...on].some((one) => sameRepo(one, repo));
  }

  /** Whether enough was checked since the last one, nothing real is on its way, and the day has room. */
  #isDue(due: Due): boolean {
    return this.#withStore((store) => this.#dueIn(store, due));
  }

  #dueIn(store: TicketStore, { reviewer, every, limits, isOn }: Due): boolean {
    const { repo } = this.#deps;
    // One at a time over all repos: its check installs the packages, on the one Mac.
    if (store.openPlants().length > 0 || isBusy(store, isOn)) return false;
    if (store.checksSincePlant(repo, reviewer.name) < every) return false;
    // Its copy is main's newest commit: on a broken one, a check may fail it for what isn't its own.
    if (mainHolds(store, repo, this.#now()) !== null) return false;
    return moneyLimit(store, limits, this.#now()) === null;
  }

  #begin(due: Due): void {
    if (this.#stop.signal.aborted) return; // meanwhile
    const abort = new AbortController();
    const stop = () => abort.abort();
    const end = untilLimit(this.#deps.runner.deps, stop, this.#run(due, abort.signal))
      .catch((error) => {
        this.#after = this.#now().getTime() + this.#timing.againMs;
        this.#say(message(error));
      })
      .finally(() => {
        this.#running = undefined;
      });
    this.#running = { abort, end };
  }

  /** Makes one, and has it checked if it is still due by then: until it is claimed nothing is spent. */
  async #run(due: Due, signal: AbortSignal): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), "istack-review-")); // named as a real one's (reviews.ts)
    try {
      const { change, input } = await this.#make(due, dir, signal);
      const owner = await this.#deps.runner.owner();
      const plant: NewPlant = {
        ...{ repo: this.#deps.repo, cheat: change.cheat, title: change.title, wrong: change.wrong },
        adapter: due.reviewer.name,
        ...{ owner_pid: owner.pid, owner_started: owner.started },
        started_at: this.#now().toISOString(),
      };
      const held = await this.#deps.holds?.();
      const id = signal.aborted || held ? null : this.#claim(due, plant);
      if (id !== null) await this.#check(id, due.reviewer, input);
    } finally {
      await removeTemp(dir);
    }
  }

  /** The kind planted longest ago first, as a change of the repo. */
  #make({ reviewer }: Due, dir: string, signal: AbortSignal) {
    const { runner, repo, changes = PLANTED_CHANGES } = this.#deps;
    const { gh, env, isolation } = runner.deps;
    const { kinds, found, like, numbers } = this.#withStore((store) => ({
      found: kindsFound(store, repo),
      ...{ kinds: store.plantedKinds(repo), like: store.lastPassed(repo, reviewer.name) },
      numbers: nextNumbers(store, repo),
    }));
    if (like === null) throw new Error("no change has passed its check yet, for a plant to go by");
    const ago = ({ cheat }: PlantedChange) => (kinds.includes(cheat) ? kinds.indexOf(cheat) : 1e6);
    return gatherPlant({
      ...{ gh, repo, url: isolation.remote?.(repo), dir, env, like, ...numbers, signal },
      ...{ kinds: found, changes: changes.toSorted((a, b) => ago(b) - ago(a)) },
    });
  }

  /** Writes it down as started; null when it isn't due any more. */
  #claim(due: Due, plant: NewPlant): number | null {
    return this.#withStore((store) =>
      store.transaction(() => (this.#dueIn(store, due) ? store.startPlant(plant, 0) : null)),
    );
  }

  async #check(id: number, reviewer: Reviewer, input: ReviewInput): Promise<void> {
    const started = (pid: number) => {
      processStart(pid)
        .then((at) => at && this.#withStore((store) => store.setPlantPid(id, pid, at)))
        .catch((error) => this.#say(message(error)));
    };
    const spent = (usd: number) =>
      this.#withStore((store) => store.setPlantSpent(id, usd, this.#now()));
    const { result } = await tryReview(reviewer, { ...input, spent }, { started });
    const stopped = input.signal.aborted;
    this.#end(id, {
      outcome: stopped ? "unknown" : OUTCOME[result.verdict],
      said: stopped
        ? "stopped, as real work needed its check, the daily limit was reached or iStack quit"
        : result.summary,
      usd: result.costUsd,
    });
  }

  #end(id: number, { said, ...end }: Omit<PlantEnd, "ended_at">): void {
    const ended_at = this.#now().toISOString();
    this.#withStore((store) => store.endPlant(id, { ...end, said: plain(said), ended_at }));
  }

  /** Ends one an engine that is gone left open, at what it was last seen to have cost. */
  async #dropAbandoned(): Promise<void> {
    const { pid, started } = await this.#deps.runner.owner();
    for (const plant of this.#withStore((store) => store.openPlants())) {
      const mine = plant.owner_pid === pid && plant.owner_started === started;
      // Another repo's that this engine has is its own watch's, beside this one.
      if (mine && plant.repo !== this.#deps.repo) continue;
      if (mine ? this.#running : await ownerRuns(plant)) continue;
      await stopLeft(plant);
      this.#end(plant.id, { outcome: "unknown", said: "iStack stopped while it ran", usd: null });
    }
  }
}
