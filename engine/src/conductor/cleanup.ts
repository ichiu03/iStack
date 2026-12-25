// The watch that keeps this Mac clear of what iStack made for its tickets. Of a ticket that is over,
// everything goes by itself; of any ticket, the copies and temp files of its ended runs do, but for a run
// that is paused, as its next one goes on from there. A copy that
// holds something nowhere else stays, and is a question on its ticket (left_copies) until the user answers
// it, and so is the saved work of a ticket that was closed without a merge (left_saved). What is
// left is read from the folders each time, so whatever an engine that was stopped half way left goes
// too, and a second engine doing the same does no harm. See docs/architecture.md, "Cleaning up".
import { readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Attempt, Ticket, TicketKey } from "../api.ts";
import { forRepo } from "../gh.ts";
import { deadTries, removeTry } from "../try/owner.ts";
import type { KeptCopy, KeptWork } from "./cleanup-rows.ts";
import { GONE, nameOf, remove } from "./delete.ts";
import { lastTry } from "./last-try.ts";
import { haltedRun } from "./pause.ts";
import type { Runner } from "./run.ts";
import { inStore, type TicketStore } from "./store.ts";
import { UNRESOLVABLE } from "./sync.ts";
import { type CopyFound, copiesIn, isThere, pruneMirror, type Trace, tracesOf } from "./traces.ts";
import { CHECKING, type Held } from "./unsaved.ts";
import { watch } from "./watch.ts";

export interface CleanupsDeps {
  /** Its store, folders, gh and clock are the watch's too. */
  runner: Runner;
  /** How often to look; shorter in tests. */
  pollMs?: number;
  /** Where try-it copies are, when that isn't the system's temp folder. */
  temp?: string;
}

const POLL_MS = 30_000;
/** How long after a delete that failed, and after GitHub was asked about a closed issue. */
const AGAIN_MS = 60 * 60_000;
/** How long after a copy that couldn't be checked, such as while GitHub can't be reached. */
const RECHECK_MS = 10 * 60_000;
/** One that can't be checked for this long is told of on its ticket. */
const UNCHECKED_MS = 24 * 60 * 60_000;
/** An issue closed this long ago isn't one closed by mistake, or for a moment. */
export const CLOSED_MS = 24 * 60 * 60_000;
/** A check's throwaway repo this old is no longer used. */
const CHECKING_MS = 60 * 60_000;
/** Temp folders of reviews, checks and Alfred: any whose delete has begun is of no more use. */
const OWN = /^istack-[\w-]+$/;

const ticketOf = ({ repo, number }: TicketKey): TicketKey => ({ repo, number });
const idOf = ({ repo, number }: TicketKey) => `${repo}#${number}`;

/** What a ticket's saved work is called in what the watch remembers. */
const savedOf = (ticket: TicketKey) => `the saved work of ${idOf(ticket)}`;
const reposOf = (store: TicketStore) => new Set(store.tickets().map(({ repo }) => repo));

/** The user said to delete just this. */
const isGivenUp = (kept: KeptWork | undefined, held: Held) =>
  kept?.choice === "delete" && kept.print === held.print;

/** Why not all of a ticket's leftovers went, for the user. */
const failureWords = ([first, ...more]: string[]) =>
  `${first}${more.length ? `, and ${more.length} more` : ""}`;

/**
 * The ticket when it is over and nothing of it is going on, as far as the store knows: its PR has merged,
 * with nothing left that could bring it back (undo.ts), or its issue is closed or deleted with no PR of its own in review. One that lost its label isn't over.
 */
export function isDone(store: TicketStore, { repo, number }: TicketKey): Ticket | null {
  const ticket = store.ticket(repo, number);
  if (!ticket) return null;
  const { state, github } = ticket;
  const shut = github === "closed" || github === "gone";
  if (state === "merged" && store.mayComeBack({ repo, number })) return null;
  if (state !== "merged" && (!shut || state === "running" || state === "in_review")) return null;
  const its = (one: TicketKey) => one.repo === repo && one.number === number;
  return store.openAttempts().some(its) || store.openReviews().some(its) ? null : ticket;
}

/** Whether a try of the ticket has work that couldn't be saved yet: this is where it still is. */
const waitsFor = (store: TicketStore, { repo, number }: TicketKey, attempt?: number) =>
  store
    .keptClones()
    .some(
      (one) =>
        one.repo === repo &&
        one.number === number &&
        (attempt === undefined || one.attempt === attempt),
    );

/** What one look found of a ticket. */
interface Found extends TicketKey {
  copies: CopyFound[];
  /** All else its ended runs left. */
  traces: Trace[];
  /**
   * A run's work couldn't be saved yet (keptClones). Nothing of that run is in here, and none of the ticket's
   * saved work goes: the run's own is only part of it, and what it holds is told once the rest is saved.
   */
  waits: boolean;
}

/** What a look may delete of a ticket that is over, as far as the store knows. */
interface Rest {
  /** The logs, briefs and outboxes of its runs, but the log its page shows. */
  records: Trace[];
  /** Its saved work, unless the user has yet to answer, or keeps it. */
  saved: Trace[];
}

export class Cleanups {
  readonly #deps: CleanupsDeps;
  readonly #stop = new AbortController();
  /** When a ticket, or a try-it copy, is due again after a delete failed, and the answers as they were then. */
  readonly #later = new Map<string, { at: number; answers: string[] }>();
  /** When a copy that couldn't be checked is due again, and since when it can't be. */
  readonly #unchecked = new Map<string, { again: number; since: number }>();
  /** What was looked at again since its ticket was over: what it holds may be on GitHub by now. */
  readonly #again = new Set<string>();
  /** When GitHub last said that a closed issue isn't closed for good, or couldn't be asked. */
  readonly #notYet = new Map<string, number>();
  /** Said last, so that a lasting problem is logged once. */
  readonly #said = new Map<string, string>();
  #loop: Promise<void> = Promise.resolve();

  constructor(deps: CleanupsDeps) {
    this.#deps = deps;
  }

  /** Looks now, then every half minute, until `stop`. */
  start(): void {
    const { pollMs = POLL_MS } = this.#deps;
    this.#loop = watch(this.#stop.signal, pollMs, () => this.look());
  }

  /** Begins no other delete from this call on; resolves once the one it was doing has ended. */
  async stop(): Promise<void> {
    this.#stop.abort();
    await this.#loop;
  }

  get #places() {
    return this.#deps.runner.deps.isolation;
  }

  get #now() {
    return this.#deps.runner.now().getTime();
  }

  #store<T>(work: (store: TicketStore) => T): T {
    return inStore(this.#deps.runner.deps.storeFile, work);
  }

  /** Does `work`, whatever becomes of it: what fails is logged, and the rest goes on. */
  async #part(name: string, work: () => Promise<void>): Promise<void> {
    if (this.#stop.signal.aborted) return;
    try {
      await work();
      this.#said.delete(name);
    } catch (error) {
      const why = (error as Error).message;
      if (this.#said.get(name) !== why) console.error(`istack engine: cleaning up ${name}: ${why}`);
      this.#said.set(name, why);
    }
  }

  /** One look at everything. Never throws. */
  async look(): Promise<void> {
    await this.#part("tickets", async () => {
      for (const one of await this.#found()) await this.#part(idOf(one), () => this.#ticket(one));
    });
    await this.#part("half-done checks", () => this.#checks());
    const { isolation, env } = this.#deps.runner.deps;
    await this.#part("mirrors", async () => {
      for (const repo of this.#store((store) => reposOf(store)))
        await this.#part(`the mirror of ${repo}`, () => pruneMirror(isolation, repo, env));
    });
    const { temp = tmpdir() } = this.#deps;
    await this.#part("try-it copies", async () => {
      for (const dir of await deadTries(this.#deps.runner.now(), temp)) {
        await this.#part(dir, () => this.#hourly(dir, () => removeTry(dir, temp)));
      }
    });
    await this.#part("half-deleted temp folders", async () => {
      const half = (await readdir(temp)).filter(
        (name) => GONE.test(name) && OWN.test(nameOf(name)),
      );
      for (const dir of half.map((name) => join(temp, name)))
        await this.#part(dir, () => this.#hourly(dir, () => remove(dir, { in: temp, named: OWN })));
    });
  }

  /** Deletes a folder by `work`, which may answer why it couldn't; one that can't go is tried again an hour later. */
  async #hourly(dir: string, work: () => Promise<unknown>): Promise<void> {
    if ((this.#later.get(dir)?.at ?? 0) > this.#now) return;
    this.#later.set(dir, { at: this.#now + AGAIN_MS, answers: [] });
    const left = await work();
    if (left) throw new Error(String(left));
    this.#later.delete(dir);
  }

  /** What is on this Mac of each ticket, and the tickets the store still says something of. */
  async #found(): Promise<Found[]> {
    const all = new Map<string, Found>();
    const of = (ticket: TicketKey): Found => {
      const one = all.get(idOf(ticket)) ?? {
        ...ticketOf(ticket),
        copies: [],
        traces: [],
        waits: false,
      };
      all.set(idOf(ticket), one);
      return one;
    };
    const { rows, ended, kept } = this.#store((store) => ({
      rows: [...store.allKeptCopies(), ...store.allKeptSaved(), ...store.cleanupFailures()],
      ended: store
        .tickets()
        .flatMap(({ repo, number }) => store.attempts(repo, number))
        .filter(({ ended_at }) => ended_at !== null),
      kept: store.keptClones(),
    }));
    for (const row of rows) of(row);
    for (const run of kept) of(run).waits = true;
    const waits = (run: TicketKey & { attempt: number }) =>
      kept.some((one) => idOf(one) === idOf(run) && one.attempt === run.attempt);
    for (const copy of await copiesIn(this.#places)) {
      if (copy.run && (copy.aside || !waits(copy.run))) of(copy.run).copies.push(copy);
    }
    for (const one of await tracesOf(this.#places, ended, this.#deps.runner.deps.env))
      if (!waits(one.run)) of(one.run).traces.push(one);
    return [...all.values()];
  }

  async #ticket(found: Found): Promise<void> {
    const id = idOf(found);
    const answers = this.#store((store) =>
      [...store.keptCopies(found), store.keptSaved(found)]
        .filter((one) => one?.choice)
        .map((one) => JSON.stringify(one)),
    );
    const later = this.#later.get(id);
    if (later && later.at > this.#now && answers.every((one) => later.answers.includes(one)))
      return;
    this.#later.delete(id);
    const failed = await this.#clear(found);
    this.#note(found, failed);
    if (failed.length) this.#later.set(id, { at: this.#now + AGAIN_MS, answers });
  }

  /** Deletes what may go of a ticket; answers why some of it couldn't. */
  async #clear(found: Found): Promise<string[]> {
    const failed: string[] = [];
    const each = async (all: (() => Promise<void>)[]) => {
      for (const work of all) {
        await work().catch((error: Error) => void failed.push(error.message));
      }
    };
    const rest = this.#rest(found);
    const over = rest !== null && (await this.#isOver(found, rest));
    // Of a paused run nothing goes, and nothing is asked, before its ticket is over: it goes on from there.
    const paused = over ? undefined : this.#store((store) => haltedRun(store, found))?.attempt;
    const temp = found.traces.filter(({ kind, run }) => kind === "temp" && run.attempt !== paused);
    await each(temp.map((one) => one.remove));
    const copies = found.copies.filter(
      ({ run, gone, aside }) => gone || aside || run?.attempt !== paused,
    );
    await each(copies.map((copy) => () => this.#copy(copy, over)));
    await this.#dropGone(found);
    if (over && this.#store((store) => isDone(store, found)))
      await each([...rest.records.map((one) => one.remove), () => this.#saved(found, rest.saved)]);
    return failed;
  }

  /** The ticket isn't over, or not any more: its next run goes on from the saved work. */
  #goesOn(store: TicketStore, found: Found): void {
    for (const { path } of found.copies) this.#again.delete(path);
    this.#again.delete(savedOf(found));
    const kept = store.keptSaved(found);
    if (kept && kept.choice !== "keep") store.dropSavedAsk(found);
  }

  /** What may go of a ticket that is over; null when it isn't. */
  #rest(found: Found): Rest | null {
    const { repo, number, traces, waits } = found;
    const key = { repo, number };
    return this.#store((store) => {
      const ticket = isDone(store, key);
      if (!ticket) {
        this.#goesOn(store, found);
        return null;
      }
      const kept = store.keptSaved(key);
      const routed = store.routedTicket(repo, number);
      const shown = routed && lastTry(store, routed).last_try?.log;
      const gone = ticket.state === "merged" && kept?.choice !== "keep";
      const due = gone || this.#isDue(savedOf(key), kept, true);
      return {
        records: traces.filter((one) => one.kind === "record" && one.path !== shown),
        saved: traces.filter((one) => one.kind === "saved" && due && !waits),
      };
    });
  }

  /**
   * Deletes the saved work of a ticket that is over. When that is without a merge it may be the only copy,
   * so what of it isn't on GitHub is asked about first, once.
   */
  async #saved(ticket: TicketKey, saved: Trace[]): Promise<void> {
    if (!saved.length) return;
    const { state, kept } = this.#store((store) => ({
      state: store.ticket(ticket.repo, ticket.number)?.state,
      kept: store.keptSaved(ticket),
    }));
    if (state !== "merged") {
      const { runner } = this.#deps;
      const held = await this.#look(savedOf(ticket), () => runner.savedOnly(ticket));
      if (held === undefined) return;
      this.#again.add(savedOf(ticket));
      if (held && !isGivenUp(kept, held)) {
        this.#store((store) => store.askAboutSaved(ticket, held));
        return;
      }
    }
    // The store has the last word, in one step with forgetting it: a run that starts from here on is given
    // none of it.
    const still = this.#store((store) =>
      store.transaction(() => {
        if (!isDone(store, ticket) || waitsFor(store, ticket)) return false;
        store.dropSaved(ticket);
        return true;
      }),
    );
    if (!still) return;
    for (const one of saved) await one.remove();
    this.#store((store) => store.dropSavedAsk(ticket));
  }

  /** Tells the user on the ticket what couldn't be deleted, or that all has gone since. */
  #note(ticket: TicketKey, failed: string[]): void {
    const why = failed.length ? failureWords(failed) : null;
    this.#store((store) => {
      if ((store.cleanupFailure(ticket) ?? null) === why) return;
      if (store.ticket(ticket.repo, ticket.number)) store.setCleanupFailure(ticket, why);
    });
  }

  /**
   * Whether a ticket that is over in the store is so for good, when there is something to do then. A closed
   * issue may only just have been closed, or opened again since: GitHub is asked each time, right before.
   */
  async #isOver(found: Found, { records, saved }: Rest): Promise<boolean> {
    const id = idOf(found);
    const state = this.#store((store) => store.ticket(found.repo, found.number)?.state);
    if (state === "merged") return true;
    const copies = found.copies.some((copy) => {
      const ended = this.#ended(copy);
      return ended && this.#isDue(copy.path, ended.kept, true);
    });
    if (!copies && !records.length && !saved.length) return false;
    if ((this.#notYet.get(id) ?? 0) + AGAIN_MS > this.#now) return false;
    const forGood = await this.#closedForGood(found).catch(() => false); // GitHub can't be reached
    if (!forGood) this.#notYet.set(id, this.#now);
    return forGood;
  }

  async #closedForGood({ repo, number }: TicketKey): Promise<boolean> {
    const gh = forRepo(this.#deps.runner.deps.gh, repo);
    try {
      const { state, closedAt } = JSON.parse(
        await gh(["issue", "view", String(number), "--json", "state,closedAt"]),
      ) as { state: string; closedAt: string | null };
      return state === "CLOSED" && this.#now - Date.parse(closedAt ?? "") >= CLOSED_MS;
    } catch (error) {
      if (UNRESOLVABLE.test((error as Error).message)) return true; // deleted
      throw error;
    }
  }

  /** The run a copy is of, once it has ended and no work of its has yet to be saved, with what the user was asked about it; else null. */
  #ended({ path, run }: CopyFound): { attempt: Attempt; kept?: KeptCopy } | null {
    if (!run) return null;
    return this.#store((store) => {
      const its = (one: { attempt: number }) => one.attempt === run.attempt;
      const attempt = store.attempts(run.repo, run.number).find(its);
      if (!attempt?.ended_at || attempt.worktree !== path) return null;
      if (waitsFor(store, run, run.attempt)) return null;
      return { attempt, kept: store.keptCopies(run).find(its) };
    });
  }

  /** Deletes a copy that holds nothing to keep, or that the user gave up; else asks about it, once. */
  async #copy(copy: CopyFound, over: boolean): Promise<void> {
    const { path } = copy;
    const place = { in: this.#places.workDir };
    if (copy.gone) return remove(path, place);
    const { attempt, kept } = this.#ended(copy) ?? {};
    if (!attempt || !this.#isDue(path, kept, over)) return;
    const alone = !!kept || this.#savedGoes(attempt, over);
    const { runner } = this.#deps;
    if (over) this.#again.add(path);
    const held = await this.#look(path, () => runner.holds(attempt, alone));
    if (held === undefined) return;
    if (held && !isGivenUp(kept, held)) {
      this.#store((store) => store.askAboutCopy(attempt, held));
      return;
    }
    // What was saved in it since that look is a question at the next one.
    if (await runner.removeCopy(attempt, held, alone))
      this.#store((store) => store.dropCopy(attempt));
  }

  /** Whether the ticket's saved work goes in this look, so that a copy is all there is of it. */
  readonly #savedGoes = (ticket: TicketKey, over: boolean) =>
    over &&
    this.#store(
      (store) =>
        store.ticket(ticket.repo, ticket.number)?.state === "merged" ||
        store.keptSaved(ticket)?.choice === "delete",
    );

  /** Whether to look at something now: not at what the user keeps, nor again and again at what they were asked about. */
  #isDue(name: string, kept: KeptWork | undefined, over: boolean): boolean {
    if ((this.#unchecked.get(name)?.again ?? 0) > this.#now) return false;
    if (kept?.choice === "keep") return false;
    return !kept || kept.choice === "delete" || (over && !this.#again.has(name));
  }

  /** What `work` finds that is nowhere else; undefined when that can't be told now, and after a day it throws. */
  async #look(name: string, work: () => Promise<Held | null>): Promise<Held | null | undefined> {
    const said = `the check of ${name}`;
    try {
      const held = await work();
      this.#unchecked.delete(name);
      this.#said.delete(said);
      return held;
    } catch (error) {
      const why = `couldn't check ${name}, so it stays: ${(error as Error).message}`;
      const { since = this.#now } = this.#unchecked.get(name) ?? {};
      this.#unchecked.set(name, { again: this.#now + RECHECK_MS, since });
      if (!this.#said.has(said)) console.error(`istack engine: ${why}`);
      this.#said.set(said, why);
      if (this.#now - since >= UNCHECKED_MS) throw new Error(`for a day iStack ${why}`);
      return undefined;
    }
  }

  /** Forgets the questions about what has gone, by hand too. */
  async #dropGone(ticket: Found): Promise<void> {
    if (!ticket.waits && !ticket.traces.some(({ kind }) => kind === "saved"))
      this.#store((store) => store.dropSavedAsk(ticket));
    const { runs, kept } = this.#store((store) => ({
      runs: store.attempts(ticket.repo, ticket.number),
      kept: store.keptCopies(ticket),
    }));
    for (const { attempt } of kept) {
      const run = runs.find((one) => one.attempt === attempt);
      if (run && !(await isThere(run.worktree))) this.#store((store) => store.dropCopy(run));
    }
  }

  /** Deletes the throwaway repos of checks that an engine was stopped in. */
  async #checks(): Promise<void> {
    const { mirrorsDir } = this.#places;
    const names = (await readdir(mirrorsDir).catch(() => [])).filter((name) =>
      CHECKING.test(nameOf(name)),
    );
    for (const path of names.map((name) => join(mirrorsDir, name))) {
      const made = await stat(path).catch(() => null);
      if (made && Date.now() - made.mtimeMs > CHECKING_MS) await remove(path, { in: mirrorsDir });
    }
  }
}
