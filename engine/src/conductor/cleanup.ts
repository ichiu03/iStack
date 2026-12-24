// The watch that keeps this Mac clear of what iStack made for its tickets. Of a ticket that is over,
// everything goes by itself; of any ticket, the copies of its ended runs do. A copy that holds something
// nowhere else stays, and is a question on its ticket (left_copies) until the user answers it. What is
// left is read from the folders each time, so whatever an engine that was stopped half way left goes
// too, and a second engine doing the same does no harm. See docs/architecture.md, "Cleaning up".
import { readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Attempt, Ticket, TicketKey } from "../api.ts";
import { forRepo } from "../gh.ts";
import { deadTries, removeTry } from "../try/owner.ts";
import { claudeTemp } from "./claude-worker.ts";
import type { KeptCopy } from "./cleanup-rows.ts";
import { remove, removeCopy } from "./delete.ts";
import { lastTry } from "./last-try.ts";
import type { Runner } from "./run.ts";
import { inStore, type TicketStore } from "./store.ts";
import { UNRESOLVABLE } from "./sync.ts";
import {
  type CopyFound,
  copiesIn,
  isThere,
  removeTraces,
  runsInMirror,
  runsWithFiles,
} from "./traces.ts";
import { CHECKING } from "./unsaved.ts";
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
/** An issue closed this long ago isn't one closed by mistake, or for a moment. */
export const CLOSED_MS = 24 * 60 * 60_000;
/** A check's throwaway repo this old is no longer used. */
const CHECKING_MS = 60 * 60_000;

const ticketOf = ({ repo, number }: TicketKey): TicketKey => ({ repo, number });
const idOf = ({ repo, number }: TicketKey) => `${repo}#${number}`;

/** Why not all of a ticket's leftovers went, for the user. */
const failureWords = ([first, ...more]: string[]) =>
  `${first}${more.length ? `, and ${more.length} more` : ""}`;

/**
 * The ticket when it is over and nothing of it is going on, as far as the store knows: its PR has merged, or
 * its issue is closed or deleted with no PR of its own in review. One that lost its label isn't over.
 */
function isDone(store: TicketStore, { repo, number }: TicketKey): Ticket | null {
  const ticket = store.ticket(repo, number);
  if (!ticket) return null;
  const { state, github } = ticket;
  const shut = github === "closed" || github === "gone";
  if (state !== "merged" && (!shut || state === "running" || state === "in_review")) return null;
  const its = (one: TicketKey) => one.repo === repo && one.number === number;
  return store.openAttempts().some(its) || store.openReviews().some(its) ? null : ticket;
}

/** What one look found of a ticket. */
interface Found extends TicketKey {
  copies: CopyFound[];
  /** Its runs' files beside their logs. */
  files: string[];
  /** Something of it is in the mirror. */
  mirrored: boolean;
}

export class Cleanups {
  readonly #deps: CleanupsDeps;
  readonly #stop = new AbortController();
  /** When a ticket, or a try-it copy, is due again after a delete failed, and the answers as they were then. */
  readonly #later = new Map<string, { at: number; answers: string }>();
  /** When a copy that couldn't be checked is due again. */
  readonly #unchecked = new Map<string, number>();
  /** The copies looked at again since their ticket was over: what they hold may be on GitHub by now. */
  readonly #again = new Set<string>();
  /** What GitHub said of a closed issue: whether it is closed for good, and when it was asked. */
  readonly #closed = new Map<string, { at: number; forGood: boolean }>();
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
    await this.#part("try-it copies", async () => {
      const { temp = tmpdir() } = this.#deps;
      for (const dir of await deadTries(this.#deps.runner.now(), temp)) {
        await this.#part(dir, () => this.#try(dir, temp));
      }
    });
  }

  /** Deletes the copy of a try whose command is gone; one that can't go is tried again an hour later. */
  async #try(dir: string, temp: string): Promise<void> {
    if ((this.#later.get(dir)?.at ?? 0) > this.#now) return;
    this.#later.set(dir, { at: this.#now + AGAIN_MS, answers: "" });
    const left = await removeTry(dir, temp);
    if (left) throw new Error(left);
    this.#later.delete(dir);
  }

  /** What is on this Mac of each ticket, and the tickets the store still says something of. */
  async #found(): Promise<Found[]> {
    const all = new Map<string, Found>();
    const of = (ticket: TicketKey): Found => {
      const one = all.get(idOf(ticket)) ?? {
        ...{ ...ticketOf(ticket), copies: [], files: [], mirrored: false },
      };
      all.set(idOf(ticket), one);
      return one;
    };
    const { rows, repos } = this.#store((store) => ({
      rows: [...store.allKeptCopies(), ...store.cleanupFailures()],
      repos: new Set(store.tickets().map(({ repo }) => repo)),
    }));
    for (const row of rows) of(row);
    for (const copy of await copiesIn(this.#places)) if (copy.run) of(copy.run).copies.push(copy);
    for (const run of await runsWithFiles(this.#places)) of(run).files.push(run.path);
    for (const repo of repos) {
      for (const run of await runsInMirror(this.#places, repo, this.#deps.runner.deps.env))
        of(run).mirrored = true;
    }
    return [...all.values()];
  }

  async #ticket(found: Found): Promise<void> {
    const id = idOf(found);
    const answers = JSON.stringify(this.#store((store) => store.keptCopies(found)));
    const later = this.#later.get(id);
    if (later && later.at > this.#now && later.answers === answers) return;
    this.#later.delete(id);
    const over = await this.#isOver(found);
    const failed: string[] = [];
    for (const copy of found.copies) {
      await this.#copy(copy, over).catch((error: Error) => failed.push(error.message));
    }
    await this.#dropGone(found);
    if (over) failed.push(...(await this.#traces(found)));
    this.#note(found, failed);
    if (failed.length) this.#later.set(id, { at: this.#now + AGAIN_MS, answers });
  }

  /** Tells the user on the ticket what couldn't be deleted, or that all has gone since. */
  #note(ticket: TicketKey, failed: string[]): void {
    const why = failed.length ? failureWords(failed) : null;
    this.#store((store) => {
      if ((store.cleanupFailure(ticket) ?? null) === why) return;
      if (store.ticket(ticket.repo, ticket.number)) store.setCleanupFailure(ticket, why);
    });
  }

  /** Whether a ticket is over for good. A closed issue may only just have been closed: GitHub is asked. */
  async #isOver(key: TicketKey): Promise<boolean> {
    const ticket = this.#store((store) => isDone(store, key));
    if (!ticket) return false;
    if (ticket.state === "merged") return true;
    const known = this.#closed.get(idOf(key));
    if (known && known.at + AGAIN_MS > this.#now) return known.forGood;
    const forGood = await this.#closedForGood(key).catch(() => false); // GitHub can't be reached
    this.#closed.set(idOf(key), { at: this.#now, forGood });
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

  /** The run a copy is of, once it has ended, with what the user was asked about it; else null. */
  #ended({ path, run }: CopyFound): { attempt: Attempt; kept?: KeptCopy } | null {
    if (!run) return null;
    return this.#store((store) => {
      const its = (one: { attempt: number }) => one.attempt === run.attempt;
      const attempt = store.attempts(run.repo, run.number).find(its);
      if (!attempt?.ended_at || attempt.worktree !== path) return null;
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
    const what = await this.#holds(attempt, over || !!kept);
    if (over) this.#again.add(path);
    if (what === undefined) return;
    const givenUp = kept?.choice === "delete" && kept.what === what;
    if (what !== null && !givenUp) {
      this.#store((store) => store.askAboutCopy(attempt, what));
      return;
    }
    await removeCopy(path, place);
    this.#store((store) => store.dropCopy(attempt));
  }

  /** Whether to look at a copy now: not at one the user keeps, nor again and again at one they were asked about. */
  #isDue(path: string, kept: KeptCopy | undefined, over: boolean): boolean {
    if ((this.#unchecked.get(path) ?? 0) > this.#now) return false;
    if (kept?.choice === "keep") return false;
    return !kept || kept.choice === "delete" || (over && !this.#again.has(path));
  }

  /**
   * What a run's copy holds that isn't on GitHub; null when nothing, or while its ticket isn't over
   * (`alone` false) when it is saved in the mirror; undefined when that can't be told now.
   */
  async #holds(attempt: Attempt, alone: boolean): Promise<string | null | undefined> {
    const { runner } = this.#deps;
    try {
      this.#unchecked.delete(attempt.worktree);
      return await runner.holds(attempt, alone);
    } catch (error) {
      this.#unchecked.set(attempt.worktree, this.#now + RECHECK_MS);
      console.error(
        `istack engine: couldn't check ${attempt.worktree}, so it stays: ${(error as Error).message}`,
      );
      return undefined;
    }
  }

  /** Forgets the questions about copies that have gone, by hand too. */
  async #dropGone(ticket: TicketKey): Promise<void> {
    const { runs, kept } = this.#store((store) => ({
      runs: store.attempts(ticket.repo, ticket.number),
      kept: store.keptCopies(ticket),
    }));
    for (const { attempt } of kept) {
      const run = runs.find((one) => one.attempt === attempt);
      if (run && !(await isThere(run.worktree))) this.#store((store) => store.dropCopy(run));
    }
  }

  /** Deletes all else of a ticket that is over; answers what couldn't be. */
  async #traces(found: Found): Promise<string[]> {
    const { runs, shown } = this.#store((store) => {
      const ticket = store.routedTicket(found.repo, found.number);
      return {
        runs: store.attempts(found.repo, found.number),
        shown: ticket && lastTry(store, ticket).last_try?.log,
      };
    });
    const temps = await Promise.all(runs.map(({ session }) => isThere(claudeTemp(session))));
    const left = found.mirrored || temps.includes(true) || found.files.some((one) => one !== shown);
    if (!left) return [];
    // The store has the last word, in one step with forgetting the saved work: a run that starts from here
    // on is given none of it, and none of its own files are among these runs'.
    const still = this.#store((store) =>
      store.transaction(() => {
        if (!isDone(store, found)) return false;
        store.dropSavedWork(found);
        return true;
      }),
    );
    if (!still) return [];
    return removeTraces(this.#places, runs, shown, this.#deps.runner.deps.env);
  }

  /** Deletes the throwaway repos of checks that an engine was stopped in. */
  async #checks(): Promise<void> {
    const { mirrorsDir } = this.#places;
    const names = (await readdir(mirrorsDir).catch(() => [])).filter((name) => CHECKING.test(name));
    for (const path of names.map((name) => join(mirrorsDir, name))) {
      const made = await stat(path).catch(() => null);
      if (made && Date.now() - made.mtimeMs > CHECKING_MS) await remove(path, { in: mirrorsDir });
    }
  }
}
