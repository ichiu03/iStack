// Runs always work by the newest pstack, but never one nobody has looked at: its text steers every agent.
// So once a day iStack looks whether there is a newer one; whether runs would work by it; and has a fresh
// agent read what changed. A clean one is taken from the next run on. One with something odd in it waits for
// the user, and runs go on with the one before. No run ever gets anything from GitHub itself.
// See docs/architecture.md, "Always the newest pstack".
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { moneyLimit, startLimits } from "../conductor/dispatch.ts";
import { placePlaybooks, readVendored } from "../conductor/playbooks.ts";
import { stopLeft } from "../conductor/reviews.ts";
import { ownerRuns, processStart, type Runner } from "../conductor/run.ts";
import { inStore, type TicketStore } from "../conductor/store.ts";
import { Watch } from "../conductor/watch.ts";
import { roleTerms } from "../roles.ts";
import {
  type Copy,
  changes,
  folderOf,
  isSame,
  keep,
  newest,
  newlyHidden,
  readCopy,
  type Source,
  Unfit,
  wrongWith,
} from "./copy.ts";
import { pstackHome, pstackInUse, rowsIn } from "./in-use.ts";
import { JUDGE_USD, type Judged, type JudgeInput, judge } from "./judge.ts";
import { loadWrong } from "./load.ts";
import type { NewUpdate } from "./rows.ts";

const HOUR = 60 * 60_000;
/** Between looks at GitHub, and after one that failed. */
const EVERY = { look: 24 * HOUR, again: HOUR };
const POLL_MS = 10 * 60_000;
/** Said by iStack itself, whatever the agent makes of it. */
const HIDES = "It holds characters that nobody can see";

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
      this.#next = this.#now().getTime() + (looked ? EVERY.look : EVERY.again);
    } catch (error) {
      this.#next = this.#now().getTime() + EVERY.again;
      if (!this.stopped) this.#say(message(error));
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

  /** One look at GitHub; false when it is to be done again before long. */
  async #look(): Promise<boolean> {
    const { env, storeFile } = this.deps.runner.deps;
    const source = { home: this.#home, url: this.deps.url, env, signal: this.#abort.signal };
    const at = await newest(source);
    const { commit: shipped } = await readVendored();
    const known = (await rowsIn(storeFile)).find(({ tree }) => tree === at.tree);
    if (known && known.outcome !== "unknown") return true;
    // Its check never ended, and each costs: again a day after that, however often the engine starts.
    const ago = this.#now().getTime() - Date.parse(known?.started_at ?? "");
    if (ago < EVERY.look) return false;
    const { pid, started } = await this.deps.runner.owner();
    const update: NewUpdate = {
      ...{ tree: at.tree, commit_id: at.commit, version: "", manifest: "", shipped },
      ...{ owner_pid: pid, owner_started: started, started_at: this.#now().toISOString() },
    };
    try {
      const copy = await readCopy(source, at);
      const using = await pstackInUse(storeFile);
      return (await isSame(copy, using)) || (await this.#consider(source, copy, using, update));
    } catch (error) {
      if (!(error instanceof Unfit)) throw error;
      const id = this.#withStore((store) => store.startUpdate(update, 0));
      this.#end(id, { outcome: "broken", why: [message(error)], usd: 0 });
      return true;
    }
  }

  /** Has a new one checked, and writes down what became of it; false when the day has no room for that. */
  async #consider(source: Source, copy: Copy, using: string, update: NewUpdate): Promise<boolean> {
    const unfit = wrongWith(copy);
    if (unfit) throw new Unfit(unfit);
    Object.assign(update, await keep(this.#home, copy));
    const dir = await mkdtemp(join(tmpdir(), "istack-pstack-"));
    try {
      const [before, after] = [join(dir, "old"), join(dir, "new")];
      await placePlaybooks(before, using);
      await placePlaybooks(after, folderOf(this.#home, copy.tree));
      const wrong = await this.#loads(after, dir);
      if (wrong) throw new Unfit(wrong);
      const diff = await changes(source, before, after);
      const hidden = await newlyHidden(copy, using);
      const id = await this.#claim(update);
      if (id === null) return false;
      await this.#judge(id, dir, diff, hidden);
      await this.#tidy();
      return true;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  #loads(after: string, dir: string): Promise<string | null> {
    const { env } = this.deps.runner.deps;
    return (this.deps.loads ?? loadWrong)(after, dir, { env, signal: this.#abort.signal });
  }

  /** Writes it down as being looked at, the most its check may cost counted; null when the day has no room for that. */
  async #claim(update: NewUpdate): Promise<number | null> {
    const limits = await startLimits(this.deps.runner.deps);
    return this.#withStore((store) =>
      store.transaction(() =>
        moneyLimit(store, JUDGE_USD, limits, this.#now())
          ? null
          : store.startUpdate(update, JUDGE_USD),
      ),
    );
  }

  async #judge(id: number, dir: string, diff: string, hidden: string[]): Promise<void> {
    const { engineFiles, judges = judge } = this.deps;
    const started = (pid: number) => {
      processStart(pid)
        .then((at) => at && this.#withStore((store) => store.setUpdatePid(id, pid, at)))
        .catch((error) => this.#say(message(error)));
    };
    try {
      const { deps } = this.deps.runner;
      const by = { terms: await roleTerms("checker", deps), env: deps.env, engineFiles };
      const ask = { dir, diff, ...by, signal: this.#abort.signal, started };
      const { changed, odd, usd } = await judges(ask);
      const files = [...hidden, ...odd.map(({ file }) => file)];
      if (files.length) this.#say(`something is odd in ${files.join(", ")}`);
      const why = [...hidden.map(() => HIDES), ...odd.map((one) => one.why)];
      this.#end(id, { outcome: why.length ? "waiting" : "taken", changed, why, usd });
    } catch (error) {
      this.#end(id, { outcome: "unknown", why: [message(error)], usd: null });
      this.#say(message(error));
    }
  }

  #end(id: number, how: Omit<Parameters<TicketStore["endUpdate"]>[1], "ended_at">): void {
    const ended_at = this.#now().toISOString();
    this.#withStore((store) => store.endUpdate(id, { ...how, ended_at }));
  }

  /** Ends one an engine that is gone left open: nobody knows what it cost, so all it might have. */
  async #dropAbandoned(): Promise<void> {
    for (const row of this.#withStore((store) => store.openUpdates())) {
      if (await ownerRuns(row)) continue;
      await stopLeft(row);
      this.#end(row.id, { outcome: "unknown", why: ["iStack stopped while it ran"], usd: null });
    }
  }

  /** Deletes the folders no run will copy from again; the one before the last may still be being copied. */
  async #tidy(): Promise<void> {
    const rows = await rowsIn(this.deps.runner.deps.storeFile);
    const wanted = [
      ...rows.slice(0, 1),
      ...rows.filter(({ outcome }) => outcome === "taken").slice(0, 2),
    ];
    const trees = new Set(wanted.map(({ tree }) => tree));
    for (const name of await readdir(this.#home)) {
      if (!/^[0-9a-f]{40,64}(?:\.making)?$/.test(name) || trees.has(name)) continue;
      await rm(join(this.#home, name), { recursive: true, force: true });
    }
  }
}
