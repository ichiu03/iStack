// Alfred in the engine: one request at a time, from the user's words through his questions to drafts
// they file. He runs as the reviewer does (review/claude.ts): headless claude that can only read, on a
// clean copy of the default branch. Everything else is this folder's plain code: the limits, the
// checks on what he answers, and the writes to GitHub (filing.ts), which only `file` starts. The store
// holds where a request stands, so the window and the next engine read the same. See
// docs/architecture.md, "Alfred".
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AlfredPhase, AlfredState, TicketKey } from "../api.ts";
import { workerEnv } from "../conductor/claude-worker.ts";
import { dayStart, type Owner } from "../conductor/dispatch.ts";
import { stopLeft } from "../conductor/reviews.ts";
import { requeue, routeTickets, routingInput } from "../conductor/route.ts";
import { ownerRuns, processStart } from "../conductor/run.ts";
import { findSecret } from "../conductor/secrets.ts";
import { inStore, Refusal, type TicketStore } from "../conductor/store.ts";
import { fetchIssue } from "../conductor/sync.ts";
import { forRepo, type Gh, ghPath } from "../gh.ts";
import { readRunLimits } from "../registry.ts";
import { askClaude } from "../review/claude.ts";
import { copyBranch } from "../review/clone.ts";
import { ReviewFailure } from "../review/port.ts";
import { readVoice } from "../settings.ts";
import {
  ANSWER_SCHEMA,
  type Answer,
  type AnswerTerms,
  CAPS,
  clean,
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
  unchanged,
  writeChange,
  written,
} from "./filing.ts";
import { brief, systemPrompt } from "./prompt.ts";
import type { AlfredRequest, Draft } from "./rows.ts";
import { readRules } from "./rules.ts";
import { claudeFailure, dollars, log, orSay, Shown, scriptFailure } from "./words.ts";

export const ALFRED_MODEL = "claude-opus-5-5";
export const ALFRED_EFFORT = "medium";
/** What one request may take, over all its questions and drafts: his own time, and dollars. */
export const LIMITS = { ms: 10 * 60_000, usd: 3 };
/** Fewer dollars than this left are too little for another answer. */
const LEAST_USD = 0.05;
/** The longest one press of File it may take. */
const FILING_MS = 5 * 60_000;
/** The longest message the user may send. */
const MOST_TEXT = 20_000;
/** An answer that fails the checks goes back to him once. */
const TRIES = 2;

const STOPPED = "The iStack engine stopped while Alfred was working. Ask him again.";
const STOPPED_FILING =
  "The iStack engine stopped while filing. Press File it again: nothing is filed twice.";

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

const ACTIVE: readonly Phase[] = ["thinking", "asking", "drafted", "filing"];
const DRAFTS_SHOWN: readonly AlfredPhase[] = ["drafted", "filing", "filed"];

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
  /** The work under way, by its id: what stops it, and when it has ended. */
  readonly #running = new Map<string, { abort: AbortController; end: Promise<void> }>();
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
      return request ? view(request, store.alfredSpend(request.id).usd) : IDLE;
    });
  }

  /** Settles what an engine that is gone left under way; call once this engine holds its port. */
  async start(): Promise<void> {
    try {
      const left = this.#withStore((store) => store.alfredRequest(this.#deps.repo));
      if (!left?.work || this.#running.has(left.work) || (await ownerRuns(left))) return;
      await stopLeft(left);
      this.#transact((store) => store.endAlfredRuns(left.id, this.#now().toISOString()));
      this.#settle(left.work, (request) => failed(request, STOPPED));
    } catch (error) {
      log(error); // as for runs left open: never a reason for the engine not to start
    }
  }

  /** Stops what is under way and takes nothing more; resolves once it has ended. */
  async stop(): Promise<void> {
    this.#stopping = true;
    for (const { abort } of this.#running.values()) abort.abort();
    await this.idle();
  }

  /** Resolves once nothing is under way. */
  async idle(): Promise<void> {
    for (const { end } of this.#running.values()) await end;
  }

  /** The user's words: a new request, an answer, or a change to the drafts. */
  async send(body: Body): Promise<AlfredState> {
    const [text, id, question] = [
      words(body),
      optional(body, "request"),
      optional(body, "question"),
    ];
    return this.#listen(text, (current) => {
      if (id === undefined) return this.#fresh(current, null);
      if (current?.id !== id) throw new Refusal(409, "that isn't Alfred's current request");
      const why = refuseWords(current, question);
      if (why) throw new Refusal(409, why);
      return current;
    });
  }

  /** The user's change to a ticket sent back to them. */
  async revise({ number }: TicketKey, body: Body): Promise<AlfredState> {
    return this.#listen(words(body), (current, store) => {
      const state = store.ticket(this.#deps.repo, number)?.state;
      if (!state) throw new Refusal(404, `no ticket #${number}`);
      if (state !== "needs_user") {
        throw new Refusal(409, `ticket #${number} is ${state}; only one sent back can be changed`);
      }
      return this.#fresh(current, number);
    });
  }

  #fresh(current: AlfredRequest | undefined, revises: number | null): AlfredRequest {
    if (current && ACTIVE.includes(current.phase)) {
      throw new Refusal(409, "Alfred is on another request: finish or cancel that one first");
    }
    return {
      ...{ id: randomUUID(), repo: this.#deps.repo, phase: "thinking", revises, messages: [] },
      ...{ question: null, drafts: [], base: null, filed: {}, tries: 0, risk: null, error: null },
      // Public until GitHub says otherwise: the safer thing to tell the user.
      ...{ public_repo: true, ms: 0, work: null, pid: null, pid_started: null },
      ...{ owner_pid: 0, owner_started: "" },
    };
  }

  /** Adds the user's words to the request `pick` answers, and has Alfred think about it. */
  async #listen(
    text: string,
    pick: (current: AlfredRequest | undefined, store: TicketStore) => AlfredRequest,
  ): Promise<AlfredState> {
    const cap = await this.#cap();
    const request = await this.#claim((store, current) => {
      const picked = pick(current, store);
      this.#afford(store, picked, cap);
      const at = this.#now().toISOString();
      const messages = [...picked.messages, { from: "user" as const, text, at }];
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

  async cancel(body: Body): Promise<AlfredState> {
    const id = needed(body, "request");
    const work = this.#transact((store, current) => {
      if (current?.id !== id) throw new Refusal(409, "that isn't Alfred's current request");
      const { phase } = current;
      if (phase === "filing" || !ACTIVE.includes(phase)) {
        throw new Refusal(409, `it is too late to cancel: ${phase}`);
      }
      const ended = { phase: "cancelled", question: null, error: null, work: null } as const;
      store.putAlfredRequest({ ...current, ...ended }, this.#now().toISOString());
      return current.work;
    });
    if (work) this.#running.get(work)?.abort.abort();
    return this.state();
  }

  /**
   * Gives the request `next` makes of the current one a new piece of work, in one transaction, so of
   * two writes at once only the first gets it; null when `next` finds nothing to do.
   */
  async #claim(
    next: (store: TicketStore, current: AlfredRequest | undefined) => AlfredRequest | null,
  ): Promise<(AlfredRequest & { work: string }) | null> {
    const { pid, started } = await this.#deps.owner();
    if (this.#stopping) throw new Refusal(503, "the iStack engine is stopping");
    return this.#transact((store, current) => {
      const made = next(store, current);
      if (!made) return null;
      const owner = { owner_pid: pid, owner_started: started };
      const claimed = { ...made, ...owner, work: randomUUID() };
      store.putAlfredRequest(claimed, this.#now().toISOString());
      return claimed;
    });
  }

  /** Does the claimed work, not awaited, and settles the request by how it went. */
  #begin(
    { work }: AlfredRequest & { work: string },
    ms: number,
    doing: (signal: AbortSignal) => Promise<Outcome>,
  ): void {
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
        this.#settle(work, (request) => ({
          ...outcome(request),
          ms: request.ms + (request.phase === "thinking" ? spent : 0),
        }));
      })
      .catch(log)
      .finally(() => this.#running.delete(work));
    this.#running.set(work, { abort, end });
  }

  /** Ends a piece of work as `how` says, unless the request has moved on without it (cancelled). */
  #settle(work: string, how: (request: AlfredRequest) => Outcome): void {
    const none = { work: null, pid: null, pid_started: null };
    this.#update(work, (request) => ({ ...how(request), ...none }));
  }

  /** Changes the request while `work` is still its work. */
  #update(work: string, how: (request: AlfredRequest) => Partial<AlfredRequest>): void {
    this.#transact((store, current) => {
      if (current?.work !== work) return;
      store.putAlfredRequest({ ...current, ...how(current) }, this.#now().toISOString());
    });
  }

  /** Notes the process of a piece of work, for the next engine to stop if this one dies. */
  #tracker(work: string) {
    let noted: Promise<void> = Promise.resolve();
    const started = (pid: number) => {
      this.#update(work, () => ({ pid, pid_started: null }));
      noted = processStart(pid)
        .then((at) => this.#update(work, () => ({ pid, pid_started: at })))
        .catch(log);
    };
    return { started, noted: () => noted };
  }

  #cap = async () => (await readRunLimits(this.#deps.registryFile)).daily_cap_usd;

  /** The dollars the request has left, or a `Refusal` when it, or the day, can't take more. */
  #afford(store: TicketStore, { id, ms }: AlfredRequest, cap: number): number {
    const { usd, ms: most } = this.#limits;
    const left = usd - store.alfredSpend(id).charged;
    if (left < LEAST_USD || ms >= most) {
      const limit = `${dollars(usd)} or ${minutes(most)}`;
      const why = `Alfred has used up what one request may take (${limit})`;
      throw new Refusal(409, `${why}: file what there is, or cancel and start a new one`);
    }
    const spent = store.spentSince(dayStart(this.#now()));
    if (spent + left > cap) {
      const today = `${dollars(spent)} of today's ${dollars(cap)} limit is spent`;
      throw new Refusal(409, `${today}, and Alfred may need ${dollars(left)}: try again tomorrow`);
    }
    return left;
  }

  /** Runs `work` in a private temp folder, removed after. */
  async #inTemp<T>(work: (dir: string) => Promise<T>): Promise<T> {
    // The real path: claude names its folders that way, behind /var → /private/var on macOS.
    const dir = await realpath(await mkdtemp(join(tmpdir(), "istack-alfred-")));
    try {
      return await work(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** The filing run in `dir` for `request`'s work. */
  async #run(dir: string, request: AlfredRequest, signal: AbortSignal) {
    const { started, noted } = this.#tracker(request.work as string);
    const rules = await readRules(this.#deps.rulesDir);
    const run: FilingRun = { dir, rules, gh: this.#deps.gh, env: this.#deps.env, signal, started };
    return { run, noted };
  }

  /** One answer from Alfred, checked: a question, or drafts the script would file. */
  #think(asked: AlfredRequest, signal: AbortSignal): Promise<Outcome> {
    return this.#inTemp(async (dir) => {
      const { run, noted } = await this.#run(dir, asked, signal);
      try {
        const { request, clone } = await this.#read(asked, dir, signal);
        const voice = (await readVoice(this.#deps.settingsFile)) === "on";
        const terms = { voice, revises: asked.revises !== null, folders: foldersOf(dir, clone) };
        const answer = await this.#answer(request, clone, terms, run);
        return this.#said(request, answer);
      } finally {
        await noted();
      }
    });
  }

  /** What GitHub has now: the repo's default branch as files, and the ticket to change. */
  async #read(asked: AlfredRequest, dir: string, signal: AbortSignal) {
    const { repo, env, url = `https://github.com/${repo}.git` } = this.#deps;
    const unread =
      "Alfred couldn't read the repo from GitHub. Is this Mac online, and gh signed in?";
    const about = (await orSay(
      unread,
      this.#deps.gh(["api", `repos/${repo}`], signal).then((text) => JSON.parse(text)),
    )) as { default_branch: string; private: boolean };
    if (asked.tries > 0) await this.#noneFiled(asked, signal);
    const base = asked.revises === null ? null : await this.#readBase(asked.revises, signal);
    // For a private repo git asks gh for its login, which a Finder-launched app's PATH doesn't have.
    const gitEnv = { ...env, PATH: ghPath(env.PATH) };
    const place = { url, dir, env: gitEnv, signal, branch: about.default_branch };
    const clone = await orSay(unread, copyBranch(place));
    const risk = await readFile(join(clone, ".istack", "risk.yaml"), "utf8").catch(() => null);
    return { request: { ...asked, base, risk, public_repo: !about.private }, clone };
  }

  /** Turns down a change to drafts of which a filing that failed left one on GitHub after all. */
  async #noneFiled(request: AlfredRequest, signal: AbortSignal): Promise<void> {
    if (request.revises !== null) return;
    const words = "GitHub couldn't be asked what is filed already. Try again.";
    const found = await orSay(words, alreadyFiled(request, this.#deps.gh, signal));
    const filed = Object.fromEntries(Object.entries(found).map(([at, { number }]) => [at, number]));
    if (Object.keys(filed).length === 0) return;
    this.#update(request.work as string, () => ({ filed }));
    throw new Shown(`${cannotChange(filed)}.`);
  }

  /** An issue as GitHub has it now. */
  async #issue(number: number, signal: AbortSignal) {
    const { repo, gh } = this.#deps;
    const bound: Gh = (args) => forRepo(gh, repo)(args, signal);
    const words = `Issue #${number} couldn't be read from GitHub. Is this Mac online, and gh signed in?`;
    const issue = await orSay(words, fetchIssue(bound, repo, number));
    if (issue.facts.github === "closed") throw new Shown(`Issue #${number} is closed on GitHub.`);
    return issue;
  }

  async #readBase(number: number, signal: AbortSignal) {
    const { facts, body } = await this.#issue(number, signal);
    if (body.length > CAPS.body || facts.title.length > CAPS.title) {
      throw new Shown(`Issue #${number} is too long for Alfred to rewrite. Change it on GitHub.`);
    }
    return { number, title: facts.title, body };
  }

  /** Asks Alfred, and once more when his answer fails the checks. */
  async #answer(
    request: AlfredRequest,
    clone: string,
    terms: Omit<AnswerTerms, "last">,
    run: FilingRun,
  ): Promise<Exclude<Answer, { problem: string }>> {
    let problem: string | null = null;
    for (let tries = 1; tries <= TRIES; tries++) {
      const raw = await this.#ask(request, clone, terms, problem, run);
      const answer = readAnswer(raw, { ...terms, last: tries === TRIES });
      if ("question" in answer) return answer;
      const wrong: string | null =
        "problem" in answer
          ? answer.problem
          : await this.#dryRun({ ...request, drafts: answer.drafts }, terms.folders, run);
      if (wrong === null) return answer as Exclude<Answer, { problem: string }>;
      problem = wrong;
    }
    log(new Error(`his answer failed the checks: ${problem}`));
    throw new Shown("Alfred couldn't write tickets that pass the checks. Say it another way.");
  }

  /** Runs claude once, its cost counted however it ends. */
  async #ask(
    request: AlfredRequest,
    clone: string,
    { voice, revises }: Omit<AnswerTerms, "last">,
    problem: string | null,
    { dir, rules, signal, started }: FilingRun,
  ): Promise<unknown> {
    const cap = await this.#cap();
    const cwd = join(dir, "desk"); // empty: nothing there loads as instructions
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    signal.throwIfAborted();
    const at = () => this.#now().toISOString();
    const { usd, id } = this.#transact((store) => {
      const usd = this.#afford(store, request, cap);
      return { usd, id: store.startAlfredRun(request.id, usd, at()) };
    });
    let cost: number | null = null;
    try {
      const { command, env, engineFiles } = this.#deps;
      const answer = await askClaude({
        ...{ command, cwd, clone, usd, engineFiles, signal, started, schema: ANSWER_SCHEMA },
        ...{ model: ALFRED_MODEL, effort: ALFRED_EFFORT, env: workerEnv(env) },
        ...{ system: systemPrompt(rules, { voice, revises }) },
        stdin: brief(request, clone, problem),
      });
      cost = answer.costUsd;
      return answer.raw;
    } catch (error) {
      if (error instanceof ReviewFailure) cost = error.costUsd;
      throw signal.aborted ? error : claudeFailure(error);
    } finally {
      this.#withStore((store) => store.endAlfredRun(id, cost, at()));
    }
  }

  /** What the script would turn the drafts down for, or null; it only reads the repo's labels. */
  async #dryRun(request: AlfredRequest, folders: string[], run: FilingRun) {
    try {
      await runScript(request, run, null);
      return null;
    } catch (error) {
      run.signal.throwIfAborted();
      const why = clean((error as Error).message, 500, folders).replace(/^bash exited \d+: /, "");
      if (!why.includes("gh label list failed")) return why;
      log(error);
      throw new Shown("Alfred couldn't read the repo's labels from GitHub. Try again.");
    }
  }

  /** The request with his answer in it. */
  #said(request: AlfredRequest, answer: Exclude<Answer, { problem: string }>): Outcome {
    const at = this.#now().toISOString();
    const say = (text: string) => [...request.messages, { from: "alfred" as const, text, at }];
    const { public_repo, base, risk } = request;
    if ("question" in answer) {
      const { text } = answer.question;
      const question = { id: randomUUID(), ...answer.question };
      return { phase: "asking", messages: say(text), question, public_repo };
    }
    const { drafts, say: words } = answer;
    const count = drafts.length === 1 ? "one ticket" : `${drafts.length} tickets`;
    const messages = say(words || `I drafted ${count}.`);
    // The issue as read goes with the drafts made from it, never with older ones.
    return { phase: "drafted", messages, drafts, base, risk, public_repo };
  }

  /** Writes the drafts to GitHub, then syncs and routes what was written. */
  #file(request: AlfredRequest, signal: AbortSignal): Promise<Outcome> {
    return this.#inTemp(async (dir) => {
      const secret = request.drafts
        .map(({ title, body }) => findSecret(`${title}\n${body}`))
        .find((one) => one !== null);
      if (secret) throw new Shown(`Nothing was filed: a draft holds what looks like ${secret}.`);
      const { run, noted } = await this.#run(dir, request, signal);
      try {
        if (request.revises === null) await this.#fileNew(request, run);
        else await this.#fileChange(request, request.revises, run);
        return { phase: "filed", error: null };
      } finally {
        await noted();
      }
    });
  }

  async #fileNew(request: AlfredRequest, run: FilingRun): Promise<void> {
    const { gh, repo } = this.#deps;
    // Any earlier try may have filed one whose number never came back.
    const found =
      request.tries > 1
        ? await orSay(
            "GitHub couldn't be asked what is filed already, so nothing more was filed. Try again.",
            alreadyFiled(request, gh, run.signal),
          )
        : {};
    try {
      await runScript(request, run, { found });
    } catch (error) {
      run.signal.throwIfAborted();
      log(error);
      const filed = Object.values(await readFiled(run.dir)).map((number) => `#${number}`);
      const so = filed.length ? `Filed ${filed.join(", ")}, but not the rest` : "Not filed";
      const again = "Press File it again: nothing is filed twice";
      throw new Shown(`${so}: ${scriptFailure(error)}. ${again}.`);
    } finally {
      const filed = await readFiled(run.dir);
      this.#update(request.work as string, (now) => ({ filed: { ...now.filed, ...filed } }));
    }
    await this.#route(repo, Object.values(await readFiled(run.dir)), run.signal);
  }

  /** Writes the change to its issue, unless that changed since Alfred read it. */
  async #fileChange(request: AlfredRequest, number: number, run: FilingRun): Promise<void> {
    const { repo } = this.#deps;
    const [draft, base] = [request.drafts[0], request.base];
    if (!draft || !base) throw new Error("a change with no draft");
    const { facts, body } = await this.#issue(number, run.signal);
    const now: IssueNow = {
      ...{ title: facts.title, body, labels: facts, triaged: facts.github === "open" },
    };
    if (!written(now, draft)) {
      const state = this.#withStore((store) => store.ticket(repo, number)?.state);
      if (state !== "needs_user") {
        throw new Shown(`Nothing was changed: ticket #${number} isn't waiting for you any more.`);
      }
      if (!unchanged(now, base)) {
        throw new Shown(
          `Nothing was changed: #${number} was edited on GitHub since Alfred read it. Tell him to look at it again.`,
        );
      }
    }
    await orSay(
      `GitHub didn't take the change to #${number}. Press File it again: it is written once.`,
      writeChange(request, now, run),
    );
    this.#update(request.work as string, () => ({ filed: { "01": number } }));
    await this.#route(repo, [number], run.signal);
  }

  /** Reads the issues back into the store and routes them, so they come to Needs your yes. */
  async #route(repo: string, numbers: number[], signal: AbortSignal): Promise<void> {
    const issues = await Promise.all(numbers.map((number) => this.#issue(number, signal)));
    const { registryFile, settingsFile, agents } = this.#deps;
    const input = await routingInput(registryFile, settingsFile, agents);
    this.#withStore((store) => {
      const now = this.#now();
      store.transaction(() => {
        for (const { facts, body } of issues) {
          store.upsert(facts, now);
          store.setBody(repo, facts.number, body);
        }
      });
      for (const number of numbers) {
        if (store.ticket(repo, number)?.state === "needs_user") requeue(store, repo, number, now);
      }
      routeTickets(store, repo, input, now);
    });
  }
}

/** What an answer must not name: this run's folders, as claude and as macOS name them. */
const foldersOf = (dir: string, clone: string) =>
  [clone, dir].flatMap((one) => [one, one.replace(/^\/private/, "")]);

const minutes = (ms: number) => {
  const whole = Math.max(1, Math.round(ms / 60_000));
  return whole === 1 ? "1 minute" : `${whole} minutes`;
};

/** An error as the user is told of it; one with no words of its own is only logged. */
function wordsOf(error: unknown): string {
  if (error instanceof Shown || error instanceof Refusal) return error.message;
  log(error);
  return "Something went wrong in the iStack engine; its log says more. Try again.";
}

const tookTooLong = (filing: boolean, ms: number) =>
  filing
    ? "GitHub took too long. Press File it again: nothing is filed twice."
    : `Alfred stopped at his limit of ${minutes(ms)} for one request.`;

/** A request whose work failed: over, unless it has drafts, which the user can still file. */
function failed({ phase, drafts }: AlfredRequest, why: string): Outcome {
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

function view(request: AlfredRequest, usd: number): AlfredState {
  const { id, repo, phase, revises, messages, question, drafts, filed, error } = request;
  const shown: Draft[] = DRAFTS_SHOWN.includes(phase) ? drafts : [];
  return {
    ...{ phase, request: id, messages, error, usd, public_repo: request.public_repo },
    revises: revises === null ? null : { repo, number: revises },
    question: phase === "asking" ? question : null,
    drafts: shown.map((_, index) => shownDraft(request, index)),
    version: shown.length ? versionOf(request) : null,
    filed: Object.values(filed).sort((a, b) => a - b),
  };
}
