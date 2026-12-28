// What a run asks of the engine while it goes on, and gets an answer to: each ask is a file in a folder of its
// outbox, and its answer one of the same name where the run may only read.
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { isFolder } from "./delete.ts";
import { writePrivate } from "./private-file.ts";

export interface AskPlaces {
  /** The run's outbox, and the folder of the asks in it. */
  box: string;
  asks: string;
  /** Where the answers go. */
  answers: string;
  /** How often it looks for an ask. */
  lookMs: number;
  /** Does what the ask of this name says, and never throws; what it answers is kept as JSON. */
  answer(id: string): Promise<object>;
  say(line: string): void;
}

/** The most files it reads there: more than any run may ask, and a folder with more holds something else. */
const MOST_FILES = 200;

/** Answers a run's asks, one after another, from `start` until `close`. */
export class Asks {
  readonly #places: AskPlaces;
  readonly #seen = new Set<string>();
  readonly #end = new AbortController();
  #timer?: NodeJS.Timeout;
  #going: Promise<void> = Promise.resolve();
  /** Set once there was more in the folder than asks: it isn't read again. */
  #full = false;

  constructor(places: AskPlaces) {
    this.#places = places;
  }

  /** Aborted once it takes no more. */
  get signal(): AbortSignal {
    return this.#end.signal;
  }

  /** How many there were so far. */
  get count(): number {
    return this.#seen.size;
  }

  start(): void {
    if (this.signal.aborted || this.#full) return;
    this.#timer = setTimeout(() => {
      this.#going = this.#look().finally(() => this.start());
    }, this.#places.lookMs);
  }

  /** Ends what is being done, and takes no more. */
  async close(): Promise<void> {
    this.#end.abort();
    clearTimeout(this.#timer);
    await this.#going;
  }

  async #look(): Promise<void> {
    const { box, asks, answers, answer, say } = this.#places;
    // One that can't be looked at, as its agent may have shut it, holds no ask.
    for (const dir of [box, asks]) if (!(await isFolder(dir).catch(() => false))) return;
    const names = await readdir(asks).catch(() => []);
    this.#full = Math.max(names.length, this.count) > MOST_FILES;
    if (this.#full) say(`no more of its asks are read: it left over ${MOST_FILES} files there`);
    for (const file of names.sort().slice(0, MOST_FILES)) {
      const id = /^([a-z0-9-]{1,80})\.json$/.exec(file)?.[1];
      if (!id || this.#seen.has(id)) continue;
      if (this.signal.aborted) return;
      this.#seen.add(id);
      const text = JSON.stringify(await answer(id));
      // Where it can't be written, as on a full disk, this ask alone goes without one.
      await writePrivate(answers, join(answers, `${id}.json`), text).catch((error: Error) =>
        say(`couldn't leave it the answer: ${error.message}`),
      );
    }
  }
}
