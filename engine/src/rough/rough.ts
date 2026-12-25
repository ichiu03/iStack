// Rough versions and measurements: what Alfred makes when words can't settle a question. A call asks for
// one by leaving a file (asked.ts), Alfred in the window by calling `begin`, and from then on it is this
// watch's: it makes one at a time, on a budget of its own, and nothing it needs belongs to the call, so
// hanging up changes nothing. What came of it, or why it can't go on, is kept in its row for the ticket,
// the window, the next call and the catch-up. See docs/architecture.md, "Rough versions".
import { randomUUID } from "node:crypto";
import type { AlfredDeps } from "../alfred/alfred.ts";
import { ByItself, inFolder, leftBehind, payFrom } from "../alfred/by-itself.ts";
import { CallFile, callFile } from "../alfred/call-file.ts";
import { newFolder } from "../alfred/leftovers.ts";
import { wordsOf } from "../alfred/words.ts";
import type { RoughState, RoughView, RoughWork } from "../api.ts";
import { claudeTemp } from "../conductor/claude-worker.ts";
import { removeAll } from "../conductor/delete.ts";
import { moneyLimit, moneyWords, type StartLimits, startLimits } from "../conductor/dispatch.ts";
import { CLAUDE_TEMP } from "../conductor/isolation.ts";
import { inStore, Refusal, type TicketStore } from "../conductor/store.ts";
import { othersTemps } from "../kept-places.ts";
import { readRepos, sameRepo } from "../repos.ts";
import { roleTerms } from "../roles.ts";
import { type Asked, askedFolder, askOf, type RoughSays, takeAsked } from "./asked.ts";
import { forCall } from "./for-call.ts";
import { keepFiles, letGo, pageOf, roughHome } from "./kept.ts";
import { type Made, make } from "./make.ts";
import type { RoughAsk, Rough as Row } from "./rows.ts";

/** What one may take, each time he is set to it. */
export const ROUGH_LIMITS = { ms: 15 * 60_000, usd: 3 };
/** How long the next call still gets one the user has heard of: its ticket may not be filed yet. */
const HEARD_MS = 14 * 24 * 60 * 60_000;
/** No look at the store for this long means that this Mac slept. */
const SLEPT_MS = 60_000;
/** How long after a failure that cost nothing, such as GitHub being out of reach, he tries again. */
const RETRY_MS = 5 * 60_000;
/** How often it may fail so, and be cut off by a sleep or by iStack closing, before it is told as failed. */
const MOST = { misses: 12, cuts: 2 };

const ENDED = { work: null, pid: null, pid_started: null, dir: null };
const NO_SANDBOX =
  "It can't be made: Claude Code's sandbox is off on this Mac, and nothing is made outside it.";
const SLEPT = "This Mac slept while Alfred was at it";
const CLOSED = "iStack closed while Alfred was at it";

export interface RoughDeps extends Omit<AlfredDeps, "limits"> {
  /** Whether Claude Code's sandbox can run here: nothing is made outside it. */
  sandbox: boolean;
  limits?: typeof ROUGH_LIMITS;
}

type Body = Record<string, unknown>;
type End = (now: Row, store: TicketStore) => Partial<Row>;

/** The name his runs for one are counted under. */
const spendOf = ({ id, tries }: Row) => `${id}/${tries}`;

const isOver = ({ state }: Row) => state === "done" || state === "failed";

/** Asked for just now, `id` being its name. */
const asked = (id: string, repo: string, ask: RoughAsk, on_call: boolean, at: string): Row => ({
  ...{ id, repo, ...ask, on_call, at, state: "waiting", ended: null, note: null },
  ...{ says: "", learned: "", page: false, seen: false, slept: false },
  ...{ tries: 0, cuts: 0, misses: 0, later: null, ...ENDED, owner_pid: 0, owner_started: "" },
});

const ANOTHER = "another of your repos";

export class Rough extends ByItself {
  readonly #deps: RoughDeps;
  readonly #limits: typeof ROUGH_LIMITS;
  readonly #home: string;
  readonly #callFile: CallFile;
  /** When it last looked, to see that this Mac slept. */
  #looked = 0;
  /** What calls about other repos asked for, by those repos: it waits until iStack is on that one. */
  #elsewhere: string[] = [];
  /** Whether a repo is another of the user's, by the settings; every one but its own while those can't be read. */
  #another: (repo: string) => boolean = () => false;

  constructor(deps: RoughDeps) {
    super(deps);
    this.#deps = deps;
    this.#limits = deps.limits ?? ROUGH_LIMITS;
    this.#home = roughHome(deps.settingsFile);
    this.#callFile = new CallFile(callFile("rough.md", deps));
  }

  #put = (store: TicketStore, row: Row) => store.putRough(row, this.now().toISOString());

  /** One look: whether the Mac slept, what an engine that died left, what was asked, and the next one. */
  protected async round(): Promise<void> {
    this.#noteSleep();
    await this.#recover(); // first: what is asked of one an engine died at is then said of what it is now
    this.#elsewhere = [];
    this.#another = await this.#others();
    const held = await this.#deps.holds?.(); // what is asked meanwhile stays where the call left it
    if (!held) await takeAsked(askedFolder(this.#deps.settingsFile), (one) => this.#take(one));
    this.#endStopped();
    if (!held) await this.#next();
    await this.#callFile.write(forCall(this.#deps.repo, this.#lately(), this.#leftNote()));
  }

  async #others(): Promise<(repo: string) => boolean> {
    const { settingsFile, repo, own = repo } = this.#deps;
    const known = await readRepos(settingsFile, own).catch(() => null);
    const all = known && [known.own, ...known.others.map((one) => one.repo)];
    return (one) => !sameRepo(one, repo) && (!all || all.some((other) => sameRepo(other, one)));
  }

  /** Marks what is under way when no look came for a while: this Mac slept, and what he did may break. */
  #noteSleep(): void {
    const [was, now] = [this.#looked, this.now().getTime()];
    this.#looked = now;
    if (!was || now - was < SLEPT_MS || !this.running.size) return;
    this.transact((store) => {
      for (const row of store.roughs(this.#deps.repo))
        if (this.running.has(row.work ?? "")) this.#put(store, { ...row, slept: true });
    });
  }

  /** Has one made for Alfred's typed request; its id, by which its ticket names it, or null for no ask. */
  askFor(raw: RoughAsk): string | null {
    const ask = askOf({ ...raw });
    if (!ask) return null;
    const id = `rough-${randomUUID().slice(0, 8)}`;
    this.#add(asked(id, this.#deps.repo, ask, false, this.now().toISOString()));
    return id;
  }

  /** Those of these ids the user hasn't let go. */
  of = (ids: string[]): Row[] =>
    inStore(this.#deps.storeFile, (store) => ids.flatMap((id) => store.rough(id) ?? [])).filter(
      ({ state }) => state !== "stopped",
    );

  #add(row: Row): void {
    this.transact((store) => store.addRough(row, row.at));
  }

  /**
   * Whether an ask is for the repo this engine is on, by what is there of that name or, when that is
   * nothing yet, by the copy the call was in: one that is a copy of another of the user's repos too is not
   * taken for ours. One that names no repo, as one that couldn't be read, is iStack's own to take.
   */
  #isOurs({ id, repos, does }: Asked): boolean {
    const row = inStore(this.#deps.storeFile, (store) => store.rough(id));
    if (row) return row.repo === this.#deps.repo;
    const { repo, own = repo } = this.#deps;
    if (!repos.length) return sameRepo(repo, own);
    const another = repos.some(this.#another);
    if (!another && repos.some((one) => sameRepo(one, repo))) return true;
    // This is told on calls about our repo, which may be a public one: no name of the user's others.
    if (does === "make") this.#elsewhere.push(another ? ANOTHER : (repos[0] as string));
    return false;
  }

  /** Why what a call asked for isn't here, a sentence; null when there is no such. */
  #leftNote(): string | null {
    const repos = [...new Set(this.#elsewhere)].join(", ");
    if (!repos) return null;
    return `What a call asked for waits until iStack is on its repo: it is for ${repos}, and iStack is on ${this.#deps.repo}.`;
  }

  /** Does what a call asked; false when it isn't this engine's to do, and is to stay. */
  #take(one: Asked): boolean {
    if (!this.#isOurs(one)) return false;
    this.#took(one);
    return true;
  }

  #took(one: Asked): void {
    const at = this.now().toISOString();
    const { id } = one;
    if (one.does === "make") {
      this.#add(asked(id, this.#deps.repo, one.ask, true, at));
      return;
    }
    if (one.does !== "unread") {
      this.#say(id, one.does);
      return;
    }
    const lost = { kind: "sketch", title: "Something asked for on a call", ask: "" } as const;
    const why = "What was asked for couldn't be read. Ask Alfred for it again.";
    this.#add({
      ...asked(id, this.#deps.repo, lost, true, at),
      state: "failed",
      note: why,
      ended: at,
    });
  }

  /** All the user hasn't let go, but for what they heard of a while ago. */
  #lately(): Row[] {
    const from = new Date(this.now().getTime() - HEARD_MS).toISOString();
    return inStore(this.#deps.storeFile, (store) => store.roughs(this.#deps.repo)).filter(
      ({ state, seen, ended }) => state !== "stopped" && !(seen && (ended ?? "") < from),
    );
  }

  look(): RoughView {
    return {
      ...{ repo: this.#deps.repo, left: this.#leftNote() },
      rough: this.#lately()
        .filter(({ seen }) => !seen)
        .map((row): RoughWork => {
          const { id, kind, title, says, note, page, on_call, at } = row;
          const state = row.state as RoughState;
          const said = state === "done" ? says : null;
          return { id, kind, title, state, says: said, note, page, on_call, at };
        }),
    };
  }

  /** Ends the work of an engine that is gone, or that this one couldn't write the end of. */
  async #recover(): Promise<void> {
    const all = inStore(this.#deps.storeFile, (store) => store.roughs(this.#deps.repo));
    for await (const left of leftBehind(all, this.running, await this.#deps.owner())) {
      await removeAll(claudeTemp(left.work as string), CLAUDE_TEMP);
      this.transact((store) => store.endAlfredRuns(spendOf(left), this.now().toISOString()));
      this.#settle(left, (now) => this.#cut(now, CLOSED));
    }
  }

  /** Ends the work this engine is at on one that was stopped where it couldn't be reached from. */
  #endStopped(): void {
    if (!this.running.size) return;
    const all = inStore(this.#deps.storeFile, (store) => store.roughs(this.#deps.repo));
    for (const { state, work } of all)
      if (state === "stopped") this.running.get(work ?? "")?.abort.abort();
  }

  /** What one cut off becomes: made again by itself the first time, as it can't be gone on with. */
  #cut({ cuts }: Row, why: string): Partial<Row> {
    if (cuts + 1 < MOST.cuts)
      return { state: "waiting", cuts: cuts + 1, note: `${why}, so he starts it again.` };
    return this.#failed(`${why}, and it was cut off once before. Try it again, or let it go.`);
  }

  #failed = (note: string): Partial<Row> => ({
    ...{ state: "failed", note, ended: this.now().toISOString() },
  });

  /** Makes the next one, unless one is being made. */
  async #next(): Promise<void> {
    const { repo } = this.#deps;
    const due = (all: Row[]) => {
      const now = this.now().toISOString();
      if (all.some(({ state }) => state === "building")) return undefined;
      return all.find(({ state, later }) => state === "waiting" && (later ?? "") <= now);
    };
    if (!inStore(this.#deps.storeFile, (store) => due(store.roughs(repo)))) return;
    const day = await startLimits(this.#deps);
    const [owner, dir, work] = [await this.#deps.owner(), await newFolder(), randomUUID()];
    if (this.closing.signal.aborted) return;
    const claimed = this.transact((store) => {
      const next = due(store.roughs(repo));
      if (!next || !this.#affords(store, next, day)) return null;
      const by = { owner_pid: owner.pid, owner_started: owner.started ?? "" };
      const now = { state: "building", note: null, later: null, slept: false } as const;
      const row: Row = { ...next, ...now, ...ENDED, ...by, work, dir, tries: next.tries + 1 };
      this.#put(store, row);
      return row;
    });
    if (!claimed) return;
    this.begin(work, this.#limits.ms, async (signal) => {
      this.#settle(claimed, await this.#make(claimed, signal));
      await this.#tidy(claimed);
    });
  }

  /** Whether one can be made now; if not, its row says what it waits for, or that it can't be made. */
  #affords(store: TicketStore, next: Row, day: StartLimits): boolean {
    if (!this.#deps.sandbox) {
      this.#put(store, { ...next, ...this.#failed(NO_SANDBOX) });
      return false;
    }
    const over = moneyLimit(store, this.#limits.usd, day, this.now());
    if (!over) return true;
    const { why, room } = moneyWords(over);
    if (room === "never") {
      this.#put(store, { ...next, ...this.#failed(`It can't be made: ${why}.`) });
      return false;
    }
    const when = room === "tomorrow" ? "tomorrow" : "when there is room, or tomorrow";
    const note = `Alfred makes it ${when}: ${why}.`;
    if (next.note !== note) this.#put(store, { ...next, note });
    return false;
  }

  /** Ends a piece of work as `how` says, unless it has moved on without it or the user stopped it. */
  #settle(was: Row, how: End): void {
    this.transact((store) => {
      const now = store.rough(was.id);
      if (now?.work !== was.work) return;
      const change = now.state === "stopped" ? {} : how(now, store);
      this.#put(store, { ...now, ...ENDED, ...change });
    });
  }

  /** Keeps nothing of one the user let go while its files were being kept. */
  async #tidy({ id }: Row): Promise<void> {
    const now = inStore(this.#deps.storeFile, (store) => store.rough(id));
    if (now?.state !== "done") await letGo(this.#home, id);
  }

  async #make(row: Row, signal: AbortSignal): Promise<End> {
    const { repo, own = repo, settingsFile, command, engineFiles } = this.#deps;
    const { url = `https://github.com/${repo}.git` } = this.#deps;
    const over = "it cost more than one rough version may.";
    const purse = { key: spendOf(row), usd: this.#limits.usd, over };
    const paid = payFrom(this.#deps, purse, signal, this.now);
    const note = (change: (now: Row) => Partial<Row>) =>
      this.transact((store) => {
        const now = store.rough(row.id);
        if (now?.work === row.work) this.#put(store, { ...now, ...change(now) });
      });
    try {
      const terms = await roleTerms("rough", this.#deps);
      const shut = await othersTemps(() => readRepos(settingsFile, own));
      const made = await inFolder(this.#deps, { dir: row.dir as string, signal, note }, (run) =>
        make(row, { url, command, engineFiles, shut, terms, paid }, run),
      );
      await keepFiles(this.#home, row, made.files);
      return () => this.#made(made);
    } catch (error) {
      this.#noteSleep(); // it may be the first thing that happens after one
      return (now, store) => this.#unmade(now, store, error, signal);
    }
  }

  #made = ({ says, learned, page }: Made): Partial<Row> => ({
    ...{ state: "done", says, learned, page, note: null, ended: this.now().toISOString() },
  });

  /** Why there is nothing. What was cut off or cost nothing is tried again by itself, for a while. */
  #unmade(now: Row, store: TicketStore, error: unknown, signal: AbortSignal): Partial<Row> {
    if (this.closing.signal.aborted) return this.#cut(now, CLOSED);
    if (now.slept) return this.#cut(now, SLEPT);
    const { ms } = this.#limits;
    const why = signal.aborted
      ? `it took longer than the ${Math.round(ms / 60_000)} minutes it may.`
      : wordsOf(error).replace(/ (?:Try again|Say it another way)\.$/, "");
    const note = `Alfred couldn't finish it: ${why}`;
    const free = store.alfredSpend(spendOf(now)).charged === 0;
    if (!free || now.misses + 1 >= MOST.misses) return this.#failed(note);
    const later = new Date(this.now().getTime() + RETRY_MS).toISOString();
    const again = `${note} iStack tries again by itself.`;
    return { state: "waiting", later, misses: now.misses + 1, note: again };
  }

  /** Does what the user says of one, if that still means anything; false when there is none of that id. */
  #say(id: string, says: RoughSays): boolean {
    const row = this.transact((store) => {
      const now = store.rough(id);
      if (!now || now.repo !== this.#deps.repo) return null;
      const change = CHANGES[says](now);
      if (change) this.#put(store, { ...now, ...change });
      return now;
    });
    if (row && says === "stop") this.running.get(row.work ?? "")?.abort.abort();
    return row !== null;
  }

  /** The same from the window. */
  say(says: RoughSays, { id }: Body): RoughView {
    if (typeof id !== "string" || !this.#say(id, says)) throw new Refusal(404, NONE);
    return this.look();
  }

  /** Where the page of one is, for the app to show. */
  open({ id }: Body): { path: string } {
    const row = inStore(this.#deps.storeFile, (store) => store.rough(String(id)));
    if (row?.repo !== this.#deps.repo) throw new Refusal(404, NONE);
    if (!row.page || row.state !== "done") throw new Refusal(409, "it has no page to open");
    return { path: pageOf(this.#home, row.id) };
  }
}

const NONE = "there is no such rough version";

/** What each thing the user says makes of a row; null when it means nothing any more. */
const CHANGES: Record<RoughSays, (now: Row) => Partial<Row> | null> = {
  seen: (now) => (isOver(now) ? { seen: true } : null),
  // One that is done stays, as a ticket may name it. One being made keeps what says who is at it until
  // that has ended, so whichever engine it is, or the next one, can end it.
  stop: ({ state }) => (state === "done" ? { seen: true } : { state: "stopped" }),
  again: ({ state }) =>
    state === "failed"
      ? { state: "waiting", note: null, later: null, ended: null, seen: false, cuts: 0, misses: 0 }
      : null,
};
