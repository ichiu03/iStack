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
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { messageIds } from "../ledger/claude-code.ts";
import { costUsd } from "../ledger/prices.ts";
import { ClaudeRun, lockfileRefusal } from "./claude-adapter.ts";
import { lookFile, outbox, prFiles, saidFiles, scriptsOf, toolEnv } from "./claude-worker.ts";
import {
  callFile,
  forgetRun,
  fullUsd,
  type KeptRun,
  keepRun,
  keptRun,
  transcriptFile,
} from "./cloud-kept.ts";
import { PARCEL_BYTES, type Parcel, pack, send } from "./cloud-parcel.ts";
import {
  AGENT_HOME,
  agentPlaces,
  type CloudRequest,
  CONVERSATION_BYTES,
  INPUT_CHARS,
  type OpenedResult,
} from "./cloud-result.ts";
import {
  cancelRun,
  fetchResult,
  findRun,
  GithubError,
  pause,
  runState,
  StartRefused,
  startRun,
  takeIn,
} from "./cloud-run.ts";
import { newKeys } from "./cloud-seal.ts";
import { MOST_BYTES } from "./conversations.ts";
import { decisionsFile } from "./decision-log.ts";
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
import { writePrivate } from "./private-file.ts";
import {
  type CloudPlaces,
  NoCloud,
  NothingRan,
  type Saved,
  type WorkerContext,
  type WorkerOutcome,
  type WorkerRun,
  type WorkerUsage,
} from "./worker.ts";

const message = (error: unknown) => (error as Error).message;

const TIMING = { findMs: 3_000, finds: 20, pollMs: 15_000 };
/** How often something that isn't GitHub's being out of reach may go wrong before it counts. */
const TRIES = 4;
/** What stands for a brief that is in the parcel. */
const IN_PARCEL = "In the parcel.";

/** Thrown to leave what is being done: the user stopped the run, or its engine is going. */
class Halt extends Error {}

class CloudRun extends ClaudeRun {
  readonly #places: CloudPlaces;
  /** What is on disk of it; undefined until GitHub may be asked. */
  #kept?: KeptRun;
  #got?: OpenedResult;
  /** Why there is no result. */
  #lost?: string;
  #over = false;
  /** Its engine is going, and it goes on. */
  #left = false;
  #stopping = false;
  /** GitHub took the stop. */
  #cancelled = false;
  /** It was left by an engine that is gone. */
  #picking = false;
  #writing: Promise<void> = Promise.resolve();
  /** Aborted, and made anew, to end a wait at once. */
  #nap = new AbortController();
  /** What was last logged of GitHub's troubles, so each is said once. */
  #said = "";

  constructor(context: WorkerContext, places: CloudPlaces) {
    // What its output says it cost is only an estimate, and never what it counts for.
    super({ ...context, spent: () => {} });
    this.#places = places;
    this.#count = context.spent;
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

  async #prepare(): Promise<KeptRun> {
    const { attempt, deps, hard, look } = this.context;
    const tools = toolEnv(deps.env);
    const clone = await isolatedClone(deps.isolation, attempt, tools);
    this.clone = clone;
    const found = {
      fix: await this.fixToMake(clone),
      saved: await this.savedWork(clone),
      scripts: scriptsOf(await packageJson(clone.dir)),
      packages: await packagesThere(clone.dir),
    };
    const { news, brief } = await this.briefs(clone, agentPlaces(AGENT_HOME), found);
    const { publicKey, privateKey } = newKeys();
    const request: CloudRequest = {
      request_id: randomUUID(),
      public_key: publicKey,
      ...{ base: clone.base, branch: attempt.branch },
      ...{ model: attempt.model, effort: attempt.effort },
      usd: fullUsd(attempt.usd_budget, hard),
      brief: "",
      minutes: String(Number((attempt.minutes * hard).toFixed(3))),
      ...(look && { look: "yes" }),
    };
    const saved = found.saved ? await savedPack(clone, tools) : null;
    const whole = news ? await brief() : null;
    request.brief = await brief(news); // last, so it is the one kept beside the log
    Object.assign(request, await this.#parcel(request, saved, whole));
    const kept = { request, privateKey, ref: clone.defaultBranch };
    return { ...kept, asked: false, run: null, stop: false };
  }

  /**
   * Leaves on GitHub what the request can't hold; answers the inputs that say so. `whole` is the whole
   * brief of a run that goes on with a conversation.
   */
  async #parcel(
    request: CloudRequest,
    saved: Parcel["saved"],
    whole: string | null,
  ): Promise<Partial<CloudRequest>> {
    const { attempt, resume, log } = this.context;
    const conversation = whole && resume ? await readFile(resume.file, "utf8") : null;
    // What the parcel's own inputs add is well within what is left over here.
    const long = JSON.stringify(request).length > INPUT_CHARS - 1024;
    if (!conversation && !saved && !long) return {};
    const parcel: Parcel = {
      brief: long ? request.brief : null,
      ...{ afresh: whole, conversation, saved },
    };
    let packed = pack(parcel);
    if (packed.file.length > PARCEL_BYTES && conversation) {
      log("starts over, with the whole brief: its earlier conversation is too big to send");
      await this.goOnWith(undefined);
      packed = pack({ brief: whole, afresh: null, conversation: null, saved });
      parcel.brief = whole;
    }
    const at = callFile(this.#places.folder, attempt);
    await writePrivate(this.#places.folder, at, "");
    const id = await send(this.#gh, attempt.repo, packed.file, at).catch((error) => {
      throw new Error(`GitHub didn't take what the run needs: ${message(error).split("\n")[0]}`);
    });
    return {
      ...(parcel.brief && { brief: IN_PARCEL }),
      ...{ parcel: id, parcel_key: packed.key },
    };
  }

  /** Has GitHub start the run, unless it did already, and follows it to its end. */
  async #go(kept: KeptRun): Promise<{ ended: Promise<void> }> {
    const { attempt, log } = this.context;
    kept.run ??= await this.#started(kept);
    if (kept.run === null) {
      log("stopped before GitHub had started it");
      return { ended: Promise.resolve() };
    }
    await this.#keep(kept);
    log(`runs on GitHub: https://github.com/${attempt.repo}/actions/runs/${kept.run}`);
    return { ended: this.#follow(kept, kept.run) };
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
      await this.#pause(this.#timing.findMs);
    }
    return kept.asked ? this.#sought(kept.request.request_id) : null;
  }

  /** Asks GitHub for the run, once it has said there is none; undefined when it can't be known. */
  async #ask(kept: KeptRun): Promise<number | undefined> {
    const { findMs: everyMs, finds: tries } = this.#timing;
    const { asked } = kept;
    const asking = async () => {
      if (this.#stopping || this.#left) throw new Halt();
      await this.#keep(Object.assign(kept, { asked: true }));
    };
    const options = { tries, everyMs, asking, asked, signal: this.#nap.signal };
    const { repo } = this.context.attempt;
    try {
      return await startRun(this.#gh, repo, kept.ref, kept.request, options);
    } catch (error) {
      if (error instanceof StartRefused) {
        kept.asked = false; // so nothing ran
        throw new NoCloud(error.message);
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
  async #follow(kept: KeptRun, run: number): Promise<void> {
    for (let tries = TRIES; tries > 0 && !this.#left; ) {
      const seen = await this.#look(kept, run).catch((error) => this.#missed(error));
      if (seen === "over") break;
      tries = seen === "failed" ? tries - 1 : TRIES;
      const { findMs, pollMs } = this.#timing;
      await this.#pause(this.#stopping ? findMs : pollMs);
    }
    if (this.#left) return;
    this.#over = true;
    this.#places.state("finished");
  }

  /** What a look that went wrong was: one GitHub couldn't answer now, or one that may never work. */
  #missed(error: unknown): "going" | "failed" {
    this.#trouble(error);
    this.#lost = message(error);
    return error instanceof GithubError && !error.gone ? "going" : "failed";
  }

  /** One look: passes on a stop, notes where the run is, and once it is over takes in its work. */
  async #look(kept: KeptRun, run: number): Promise<"going" | "over"> {
    const { repo } = this.context.attempt;
    const { state } = await runState(this.#gh, repo, run);
    if (state === "done") {
      const { request, privateKey } = kept;
      await this.#take(await fetchResult(this.#gh, repo, { id: run, request, privateKey }));
      return "over";
    }
    this.#places.state(state === "running" ? "running" : "waiting");
    if (kept.stop && !this.#cancelled) {
      await cancelRun(this.#gh, repo, run);
      this.#cancelled = true;
    }
    return "going";
  }

  /** Puts what the job handed back where a local agent would have left it. */
  async #take(result: OpenedResult): Promise<void> {
    const { attempt, deps, log, resumed, resume } = this.context;
    const tools = toolEnv(deps.env);
    this.clone ??= await isolatedClone(deps.isolation, attempt, tools, result.base);
    await takeIn(this.clone, attempt, result, tools);
    const box = outbox(attempt.log);
    await mkdir(box, { recursive: true, mode: 0o700 });
    const files: [string, string | null | undefined][] = [
      [prFiles(attempt.log).title, result.title],
      [prFiles(attempt.log).body, result.body],
      [saidFiles(attempt.log).problem, result.ticketProblem],
      [saidFiles(attempt.log).drafts, result.drafts],
      [lookFile(attempt.log), result.looked],
      [decisionsFile(attempt.log), result.decisions],
    ];
    for (const [file, text] of files) {
      if (typeof text === "string") await writePrivate(box, file, asHere(text, this.clone.dir));
    }
    const old = result.resumed && resume ? await messageIds(resume.file).catch(() => null) : null;
    await this.goOnWith(old ?? undefined);
    resumed?.(result.resumed === true);
    if (resume && !result.resumed) log("started over there, with the whole brief");
    this.#read(result.conversation);
    this.exit = { code: result.exit, signal: result.exit === null ? "a signal" : null };
    if (result.transcript) await this.#keepTranscript(result.transcript);
    this.#got = result;
    await this.#estimate();
  }

  /** Its output, line by line, as a local agent's is read; without a first line that was cut. */
  #read(conversation: string): void {
    const lines = conversation.split("\n");
    if (Buffer.byteLength(conversation) >= CONVERSATION_BYTES - 4) lines.shift();
    for (const line of lines) if (line) this.onLine(line);
    if (this.old && !this.totals.seen.size) {
      this.context.log("it ended before it said anything of its own");
    }
  }

  async #keepTranscript(zipped: string): Promise<void> {
    const { folder } = this.#places;
    try {
      const options = { maxOutputLength: MOST_BYTES };
      const text = await promisify(gunzip)(Buffer.from(zipped, "base64"), options);
      await writePrivate(folder, transcriptFile(folder, this.context.attempt), text as Buffer);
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
    if (!this.#kept?.asked) this.#count(0); // nothing can have run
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

  forget(): Promise<void> {
    return forgetRun(this.#places.folder, this.context.attempt);
  }

  /** What the job says of its end, else what claude does. */
  /** As on the Mac, but without what the agent says it cost, which the job can't vouch for. */
  override outcome(): WorkerOutcome {
    const got = this.#got;
    const { usd: _, ...said } = super.outcome();
    const { denied } = said;
    if (!got) {
      const failure = `its work couldn't be fetched from GitHub: ${this.#lost ?? "it never ran"}`;
      return { failure, cause: "outside", denied };
    }
    if (got.outOfTime) {
      const { attempt, hard } = this.context;
      const failure = `past its time budget, ${attempt.minutes} min × ${hard}`;
      return { failure, cause: "budget", denied };
    }
    if (!got.finished) {
      const failure = `cut short on GitHub's machine${got.problem ? `: ${got.problem}` : ""}`;
      return { failure, cause: "outside", denied };
    }
    if (said.failure || !got.problem) return said;
    return { failure: `some of its work is missing: ${got.problem}`, denied };
  }

  /** What it left uncommitted came as a commit; when that can't be saved, its own commits alone are. */
  override async save(): Promise<Saved | null> {
    const { attempt, deps, look } = this.context;
    const { clone } = this;
    const got = this.#got;
    if (!clone || !got || look) return null;
    const env = toolEnv(deps.env);
    const branch = `refs/heads/${attempt.branch}`;
    const save = async (commit: string, left: string | null) => {
      await git(["-C", clone.dir, ...SAFE, "update-ref", branch, commit], hardened(env));
      return serial(clone.mirror, () => saveWork(clone, attempt, env, deps.fetchMs, { left }));
    };
    const left = got.restProblem || null;
    const all = await save(got.rest || got.tip, left).catch(
      (error): Saved => ({ saved: null, lost: message(error), further: false }),
    );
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
    if (!kept?.asked) throw new NothingRan("nothing ran on GitHub");
    const { models, effort, sessions, tokens } = this.totals;
    const usd = this.#got?.costUsd ?? Number(kept.request.usd);
    const { model } = this.context.attempt;
    return { models: models.length ? models : [model], effort, tokens, usd, sessions };
  }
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
  { dir, base }: Clone,
  env: NodeJS.ProcessEnv,
): Promise<NonNullable<Parcel["saved"]>> {
  const at = ["-C", dir, ...SAFE];
  const ref = `refs/tags/${SAVED_TAG}^{commit}`;
  const commit = (await git([...at, "rev-parse", "--verify", ref], hardened(env))).trim();
  const revs = `${commit}\n^${base}\n`;
  const made = ["pack-objects", "--revs", "--stdout", "-q"];
  const bytes = await gitBytes([...at, ...made], hardened(env), undefined, revs);
  return { commit, pack: bytes.toString("base64") };
}

/** The Claude Code adapter's run in the cloud. */
export function claudeInCloud(context: WorkerContext): WorkerRun {
  if (!context.cloud) throw new Error("a cloud run needs to know where to keep what it asks for");
  return new CloudRun(context, context.cloud);
}
