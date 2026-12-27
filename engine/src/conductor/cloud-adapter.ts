// Claude Code on GitHub's machines: a run like the Mac's (claude-adapter.ts), whose agent works in the
// cloud job (cloud-job.ts) instead. The engine writes the same brief, sends what an input can't hold in
// a parcel (cloud-parcel.ts), and once GitHub's run is over puts what the job hands back where a local
// agent would have left it: its commits on the branch of the engine's own clone, its files in the
// outbox, its output through the same reader. From there on nothing knows the difference: the same
// checks, the same secret scan, and a PR opened by the engine's login.
//
// The run outlives the engine. What it asked for is on disk before GitHub is asked (cloud-kept.ts), so
// the next engine finds the same run, never starting a second (`pickUp`).

import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { messageIds } from "../ledger/claude-code.ts";
import { costUsd } from "../ledger/prices.ts";
import { NO_INSTALL } from "./brief.ts";
import { addsTo, bringBase } from "./clash-run.ts";
import { ClaudeRun } from "./claude-adapter.ts";
import {
  lookFile,
  outbox,
  planFile,
  prFiles,
  saidFiles,
  scriptsOf,
  skillEditFile,
  toolEnv,
} from "./claude-worker.ts";
import {
  callFile,
  forgetRun,
  forgetWork,
  type KeptRun,
  keepRun,
  keptRun,
  transcriptFile,
} from "./cloud-kept.ts";
import { PARCEL_BYTES, type Parcel, pack, send } from "./cloud-parcel.ts";
import {
  AGENT_HOME,
  agentPlaces,
  type CloudInputs,
  type CloudRequest,
  CONVERSATION_BYTES,
  type OpenedResult,
} from "./cloud-result.ts";
import {
  AGAIN_MS,
  cancelRun,
  fetchResult,
  findRun,
  findRuns,
  GithubError,
  hasRealJob,
  pause,
  type RunState,
  runState,
  type SeenSave,
  StartRefused,
  StartUnknown,
  startRun,
  takeIn,
  WorkRefused,
} from "./cloud-run.ts";
import { type Going, piecesSent, SentSaves, saveSent, type Working } from "./cloud-saves.ts";
import { newKeys } from "./cloud-seal.ts";
import { onlyWords } from "./cloud-words.ts";
import { MOST_BYTES } from "./conversations.ts";
import { decisionsFile } from "./decision-log.ts";
import { evidenceDir } from "./evidence.ts";
import {
  type Clone,
  git,
  gitBytes,
  hardened,
  isolatedClone,
  packageJson,
  SAFE,
  SAVED_TAG,
  saveWork,
  serial,
} from "./isolation.ts";
import type { TakenFiles } from "./piece-rows.ts";
import { piecesDir } from "./piece-take.ts";
import { PSTACK } from "./playbooks.ts";
import { lockfileRefusal } from "./preinstall.ts";
import { writePrivate } from "./private-file.ts";
import { questionsFile } from "./question-brief.ts";
import { makeRoom } from "./unsaved.ts";
import {
  type CloudPlaces,
  type GoingHanded,
  NoCloud,
  NothingRan,
  type Saved,
  type WorkerContext,
  type WorkerOutcome,
  type WorkerRun,
  type WorkerUsage,
} from "./worker.ts";

const message = (error: unknown) => (error as Error).message;

/** GitHub ends the job after 3.5 hours (cloud-run.yml), so by then a run that was working is over. */
const GONE_MS = 4 * 60 * 60_000;
const TIMING = { findMs: 3_000, finds: 20, pollMs: 15_000, againMs: AGAIN_MS, goneMs: GONE_MS };
/** How often a run that works is asked for what it sent. */
const SENT_MS = 45_000;
/** How often the work of a run that is over may not be had before it counts as lost. */
const TRIES = 4;
/** How many lines of what a run printed are read before anything else gets a turn. */
const LINES = 500;

/** Where each small pull request the job handed in goes, with its text. */
const pieceFiles = (log: string, { pieces }: Pick<OpenedResult, "pieces">) =>
  Object.entries(pieces ?? {}).map(([n, text]): [string, string] => [
    join(piecesDir(log), `${n}.json`),
    text,
  ]);

/** Thrown to leave what is being done: the user stopped the run, or its engine is going. */
class Halt extends Error {}

/** GitHub doesn't show a run it named, or not so that it can be read. That is no word of its end. */
class Unseen extends Error {}

class CloudRun extends ClaudeRun {
  readonly #places: CloudPlaces;
  /** What is on disk of it; undefined until GitHub may be asked. */
  #kept?: KeptRun;
  #got?: OpenedResult;
  /** Why there is no result. */
  #lost?: string;
  /** Why the engine didn't take in what GitHub handed over. */
  #refused?: string;
  #over = false;
  /** Its engine is going, and it goes on. */
  #left = false;
  #stopping = false;
  /** Since when GitHub hasn't shown the run, and how many looks after the user's stop didn't. */
  #unseen: { since: number; stopped: number } | null = null;
  /** It was given up on, unseen: it may still work there. */
  #loose = false;
  /** The job there couldn't open what it was sent, or had no login, so no agent ran. */
  #unopened = false;
  /** The runs GitHub took a stop of. */
  readonly #ended = new Set<number>();
  /** When GitHub last turned down another ask for a run it may have started. */
  #refusedAt = 0;
  /** It was left by an engine that is gone. */
  #picking = false;
  #writing: Promise<void> = Promise.resolve();
  /** Aborted, and made anew, to end a wait at once. */
  #nap = new AbortController();
  /** The attempt of the run that works on GitHub, by its last look; 0 while none does. */
  #works = 0;
  /** What it sent while it works, and the newest of that whose parts were taken in, and whose work was saved. */
  readonly #sent: SentSaves;
  #parts?: SeenSave;
  #saved?: Going;
  /** Why the last of it couldn't be saved, said once. */
  #unsaved = "";
  /** How often a file GitHub has of a run that is over, but can't hand over, is still asked for before an older one is taken. */
  #patience = TRIES;
  /** Not before then is its clone made again for what it sent, once that went wrong. */
  #again = 0;
  /** Its clone being made again, and got ready. */
  #making?: Promise<Clone>;
  /** What was last logged of GitHub's troubles, so each is said once. */
  #said = "";
  /** The job's public key, which what it is sent is sealed to. */
  #jobKey?: string;

  /** The one iStack ships: GitHub's machine has that copy, from the default branch (cloud-job.ts). */
  protected override async pstackFor(): Promise<string> {
    return PSTACK;
  }

  constructor(context: WorkerContext, places: CloudPlaces) {
    // What its output says it cost is only an estimate, and never what it counts for.
    super({ ...context, spent: () => {} });
    this.#places = places;
    this.#count = context.spent;
    const sentMs = places.timing?.sentMs ?? SENT_MS;
    this.#sent = new SentSaves(() => this.#working(), sentMs, context.log);
  }

  /** Where to ask for what it sent, while it works there; null while it doesn't, or its engine goes. */
  #working(): Working | null {
    const kept = this.#kept;
    if (!kept?.run || !this.#works || this.#over || this.#left) return null;
    const { request, privateKey, run } = kept;
    const { repo } = this.context.attempt;
    const its = { id: run, request, privateKey };
    return { gh: this.#gh, repo, run: its, attempt: this.#works };
  }

  /** Sets the dollars the run counts for. */
  readonly #count: (usd: number) => void;

  get #timing() {
    return this.#places.timing ?? TIMING;
  }

  get #gh() {
    return this.context.deps.gh;
  }

  /** Its clone here, the request and its parcel, kept on disk; then the run on GitHub. */
  override async start(): Promise<{ ended: Promise<void> }> {
    this.#places.state("waiting");
    await this.#ready();
    const kept = await this.#prepare();
    if (this.#stopping) throw new Error("stopped before GitHub was asked for a run");
    await this.#keep(kept);
    return this.#go(kept);
  }

  /** Puts it on disk as it is then, one write after another. */
  async #keep(kept: KeptRun): Promise<void> {
    const write = () => keepRun(this.#places.folder, this.context.attempt, kept);
    this.#writing = this.#writing.catch(() => {}).then(write);
    await this.#writing;
    this.#kept = kept;
  }

  /** Throws NoCloud unless what a real run needs is set up: the job's key here, and the job on GitHub. */
  async #ready(): Promise<void> {
    this.#jobKey = await this.#places.jobKey();
    if (!this.#jobKey) {
      throw new NoCloud("the key for GitHub's machines isn't set up yet (pnpm cloud-key)");
    }
    const there = await hasRealJob(this.#gh, this.context.attempt.repo).catch(turnedDown);
    if (!there) throw new NoCloud("the job for it isn't switched on in the repository yet");
  }

  async #prepare(): Promise<KeptRun> {
    const { attempt, deps } = this.context;
    const tools = toolEnv(deps.env);
    const clone = await this.ownClone(tools);
    const found = {
      fix: await this.fixToMake(clone),
      saved: await this.savedWork(clone),
      scripts: scriptsOf(await packageJson(clone.dir)),
      packages: `${await packagesThere(clone.dir)} ${NO_INSTALL}`,
    };
    const { news, brief } = await this.briefs(clone, agentPlaces(AGENT_HOME), found);
    const { publicKey, privateKey } = newKeys();
    const request: CloudRequest = {
      request_id: randomUUID(),
      public_key: publicKey,
      ...{ base: clone.base, branch: attempt.branch },
      ...{ model: attempt.model, effort: attempt.effort },
      usd: attempt.usd_budget.toFixed(2),
      brief: "",
      minutes: String(attempt.minutes),
      ...(this.onlyLooks && { look: "yes" }),
      ...(clone.merged && { merge: clone.merged }),
    };
    const saved = found.saved ? await savedPack(clone, tools) : null;
    const whole = news ? await brief() : null;
    request.brief = await brief(news); // last, so it is the one kept beside the log
    const inputs = await this.#parcel(request, saved, whole);
    const kept = { request, inputs, privateKey, ref: clone.defaultBranch };
    return { ...kept, asked: null, run: null, extra: [], stop: false };
  }

  /**
   * Leaves on GitHub all the run is asked, encrypted; answers the inputs that lead to it. `whole` is the
   * whole brief of a run that goes on with a conversation.
   */
  async #parcel(
    request: CloudRequest,
    saved: Parcel["saved"],
    whole: string | null,
  ): Promise<CloudInputs> {
    const { attempt, resume, log } = this.context;
    const jobKey = this.#jobKey as string;
    const conversation = whole && resume ? await readFile(resume.file, "utf8") : null;
    let packed = pack({ request, afresh: whole, conversation, saved }, jobKey);
    if (packed.file.length > PARCEL_BYTES && whole) {
      log("starts over, with the whole brief: its earlier conversation is too big to send");
      await this.goOnWith(undefined);
      request.brief = whole;
      packed = pack({ request, afresh: null, conversation: null, saved }, jobKey);
    }
    if (packed.file.length > PARCEL_BYTES) throw new NoCloud("what it needs is too big to send");
    const at = callFile(this.#places.folder, attempt);
    await writePrivate(this.#places.folder, at, "");
    const parcel = await send(this.#gh, attempt.repo, packed.file, at)
      .catch(turnedDown)
      .catch((error) => {
        if (error instanceof NoCloud) throw error;
        throw new Error(`GitHub didn't take what the run needs: ${message(error).split("\n")[0]}`);
      });
    const { request_id, public_key } = request;
    return { request_id, public_key, parcel, parcel_key: packed.key };
  }

  /** Has GitHub start the run, unless it did already, and follows it to its end. */
  async #go(kept: KeptRun): Promise<{ ended: Promise<void> }> {
    const { log } = this.context;
    kept.run ??= await this.#started(kept);
    if (kept.run === null) {
      log("stopped before GitHub had started it");
      if (kept.asked) await this.#strays(kept);
      return { ended: Promise.resolve() };
    }
    await this.#keep(kept);
    log(`runs on GitHub: ${this.#page(kept.run)}`);
    return { ended: this.#follow(kept) };
  }

  #page(run: number): string {
    return `https://github.com/${this.context.attempt.repo}/actions/runs/${run}`;
  }

  /** GitHub was asked for it and lists none, so it may start it yet: kept, to be found and stopped then. */
  async #strays(kept: KeptRun): Promise<void> {
    await this.#leaveStray(kept);
    this.#places.state("unlisted");
  }

  /** Nothing of it will be read, so its key goes. `loose`: its runs that may still work there. */
  async #leaveStray(kept: KeptRun, loose: number[] = []): Promise<void> {
    const { repo, number, attempt } = this.context.attempt;
    const stray = { repo, number, attempt, since: new Date().toISOString(), loose };
    await this.#keep(Object.assign(kept, { privateKey: "", stray }));
    this.context.log("GitHub may still run one: iStack goes on looking for it, and stops it");
  }

  /**
   * The id of the one run GitHub has for the request, asked for if there is none; null when it was
   * stopped and there is none. While it can't be known, it looks again: never gives up, or asks for a
   * run of another name.
   */
  async #started(kept: KeptRun): Promise<number | null> {
    while (!kept.stop && !this.#stopping) {
      if (this.#left) throw new Halt("its engine is going");
      const run = await this.#ask(kept);
      if (run) return run;
      const { findMs, pollMs } = this.#timing;
      await this.#pause(kept.asked ? pollMs : findMs);
    }
    return kept.asked ? this.#sought(kept.request.request_id) : null;
  }

  /**
   * Asks GitHub for the run, once it has said there is none, and for long enough if it was asked before;
   * undefined when it can't be known.
   */
  async #ask(kept: KeptRun): Promise<number | undefined> {
    const { findMs: everyMs, finds: tries } = this.#timing;
    const before = kept.asked;
    const { at, times = 0 } = before ?? {};
    const asking = async () => {
      if (this.#stopping || this.#left) throw new Halt();
      const asked = { at: new Date().toISOString(), times: times + 1 };
      await this.#keep(Object.assign(kept, { asked }));
    };
    const asked = at === undefined ? undefined : new Date(at);
    // Counted from the last ask, also when that one was turned down.
    const againMs = this.#timing.againMs + Math.max(0, this.#refusedAt - (asked?.getTime() ?? 0));
    const options = { tries, everyMs, asking, asked, againMs, signal: this.#nap.signal };
    const { repo } = this.context.attempt;
    try {
      return await startRun(this.#gh, repo, kept.ref, kept.inputs, options);
    } catch (error) {
      if (error instanceof StartRefused) {
        kept.asked = null; // it was never asked before, so nothing ran
        throw new NoCloud(error.message);
      }
      if (error instanceof StartUnknown && error.refused && kept.asked !== before) {
        this.#refusedAt = Date.now();
        await this.#keep(Object.assign(kept, { asked: before })); // that ask started nothing
      }
      this.#trouble(error);
    }
  }

  /** The run of a request that was stopped, once GitHub has listed none for long enough: null. */
  async #sought(request: string): Promise<number | null> {
    const { findMs, finds } = this.#timing;
    for (let none = 0; none < finds; ) {
      if (this.#left) throw new Halt("its engine is going");
      try {
        const found = await findRun(this.#gh, this.context.attempt.repo, request);
        if (found) return found;
        none += 1;
      } catch (error) {
        this.#trouble(error);
      }
      await this.#pause(findMs);
    }
    return null;
  }

  /** Looks at the run until it is over and its work is here, or its engine goes. */
  async #follow(kept: KeptRun): Promise<void> {
    for (let tries = TRIES; tries > 0 && !this.#left; ) {
      const seen = await this.#look(kept).catch((error) => this.#missed(error));
      if (seen === "over") break;
      tries = seen === "failed" ? tries - 1 : TRIES;
      const { findMs, pollMs } = this.#timing;
      await this.#pause(this.#stopping ? findMs : pollMs);
    }
    if (this.#left) return;
    this.#over = true;
    this.#places.state(this.#loose ? "unlisted" : "finished");
  }

  /** What a look that went wrong was: one GitHub couldn't answer now, or one that may never work. */
  #missed(error: unknown): "going" | "failed" | "over" {
    if (error instanceof NoCloud) {
      [this.#over, this.#unopened] = [true, true];
      throw error;
    }
    if (error instanceof WorkRefused) {
      this.#refuses(error);
      return "over";
    }
    this.#trouble(error);
    this.#lost = message(error);
    if (error instanceof Unseen) return this.#isGivenUp() ? "over" : "going";
    return error instanceof GithubError && !error.gone ? "going" : "failed";
  }

  /**
   * Whether a run GitHub doesn't show has been looked for long enough: until it would have been over; once
   * the user stopped it, as long as one GitHub never listed, since nothing of it is wanted.
   */
  #isGivenUp(): boolean {
    this.#unseen ??= { since: Date.now(), stopped: 0 };
    if (this.#stopping) this.#unseen.stopped += 1;
    const { finds, goneMs } = this.#timing;
    const { since, stopped } = this.#unseen;
    this.#loose = stopped >= finds || Date.now() - since > goneMs;
    return this.#loose;
  }

  #refuses(error: unknown): void {
    this.#refused = message(error).split("\n")[0];
    this.context.log(`didn't take in its work: ${this.#refused}`);
  }

  /** What the run counts for: its whole limit, once for each run GitHub started for it. */
  #whole({ request, extra }: KeptRun): number {
    return Number(request.usd) * (1 + extra.length);
  }

  /**
   * Finds what else GitHub started for a request it was asked for more than once, follows the oldest,
   * which is the one that works, and stops and counts the others.
   */
  async #onlyOldest(kept: KeptRun): Promise<void> {
    const { repo } = this.context.attempt;
    const listed = await findRuns(this.#gh, repo, kept.request.request_id);
    const all = new Set([...listed, ...kept.extra, kept.run as number]);
    if (all.size === 1) return;
    const run = Math.min(...all);
    const extra = [...all].filter((one) => one !== run);
    if (run !== kept.run || extra.length !== kept.extra.length) {
      await this.#keep(Object.assign(kept, { run, extra }));
      this.context.log(
        `GitHub started ${all.size} runs for it: follows ${this.#page(run)} and stops ${extra.map((one) => this.#page(one)).join(", ")}`,
      );
      this.#count(this.#whole(kept));
    }
    for (const one of extra) {
      await this.#cancel(one).catch((error) => {
        if (!(error instanceof GithubError && error.gone)) throw error;
        this.#trouble(error); // it is looked for once this run is over (forget)
      });
    }
  }

  /** Has GitHub stop a run, once. */
  async #cancel(run: number): Promise<void> {
    if (this.#ended.has(run)) return;
    await cancelRun(this.#gh, this.context.attempt.repo, run);
    this.#ended.add(run);
  }

  /** Where GitHub says the run is; Unseen when it is there to be asked, and doesn't show it. */
  async #seen(kept: KeptRun): Promise<RunState["state"]> {
    try {
      if ((kept.asked?.times ?? 0) > 1) await this.#onlyOldest(kept);
      const { repo } = this.context.attempt;
      const { state, attempt } = await runState(this.#gh, repo, kept.run as number);
      this.#unseen = null;
      this.#works = state === "running" ? attempt : 0;
      return state;
    } catch (error) {
      if (error instanceof GithubError && !error.gone) throw error;
      throw new Unseen(message(error));
    }
  }

  /** One look: passes on a stop, notes where the run is, and once it is over takes in its work. */
  async #look(kept: KeptRun): Promise<"going" | "over"> {
    const { attempt } = this.context;
    // Whether or not GitHub shows it, and again at the next look when it didn't hear.
    if (kept.stop) await this.#cancel(kept.run as number).catch((error) => this.#trouble(error));
    const state = await this.#seen(kept);
    if (state !== "done") {
      this.#places.state(state === "running" ? "running" : "waiting");
      return "going";
    }
    const { request, privateKey } = kept;
    // Before its work is fetched: this may need GitHub too, and what goes wrong after is the work's fault.
    const clone = await this.#ownClone(request);
    const run = { id: kept.run as number, request, privateKey };
    const [seen, isPatient] = [this.#seenSave(kept), this.#patience > 0];
    this.#patience -= 1;
    const result = await fetchResult(this.#gh, attempt.repo, run, seen, isPatient);
    await this.#take(clone, result).catch((error) => {
      throw new WorkRefused(message(error));
    });
    return "over";
  }

  /** The newest save this engine or one before it had in hand. */
  #seenSave({ sent }: KeptRun): SeenSave | undefined {
    const all = [sent, this.#parts, this.#saved].flatMap((one) => one ?? []);
    return all.toSorted((a, b) => b.attempt - a.attempt || b.save - a.save)[0];
  }

  /** Its clone here, with the base it is to merge: made again when the engine that made it is gone. */
  #ownClone({ base, merge }: CloudRequest): Promise<Clone> {
    this.#making ??= (async () => {
      this.clone ??= await this.#cloneAgain(base);
      if (merge && !this.clone.merged) {
        await bringBase(this.clone, merge, toolEnv(this.context.deps.env));
      }
      return this.clone;
    })().finally(() => {
      this.#making = undefined;
    });
    return this.#making;
  }

  /** What a job asks comes back as it ends, and nothing gets into one that runs. */
  override async asking(): Promise<string | null> {
    return null;
  }
  override async answers(): Promise<number | null> {
    return null;
  }
  override async pieceNews(): Promise<void> {}

  /** The newest of what it sent, unless `done` is that or a newer one, or there is nothing to do with it. */
  async #newer(done: SeenSave | undefined): Promise<{ got: Going; clone: Clone } | null> {
    if (this.onlyLooks) return null;
    const got = await this.#sent.newest();
    const kept = this.#kept;
    if (!got || !kept) return null;
    const isOld = (one?: SeenSave) => one?.attempt === got.attempt && got.save < one.save;
    if (isOld(kept.sent) || (done?.attempt === got.attempt && got.save <= done.save)) return null;
    if (Date.now() < this.#again) return null;
    const clone = await this.#ownClone(kept.request).catch((error) => {
      this.#again = Date.now() + SENT_MS; // GitHub's trouble, say
      throw error;
    });
    return this.#over ? null : { got, clone };
  }

  /** The parts in the newest of what it sent; what doesn't work out is tried with the next one. */
  override async goingPieces(had: TakenFiles): Promise<GoingHanded | null> {
    const { attempt, deps } = this.context;
    const next = attempt.fix_pr ? null : await this.#newer(this.#parts);
    if (!next) return null;
    const { got, clone } = next;
    this.#parts = got;
    if (!got.pieces) return null;
    const here = { clone, env: toolEnv(deps.env), fetchMs: deps.fetchMs };
    return piecesSent(attempt, got, had, here, (text) => asHere(text, clone.dir));
  }

  /** Saves the newest of what it sent, uncommitted files included, when that is other work than was saved. */
  override async saveNow(): Promise<Saved | null> {
    const { attempt, deps } = this.context;
    const next = await this.#newer(this.#saved);
    if (!next) return null;
    const { got, clone } = next;
    const before = this.#saved;
    if (got.tip === before?.tip && got.rest === before.rest) {
      this.#saved = got;
      return null;
    }
    const saved = await saveSent(attempt, got, {
      ...{ clone, env: toolEnv(deps.env), fetchMs: deps.fetchMs },
    });
    if (saved && !saved.saved) {
      // Not counted as saved: the same is tried again at the next go, should nothing newer have come.
      const why = `couldn't save what it sent while it works: ${saved.lost}`;
      if (why !== this.#unsaved) this.context.log(why);
      this.#unsaved = why;
      return null;
    }
    this.#saved = got;
    if (saved && this.#kept) {
      const { attempt, save } = got;
      await this.#keep(Object.assign(this.#kept, { sent: { attempt, save } }));
    }
    return saved;
  }

  /** Its clone as the engine that started it made it, which left its own at the path. */
  async #cloneAgain(base: string): Promise<Clone> {
    const { attempt, deps, log } = this.context;
    const env = toolEnv(deps.env);
    const older = await makeRoom(
      deps.isolation,
      { ...attempt, small: this.context.own?.small },
      env,
      true,
    );
    if (older) log(older);
    // Its ticket's branch may have moved since: that is seen to before anything is pushed (pieces.ts).
    const own = this.onItsBranch && { landed: null };
    return isolatedClone(deps.isolation, attempt, env, base, own);
  }

  /** Puts what the job handed back where a local agent would have left it. */
  async #take(clone: Clone, result: OpenedResult): Promise<void> {
    const { attempt, deps, log, resumed, resume } = this.context;
    const box = outbox(attempt.log);
    await mkdir(box, { recursive: true, mode: 0o700 });
    const files: [string, string | null | undefined][] = [
      [prFiles(attempt.log).title, result.title],
      [prFiles(attempt.log).body, result.body],
      [saidFiles(attempt.log).problem, result.ticketProblem],
      [saidFiles(attempt.log).drafts, result.drafts],
      [saidFiles(attempt.log).taste, result.taste],
      [questionsFile(attempt.log), result.questions],
      [saidFiles(attempt.log).disputed, result.disputed],
      [saidFiles(attempt.log).trivial, result.trivial],
      [skillEditFile(attempt.log), result.skill],
      [lookFile(attempt.log), result.looked],
      [planFile(attempt.log), result.plan],
      [decisionsFile(attempt.log), result.decisions],
      ...pieceFiles(attempt.log, result),
    ];
    for (const [file, text] of files) {
      if (typeof text === "string") await writePrivate(box, file, asHere(text, clone.dir));
    }
    await this.#takeEvidence(result.evidence, clone);
    const old = result.resumed && resume ? await messageIds(resume.file).catch(() => null) : null;
    await this.goOnWith(old ?? undefined);
    resumed?.(result.resumed === true);
    if (resume && !result.resumed) log("started over there, with the whole brief");
    await this.#read(result.conversation);
    this.exit = { code: result.exit, signal: result.exit === null ? "a signal" : null };
    if (result.transcript) await this.#keepTranscript(result.transcript);
    this.#got = result;
    await this.#estimate();
    // Last, so all it said is here though its commits aren't taken.
    const taking = takeIn(clone, attempt, result, toolEnv(deps.env));
    await taking.catch((error) => this.#refuses(error));
  }

  /** Puts what it showed where a local agent's is; the engine reads it from there (takeShown). */
  async #takeEvidence(evidence: OpenedResult["evidence"], clone: Clone): Promise<void> {
    const dir = evidenceDir(this.context.attempt.log);
    for (const [path, content] of Object.entries(evidence?.files ?? {})) {
      const bytes = Buffer.from(content, "base64");
      const isText = /\.(?:json|txt)$/.test(path);
      const here = isText ? asHere(bytes.toString(), clone.dir) : bytes;
      await writePrivate(dir, join(dir, path), here);
    }
    if (evidence?.note) this.context.log(evidence.note);
  }

  /**
   * Its output, line by line, as a local agent's is read; without a first line that was cut. Now and then
   * the rest of the engine gets a turn: there may be a great many.
   */
  async #read(conversation: string): Promise<void> {
    const lines = conversation.split("\n");
    if (Buffer.byteLength(conversation) >= CONVERSATION_BYTES - 4) lines.shift();
    for (const [i, line] of lines.entries()) {
      if (i % LINES === 0) await nextTurn();
      if (line) this.onLine(line);
    }
    if (this.old && !this.totals.seen.size) {
      this.context.log("it ended before it said anything of its own");
    }
  }

  async #keepTranscript(zipped: string): Promise<void> {
    const { folder } = this.#places;
    try {
      const options = { maxOutputLength: MOST_BYTES };
      const text = await promisify(gunzip)(Buffer.from(zipped, "base64"), options);
      const words = await onlyWords((text as Buffer).toString());
      await writePrivate(folder, transcriptFile(folder, this.context.attempt), words);
    } catch {
      this.context.log("its conversation can't be read, so the ticket's next run starts over");
    }
  }

  async #estimate(): Promise<void> {
    try {
      const usd = costUsd(await this.context.prices(), this.totals.byModel);
      if (this.totals.seen.size) this.#places.estimate(usd);
    } catch (error) {
      this.context.log(`can't estimate what it cost: ${message(error)}`);
    }
  }

  /** Only once, when all of it is added up (#estimate). */
  protected override async price(): Promise<void> {}

  #trouble(error: unknown): void {
    const why = message(error);
    if (error instanceof Halt || why === this.#said) return;
    this.#said = why;
    this.context.log(`GitHub: ${why}; iStack keeps trying`);
  }

  #pause(ms: number): Promise<void> {
    return pause(ms, this.#nap.signal);
  }

  /** Ends the wait going on, and only that one. */
  #wake(): void {
    const nap = this.#nap;
    this.#nap = new AbortController();
    nap.abort();
  }

  /** The user's stop, or the engine's of a run GitHub wasn't asked for yet: kept, then passed on. */
  override async stop(): Promise<void> {
    if (this.#over) return;
    this.#stopping = true;
    this.install.abort(); // the question of its ticket's type
    if (this.#kept) await this.#keep(Object.assign(this.#kept, { stop: true }));
    this.#wake();
  }

  /** Nothing of it runs on this Mac. */
  override kill(): void {}
  override async recover(): Promise<void> {}
  override async settle(): Promise<void> {
    if (!this.#kept?.asked || this.#unopened) this.#count(0); // nothing can have run
  }

  leave(): "left" | "over" | null {
    if (this.#over) return "over";
    if (!this.#kept && !this.#picking) return null;
    this.#left = true;
    this.#wake();
    return "left";
  }

  async pickUp(): Promise<{ ended: Promise<void>; stopping: boolean } | null> {
    this.#picking = true;
    const kept = await keptRun(this.#places.folder, this.context.attempt);
    if (!kept) return null;
    this.#kept = kept;
    kept.stop ||= this.#stopping;
    this.#stopping = kept.stop;
    this.context.log("picked up again by the engine");
    return { ...(await this.#go(kept)), stopping: kept.stop };
  }

  /**
   * Deletes what is kept of it, unless GitHub may still start it (#strays), or another run for it, asked
   * for it more often than it listed one; or one it named may still work: it didn't show it, or took no
   * stop of it. A run that can't open what it was sent does nothing, whenever it starts.
   */
  async forget(): Promise<void> {
    const kept = this.#kept;
    if (kept?.run && !this.#unopened) {
      const { run, extra, asked } = kept;
      const loose = extra.filter((one) => !this.#ended.has(one));
      if (this.#loose) loose.push(run);
      const unlisted = (asked?.times ?? 0) > 1 + extra.length;
      if (unlisted || loose.length) await this.#leaveStray(kept, loose);
    }
    if (kept?.stray) return forgetWork(this.#places.folder, this.context.attempt);
    await forgetRun(this.#places.folder, this.context.attempt);
  }

  /**
   * As on the Mac, by what the job says of its end, else what claude does; without what the agent says it
   * cost, which the job can't vouch for.
   */
  override outcome(): WorkerOutcome {
    const got = this.#got;
    const { usd: _, ...said } = this.#ownOutcome();
    const { denied } = said;
    if (this.#refused) {
      return { failure: `the engine refused what came back from GitHub: ${this.#refused}`, denied };
    }
    if (!got) {
      const failure = `its work couldn't be fetched from GitHub: ${this.#lost ?? "it never ran"}`;
      return { failure, cause: "outside", denied };
    }
    if (got.outOfTime) {
      const failure = `past its time budget, ${this.context.attempt.minutes} min`;
      return { failure, cause: "budget", denied };
    }
    if (!got.finished) {
      const failure = `cut short on GitHub's machine${got.problem ? `: ${got.problem}` : ""}`;
      return { failure, cause: "outside", denied };
    }
    if (said.failure?.startsWith(REFUSED_LOGIN)) {
      const why = said.failure.slice(REFUSED_LOGIN.length);
      return { ...said, failure: `cut short on GitHub by a refused login${why}` };
    }
    if (said.failure || !got.problem) return said;
    return { failure: `some of its work is missing: ${got.problem}`, denied };
  }

  /** What claude does says, unless what it said of its end isn't as claude says it. */
  #ownOutcome(): WorkerOutcome {
    try {
      return super.outcome();
    } catch (error) {
      this.#refuses(error);
      return { denied: [] };
    }
  }

  protected override async committed(): Promise<boolean | null> {
    return this.#got ? this.#got.tip !== this.#got.base : null;
  }

  /** What it left uncommitted came as a commit; when that can't be saved, its own commits alone are. */
  override async save(): Promise<Saved | null> {
    const { attempt, deps } = this.context;
    const { clone } = this;
    const got = this.#got;
    if (!got && this.#kept?.sent) return { saved: null, lost: LAST_LOST, further: false };
    if (!clone || !got || this.onlyLooks) return null;
    if (this.#refused) return { saved: null, lost: this.#refused, further: false };
    const env = toolEnv(deps.env);
    const branch = `refs/heads/${attempt.branch}`;
    const save = async (commit: string, left: string | null) => {
      await git(["-C", clone.dir, ...SAFE, "update-ref", branch, commit], hardened(env));
      await this.noteWhole(clone, left); // for another go, should this one fail
      return serial(clone.mirror, () => saveWork(clone, attempt, env, deps.fetchMs, { left }));
    };
    const left = got.restProblem || null;
    const all = await save(got.rest || got.tip, left);
    if (!all?.lost || all.saved || (got.rest || got.tip) === got.tip) return all;
    return save(got.tip, all.lost);
  }

  /** The copy that came back (#keepTranscript). */
  protected override async transcript(): Promise<string> {
    return transcriptFile(this.#places.folder, this.context.attempt);
  }

  /**
   * It counts at its whole limit, whatever its output says: the agent could have written that. Its
   * tokens and models are what the output says.
   */
  override async usage(): Promise<WorkerUsage> {
    const kept = this.#kept;
    if (!kept?.asked || this.#unopened) throw new NothingRan("nothing ran on GitHub");
    const { models, effort, sessions, tokens } = this.totals;
    const usd = this.#whole(kept);
    const { model } = this.context.attempt;
    return { models: models.length ? models : [model], effort, tokens, usd, sessions };
  }
}

/** The Runner's words for it (claude-worker.ts, apiFailure): on GitHub it is another login than here. */
const REFUSED_LOGIN = "cut short by a refused login";

/** Said of a run whose end never came, though some of its work was saved on the way (saveNow). */
const LAST_LOST = "what it did after that couldn't be fetched from GitHub";

/** GitHub's clear no is a run for the Mac; anything else may pass. */
function turnedDown(error: unknown): never {
  if (error instanceof GithubError && error.sure)
    throw new NoCloud(`GitHub said no: ${error.message}`);
  throw error;
}

/** The agent's words with its paths there as the same ones here, which are hidden or named as in the repo. */
const asHere = (text: string, clone: string): string =>
  text
    .replaceAll(`${agentPlaces(AGENT_HOME).dir}/`, () => `${clone}/`)
    .replace(new RegExp(`${AGENT_HOME}(?![\\w-]|\\.\\w)`, "g"), () => homedir());

/** What the brief says of the packages, which the job installs as the engine does on the Mac. */
async function packagesThere(dir: string): Promise<string> {
  const lockfile = join(dir, "pnpm-lock.yaml");
  if (!(await lstat(lockfile).catch(() => null))?.isFile()) {
    return "the repo has no pnpm-lock.yaml, so no packages are installed.";
  }
  const refused = lockfileRefusal(await readFile(lockfile, "utf8"));
  if (refused) return `no packages are installed: ${refused}.`;
  return "those in pnpm-lock.yaml are installed before you start (no scripts, no pnpmfile), unless the end of this brief says otherwise.";
}

/** The saved work in the clone (SAVED_TAG), for the job's own. */
async function savedPack(
  { dir, base, merged }: Clone,
  env: NodeJS.ProcessEnv,
): Promise<NonNullable<Parcel["saved"]>> {
  const at = ["-C", dir, ...SAFE];
  const ref = `refs/tags/${SAVED_TAG}^{commit}`;
  const commit = (await git([...at, "rev-parse", "--verify", ref], hardened(env))).trim();
  const revs = `${commit}\n${addsTo(base, merged)}`;
  const made = ["pack-objects", "--revs", "--stdout", "-q"];
  const bytes = await gitBytes([...at, ...made], hardened(env), undefined, revs);
  return { commit, pack: bytes.toString("base64") };
}

/** The Claude Code adapter's run in the cloud. */
export function claudeInCloud(context: WorkerContext): WorkerRun {
  if (!context.cloud) throw new Error("a cloud run needs to know where to keep what it asks for");
  return new CloudRun(context, context.cloud);
}
