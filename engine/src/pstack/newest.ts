// Runs always work by the newest pstack, but never one nobody has looked at: its text steers every agent.
// So once a day iStack looks whether there is a newer one; whether runs would work by it; and has a fresh
// agent read what changed. A clean one is taken from the next run on. One with something odd in it waits for
// the user, and runs go on with the one before. No run ever gets anything from GitHub itself.
// See docs/architecture.md, "Always the newest pstack".
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeTemp } from "../conductor/delete.ts";
import { moneyLimit, startLimits } from "../conductor/dispatch.ts";
import { placePlaybooks, readVendored } from "../conductor/playbooks.ts";
import { stopLeft } from "../conductor/reviews.ts";
import { ownerRuns, processStart, type Runner } from "../conductor/run.ts";
import { inStore, type TicketStore } from "../conductor/store.ts";
import { Watch } from "../conductor/watch.ts";
import { roleTerms } from "../roles.ts";
import {
  type Copy,
  doubts,
  folderOf,
  isSame,
  keep,
  Unfit,
  type Version,
  wrongWith,
} from "./copy.ts";
import { changes, commitAt, readCopy, type Source } from "./fetch.ts";
import { damaged, noteLook, pstackHome, pstackInUse, rowsIn } from "./in-use.ts";
import { type Judged, type JudgeInput, judge, MOST_READ } from "./judge.ts";
import { loadWrong } from "./load.ts";
import type { NewUpdate, Update, UpdateEnd } from "./rows.ts";

const HOUR = 60 * 60_000;
/** Between looks at GitHub, and after one that failed. */
const EVERY = { look: 24 * HOUR, again: HOUR };
const POLL_MS = 10 * 60_000;
/** How long one that was taken is kept, for the conversations that began with it. */
const KEPT_MS = 30 * 24 * HOUR;

export interface NewestDeps {
  runner: Pick<Runner, "deps" | "owner">;
  url: string;
  /** What the fresh agent may not read (review/claude.ts, readDenials). */
  engineFiles: string[];
  pollMs?: number;
  /** Stand-ins for Claude Code, in tests. */
  loads?: typeof loadWrong;
  judges?: (input: JudgeInput) => Promise<Judged>;
}

type Odd = Judged["odd"][number];
type Ended = Omit<UpdateEnd, "ended_at">;

const isTaken = ({ outcome }: Update) => outcome === "taken";

const message = (error: unknown) => (error as Error).message;

export class Newest extends Watch<NewestDeps> {
  readonly #abort = new AbortController();
  /** When to look next (ms): at once as the engine starts, which costs nothing when there is nothing new. */
  #next = 0;
  #said?: string;

  constructor(deps: NewestDeps) {
    super(deps, POLL_MS);
  }

  override async stop(): Promise<void> {
    this.#abort.abort();
    await super.stop();
  }

  async poll(): Promise<void> {
    if (this.#now().getTime() < this.#next) return;
    try {
      await this.#dropAbandoned();
      const looked = await this.#look();
      await noteLook(this.#home, null);
      this.#next = this.#now().getTime() + (looked ? EVERY.look : EVERY.again);
    } catch (error) {
      this.#next = this.#now().getTime() + EVERY.again;
      if (this.stopped) return;
      this.#say(message(error));
      await noteLook(this.#home, this.#now()).catch(() => {}); // its folder can't be written to
    }
  }

  get #home(): string {
    return pstackHome(this.deps.runner.deps.storeFile);
  }

  #withStore = <T>(work: (store: TicketStore) => T): T =>
    inStore(this.deps.runner.deps.storeFile, work);

  #now = (): Date => this.deps.runner.deps.now?.() ?? new Date();

  /** Says it once, however often it comes up. */
  #say(what: string): void {
    if (this.#said !== what) console.error(`istack engine: looking for a newer pstack: ${what}`);
    this.#said = what;
  }

  /** One look at GitHub, in a folder of its own; false when it is to be done again before long. */
  async #look(): Promise<boolean> {
    const dir = await mkdtemp(join(tmpdir(), "istack-pstack-"));
    const { env } = this.deps.runner.deps;
    const source = { dir, url: this.deps.url, env, signal: this.#abort.signal };
    try {
      await this.#mend(source);
      return await this.#seek(source);
    } finally {
      await removeTemp(dir); // an agent worked in it
    }
  }

  /** Gets the one in use again when it isn't all there any more; the very same files, or it stays unused. */
  async #mend(source: Source): Promise<void> {
    const row = await damaged(this.deps.runner.deps.storeFile);
    if (!row) return;
    try {
      await keep(this.#home, await readCopy(source, await commitAt(source, row.commit_id)));
      this.#say(`${row.version} wasn't all there any more, so iStack got it again`);
    } catch (error) {
      this.#say(`${row.version} isn't all there any more: ${message(error)}`);
    }
  }

  /** Looks for a newer one, and does what is to be done about it. */
  async #seek(source: Source): Promise<boolean> {
    const at = await commitAt(source);
    const rows = await rowsIn(this.deps.runner.deps.storeFile);
    const known = rows.find(({ tree }) => tree === at.tree);
    const todo = this.#todo(rows, known);
    if (todo === "nothing") await this.#letGo(at);
    if (todo === "nothing" || todo === "later") return todo === "nothing";
    const update = await this.#updateOf(at);
    try {
      const copy = await readCopy(source, at);
      const unfit = wrongWith(copy);
      if (unfit) throw new Unfit(unfit);
      if (todo === "check") return await this.#consider(source, copy, update);
      return await this.#goBack({ ...copy, commit: known?.commit_id ?? at.commit }, update);
    } catch (error) {
      if (!(error instanceof Unfit)) throw error;
      this.#say(`${error.message}${error.file && `: ${JSON.stringify(error.file)}`}`);
      this.#note(update, { outcome: "broken", why: [error.message] });
      return true;
    }
  }

  /** What there is to do about the newest one: `again` takes one that runs worked by before the one of now. */
  #todo(rows: Update[], known: Update | undefined): "nothing" | "later" | "check" | "again" {
    if (!known) return "check";
    if (known.outcome === "unknown") {
      // Its check never ended, and each costs: again a day after that, however often the engine starts.
      const ago = this.#now().getTime() - Date.parse(known.started_at);
      return ago < EVERY.look ? "later" : "check";
    }
    return isTaken(known) && known !== rows.find(isTaken) ? "again" : "nothing";
  }

  /** Asks the user no more about one that waits for them, when it isn't the newest any more. */
  async #letGo({ tree }: Version): Promise<void> {
    const [last] = await rowsIn(this.deps.runner.deps.storeFile);
    const isAsked = last?.outcome === "waiting" || last?.outcome === "broken";
    if (isAsked && last.tree !== tree)
      this.#withStore((store) => store.answerUpdate(last.id, "left"));
  }

  async #updateOf({ tree, commit }: Version): Promise<NewUpdate> {
    const { commit: shipped } = await readVendored();
    const { pid, started } = await this.deps.runner.owner();
    return {
      ...{ tree, commit_id: commit, version: "", manifest: "", shipped },
      ...{ owner_pid: pid, owner_started: started, started_at: this.#now().toISOString() },
    };
  }

  /** Writes down what became of one no agent was asked about. */
  #note(update: NewUpdate, how: Omit<Ended, "usd">): void {
    const id = this.#withStore((store) => store.startUpdate(update, 0));
    this.#end(id, { ...how, usd: 0 });
  }

  /** Takes one that was taken before, as pstack's makers went back to it: it was read then. */
  async #goBack(copy: Copy, update: NewUpdate): Promise<true> {
    const kept = await keep(this.#home, copy);
    const changed = "Its makers took back their last change";
    this.#note({ ...update, commit_id: copy.commit, ...kept }, { outcome: "taken", changed });
    return true;
  }

  /** Has a new one checked, and writes down what became of it; false when the day has no room for that. */
  async #consider(source: Source, copy: Copy, update: NewUpdate): Promise<boolean> {
    const using = await pstackInUse(this.deps.runner.deps.storeFile);
    if (await isSame(copy, using)) {
      await this.#letGo(copy);
      return true;
    }
    Object.assign(update, await keep(this.#home, copy));
    const dir = join(source.dir, "read");
    const [before, after] = [join(dir, "old"), join(dir, "new")];
    await placePlaybooks(before, using);
    await placePlaybooks(after, folderOf(this.#home, copy.tree));
    const wrong = await this.#loads(after, source.dir);
    if (wrong) throw new Unfit(wrong);
    const diff = await changes(source, before, after);
    const odd = await doubts(copy, using);
    if (diff.length > MOST_READ) {
      const changed = "More than iStack can check at once";
      const why = [
        ...odd.map((one) => one.why),
        "So much changed that no check can take it all in",
      ];
      this.#note(update, { outcome: "waiting", changed, why });
      return true;
    }
    const id = await this.#claim(update);
    if (id === null) return false;
    await this.#judge(id, { dir, diff }, odd);
    await this.#tidy();
    return true;
  }

  #loads(after: string, dir: string): Promise<string | null> {
    const { env } = this.deps.runner.deps;
    return (this.deps.loads ?? loadWrong)(after, dir, { env, signal: this.#abort.signal });
  }

  /** Writes it down as being looked at, null when the day's money is spent. */
  async #claim(update: NewUpdate): Promise<number | null> {
    const limits = await startLimits(this.deps.runner.deps);
    return this.#withStore((store) =>
      store.transaction(() =>
        moneyLimit(store, limits, this.#now()) ? null : store.startUpdate(update, 0),
      ),
    );
  }

  /** Has an agent read it; `found` is what iStack itself found odd, whatever the agent says. */
  async #judge(id: number, what: Pick<JudgeInput, "dir" | "diff">, found: Odd[]): Promise<void> {
    const { engineFiles, judges = judge } = this.deps;
    const started = (pid: number) => {
      processStart(pid)
        .then((at) => at && this.#withStore((store) => store.setUpdatePid(id, pid, at)))
        .catch((error) => this.#say(message(error)));
    };
    try {
      const { deps } = this.deps.runner;
      const by = { terms: await roleTerms("checker", deps), env: deps.env, engineFiles };
      const spent = (usd: number) =>
        this.#withStore((store) => store.setUpdateSpent(id, usd, this.#now()));
      const ask = { ...what, ...by, signal: this.#abort.signal, started, spent };
      const { changed, odd, usd } = await judges(ask);
      const all = [...found, ...odd];
      if (all.length) this.#say(`something is odd in ${all.map(({ file }) => file).join(", ")}`);
      const why = [...new Set(all.map((one) => one.why))];
      this.#end(id, { outcome: why.length ? "waiting" : "taken", changed, why, usd });
    } catch (error) {
      this.#end(id, { outcome: "unknown", why: [message(error)], usd: null });
      this.#say(message(error));
    }
  }

  #end(id: number, how: Ended): void {
    const ended_at = this.#now().toISOString();
    this.#withStore((store) => store.endUpdate(id, { ...how, ended_at }));
  }

  /** Ends one an engine that is gone left open, at what it was last seen to have cost. */
  async #dropAbandoned(): Promise<void> {
    for (const row of this.#withStore((store) => store.openUpdates())) {
      if (await ownerRuns(row)) continue;
      await stopLeft(row);
      this.#end(row.id, { outcome: "unknown", why: ["iStack stopped while it ran"], usd: null });
    }
  }

  /**
   * Deletes the folders no run will copy from again. The one before the last may still be being copied, or be gone
   * back to, and a ticket may go on with a conversation that began with one of the last weeks'.
   */
  async #tidy(): Promise<void> {
    const rows = await rowsIn(this.deps.runner.deps.storeFile);
    const taken = rows.filter(isTaken);
    const since = new Date(this.#now().getTime() - KEPT_MS).toISOString();
    const wanted = [
      ...rows.slice(0, 1),
      ...taken.filter(({ ended_at }, i) => i < 2 || (ended_at ?? "") > since),
    ];
    const trees = new Set(wanted.map(({ tree }) => tree));
    for (const name of await readdir(this.#home)) {
      if (!/^[0-9a-f]{40,64}(?:\.making|\.old)?$/.test(name) || trees.has(name)) continue;
      await rm(join(this.#home, name), { recursive: true, force: true });
    }
  }
}
