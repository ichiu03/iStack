// What agents report, made into drafts for the user: a ticket its agent says can't be done comes back as
// it would read, and each other problem a run listed as a new ticket's draft. It watches the store, as
// the other watches do (starts.ts), has Alfred write one at a time on a small budget (write.ts), and does
// what the user then says: yes (file.ts), or drop. The rows are the only memory, and each step
// is claimed in a transaction of its own, so a restart or a second engine never writes or files one
// twice. Nothing waits for any of it. See docs/architecture.md, "Problems become drafts".
import { randomUUID } from "node:crypto";
import type { AlfredDeps } from "../alfred/alfred.ts";
import { ByItself, inFolder, leftBehind, payFrom } from "../alfred/by-itself.ts";
import { CallFile, callFile } from "../alfred/call-file.ts";
import type { FilingRun } from "../alfred/filing.ts";
import { Edited } from "../alfred/issues.ts";
import { newFolder } from "../alfred/leftovers.ts";
import { wordsOf } from "../alfred/words.ts";
import type { AgentDrafts } from "../api.ts";
import { type MoneyLimit, moneyLimit, moneyWords, startLimits } from "../conductor/dispatch.ts";
import { inStore, Refusal, type TicketStore } from "../conductor/store.ts";
import { roleTerms } from "../roles.ts";
import { versionOf } from "./draft.ts";
import { fileDraft } from "./file.ts";
import { forCall } from "./for-call.ts";
import { ENDED, gatherProblems } from "./gather.ts";
import type { Problem, ProblemState } from "./rows.ts";
import { earlier } from "./same.ts";
import { draftsView } from "./view.ts";
import { type Draftable, writeDraft } from "./write.ts";

/** What one draft may take: its time and dollars, with a second answer when the first fails the checks. */
export const DRAFT_LIMITS = { ms: 5 * 60_000, usd: 1 };
const FILING_MS = 5 * 60_000;
/** How long after a failure that cost nothing, such as GitHub being out of reach, he tries again. */
const RETRY_MS = 5 * 60_000;
/** After iStack closed or died this often while he wrote one, it is left to the user: each may cost. */
const MOST_CUTS = 3;

const OWN_WORDS = "These are the agent's own words.";
/** What a draft becomes when iStack closed or died while he wrote it. */
function cutShort({ cuts }: Problem): Partial<Problem> {
  if (cuts + 1 < MOST_CUTS) return { state: "waiting", cuts: cuts + 1 };
  return { state: "raw", note: `iStack closed each time Alfred was at this. ${OWN_WORDS}` };
}

const STOPPED_FILING =
  "iStack closed while this was being filed. Press File it again: nothing is filed twice.";

export interface ProblemsDeps extends Omit<AlfredDeps, "limits"> {
  /** Whether this engine can start the work a yes asks for. */
  starts: boolean;
  limits?: typeof DRAFT_LIMITS;
}

type Body = Record<string, unknown>;
type End = (now: Problem, store: TicketStore) => Partial<Problem>;

/** The name his runs for a draft are counted under: each time he is set to write it has its own budget. */
const spendOf = ({ id, writes }: Problem) => `${id}/${writes}`;

const ROOM = {
  never: "Alfred writes it up once the limit is raised or off",
  tomorrow: "Alfred writes it up tomorrow",
  sooner: "Alfred writes it up when there is room, or tomorrow",
};

function limitNote(limit: MoneyLimit): string {
  const { why, room } = moneyWords(limit);
  return `${OWN_WORDS} ${ROOM[room]}: ${why}.`;
}

function words(body: Body, name: string): string {
  const value = body[name];
  if (typeof value !== "string" || !value.trim()) throw new Refusal(400, `${name} is missing`);
  return value;
}

export class Problems extends ByItself {
  readonly #deps: ProblemsDeps;
  readonly #limits: typeof DRAFT_LIMITS;
  readonly #callFile: CallFile;

  constructor(deps: ProblemsDeps) {
    super(deps);
    this.#deps = deps;
    this.#limits = deps.limits ?? DRAFT_LIMITS;
    this.#callFile = new CallFile(callFile("agent-drafts.md", deps));
  }

  /** One look: what agents reported since, what an engine that died left, and the next one to write. */
  protected async round(): Promise<void> {
    await this.#recover();
    this.transact((store) => gatherProblems(store, this.#deps.repo, this.now()));
    await this.#next();
    await this.#callFile.write(forCall(this.look()));
  }

  /** The drafts there are, for the window. */
  look(): AgentDrafts {
    return inStore(this.#deps.storeFile, (store) => draftsView(store, this.#deps.repo, this.now()));
  }

  /** Ends the work of an engine that is gone, or that this one couldn't write the end of. */
  async #recover(): Promise<void> {
    const all = inStore(this.#deps.storeFile, (store) => store.problems(this.#deps.repo));
    for await (const left of leftBehind(all, this.running, await this.#deps.owner())) {
      this.#settle(left, (now, store) => {
        store.endAlfredRuns(spendOf(now), this.now().toISOString());
        if (now.state === "filing") return { state: "ready", note: STOPPED_FILING };
        return cutShort(now);
      });
    }
  }

  /** Has Alfred write the next one, what is wrong with a ticket first, unless one is being written. */
  async #next(): Promise<void> {
    const { repo } = this.#deps;
    const due = (all: Problem[]) => {
      const now = this.now().toISOString();
      const waiting = all.filter(({ state, later }) => state === "waiting" && (later ?? "") <= now);
      return waiting.find(({ n }) => n === 0) ?? waiting[0];
    };
    if (!inStore(this.#deps.storeFile, (store) => due(store.problems(repo)))) return;
    const day = await startLimits(this.#deps);
    if (await this.#deps.holds?.()) return;
    await this.#begin("writing", (store) => {
      const all = store.problems(repo);
      const next = due(all);
      if (!next || all.some(({ state }) => state === "writing")) return null;
      const over = moneyLimit(store, this.#limits.usd, day, this.now());
      if (!over) return { ...next, writes: next.writes + 1 };
      const note = limitNote(over);
      const at = this.now().toISOString();
      for (const one of all.filter((one) => one.state === "waiting" && one.note !== note))
        store.putProblem({ ...one, note }, at);
      return null;
    });
  }

  /**
   * Claims the problem `pick` answers, in its transaction, and starts the work on it, which goes on after
   * this has answered.
   */
  async #begin(
    state: "writing" | "filing",
    pick: (store: TicketStore) => Problem | null,
  ): Promise<void> {
    const [owner, dir, work] = [await this.#deps.owner(), await newFolder(), randomUUID()];
    if (this.closing.signal.aborted) return;
    const claimed = this.transact((store) => {
      const picked = pick(store);
      if (!picked) return null;
      const by = { owner_pid: owner.pid, owner_started: owner.started };
      const problem = { ...picked, ...ENDED, ...by, state, work, dir, note: null, later: null };
      store.putProblem(problem, this.now().toISOString());
      return problem;
    });
    if (!claimed) return;
    const writes = state === "writing";
    this.begin(work, writes ? this.#limits.ms : FILING_MS, async (signal) =>
      this.#settle(
        claimed,
        await (writes ? this.#write(claimed, signal) : this.#file(claimed, signal)),
      ),
    );
  }

  /** Ends a piece of work as `how` says, unless the problem has moved on without it (dropped). */
  #settle(was: Problem, how: End): void {
    this.transact((store) => {
      const now = store.problem(was.id);
      if (!now || now.work !== was.work) return;
      store.putProblem({ ...now, ...ENDED, ...how(now, store) }, this.now().toISOString());
    });
  }

  /** Changes a problem while `was.work` is still its work. */
  #note(was: Problem, change: (now: Problem) => Partial<Problem>): void {
    this.transact((store) => {
      const now = store.problem(was.id);
      if (now?.work === was.work)
        store.putProblem({ ...now, ...change(now) }, this.now().toISOString());
    });
  }

  /** Does `work` in the problem's private temp folder. */
  #inTemp<T>(problem: Problem, signal: AbortSignal, work: (run: FilingRun) => Promise<T>) {
    const note = (change: (now: Problem) => Partial<Problem>) => this.#note(problem, change);
    return inFolder(this.#deps, { dir: problem.dir as string, signal, note }, work);
  }

  async #write(problem: Problem, signal: AbortSignal): Promise<End> {
    const { repo, command, engineFiles, url = `https://github.com/${repo}.git` } = this.#deps;
    try {
      const around = inStore(this.#deps.storeFile, (store) => ({
        from: store.ticket(repo, problem.number)?.title ?? "",
        earlier: earlier(store.problems(repo), problem),
      }));
      const purse = {
        ...{ key: spendOf(problem), usd: this.#limits.usd },
        over: "it cost more than one draft may.",
      };
      const paid = payFrom(this.#deps, purse, signal, this.now);
      const terms = await roleTerms("drafts", this.#deps);
      const deps = { repo, url, command, engineFiles, terms, paid };
      const written = await this.#inTemp(problem, signal, (run) =>
        writeDraft(problem, around, deps, run),
      );
      return () => this.#written(written);
    } catch (error) {
      return (now, store) => this.#unwritten(now, store, error, signal);
    }
  }

  #written(written: Draftable): Partial<Problem> {
    if ("same" in written) return { state: "same", same: written.same };
    if ("nothing" in written)
      return { state: "raw", note: `Alfred wrote no draft of this: ${written.nothing}` };
    const { draft, what, base } = written;
    return { state: "ready", draft, what, base };
  }

  /** Why there is no draft. What cost nothing is tried again by itself; what did is the user's to repeat. */
  #unwritten(
    now: Problem,
    store: TicketStore,
    error: unknown,
    signal: AbortSignal,
  ): Partial<Problem> {
    if (this.closing.signal.aborted) return cutShort(now);
    const why = signal.aborted
      ? "he took too long."
      : wordsOf(error).replace(/ (?:Try again|Say it another way)\.$/, "");
    const note = `Alfred couldn't write this up: ${why.replace(/\.?$/, ".")} ${OWN_WORDS}`;
    if (store.alfredSpend(spendOf(now)).charged > 0) return { state: "raw", note };
    const later = new Date(this.now().getTime() + RETRY_MS).toISOString();
    return { state: "waiting", later, note: `${note} iStack tries again by itself.` };
  }

  async #file(problem: Problem, signal: AbortSignal): Promise<End> {
    const deps = { ...this.#deps, now: this.now };
    try {
      const said = await this.#inTemp(problem, signal, (run) =>
        fileDraft(problem, deps, run, (filed) => this.#note(problem, () => ({ filed }))),
      );
      return () => ({ state: "filed", note: said, done: this.now().toISOString() });
    } catch (error) {
      if (this.closing.signal.aborted) return () => ({ state: "ready", note: STOPPED_FILING });
      if (error instanceof Edited) {
        const edited = `#${problem.number} was edited on GitHub since Alfred read it, so nothing was changed.`;
        return () => ({
          state: "raw",
          draft: null,
          note: `${edited} Try again has him read it again.`,
        });
      }
      const slow = "GitHub took too long. Press File it again: nothing is filed twice.";
      const note = signal.aborted ? slow : wordsOf(error);
      return () => ({ state: "ready", note });
    }
  }

  /** The problem a write names, in one of `states`. */
  #named(store: TicketStore, body: Body, states: readonly ProblemState[]): Problem {
    const problem = store.problem(words(body, "id"));
    if (!problem || problem.repo !== this.#deps.repo) throw new Refusal(404, "no such draft");
    if (!states.includes(problem.state))
      throw new Refusal(409, "that draft has moved on: look again");
    return problem;
  }

  /** The draft a write names, as the user saw it. */
  #seen(store: TicketStore, body: Body): Problem {
    const problem = this.#named(store, body, ["ready"]);
    if (versionOf(problem) !== words(body, "version"))
      throw new Refusal(409, "this draft changed since you saw it: read it again");
    return problem;
  }

  /** The user's yes to one draft as they saw it; pressed twice, it is one yes. */
  async file(body: Body): Promise<AgentDrafts> {
    await this.#begin("filing", (store) => {
      const { state } = this.#named(store, body, ["ready", "filing", "filed"]);
      if (state !== "ready") return null;
      const problem = this.#seen(store, body);
      return { ...problem, tries: problem.tries + 1 };
    });
    return this.look();
  }

  /** Turns a draft down for good: it never comes back, whichever run reports it again. */
  drop(body: Body): AgentDrafts {
    const { work } = this.transact((store) => {
      const problem = this.#named(store, body, ["waiting", "writing", "ready", "raw"]);
      const at = this.now().toISOString();
      store.putProblem({ ...problem, state: "dropped", work: null }, at);
      return problem;
    });
    this.running.get(work ?? "")?.abort.abort();
    return this.look();
  }

  /** The user has seen that a ticket covers this one already, so it needn't show any more. */
  seen(body: Body): AgentDrafts {
    this.transact((store) => {
      const problem = this.#named(store, body, ["same"]);
      store.putProblem({ ...problem, seen: true }, this.now().toISOString());
    });
    return this.look();
  }

  /** Has Alfred try again on one he wrote no draft of, or has him read a ticket edited since again. */
  retry(body: Body): AgentDrafts {
    this.transact((store) => {
      const problem = this.#named(store, body, ["raw"]);
      const fresh = { state: "waiting", note: null, later: null, draft: null, cuts: 0 } as const;
      store.putProblem({ ...problem, ...fresh }, this.now().toISOString());
    });
    return this.look();
  }
}
