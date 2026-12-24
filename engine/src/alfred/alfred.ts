// Alfred in the engine: one request at a time, from the user's words through his questions to drafts
// they file. He runs as the reviewer does (review/claude.ts): headless claude that can only read, on a
// clean copy of the default branch. Everything else is this folder's plain code: the limits, the
// checks on what he answers, and the writes to GitHub (filing.ts), which only `file` starts. The store
// holds where a request stands, so the window and the next engine read the same. See
// docs/architecture.md, "Alfred".
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { AlfredState, TicketKey } from "../api.ts";
import { workerEnv } from "../conductor/claude-worker.ts";
import { moneyLimit, type Owner, type StartLimits, startLimits } from "../conductor/dispatch.ts";
import { stopLeft } from "../conductor/reviews.ts";
import { requeue, routeTickets, routingInput } from "../conductor/route.ts";
import { ownerRuns, processStart } from "../conductor/run.ts";
import { findSecret } from "../conductor/secrets.ts";
import { inStore, Refusal, type TicketStore } from "../conductor/store.ts";
import { fetchIssue, UNRESOLVABLE } from "../conductor/sync.ts";
import { forRepo, type Gh, ghPath } from "../gh.ts";
import { type Ask, askClaude } from "../review/claude.ts";
import { copyBranch, tipOf } from "../review/clone.ts";
import { ReviewFailure } from "../review/port.ts";
import { readVoice } from "../settings.ts";
import {
  type Answer,
  type AnswerTerms,
  answerSchema,
  CAPS,
  clean,
  type Drafted,
  logProblem,
  place,
  readAnswer,
  shownDraft,
  userText,
  versionOf,
} from "./answer.ts";
import {
  alreadyFiled,
  type FilingRun,
  type IssueNow,
  readFiled,
  runScript,
  untouched,
  writeChange,
  written,
} from "./filing.ts";
import { clearFolder, keepOnly, newFolder, removeFolder } from "./leftovers.ts";
import {
  hasPath,
  keepMistakes,
  nextOffer,
  pastMistakes,
  readLog,
  withMistakes,
} from "./mistakes.ts";
import { brief, systemPrompt } from "./prompt.ts";
import {
  GAPS_SCHEMA,
  noted,
  READER,
  READING,
  readerBrief,
  readerPrompt,
  readGaps,
} from "./reader.ts";
import { newRequest } from "./requests.ts";
import type { AlfredRequest, Base, Draft, Labels } from "./rows.ts";
import { readRules } from "./rules.ts";
import { listener } from "./speaking.ts";
import { tickedIn, ticksOn } from "./ticks.ts";
import { claudeFailure, dollars, log, orSay, Shown, scriptFailure, wordsOf } from "./words.ts";

export const ALFRED_MODEL = "claude-opus-5-5";
export const ALFRED_EFFORT = "medium";
/** What one request may take, over all its questions and drafts: his own time, and dollars. */
export const LIMITS = { ms: 10 * 60_000, usd: 3 };
/** The share of either limit after which he makes his first drafts instead of asking, so what is left covers them. */
const ASKING_SHARE = 0.5;
/** Fewer dollars than this left are too little for another answer. */
const LEAST_USD = 0.05;
/** The longest one press of File it may take. */
const FILING_MS = 5 * 60_000;
/** The longest message the user may send. */
const MOST_TEXT = 20_000;
/** How long the repo's files are kept for the answer to his question. */
const KEPT_MS = 30 * 60_000;
/** An answer that fails the checks goes back to him once. */
const TRIES = 2;

const STOPPED = "The iStack engine stopped while Alfred was working. Ask him again.";
const STOPPED_FILING =
  "The iStack engine stopped while filing. Press File it again: nothing is filed twice.";
/** A cancelled request that had been filed, when GitHub can't say what it has of it. */
const MAYBE_FILED =
  "Some of its tickets may be on GitHub already: look there before you ask for them again.";

/** What ends a request for the log once the user has taken out every row. */
const NOTHING_LEFT = "No mistake is left to log, so nothing is filed.";

export interface AlfredDeps {
  storeFile: string;
  registryFile: string;
  settingsFile: string;
  /** The GitHub repo the conductor works on. */
  repo: string;
  gh: Gh;
  env: NodeJS.ProcessEnv;
  /** His rules' folder; see rulesPath. */
  rulesDir: string;
  /** The engine's own files, which he may not read. */
  engineFiles: string[];
  /** This engine, as its runs name it (Runner.owner). */
  owner: () => Promise<Owner>;
  /** The agents this engine can run (Runner.agents), for routing what is filed. */
  agents: readonly string[];
  now?: () => Date;
  /** The `claude` to run, where the repo is fetched from, and shorter limits, in tests. */
  command?: string;
  url?: string;
  limits?: { ms: number; usd: number };
}

type Phase = AlfredRequest["phase"];
/** How a piece of work leaves its request. */
type Outcome = Partial<AlfredRequest> & { phase: Phase };
type Body = Record<string, unknown>;
/** A piece of work under way: what stops it, when it began and when it has ended. */
type Running = { abort: AbortController; from: number; end: Promise<void> };
/** What talks to GitHub, and stops. */
type Hands = Pick<FilingRun, "gh" | "signal">;

/** What a request keeps of its work once that has ended. */
const ENDED = { work: null, pid: null, pid_started: null, copy: null };

const ACTIVE: readonly Phase[] = ["thinking", "asking", "drafted", "filing"];
const CANCELLABLE: readonly Phase[] = ["thinking", "asking", "drafted", "failed"];
/** With drafts that can be filed, or are. While he changes them they show too, without a version. */
const FILEABLE: readonly Phase[] = ["drafted", "filing", "filed"];
const DRAFTS_SHOWN: readonly Phase[] = ["thinking", "asking", ...FILEABLE];

/** The body's `name`, a string, or undefined when it is left out. */
function optional(body: Body, name: string): string | undefined {
  const value = body[name] ?? undefined;
  if (value === undefined || typeof value === "string") return value;
  throw new Refusal(400, `${name} must be text`);
}

function needed(body: Body, name: string): string {
  const value = optional(body, name);
  if (!value) throw new Refusal(400, `${name} is missing`);
  return value;
}

function words(body: Body): string {
  const text = userText(needed(body, "text"), MOST_TEXT + 1);
  if (!text) throw new Refusal(400, "text is empty");
  if (text.length > MOST_TEXT) {
    throw new Refusal(400, `that is over ${MOST_TEXT} characters; say it in fewer`);
  }
  return text;
}

/** Whether a request may take more of the user's words now, or why not. */
function refuseWords(current: AlfredRequest, question: string | undefined): string | null {
  const { phase, filed } = current;
  if (phase !== "asking" && phase !== "drafted") return `Alfred isn't waiting for you: ${phase}`;
  if (question !== undefined && current.question?.id !== question) {
    return "Alfred has moved on from that question";
  }
  return Object.keys(filed).length > 0 ? cannotChange(filed) : null;
}

/** New drafts of a ticket that is filed would be a second one of it. */
function cannotChange(filed: Record<string, number>): string {
  const numbers = Object.values(filed).map((number) => `#${number}`);
  const is = numbers.length === 1 ? "is" : "are";
  return `${numbers.join(", ")} ${is} filed already, so the drafts can't be changed: file the rest, or cancel`;
}

export class Alfred {
  readonly #deps: AlfredDeps;
  readonly #limits: { ms: number; usd: number };
  /** The work under way, by its id. */
  readonly #running = new Map<string, Running>();
  /** Work that ended when the store couldn't be written, and how: written once it can be. */
  readonly #unsettled = new Map<string, (request: AlfredRequest) => Outcome>();
  /** What he is saying in the work under way, by its id: only here, never in the store. */
  readonly #speaking = new Map<string, string>();
  /** The folder this engine keeps for the answer to his question, and what ends that. */
  #kept: { dir: string; timer: NodeJS.Timeout } | null = null;
  #stopping = false;

  constructor(deps: AlfredDeps) {
    this.#deps = deps;
    this.#limits = deps.limits ?? LIMITS;
  }

  #now = () => this.#deps.now?.() ?? new Date();

  #withStore = <T>(work: (store: TicketStore) => T): T => inStore(this.#deps.storeFile, work);

  /** Runs `work` on the current request in one write transaction. */
  #transact<T>(work: (store: TicketStore, current: AlfredRequest | undefined) => T): T {
    return this.#withStore((store) =>
      store.transaction(() => work(store, store.alfredRequest(this.#deps.repo))),
    );
  }

  /** Where the request stands. */
  state(): AlfredState {
    return this.#withStore((store) => {
      const request = store.alfredRequest(this.#deps.repo);
      if (!request) return IDLE;
      const speaking = this.#speaking.get(request.work ?? "");
      return view(request, store.alfredSpend(request.id).usd, speaking);
    });
  }

  /** Where the request stands, for the window: settled first if nobody works on it any more. */
  async look(): Promise<AlfredState> {
    await this.start();
    return this.state();
  }

  /**
   * Settles work that nobody does any more: what an engine that is gone left under way, or what
   * this one couldn't write down. Called once this engine holds its port, and before each write and
   * look, as another engine on the store can die at any time.
   */
  async start(): Promise<void> {
    try {
      const left = this.#withStore((store) => store.alfredRequest(this.#deps.repo));
      if (!left || this.#minds(left)) return;
      const how = this.#unsettled.get(left.work ?? "");
      if (left.work && how) {
        this.#settle(left.work, how);
        this.#unsettled.delete(left.work);
      } else if (!(await ownerRuns(left))) await this.#clear(left);
    } catch (error) {
      log(error); // as for runs left open: never a reason for the engine not to start
    }
  }

  /** Whether nothing of a request is left over: no work and no folder, or this engine has them. */
  #minds({ work, dir }: AlfredRequest): boolean {
    return work ? this.#running.has(work) : !dir || dir === this.#kept?.dir;
  }

  /** Stops what is left of a request whose engine is gone, and ends its work. */
  async #clear(left: AlfredRequest): Promise<void> {
    await stopLeft(left);
    if (left.dir) await clearFolder(left.dir).catch(log);
    this.#transact((store, current) => {
      if (current?.id !== left.id || current.work !== left.work) return;
      const at = this.#now().toISOString();
      store.endAlfredRuns(left.id, at);
      const how = left.work ? failed(current, STOPPED) : {};
      store.putAlfredRequest({ ...current, ...how, ...ENDED, dir: null }, at);
    });
  }

  /** Stops what is under way and takes nothing more; resolves once it has ended. */
  async stop(): Promise<void> {
    this.#stopping = true;
    for (const { abort } of this.#running.values()) abort.abort();
    await this.idle();
    if (this.#kept) await this.#drop(this.#kept.dir).catch(log);
  }

  /** Resolves once nothing is under way. */
  async idle(): Promise<void> {
    for (const { end } of this.#running.values()) await end;
  }

  /** The user's words: a new request, one more try at one that failed, an answer, or a change. */
  async send(body: Body): Promise<AlfredState> {
    await this.start();
    const ticked = tickedIn(body);
    const [text, id, question] = [
      ticked?.length && !body.text ? "" : words(body),
      optional(body, "request"),
      optional(body, "question"),
    ];
    return this.#listen({ text, ticked }, (current, store) => {
      if (id === undefined) return this.#fresh(current, null);
      if (current?.id !== id) throw new Refusal(409, "that isn't Alfred's current request");
      if (current.phase === "failed" && question === undefined) return this.#again(current, store);
      const why = refuseWords(current, question);
      if (why) throw new Refusal(409, why);
      return current;
    });
  }

  /** The user's change to a ticket sent back to them. */
  async revise({ number }: TicketKey, body: Body): Promise<AlfredState> {
    await this.start();
    return this.#listen({ text: words(body) }, (current, store) => {
      this.#sentBack(store, number);
      return this.#fresh(current, number);
    });
  }

  /** Refuses a ticket that isn't waiting for the user's change. */
  #sentBack(store: TicketStore, number: number): void {
    const state = store.ticket(this.#deps.repo, number)?.state;
    if (!state) throw new Refusal(404, `no ticket #${number}`);
    if (state !== "needs_user") {
      throw new Refusal(409, `ticket #${number} is ${state}; only one sent back can be changed`);
    }
  }

  /** The request that carries on with a failed one: its words and its ticket, with new limits. */
  #again(current: AlfredRequest, store: TicketStore): AlfredRequest {
    const { revises, messages, public_repo } = current;
    if (revises !== null) this.#sentBack(store, revises);
    return { ...this.#fresh(current, revises), messages, public_repo };
  }

  #fresh(current: AlfredRequest | undefined, revises: number | null): AlfredRequest {
    if (current && ACTIVE.includes(current.phase)) {
      throw new Refusal(409, "Alfred is on another request: finish or cancel that one first");
    }
    return newRequest(this.#deps.repo, revises);
  }

  /** Adds the user's words to the request `pick` answers, and has Alfred think about it. */
  async #listen(
    { text, ticked }: { text: string; ticked?: string[] | undefined },
    pick: (current: AlfredRequest | undefined, store: TicketStore) => AlfredRequest,
  ): Promise<AlfredState> {
    const day = await startLimits(this.#deps);
    const request = await this.#claim((store, current) => {
      const picked = pick(current, store);
      this.#afford(store, picked, day);
      const at = this.#now().toISOString();
      const ticks = ticksOn(picked.question, ticked);
      const messages = [...picked.messages, { from: "user" as const, text, at, ...ticks }];
      return { ...picked, phase: "thinking", question: null, error: null, messages };
    });
    if (request) {
      const left = this.#limits.ms - request.ms;
      this.#begin(request, left, (signal) => this.#think(request, signal));
    }
    return this.state();
  }

  /** The user's yes to the drafts as they saw them. */
  async file(body: Body): Promise<AlfredState> {
    await this.start();
    const [id, version] = [needed(body, "request"), needed(body, "version")];
    const request = await this.#claim((_store, current) => {
      if (current?.id !== id) throw new Refusal(409, "that isn't Alfred's current request");
      const { phase } = current;
      const seen = versionOf(current) === version;
      // A second press on the same drafts: filing already, or filed.
      if (seen && (phase === "filing" || phase === "filed")) return null;
      if (phase !== "drafted") throw new Refusal(409, `there is nothing to file: ${phase}`);
      if (!seen) throw new Refusal(409, "the drafts changed since you saw them; look again");
      return { ...current, phase: "filing", tries: current.tries + 1, error: null };
    });
    if (request) this.#begin(request, FILING_MS, (signal) => this.#file(request, signal));
    return this.state();
  }

  /** Ends the request; while he changes drafts, only that change, and the drafts are as they were. */
  async cancel(body: Body): Promise<AlfredState> {
    await this.start();
    const id = needed(body, "request");
    const owner = await this.#deps.owner();
    const { was, now } = this.#transact((store, current) => {
      if (current?.id !== id) throw new Refusal(409, "that isn't Alfred's current request");
      const { phase } = current;
      const changing = phase === "thinking" && current.drafts.length > 0;
      // Too late: he is done with it, and what came of it keeps its folder.
      if (body.changing === true && !changing) return { was: null, now: null };
      if (!CANCELLABLE.includes(phase)) {
        throw new Refusal(409, `it is too late to cancel: ${phase}`);
      }
      const now = changing ? this.#unchanged(current) : this.#cancelled(current, owner);
      store.putAlfredRequest(now, this.#now().toISOString());
      keepMistakes(store, now);
      return { was: current.work, now };
    });
    if (was) this.#running.get(was)?.abort.abort();
    else if (now?.dir) await this.#remove(now.id, now.dir);
    if (now?.work) this.#begin(now, FILING_MS, (signal) => this.#tidy(now, signal));
    return this.state();
  }

  /** The request, ended by the user; `owner` is this engine. */
  #cancelled(current: AlfredRequest, owner: { pid: number; started: string | null }) {
    const now: AlfredRequest = { ...current, phase: "cancelled", question: null, error: null };
    // Filing was tried, so what GitHub has of it is looked up, to be shown and routed.
    const filed = current.revises === null && current.tries > 0 && !this.#stopping;
    Object.assign(now, ENDED, filed && { work: randomUUID() });
    return Object.assign(now, filed && { owner_pid: owner.pid, owner_started: owner.started });
  }

  /** The request without the change he is making: its drafts, and only what was said up to them. */
  #unchanged(current: AlfredRequest): AlfredRequest {
    const { messages, drafted, ms, work, tries } = current;
    const from = this.#running.get(work ?? "")?.from ?? Date.now();
    return {
      ...{ ...current, ...ENDED, phase: "drafted", question: null, error: null },
      ...{ messages: messages.slice(0, drafted), ms: ms + Date.now() - from },
      // The stopped run is charged all this request had left, so a new one makes the next change.
      ...(tries === 0 && { id: randomUUID(), ms: 0 }),
    };
  }

  /**
   * Gives the request `next` makes of the current one a new piece of work, in one transaction, so of
   * two writes at once only the first gets it; null when `next` finds nothing to do.
   */
  async #claim(
    next: (store: TicketStore, current: AlfredRequest | undefined) => AlfredRequest | null,
  ): Promise<AlfredRequest | null> {
    const { pid, started } = await this.#deps.owner();
    const dir = await newFolder(); // noted before it is made, so none is left that nobody knows of
    if (this.#stopping) throw new Refusal(503, "the iStack engine is stopping");
    return this.#transact((store, current) => {
      const made = next(store, current);
      if (!made) return null;
      const owner = { owner_pid: pid, owner_started: started };
      // The files kept while he waited for this answer are his again.
      const kept = made.id === current?.id && current.copy && current.dir;
      const place = kept ? { dir: kept, copy: current.copy } : { dir, copy: null };
      const claimed = { ...made, ...owner, ...ENDED, work: randomUUID(), ...place };
      store.putAlfredRequest(claimed, this.#now().toISOString());
      return claimed;
    });
  }

  /** Does the claimed work, not awaited, and settles the request by how it went. */
  #begin(
    { work: id }: AlfredRequest,
    ms: number,
    doing: (signal: AbortSignal) => Promise<Outcome>,
  ): void {
    const work = id as string;
    const abort = new AbortController();
    const timeout = AbortSignal.timeout(ms);
    const from = Date.now();
    const why = (error: unknown, { phase }: AlfredRequest) => {
      const filing = phase === "filing";
      if (this.#stopping) return filing ? STOPPED_FILING : STOPPED;
      return timeout.aborted ? tookTooLong(filing, this.#limits.ms) : wordsOf(error);
    };
    const end = doing(AbortSignal.any([abort.signal, timeout]))
      .then(
        (outcome) => () => outcome,
        (error) => (request: AlfredRequest) => failed(request, why(error, request)),
      )
      .then((outcome) => {
        const spent = Date.now() - from;
        const how = (request: AlfredRequest) => ({
          ...outcome(request),
          ms: request.ms + (request.phase === "thinking" ? spent : 0),
        });
        this.#unsettled.set(work, how);
        this.#settle(work, how);
        this.#unsettled.delete(work);
      })
      .catch(log)
      .then(() => this.#ended(work))
      .catch(log)
      .finally(() => this.#running.delete(work));
    this.#running.set(work, { abort, from, end });
  }

  /** Lets go of what a piece of work had here, and of files kept for an answer nobody will give. */
  async #ended(work: string): Promise<void> {
    this.#speaking.delete(work);
    if (this.#kept && !this.#waits(this.#kept.dir)) await this.#drop(this.#kept.dir);
  }

  /**
   * Ends a piece of work as `how` says, unless the request has moved on without it (cancelled). The
   * mistakes corrected in one that is filed are kept, and what they ask of the user comes next.
   */
  #settle(work: string, how: (request: AlfredRequest) => Outcome): void {
    this.#update(
      work,
      (request) => ({ ...ENDED, ...how(request) }),
      (store, now, at) => {
        keepMistakes(store, now);
        const next = now.phase === "filed" ? nextOffer(store, now, at) : null;
        if (next) store.putAlfredRequest(next, at);
      },
    );
  }

  /** Changes the request while `work` is still its work; `then` follows in the same transaction. */
  #update(
    work: string,
    how: (request: AlfredRequest) => Partial<AlfredRequest>,
    then?: (store: TicketStore, now: AlfredRequest, at: string) => void,
  ): void {
    this.#transact((store, current) => {
      if (current?.work !== work) return;
      const at = this.#now().toISOString();
      const now = { ...current, ...how(current) };
      store.putAlfredRequest(now, at);
      then?.(store, now, at);
    });
  }

  /** Notes each process of a piece of work, for the next engine to stop if this one dies. */
  #tracker(work: string) {
    const noting: Promise<void>[] = [];
    const started = (pid: number) => {
      this.#update(work, () => ({ pid, pid_started: null }));
      const note = (at: string | null) =>
        this.#update(work, (now) => (now.pid === pid ? { pid_started: at } : {}));
      noting.push(processStart(pid).then(note).catch(log));
    };
    return { started, noted: () => Promise.all(noting) };
  }

  /** The dollars the request has left, or a `Refusal` when it, or the day, can't take more. */
  #afford(store: TicketStore, { id, ms }: AlfredRequest, day: StartLimits): number {
    const { usd, ms: most } = this.#limits;
    const left = usd - store.alfredSpend(id).charged;
    if (left < LEAST_USD || ms >= most) throw new Refusal(409, this.#usedUp());
    const over = moneyLimit(store, left, day, this.#now());
    if (!over) return left;
    const { spent, held, cap } = over;
    const today = `${dollars(spent + held)} of today's ${dollars(cap)} limit is spent`;
    const [aside, sooner] = held
      ? [" or set aside for work going on", "once some of it ends, or "]
      : ["", ""];
    const needs = `Alfred may need ${dollars(left)}: try again ${sooner}tomorrow`;
    throw new Refusal(409, `${today}${aside}, and ${needs}`);
  }

  #usedUp(): string {
    const limit = `${dollars(this.#limits.usd)} or ${minutes(this.#limits.ms)}`;
    const why = `Alfred has used up what one request may take (${limit})`;
    return `${why}: file what there is, or cancel and start a new one`;
  }

  /** Whether a request with `left` dollars and no drafts yet has used up its share for questions. */
  #limitNear({ ms, drafts }: AlfredRequest, left: number): boolean {
    if (drafts.length > 0) return false; // it keeps those, so he may ask about a change
    const { usd, ms: most } = this.#limits;
    return ms >= most * ASKING_SHARE || usd - left >= usd * ASKING_SHARE;
  }

  /**
   * Does `work` in the request's private temp folder, with its processes noted. The folder is
   * removed after, unless the outcome keeps its `copy`.
   */
  async #inTemp(
    request: AlfredRequest,
    signal: AbortSignal,
    work: (run: FilingRun) => Promise<Outcome>,
  ): Promise<Outcome> {
    const dir = request.dir as string;
    const { started, noted } = this.#tracker(request.work as string);
    const { env, rulesDir } = this.#deps;
    const gh: Gh = (args, stop) => this.#deps.gh(args, stop, started);
    let keep = false;
    await mkdir(dir, { mode: 0o700, recursive: Boolean(request.copy) });
    try {
      const rules = await readRules(rulesDir);
      const outcome = await work({ dir, rules, gh, env, signal, started });
      keep = Boolean(outcome.copy);
      return outcome;
    } finally {
      await noted();
      if (!keep) await this.#remove(request.id, dir);
    }
  }

  /** Keeps only the repo's files of `dir` for his next answer, for a while; whether it could. */
  async #keep(dir: string): Promise<boolean> {
    try {
      await keepOnly(dir, "clone");
    } catch (error) {
      log(error);
      return false;
    }
    clearTimeout(this.#kept?.timer);
    const timer = setTimeout(() => this.#drop(dir).catch(log), KEPT_MS);
    this.#kept = { dir, timer: timer.unref() };
    return true;
  }

  /** Whether the request keeps `dir` for an answer. */
  #waits(dir: string): boolean {
    const now = this.#withStore((store) => store.alfredRequest(this.#deps.repo));
    return now?.dir === dir && Boolean(now.copy);
  }

  /** Removes a folder kept for an answer, unless he is at work in it again. */
  async #drop(dir: string): Promise<void> {
    if (this.#kept?.dir === dir) {
      clearTimeout(this.#kept.timer);
      this.#kept = null;
    }
    const id = this.#transact((store, current) => {
      if (current?.dir !== dir) return "";
      if (current.work) return null;
      store.putAlfredRequest({ ...current, copy: null }, this.#now().toISOString());
      return current.id;
    });
    if (id !== null) await this.#remove(id, dir);
  }

  async #remove(id: string, dir: string): Promise<void> {
    await removeFolder(dir);
    this.#gone(id, dir);
  }

  /** Notes that a request's temp folder is removed; when it can't, a later engine looks in vain. */
  #gone(id: string, dir: string): void {
    try {
      this.#transact((store, current) => {
        if (current?.id !== id || current.dir !== dir) return;
        store.putAlfredRequest({ ...current, dir: null }, this.#now().toISOString());
      });
    } catch (error) {
      log(error);
    }
  }

  /** One answer from Alfred, checked: a question, or drafts the script would file. */
  #think(asked: AlfredRequest, signal: AbortSignal): Promise<Outcome> {
    return this.#inTemp(asked, signal, async (run) => {
      const { request, clone, commit } = await this.#read(asked, run);
      const voice = (await readVoice(this.#deps.settingsFile)) === "on";
      const rows = await readLog(clone);
      const terms = {
        ...{ voice, revises: asked.revises !== null, folders: foldersOf(run.dir, clone) },
        ...{ alone: aloneIn(asked), has: hasPath(clone) },
        past: rows && this.#withStore((store) => pastMistakes(store, asked, rows)),
      };
      const answer = await this.#answer(request, clone, terms, run);
      // The log's own ticket is in the engine's words: nothing in it to read for gaps.
      const first = "drafts" in answer && answer.drafts.length > 0 && request.drafts.length === 0;
      const checked = first ? await this.#checked(request, answer, clone, terms, run) : null;
      const said = checked ?? this.#said(request, answer, terms.past);
      const keep = said.phase === "asking" && !signal.aborted && (await this.#keep(run.dir));
      return { ...said, copy: keep ? commit : null };
    });
  }

  /**
   * What he says once one fresh reader has read his first drafts: with what it found put right, or as
   * he wrote them when that can't be done. Only the user's own cancel, or the engine's stop, loses them.
   */
  async #checked(
    request: AlfredRequest,
    first: Drafted,
    clone: string,
    terms: Omit<AnswerTerms, "last">,
    run: FilingRun,
  ): Promise<Outcome> {
    // A question about a gap leaves the drafts with the request, as one about a change does.
    const { past } = terms;
    const kept = {
      ...this.#drafted(request, first, past),
      ...{ drafted: request.messages.length, base: request.base },
    };
    const read = { ...request, ...kept };
    let gaps: string[] | null = null;
    try {
      gaps = await this.#gaps(read, clone, terms.folders, run);
      if (gaps.length === 0) return this.#said(request, first, past);
      const next = await this.#answer(read, clone, terms, run, gaps);
      return { ...kept, ...this.#said(read, next, past) };
    } catch (error) {
      if (run.signal.aborted && run.signal.reason?.name !== "TimeoutError") throw error;
      log(error);
      return this.#said(request, { ...first, say: noted(first.say, gaps) }, past);
    }
  }

  /** What the fresh reader finds missing in the drafts. */
  async #gaps(
    request: AlfredRequest,
    clone: string,
    folders: string[],
    run: FilingRun,
  ): Promise<string[]> {
    const spent = this.#withStore((store) => store.alfredSpend(request.id).charged);
    // What it finds needs an answer from him too.
    if (this.#limits.usd - spent < READER.usd + LEAST_USD) throw new Error(this.#usedUp());
    this.#speaking.set(request.work as string, READING);
    const late = new AbortController();
    const timer = setTimeout(() => late.abort(), READER.ms);
    try {
      const signal = AbortSignal.any([run.signal, late.signal]);
      const raw = await this.#claude(request, { ...run, signal }, READER.usd, () => ({
        ...{ clone, schema: GAPS_SCHEMA, system: readerPrompt(run.rules) },
        stdin: readerBrief(request, clone),
      }));
      return readGaps(raw, folders);
    } finally {
      clearTimeout(timer);
    }
  }

  /** What GitHub has now: the repo's default branch as files, and the ticket to change. */
  async #read(asked: AlfredRequest, run: FilingRun) {
    const { gh, signal } = run;
    const unread =
      "Alfred couldn't read the repo from GitHub. Is this Mac online, and gh signed in?";
    const reading = [
      gh(["api", `repos/${this.#deps.repo}`], signal).then((text) => JSON.parse(text)),
      this.#copy(asked.copy ?? null, run),
    ] as const;
    await Promise.allSettled(reading); // neither may still be at work once the folder goes
    const [about, { clone, commit }] = await orSay(unread, Promise.all(reading));
    if (asked.tries > 0) await this.#noneFiled(asked, run);
    const base = asked.revises === null ? null : await this.#readBase(asked.revises, run);
    const now = { ...asked, base, public_repo: !about.private };
    return { request: now, clone, commit };
  }

  /** The default branch as files: those the folder has of commit `had`, unless it has moved on. */
  async #copy(had: string | null, { dir, signal }: FilingRun) {
    const { repo, env, url = `https://github.com/${repo}.git` } = this.#deps;
    // For a private repo git asks gh for its login, which a Finder-launched app's PATH doesn't have.
    const place = { url, dir, env: { ...env, PATH: ghPath(env.PATH) }, signal };
    const { branch, commit } = await tipOf(place);
    const clone = join(dir, "clone");
    if (had === commit && existsSync(clone)) return { clone, commit };
    await removeFolder(clone);
    return { clone: await copyBranch({ ...place, branch }), commit };
  }

  /** Turns down a change to drafts of which a filing that failed left one on GitHub after all. */
  async #noneFiled(request: AlfredRequest, { gh, signal }: Hands): Promise<void> {
    if (request.revises !== null) return;
    const words = "GitHub couldn't be asked what is filed already. Try again.";
    const filed = await orSay(words, alreadyFiled(request, gh, signal));
    if (Object.keys(filed).length === 0) return;
    this.#update(request.work as string, () => ({ filed }));
    throw new Shown(`${cannotChange(filed)}.`);
  }

  /** An issue as GitHub has it now; null when it was deleted there. */
  #fetch(number: number, { gh, signal }: Hands) {
    const { repo } = this.#deps;
    const bound: Gh = (args) => forRepo(gh, repo)(args, signal);
    const words = `Issue #${number} couldn't be read from GitHub. Is this Mac online, and gh signed in?`;
    const issue = fetchIssue(bound, repo, number).catch((error: Error) => {
      if (UNRESOLVABLE.test(error.message)) return null;
      throw error;
    });
    return orSay(words, issue);
  }

  /** An issue to read or change: one that is open. */
  async #issue(number: number, hands: Hands) {
    const issue = await this.#fetch(number, hands);
    if (!issue) throw new Shown(`Issue #${number} is not on GitHub any more.`);
    if (issue.facts.github === "closed") throw new Shown(`Issue #${number} is closed on GitHub.`);
    return issue;
  }

  async #readBase(number: number, hands: Hands): Promise<Base> {
    const { facts, body } = await this.#issue(number, hands);
    if (body.length > CAPS.body || facts.title.length > CAPS.title) {
      throw new Shown(`Issue #${number} is too long for Alfred to rewrite. Change it on GitHub.`);
    }
    return { number, title: facts.title, body, labels: labelsOf(facts) };
  }

  /** Asks Alfred, and once more when his answer fails the checks. */
  async #answer(
    request: AlfredRequest,
    clone: string,
    terms: Omit<AnswerTerms, "last">,
    run: FilingRun,
    gaps?: string[],
  ): Promise<Exclude<Answer, { problem: string }>> {
    let problem: string | null = null;
    for (let tries = 1; tries <= TRIES; tries++) {
      const raw = await this.#ask(request, clone, terms, { problem, gaps }, run);
      const answer = readAnswer(raw, { ...terms, last: tries === TRIES });
      if ("question" in answer) return answer;
      const wrong: string | null =
        "problem" in answer ? answer.problem : await this.#unfit(request, answer, terms, run);
      if (wrong === null) return answer as Exclude<Answer, { problem: string }>;
      problem = wrong;
    }
    log(new Error(`his answer failed the checks: ${problem}`));
    throw new Shown("Alfred couldn't write tickets that pass the checks. Say it another way.");
  }

  /** The request's drafts and corrections with his answer in them. */
  #drafted(request: AlfredRequest, answer: Drafted, past: AnswerTerms["past"]) {
    const at = this.#now();
    return this.#withStore((store) =>
      withMistakes(request, answer, { past: past ?? [], at, store }),
    );
  }

  /** What the drafts of his answer would be turned down for, or null. */
  async #unfit(
    request: AlfredRequest,
    answer: Drafted,
    { past, folders }: Omit<AnswerTerms, "last">,
    run: FilingRun,
  ): Promise<string | null> {
    const made = this.#drafted(request, answer, past);
    const [log] = made.log ? made.drafts : [];
    if (made.drafts.length === 0) return null; // the user dropped what there was
    return (log && logProblem(log)) ?? this.#dryRun({ ...request, ...made }, folders, run);
  }

  /** Asks Alfred once. */
  #ask(
    request: AlfredRequest,
    clone: string,
    { voice, revises, folders, past }: Omit<AnswerTerms, "last">,
    about: { problem: string | null; gaps?: string[] },
    run: FilingRun,
  ): Promise<unknown> {
    const work = request.work as string;
    this.#speaking.delete(work); // what he said in an answer that couldn't be used
    const show = (words: string) => this.#speaking.set(work, words);
    return this.#claude(request, run, this.#limits.usd, (usd) => ({
      ...{
        clone,
        schema: answerSchema(voice, past !== null),
        system: systemPrompt(run.rules, { voice, revises, logs: past !== null }),
      },
      stdin: brief(request, clone, { ...about, past, limitNear: this.#limitNear(request, usd) }),
      heard: listener(folders, show),
    }));
  }

  /**
   * Runs claude once on what `ask` makes of the dollars it gets, at most `most`; its cost is counted
   * however it ends.
   */
  async #claude(
    request: AlfredRequest,
    { dir, signal, started }: FilingRun,
    most: number,
    ask: (usd: number) => Pick<Ask, "clone" | "schema" | "system" | "stdin" | "heard">,
  ): Promise<unknown> {
    const work = request.work as string;
    const day = await startLimits(this.#deps);
    const cwd = join(dir, "desk"); // empty: nothing there loads as instructions
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    signal.throwIfAborted();
    const at = () => this.#now().toISOString();
    const { usd, id } = this.#transact((store) => {
      const usd = Math.min(most, this.#afford(store, request, day));
      return { usd, id: store.startAlfredRun(request.id, usd, at()) };
    });
    let cost: number | null = null;
    try {
      const { command, env, engineFiles } = this.#deps;
      const answer = await askClaude({
        ...{ command, cwd, usd, engineFiles, signal, started },
        ...{ model: ALFRED_MODEL, effort: ALFRED_EFFORT, env: workerEnv(env) },
        ...ask(usd),
      });
      cost = answer.costUsd;
      return answer.raw;
    } catch (error) {
      this.#speaking.delete(work);
      if (error instanceof ReviewFailure) cost = error.costUsd;
      throw signal.aborted ? error : claudeFailure(error);
    } finally {
      this.#withStore((store) => store.endAlfredRun(id, cost, at()));
    }
  }

  /** What the script would turn the drafts down for, or null; it only reads the repo's labels and files. */
  async #dryRun(request: AlfredRequest, folders: string[], run: FilingRun) {
    try {
      await runScript(request, run, null);
      return null;
    } catch (error) {
      run.signal.throwIfAborted();
      const why = clean((error as Error).message, 500, folders).replace(/^bash exited \d+: /, "");
      const failed = /gh (label list|api) failed/.exec(why)?.[1];
      if (!failed) return why;
      log(error);
      const what = failed === "api" ? "files" : "labels";
      throw new Shown(`Alfred couldn't read the repo's ${what} from GitHub. Try again.`);
    }
  }

  /** The request with his answer in it. */
  #said(
    request: AlfredRequest,
    answer: Exclude<Answer, { problem: string }>,
    past: AnswerTerms["past"],
  ): Outcome {
    const at = this.#now().toISOString();
    const say = (text: string) => [...request.messages, { from: "alfred" as const, text, at }];
    const { public_repo, base } = request;
    if ("question" in answer) {
      const { text } = answer.question;
      const spent = this.#withStore((store) => store.alfredSpend(request.id).charged);
      // Too little is left to answer him, and drafts can't be filed while he asks: they come back.
      if (request.drafts.length > 0 && this.#limits.usd - spent < LEAST_USD) {
        return { ...failed(request, this.#usedUp()), messages: say(text), public_repo };
      }
      const question = { id: randomUUID(), ...answer.question };
      return { phase: "asking", messages: say(text), question, public_repo };
    }
    const made = this.#drafted(request, answer, past);
    const { drafts } = made;
    if (drafts.length === 0) {
      const messages = say((!made.log && answer.say) || NOTHING_LEFT);
      return { phase: "cancelled", messages, ...made, error: null, public_repo };
    }
    const messages = say(saidOf(answer.say, request, made));
    // The issue as read goes with the drafts made from it, never with older ones.
    const drafted = messages.length;
    return { phase: "drafted", messages, ...made, drafted, base, public_repo };
  }

  /** Writes the drafts to GitHub, then syncs and routes what was written. */
  #file(request: AlfredRequest, signal: AbortSignal): Promise<Outcome> {
    return this.#inTemp(request, signal, async (run) => {
      const secret = request.drafts
        .map(({ title, body }) => findSecret(`${title}\n${body}`))
        .find((one) => one !== null);
      if (secret) throw new Shown(`Nothing was filed: a draft holds what looks like ${secret}.`);
      if (request.revises === null) await this.#fileNew(request, run);
      else await this.#fileChange(request, request.revises, run);
      return { phase: "filed", error: null };
    });
  }

  async #fileNew(request: AlfredRequest, run: FilingRun): Promise<void> {
    // Any earlier try may have filed one whose number never came back.
    const before =
      request.tries > 1
        ? await orSay(
            "GitHub couldn't be asked what is filed already, so nothing more was filed. Try again.",
            alreadyFiled(request, run.gh, run.signal),
          )
        : {};
    let filed = before;
    let failure: unknown = null;
    try {
      await runScript(request, run, { filed: before });
    } catch (error) {
      failure = error;
    } finally {
      filed = { ...before, ...(await readFiled(run.dir)) };
      this.#update(request.work as string, () => ({ filed }));
    }
    if (failure === null) return this.#route(Object.values(filed), run);
    run.signal.throwIfAborted();
    log(failure);
    await this.#afterFailure({ ...request, filed }, failure, run);
  }

  /**
   * After the script failed: GitHub is asked what it has all the same, as it can make an issue and
   * the answer be lost, and that is routed. Throws what the user is told, unless all of it is done.
   */
  async #afterFailure(request: AlfredRequest, failure: unknown, run: FilingRun): Promise<void> {
    const asked = await alreadyFiled(request, run.gh, run.signal).catch((error) => {
      log(error);
      return null;
    });
    run.signal.throwIfAborted();
    const filed = asked ?? request.filed;
    this.#update(request.work as string, () => ({ filed }));
    const all = Object.keys(filed).length === request.drafts.length;
    const linked = !request.drafts.some(({ body }) => /#T\d/.test(body));
    if (all && linked) return this.#route(Object.values(filed), run);
    await this.#route(Object.values(filed), run).catch(log);
    run.signal.throwIfAborted();

    const numbers = Object.values(filed).map((number) => `#${number}`);
    const again = "Press File it again: nothing is filed twice";
    const some = numbers.length ? `Filed ${numbers.join(", ")}` : null;
    if (!asked) {
      const maybe = some ? `${some}, and maybe more` : "This may have been filed";
      throw new Shown(`${maybe}: GitHub couldn't be asked. ${again}.`);
    }
    const so = some ? `${some}, but not ${all ? "linked to each other" : "the rest"}` : "Not filed";
    throw new Shown(`${so}: ${scriptFailure(failure)}. ${again}.`);
  }

  /** Finds and routes what GitHub has of a cancelled request, as nobody will press File it again. */
  async #tidy(request: AlfredRequest, signal: AbortSignal): Promise<Outcome> {
    const hands = { gh: this.#deps.gh, signal };
    const filed = await orSay(MAYBE_FILED, alreadyFiled(request, hands.gh, signal));
    this.#update(request.work as string, () => ({ filed }));
    await this.#route(Object.values(filed), hands).catch(log);
    return { phase: "cancelled", error: null };
  }

  /** Writes the change to its issue, unless that is done, and routes the ticket. */
  async #fileChange(request: AlfredRequest, number: number, run: FilingRun): Promise<void> {
    if (request.filed[place(0)] === undefined) {
      await this.#change(request, number, run);
      this.#update(request.work as string, () => ({ filed: { [place(0)]: number } }));
    }
    await this.#route([number], run);
  }

  /** Writes the change to its issue, unless that changed since Alfred read it. */
  async #change(request: AlfredRequest, number: number, run: FilingRun): Promise<void> {
    const [draft, base] = [request.drafts[0], request.base];
    if (!draft || !base) throw new Error("a change with no draft");
    const { facts, body } = await this.#issue(number, run);
    const now: IssueNow = {
      ...{ title: facts.title, body, labels: labelsOf(facts), triaged: facts.github === "open" },
    };
    if (!written(now, draft)) {
      const state = this.#withStore((store) => store.ticket(this.#deps.repo, number)?.state);
      if (state !== "needs_user") {
        throw new Shown(`Nothing was changed: ticket #${number} isn't waiting for you any more.`);
      }
    }
    if (!untouched(now, draft, base)) {
      const what = written(now, draft) ? "Its labels weren't changed" : "Nothing was changed";
      throw new Shown(
        `${what}: #${number} was edited on GitHub since Alfred read it. Tell him to look at it again.`,
      );
    }
    await orSay(
      `GitHub didn't take the change to #${number}. Press File it again: it is written once.`,
      writeChange(request, base, now, run),
    );
  }

  /**
   * Reads the issues back into the store and routes them, so they come to Needs your yes. One the
   * user closed or deleted since is no reason to stop: it has nothing to wait for.
   */
  async #route(numbers: number[], hands: Hands): Promise<void> {
    if (numbers.length === 0) return;
    const read = await Promise.all(numbers.map((number) => this.#fetch(number, hands)));
    const { registryFile, settingsFile, agents, repo } = this.#deps;
    const input = await routingInput(registryFile, settingsFile, agents);
    this.#withStore((store) => {
      const now = this.#now();
      const known = (number: number) => store.ticket(repo, number);
      const issues = read
        .filter((issue) => issue !== null)
        .filter(({ facts }) => facts.github !== "closed" || known(facts.number));
      store.transaction(() => {
        for (const { facts, body } of issues) {
          store.upsert(facts, now);
          store.setBody(repo, facts.number, body);
        }
      });
      for (const { facts } of issues) {
        const waits = facts.github !== "closed" && known(facts.number)?.state === "needs_user";
        if (waits) requeue(store, repo, facts.number, now);
      }
      routeTickets(store, repo, input, now);
    });
  }
}

/** The labels a ticket's section names. */
const labelsOf = ({ type, risk, size, complexity }: Labels): Labels => ({
  ...{ type, risk, size, complexity },
});

/** What an answer must not name: this run's folders, as claude and as macOS name them. */
const foldersOf = (dir: string, clone: string) =>
  [clone, dir].flatMap((one) => [one, one.replace(/^\/private/, "")]);

/** Whether he may answer with only corrections: the log's ticket is nothing else, and "log this" may be. */
function aloneIn({ log, revises, drafts }: AlfredRequest): AnswerTerms["alone"] {
  if (log) return "must";
  return revises === null && drafts.length === 0 ? "may" : "never";
}

/** What he says of the drafts, and how many mistakes that waited came into the log's ticket with them. */
function saidOf(
  words: string,
  { log }: AlfredRequest,
  made: Pick<AlfredRequest, "drafts" | "mistakes">,
) {
  const { drafts, mistakes = [] } = made;
  const count = drafts.length === 1 ? "one ticket" : `${drafts.length} tickets`;
  const waited = log ? 0 : mistakes.filter(({ id }) => id).length;
  const also = waited ? ` Also in it, from before: ${waited}.` : "";
  return `${words || `I drafted ${count}.`}${also}`;
}

const minutes = (ms: number) => {
  const whole = Math.max(1, Math.round(ms / 60_000));
  return whole === 1 ? "1 minute" : `${whole} minutes`;
};

const tookTooLong = (filing: boolean, ms: number) =>
  filing
    ? "GitHub took too long. Press File it again: nothing is filed twice."
    : `Alfred stopped at his limit of ${minutes(ms)} for one request.`;

/** A request whose work failed: over, unless it has drafts, which the user can still file. */
function failed({ phase, drafts }: AlfredRequest, why: string): Outcome {
  if (phase === "cancelled") return { phase, error: MAYBE_FILED };
  if (phase === "filing") {
    return { phase: "drafted", error: why === STOPPED ? STOPPED_FILING : why };
  }
  if (drafts.length === 0) return { phase: "failed", error: why };
  return { phase: "drafted", error: `The drafts are as they were: ${why}` };
}

/** Alfred with nothing asked yet. */
export const IDLE: AlfredState = {
  ...{ phase: "idle", request: null, revises: null, messages: [], question: null, drafts: [] },
  ...{ version: null, filed: [], error: null, usd: 0, public_repo: true },
};

function view(request: AlfredRequest, usd: number, speaking: string | undefined): AlfredState {
  const { id, repo, phase, revises, messages, question, drafts, filed, error, after } = request;
  const keyOf = (number: number | null) => (number === null ? null : { repo, number });
  const shown: Draft[] = DRAFTS_SHOWN.includes(phase) ? drafts : [];
  return {
    ...{ phase, request: id, messages, error, usd, public_repo: request.public_repo },
    ...(speaking && { speaking }),
    ...(after && { after: { ...after, revises: keyOf(after.revises) } }),
    revises: keyOf(revises),
    question: phase === "asking" ? question : null,
    drafts: shown.map((_, index) => shownDraft(request, index)),
    version: FILEABLE.includes(phase) ? versionOf(request) : null,
    filed: Object.values(filed).sort((a, b) => a - b),
  };
}
