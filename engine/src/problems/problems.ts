// What agents report, made into drafts for the user: a ticket its agent says can't be done comes back as
// it would read, and each other problem a run listed as a new ticket's draft. It watches the store, as
// the other watches do (starts.ts), has Alfred write one at a time on a small budget (write.ts), and does
// what the user then says: yes (file.ts), a change, or drop. The rows are the only memory, and each step
// is claimed in a transaction of its own, so a restart or a second engine never writes or files one
// twice. Nothing waits for any of it. See docs/architecture.md, "Problems become drafts".
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import type { AlfredDeps } from "../alfred/alfred.ts";
import { CAPS, clean, unquoted } from "../alfred/answer.ts";
import type { FilingRun } from "../alfred/filing.ts";
import { Edited } from "../alfred/issues.ts";
import { clearFolder, newFolder, removeFolder } from "../alfred/leftovers.ts";
import { readRules } from "../alfred/rules.ts";
import { claudeFailure, log, orSay, Shown, wordsOf } from "../alfred/words.ts";
import type { AgentDrafts } from "../api.ts";
import { type MoneyLimit, moneyLimit, moneyWords, startLimits } from "../conductor/dispatch.ts";
import { noPaths } from "../conductor/review-words.ts";
import { stopLeft } from "../conductor/reviews.ts";
import { ownerRuns, processStart } from "../conductor/run.ts";
import { inStore, Refusal, type TicketStore } from "../conductor/store.ts";
import { watch } from "../conductor/watch.ts";
import type { Gh } from "../gh.ts";
import { type AdapterAnswer, ReviewFailure } from "../review/port.ts";
import { versionOf, wrongIn } from "./draft.ts";
import { fileDraft, filedAs } from "./file.ts";
import { CallFile } from "./for-call.ts";
import { ENDED, gatherProblems } from "./gather.ts";
import type { Problem, ProblemState } from "./rows.ts";
import { earlier, sameAs } from "./same.ts";
import { draftsView } from "./view.ts";
import { type Draftable, writeDraft } from "./write.ts";

/** What one draft may take: its time and dollars, with a second answer when the first fails the checks. */
export const DRAFT_LIMITS = { ms: 5 * 60_000, usd: 1 };
/** Fewer dollars than this left are too little for another answer. */
const LEAST_USD = 0.05;
const FILING_MS = 5 * 60_000;
const POLL_MS = 1_000;
/** How long after a failure that cost nothing, such as GitHub being out of reach, he tries again. */
const RETRY_MS = 5 * 60_000;
/** After an engine died this often while he wrote one, it is left to the user. */
const MOST_WRITES = 3;

const OWN_WORDS = "These are the agent's own words.";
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

/** What the user typed for one part of a draft, or why it can't go into a public ticket. */
function typed(body: Body, name: "title" | "body", known: string): string {
  const text = clean(words(body, name), Number.POSITIVE_INFINITY, [], name === "body");
  if (text.length > CAPS[name])
    throw new Refusal(400, `its ${name} is over ${CAPS[name]} characters`);
  if (noPaths(text, known) !== text)
    throw new Refusal(400, `its ${name} names a file by its place on this Mac: leave that out`);
  return text;
}

export class Problems {
  readonly #deps: ProblemsDeps;
  readonly #limits: typeof DRAFT_LIMITS;
  readonly #closing = new AbortController();
  /** What this engine is at, by its work. */
  readonly #running = new Map<string, { abort: AbortController; end: Promise<void> }>();
  readonly #callFile: CallFile;
  #loop: Promise<void> = Promise.resolve();
  /** The last failure of a whole look, so one that keeps failing is logged once. */
  #said = "";

  constructor(deps: ProblemsDeps) {
    this.#deps = deps;
    this.#limits = deps.limits ?? DRAFT_LIMITS;
    this.#callFile = new CallFile(deps.settingsFile);
  }

  #now = () => this.#deps.now?.() ?? new Date();

  #transact = <T>(work: (store: TicketStore) => T): T =>
    inStore(this.#deps.storeFile, (store) => store.transaction(() => work(store)));

  /** Looks now, and each second from then on, until it is stopped. */
  start(): void {
    this.#loop = watch(this.#closing.signal, POLL_MS, () => this.poll());
  }

  /** Starts nothing more from this call on, stops what is under way, and resolves once that has ended. */
  async stop(): Promise<void> {
    this.#closing.abort();
    for (const { abort } of this.#running.values()) abort.abort();
    await this.#loop;
    await this.idle();
  }

  /** Resolves once nothing is under way. */
  async idle(): Promise<void> {
    for (const { end } of this.#running.values()) await end;
  }

  /** One look: what agents reported since, what an engine that died left, and the next one to write. */
  async poll(): Promise<void> {
    try {
      await this.#recover();
      this.#transact((store) => gatherProblems(store, this.#deps.repo, this.#now()));
      await this.#next();
      await this.#callFile.write(this.look());
      this.#said = "";
    } catch (error) {
      const what = (error as Error).message;
      if (this.#said !== what) log(error);
      this.#said = what;
    }
  }

  /** The drafts there are, for the window. */
  look(): AgentDrafts {
    return inStore(this.#deps.storeFile, (store) =>
      draftsView(store, this.#deps.repo, this.#now()),
    );
  }

  /** Ends the work of an engine that is gone, or that this one couldn't write the end of. */
  async #recover(): Promise<void> {
    const all = inStore(this.#deps.storeFile, (store) => store.problems(this.#deps.repo));
    const me = await this.#deps.owner();
    for (const left of all.filter(({ work }) => work && !this.#running.has(work))) {
      const mine = left.owner_pid === me.pid && left.owner_started === me.started;
      if (!mine && (await ownerRuns(left))) continue;
      await stopLeft(left);
      if (left.dir) await clearFolder(left.dir).catch(log);
      this.#settle(left, (now, store) => {
        store.endAlfredRuns(spendOf(now), this.#now().toISOString());
        if (now.state === "filing") return { state: "ready", note: STOPPED_FILING };
        if (now.writes < MOST_WRITES) return { state: "waiting" };
        return { state: "raw", note: `iStack closed each time Alfred was at this. ${OWN_WORDS}` };
      });
    }
  }

  /** Has Alfred write the next one, what is wrong with a ticket first, unless one is being written. */
  async #next(): Promise<void> {
    const { repo } = this.#deps;
    const due = (all: Problem[]) => {
      const now = this.#now().toISOString();
      const waiting = all.filter(({ state, later }) => state === "waiting" && (later ?? "") <= now);
      return waiting.find(({ n }) => n === 0) ?? waiting[0];
    };
    if (!inStore(this.#deps.storeFile, (store) => due(store.problems(repo)))) return;
    const day = await startLimits(this.#deps);
    await this.#begin("writing", (store) => {
      const all = store.problems(repo);
      const next = due(all);
      if (!next || all.some(({ state }) => state === "writing")) return null;
      const over = moneyLimit(store, this.#limits.usd, day, this.#now());
      if (!over) return { ...next, writes: next.writes + 1 };
      const note = limitNote(over);
      const at = this.#now().toISOString();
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
    if (this.#closing.signal.aborted) return;
    const claimed = this.#transact((store) => {
      const picked = pick(store);
      if (!picked) return null;
      const by = { owner_pid: owner.pid, owner_started: owner.started };
      const problem = { ...picked, ...ENDED, ...by, state, work, dir, note: null, later: null };
      store.putProblem(problem, this.#now().toISOString());
      return problem;
    });
    if (!claimed) return;
    const abort = new AbortController();
    const signal = AbortSignal.any([
      abort.signal,
      AbortSignal.timeout(state === "writing" ? this.#limits.ms : FILING_MS),
    ]);
    const end = (state === "writing" ? this.#write(claimed, signal) : this.#file(claimed, signal))
      .then((how) => this.#settle(claimed, how))
      .catch(log)
      .finally(() => this.#running.delete(work));
    this.#running.set(work, { abort, end });
  }

  /** Ends a piece of work as `how` says, unless the problem has moved on without it (dropped). */
  #settle(was: Problem, how: End): void {
    this.#transact((store) => {
      const now = store.problem(was.id);
      if (!now || now.work !== was.work) return;
      store.putProblem({ ...now, ...ENDED, ...how(now, store) }, this.#now().toISOString());
    });
  }

  /** Changes a problem while `was.work` is still its work. */
  #note(was: Problem, change: (now: Problem) => Partial<Problem>): void {
    this.#transact((store) => {
      const now = store.problem(was.id);
      if (now?.work === was.work)
        store.putProblem({ ...now, ...change(now) }, this.#now().toISOString());
    });
  }

  /** Does `work` in the problem's private temp folder, its processes noted for the next engine to stop. */
  async #inTemp<T>(problem: Problem, signal: AbortSignal, work: (run: FilingRun) => Promise<T>) {
    const dir = problem.dir as string;
    const noting: Promise<void>[] = [];
    const started = (pid: number) => {
      this.#note(problem, () => ({ pid, pid_started: null }));
      const note = (at: string | null) =>
        this.#note(problem, (now) => (now.pid === pid ? { pid_started: at } : {}));
      noting.push(processStart(pid).then(note).catch(log));
    };
    const gh: Gh = (args, stop) => this.#deps.gh(args, stop, started);
    await mkdir(dir, { mode: 0o700, recursive: true });
    try {
      const rules = await readRules(this.#deps.rulesDir);
      return await work({ dir, rules, gh, env: this.#deps.env, signal, started });
    } finally {
      await Promise.all(noting);
      await removeFolder(dir).catch(log);
    }
  }

  async #write(problem: Problem, signal: AbortSignal): Promise<End> {
    const { repo, command, engineFiles, url = `https://github.com/${repo}.git` } = this.#deps;
    try {
      const around = inStore(this.#deps.storeFile, (store) => ({
        from: store.ticket(repo, problem.number)?.title ?? "",
        earlier: earlier(store.problems(repo), problem),
      }));
      const deps = { repo, url, command, engineFiles, paid: this.#paying(problem, signal) };
      const written = await this.#inTemp(problem, signal, (run) =>
        writeDraft(problem, around, deps, run),
      );
      return (now, store) => this.#written(now, store, written);
    } catch (error) {
      return (now, store) => this.#unwritten(now, store, error, signal);
    }
  }

  #written(now: Problem, store: TicketStore, written: Draftable): Partial<Problem> {
    if ("same" in written) return { state: "same", same: written.same };
    if ("nothing" in written)
      return { state: "raw", note: `Alfred wrote no draft of this: ${written.nothing}` };
    const { draft, what, base } = written;
    const same = now.n > 0 && sameAs(store, store.problems(now.repo), { ...now, draft });
    return same ? { state: "same", same } : { state: "ready", draft, what, base };
  }

  /** Why there is no draft. What cost nothing is tried again by itself; what did is the user's to repeat. */
  #unwritten(
    now: Problem,
    store: TicketStore,
    error: unknown,
    signal: AbortSignal,
  ): Partial<Problem> {
    if (this.#closing.signal.aborted) return { state: "waiting" };
    const why = signal.aborted
      ? "he took too long."
      : wordsOf(error).replace(/ (?:Try again|Say it another way)\.$/, "");
    const note = `Alfred couldn't write this up: ${why.replace(/\.?$/, ".")} ${OWN_WORDS}`;
    if (store.alfredSpend(spendOf(now)).charged > 0) return { state: "raw", note };
    const later = new Date(this.#now().getTime() + RETRY_MS).toISOString();
    return { state: "waiting", later, note: `${note} iStack tries again by itself.` };
  }

  /** Runs claude with what the draft may still take, counted toward the daily limit however it ends. */
  #paying(problem: Problem, signal: AbortSignal) {
    const key = spendOf(problem);
    const at = () => this.#now().toISOString();
    return async (ask: (usd: number) => Promise<AdapterAnswer>) => {
      const day = await startLimits(this.#deps);
      signal.throwIfAborted();
      const { usd, run } = this.#transact((store) => {
        const usd = this.#limits.usd - store.alfredSpend(key).charged;
        if (usd < LEAST_USD) throw new Shown("it cost more than one draft may.");
        const over = moneyLimit(store, usd, day, this.#now());
        if (over) throw new Shown(`${moneyWords(over).why}.`);
        return { usd, run: store.startAlfredRun(key, usd, at()) };
      });
      let cost: number | null = null;
      try {
        const answer = await ask(usd);
        cost = answer.costUsd;
        return answer.raw;
      } catch (error) {
        if (error instanceof ReviewFailure) cost = error.costUsd;
        throw signal.aborted ? error : claudeFailure(error);
      } finally {
        inStore(this.#deps.storeFile, (store) => store.endAlfredRun(run, cost, at()));
      }
    };
  }

  async #file(problem: Problem, signal: AbortSignal): Promise<End> {
    const deps = { ...this.#deps, now: this.#now };
    try {
      const said = await this.#inTemp(problem, signal, (run) =>
        fileDraft(problem, deps, run, (filed) => this.#note(problem, () => ({ filed }))),
      );
      return () => ({ state: "filed", note: said, done: this.#now().toISOString() });
    } catch (error) {
      if (this.#closing.signal.aborted) return () => ({ state: "ready", note: STOPPED_FILING });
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

  /** The user's own text in place of Alfred's. It is no yes. */
  async edit(body: Body): Promise<AgentDrafts> {
    const seen = inStore(this.#deps.storeFile, (store) => this.#seen(store, body));
    await this.#notFiled(seen);
    this.#transact((store) => {
      const problem = this.#seen(store, body);
      const known = problem.base ? `${problem.base.title}\n${problem.base.body}` : "";
      const draft = {
        ...problem.draft,
        title: unquoted(typed(body, "title", known)),
        body: typed(body, "body", known),
      };
      const wrong = wrongIn(draft, problem.base);
      if (wrong) throw new Refusal(400, `it can't be filed like that: ${wrong}`);
      const note = "You changed this draft since Alfred wrote it.";
      store.putProblem({ ...problem, draft, note }, this.#now().toISOString());
    });
    return this.look();
  }

  /** Refuses to change a draft of which an earlier yes, cut short, left the ticket on GitHub after all. */
  async #notFiled(problem: Problem): Promise<void> {
    if (problem.tries === 0) return;
    const hands = { gh: this.#deps.gh, signal: AbortSignal.timeout(FILING_MS) };
    const asked = problem.filed ?? (problem.base ? null : filedAs(problem, hands));
    const filed = await orSay(
      "GitHub couldn't be asked whether this is filed already",
      (async () => asked)(),
    ).catch((error: Error) => {
      throw new Refusal(409, `${error.message}: try again`);
    });
    if (filed !== null)
      throw new Refusal(409, `it is on GitHub already, as #${filed}: press File it to finish that`);
  }

  /** Turns a draft down for good: it never comes back, whichever run reports it again. */
  drop(body: Body): AgentDrafts {
    const { work } = this.#transact((store) => {
      const problem = this.#named(store, body, ["waiting", "writing", "ready", "raw"]);
      const at = this.#now().toISOString();
      store.putProblem({ ...problem, state: "dropped", work: null }, at);
      return problem;
    });
    this.#running.get(work ?? "")?.abort.abort();
    return this.look();
  }

  /** Has Alfred try again on one he wrote no draft of, or has him read a ticket edited since again. */
  retry(body: Body): AgentDrafts {
    this.#transact((store) => {
      const problem = this.#named(store, body, ["raw"]);
      const fresh = { state: "waiting", note: null, later: null, draft: null } as const;
      store.putProblem({ ...problem, ...fresh }, this.#now().toISOString());
    });
    return this.look();
  }
}
