// The repos iStack works on beside its own: the settings are read every few seconds, and each repo they name
// has a set of its own (repo-work.ts) from then on. One that is turned off keeps its set, which ends what it
// had under way and starts nothing new. The window asks GitHub only about the repo it shows, so each of these
// is also looked at on GitHub from here: whether iStack can work on it at all, then its tickets. See
// docs/architecture.md, "More than one repo".
import { turnOff } from "./conductor/autopilot.ts";
import { liveReads } from "./conductor/live-reads.ts";
import { routeTickets, routingInput } from "./conductor/route.ts";
import { inStore, openStore } from "./conductor/store.ts";
import { syncTickets } from "./conductor/sync.ts";
import { Watch } from "./conductor/watch.ts";
import { errorWords } from "./gh-words.ts";
import { RepoWork, type Shared } from "./repo-work.ts";
import { type Holds, type Repos, sameRepo } from "./repos.ts";
import { plain } from "./review/plain.ts";
import type { Reviewer } from "./review/port.ts";
import { wrongWith } from "./wrong-with.ts";

/** How often the settings are read for a repo turned on or off. */
const POLL_MS = 2_000;
/** How often GitHub is asked for a repo's tickets, as the window does for the one it shows. */
const SYNC_MS = 2 * 60_000;
/** The same while something is wrong with the repo, as the user is likely putting it right. */
const WRONG_MS = 30_000;

/** What the server is told of one of these repos. */
export interface OtherRepo {
  work: RepoWork;
  on: boolean;
  /** What is wrong with it, as far as is known by now. */
  wrong: string | null;
}

export interface OtherReposDeps {
  shared: Shared;
  repos: () => Promise<Repos>;
  /** Shorter in tests. */
  pollMs?: number;
}

/** One repo's set, with what was last found of the repo itself. */
class Other {
  readonly work: RepoWork;
  on = true;
  wrong: string | null = null;
  /** Its name as the settings have it, which its tickets may have otherwise. */
  written: string;
  readonly #shared: Shared;
  /** The look at GitHub that is on, or was last; none before the first. */
  #look?: Promise<void>;
  #due = 0;
  #said = "";

  constructor(shared: Shared, repo: string, written: string, repos: () => Promise<Repos>) {
    this.#shared = shared;
    this.written = written;
    const off: Holds = () => whyOff(repos, repo);
    // Its first look comes before its first run: whatever is wrong is then said, and no try is lost on it.
    const noRun: Holds = async () => (await off()) ?? (await this.#looked());
    this.work = new RepoWork(shared, { repo, off, noRun });
  }

  async #looked(): Promise<string | null> {
    await (this.#look ?? this.look());
    return this.wrong;
  }

  /** Has GitHub asked about the repo when that is due, without waiting for it. */
  keepUp(on: boolean, written = this.written): void {
    if (written !== this.written) this.#due = 0;
    this.written = written;
    if (this.on && !on) void this.work.tries?.end(); // nobody could close it from the window any more
    this.on = on;
    if (!on) {
      this.#due = 0; // looked at as soon as it is on again
      this.#endAutopilot();
    } else if (this.#now() >= this.#due) void this.look();
  }

  #now = (): number => this.#shared.runs.runner.now().getTime();

  /** Autopilot, if it is on there, is over: it ends what runs, and the user turns it on again. */
  #endAutopilot(): void {
    const { runner } = this.#shared.runs;
    const { repo } = this.work;
    const ended = inStore(runner.deps.storeFile, (store) => {
      const was = store.autopilot(repo);
      if (was) turnOff(store, repo, "user", runner.now(), was.id);
      return was !== undefined;
    });
    if (ended) this.work.autopilot.turned(false);
  }

  /** One look at the repo on GitHub, and at its tickets while nothing is wrong with it. Never throws. */
  look(): Promise<void> {
    this.#due = Number.POSITIVE_INFINITY; // one at a time
    this.#look = this.#sync()
      .then(
        () => {
          this.#say(this.wrong ?? "");
          return this.wrong ? WRONG_MS : SYNC_MS;
        },
        (error: Error) => {
          this.#say(errorWords(error.message));
          return SYNC_MS; // whatever was wrong before: GitHub may be limiting how often it is asked
        },
      )
      .then((wait) => {
        this.#due = this.#now() + wait;
      });
    return this.#look;
  }

  async #sync(): Promise<void> {
    const { runner } = this.#shared.runs;
    const { gh, storeFile, registryFile, settingsFile } = runner.deps;
    const { repo } = this.work;
    this.wrong = await wrongWith(gh, repo, this.written);
    if (this.wrong) return;
    const input = await routingInput(registryFile, settingsFile, runner.agents);
    const store = openStore(storeFile);
    try {
      await syncTickets(store, gh, repo, runner.now());
      routeTickets(store, repo, input, runner.now());
      liveReads({ storeFile, repo }).checked();
    } finally {
      store.close();
    }
  }

  #say(what: string): void {
    if (what && what !== this.#said) console.error(`istack engine: ${plain(what)}`);
    this.#said = what;
  }
}

/** Why the user's settings keep new work from a repo; null while they have it on. */
async function whyOff(repos: () => Promise<Repos>, repo: string): Promise<string | null> {
  try {
    const { others } = await repos();
    const on = others.some((one) => one.on && sameRepo(one.repo, repo));
    return on
      ? null
      : `iStack is off for ${repo}: the line repo.${repo}=on in the settings file turns it on`;
  } catch (error) {
    return `${(error as Error).message}, so nothing new starts on ${repo}`;
  }
}

export class OtherRepos extends Watch<OtherReposDeps> {
  readonly #others = new Map<string, Other>();
  #reviewers: readonly Reviewer[] | null = null;
  /** Why the settings couldn't be read when that was last tried; "" once they can be. */
  said = "";

  constructor(deps: OtherReposDeps) {
    super(deps, POLL_MS);
  }

  /** Works on each repo from here on: once the engine holds its port. */
  begin({ reviewers }: { reviewers: readonly Reviewer[] }): void {
    this.#reviewers = reviewers;
    this.start();
  }

  async poll(): Promise<void> {
    try {
      await this.#keep(await this.deps.repos());
      this.said = "";
    } catch (error) {
      // As with a line that can't be read: each set asks for itself, and starts nothing meanwhile.
      const what = (error as Error).message;
      if (what !== this.said) console.error(`istack engine: other repos: ${what}`);
      this.said = what;
    }
  }

  async #keep({ others }: Repos): Promise<void> {
    if (!this.#reviewers) return; // before it holds the port
    for (const { repo } of others) await this.#has(repo);
    for (const one of this.#others.values()) {
      if (this.stopped) return;
      const line = others.find(({ repo }) => sameRepo(repo, one.work.repo));
      one.keepUp(line?.on ?? false, line?.repo);
    }
  }

  /** Has a set for the repo, made anew when the user has put right the name that it was made by. */
  async #has(named: string): Promise<void> {
    const had = this.#others.get(named.toLowerCase());
    if (had?.written === named || had?.work.repo === this.#known(named)) return;
    await had?.work.stop();
    if (!this.stopped) this.#add(named);
  }

  /** The name its tickets have, if there are any: the user may have written it otherwise since. */
  #known(named: string): string {
    const known = inStore(this.deps.shared.runs.runner.deps.storeFile, (store) => store.tickets());
    return known.find((one) => sameRepo(one.repo, named))?.repo ?? named;
  }

  #add(named: string): void {
    const { shared, repos } = this.deps;
    const one = new Other(shared, this.#known(named), named, repos);
    this.#others.set(named.toLowerCase(), one);
    one.work.start({ reviewers: this.#reviewers ?? [] });
  }

  /** The repo of that name, however it is written; undefined for one the settings never named. */
  named(repo: string): OtherRepo | undefined {
    return this.#others.get(repo.toLowerCase());
  }

  all(): OtherRepo[] {
    return [...this.#others.values()];
  }

  /** Why nothing new may be asked of a repo now; null while it is on. */
  whyOff = (repo: string): Promise<string | null> => whyOff(this.deps.repos, repo);

  /** Each set stops from this call on, too. */
  override async stop(): Promise<void> {
    const over = super.stop();
    await Promise.all([over, ...this.all().map(({ work }) => work.stop())]);
  }
}
