// All that iStack does for one repo: Alfred, his drafts and rough versions, the starts of approved tickets,
// their small pull requests, reviews, planted checks, merges and undos, autopilot's watch, the user's minutes and what they try. The engine has one
// such set for its own repo, and one beside it for every other repo in the settings (other-repos.ts). What
// there is one of in the engine, the store, the Runner and so the daily limit, is handed to each. See
// docs/architecture.md, "More than one repo".
import { Alfred, type AlfredDeps } from "./alfred/alfred.ts";
import { AutopilotWatch } from "./conductor/autopilot-watch.ts";
import type { Workers } from "./conductor/launch.ts";
import { Merges } from "./conductor/merges.ts";
import { NoChecks } from "./conductor/no-checks.ts";
import { Pieces } from "./conductor/pieces.ts";
import { Plants } from "./conductor/planted.ts";
import { ReviewMinutes } from "./conductor/review-minutes.ts";
import { Reviews } from "./conductor/reviews.ts";
import { Starts } from "./conductor/starts.ts";
import { Undos } from "./conductor/undo.ts";
import { Problems } from "./problems/problems.ts";
import type { Holds } from "./repos.ts";
import type { Reviewer } from "./review/port.ts";
import { Rough } from "./rough/rough.ts";
import { Tries, type TryOptions } from "./try/runner.ts";

/** What there is one of in the engine, for every repo's set. */
export interface Shared {
  runs: Workers;
  /** What Alfred works with, whichever repo his request is about. */
  asAlfred: Omit<AlfredDeps, "repo" | "url" | "holds" | "rough">;
  /** Where a repo is fetched from, when that isn't GitHub (tests). */
  remote?: (repo: string) => string;
  /** How a pull request is tried; left out, none can be. */
  tries?: Omit<TryOptions, "repo">;
  /** How often the reviews, planted checks and merges look, in tests; else each at its own pace. */
  pollMs?: number;
}

/** The repo of a set, and what keeps new work from it; nothing does from iStack's own. */
export interface OfRepo {
  repo: string;
  /** While the user has it off: what is under way goes on to its end. */
  off?: Holds;
  /** That, or what is wrong with the repo itself, which only a run has to wait for. */
  noRun?: Holds;
}

export class RepoWork {
  readonly repo: string;
  readonly noRun: Holds | undefined;
  readonly alfred: Alfred;
  readonly problems: Problems;
  readonly rough: Rough;
  readonly autopilot: AutopilotWatch;
  readonly tries: Tries | undefined;
  readonly #runs: Workers;
  readonly #pollMs: number | undefined;
  /** iStack's own repo. */
  readonly #own: string | undefined;
  readonly #off: { holds?: Holds };
  #loops: Record<string, { stop(): Promise<void> }> = {};

  constructor({ runs, asAlfred, remote, tries, pollMs }: Shared, { repo, off, noRun }: OfRepo) {
    this.repo = repo;
    this.noRun = noRun;
    this.#runs = runs;
    this.#pollMs = pollMs;
    this.#own = asAlfred.own;
    this.#off = off ? { holds: off } : {};
    const deps = { ...asAlfred, ...this.#off, repo, ...(remote && { url: remote(repo) }) };
    const sandbox = runs.runner.deps.sandbox === true;
    this.rough = new Rough({ ...deps, sandbox });
    this.alfred = new Alfred({ ...deps, rough: this.rough });
    this.problems = new Problems({ ...deps, starts: sandbox });
    this.autopilot = new AutopilotWatch({ runner: runs.runner, repo });
    const another = asAlfred.own !== undefined && asAlfred.own !== repo;
    this.tries = tries && new Tries({ ...tries, ...(another && { repo }) });
  }

  /** Starts it all: only once the engine holds its port, so that one that can't start touches nothing. */
  start({ reviewers }: { reviewers: readonly Reviewer[] }): void {
    const { runner } = this.#runs;
    const watched = { runner, repo: this.repo, ...this.#off };
    // One list for both, so that a planted change is checked as any other.
    const checked = { ...watched, reviewers };
    const [pollMs, own] = [this.#pollMs, this.#own];
    // By what each is called when the engine can't wait for it any longer.
    const watches = {
      // First, so that `stop` ends it first: from then on it claims no run.
      "starting runs": new Starts({
        ...this.#runs,
        repo: this.repo,
        ...(this.noRun && { holds: this.noRun }),
      }),
      "the checks": new Reviews({
        ...checked,
        ...(pollMs && { timing: { pollMs, recheckMs: 0 } }),
      }),
      "the planted check": new Plants({
        ...checked,
        ...(pollMs && { timing: { pollMs, againMs: 0 } }),
      }), // now and then a change that is wrong on purpose, to see whether they catch it
      "the small pull requests": new Pieces({ ...checked, ...(pollMs && { pollMs }) }), // the small pull requests that runs hand in, then the big one
      merges: new Merges({ ...watched, ...(pollMs && { pollMs }) }), // what passed everything, while the user's setting is on
      "the checks that never come": new NoChecks({
        runner,
        repo: this.repo,
        ...(pollMs && { pollMs }),
      }),
      autopilot: this.autopilot,
      "undoing merges": new Undos(watched), // what those merges do to the default branch
      "the review minutes": new ReviewMinutes({ ...watched, ...(own && { own }) }), // the time the user looked at a change, once they have answered
      "the drafts": this.problems, // drafts of what agents report
      "the rough versions": this.rough, // the rough versions that were asked for
    };
    this.#loops = { ...watches, Alfred: this.alfred };
    for (const one of Object.values(watches)) one.start();
    void this.alfred.start(); // settles what a stopped engine left him doing
  }

  /** Starts nothing more from this call on; each resolves once what it was doing has ended, by its name. */
  stops(): Record<string, Promise<void>> {
    const loops = Object.entries(this.#loops).map(([name, one]) => [name, one.stop()]);
    return {
      ...Object.fromEntries(loops),
      ...(this.tries && { "the tried pull request": this.tries.close() }),
    };
  }

  async stop(): Promise<void> {
    await Promise.all(Object.values(this.stops()));
  }
}
