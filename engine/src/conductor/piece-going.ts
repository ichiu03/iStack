// What a run hands in as small pull requests while it works on: each file is taken in once it is whole, by
// commits checked apart from the mirror. What became of it the run hears from piece-news.ts. Nothing here opens
// or lands anything; pieces.ts does that for a run that works as for one that has ended.
// See docs/architecture.md, "Small pull requests".
import type { Attempt } from "../api.ts";
import { outbox, saidFiles } from "./claude-worker.ts";
import { isFolder } from "./delete.ts";
import {
  type Bring,
  type Clone,
  handedRef,
  PR_LIMITS,
  readOutboxFile,
  serial,
  takeApart,
} from "./isolation.ts";
import { Refused } from "./left-out.ts";
import type { NewPiece, TakenFiles } from "./piece-rows.ts";
import { checkPieces, type HandedPiece, lateIn, piecesDir, piecesIn } from "./piece-take.ts";

/** A file that wasn't taken, and why. */
export interface NotTaken {
  n: number;
  why: string;
}

const keyOf = ({ hash, written }: HandedPiece["file"]) => `${hash} ${written}`;

/** Whether it wrote that its ticket has a problem, or that all of its change is trivial: then no part goes in. */
async function saysOther(log: string): Promise<boolean> {
  const { problem, trivial } = saidFiles(log);
  const read = (path: string) => readOutboxFile(path, PR_LIMITS.body).catch(() => "unread");
  return (await Promise.all([problem, trivial].map(read))).some((text) => text?.trim());
}

/** What one run hands in while it works, looked at now and then. */
export class GoingParts {
  readonly #run: Attempt;
  /** The files as the last look read them: one that still is that isn't being written any more. */
  #seen = new Map<number, string>();
  readonly #refused = new Map<number, { key: string; why: string }>();

  readonly #isDone: boolean;

  /** `isDone`: its files are copies, of ones nobody was writing. */
  constructor(run: Attempt, isDone = false) {
    this.#run = run;
    this.#isDone = isDone;
  }

  /** The files that aren't taken as they are now, lowest first. */
  get refused(): NotTaken[] {
    const all = [...this.#refused].map(([n, { why }]) => ({ n, why }));
    return all.sort((a, b) => a.n - b.n);
  }

  /**
   * Takes in what is whole now, after `had`: answers the parts, whose commits the mirror then has. `bring` gets
   * its work when the clone doesn't have it.
   */
  async take(
    clone: Clone,
    had: TakenFiles,
    env: NodeJS.ProcessEnv,
    timeoutMs?: number,
    bring?: Bring,
  ): Promise<NewPiece[]> {
    const next = await this.#whole(clone.dir, had);
    const [first] = next;
    if (!first || (await saysOther(this.#run.log))) return [];
    let taken: NewPiece[] = [];
    const check = async (apart: Clone, made: string) => {
      const all = await checkPieces(apart, made, next, env, had);
      taken = all.filter(({ tip }) => tip !== null);
      const bad = all.findIndex(({ problem }) => problem !== undefined);
      if (bad >= 0) this.#refuse(next[bad] as HandedPiece, all[bad]?.problem);
      return taken.at(-1)?.tip ?? null;
    };
    const ref = handedRef(this.#run);
    const take = () => takeApart(clone, this.#run, ref, check, env, timeoutMs, bring);
    await serial(clone.mirror, take).catch((error: Error) => {
      const its = error instanceof Refused || /couldn't find remote ref/.test(error.message);
      if (!its) throw error; // nothing is wrong with the part: it is looked at again
      this.#refuse(first, error.message);
    });
    return taken;
  }

  #refuse({ n, file }: Pick<HandedPiece, "n" | "file">, why = "it can't be used"): void {
    this.#refused.set(n, { key: keyOf(file), why });
  }

  /** The files that are whole and new, up to the first that isn't; notes which can't be used. */
  async #whole(dir: string, had: TakenFiles): Promise<HandedPiece[]> {
    const folder = piecesDir(this.#run.log);
    const [found, late] = [await piecesIn(folder, dir, had), await lateIn(folder, had)];
    // What was read through a folder that has been swapped for a link meanwhile isn't the run's.
    const isIts = (await isFolder(outbox(this.#run.log))) && (await isFolder(folder));
    const now = new Map((isIts ? [...late, ...found] : []).map(({ n, file }) => [n, keyOf(file)]));
    const isWhole = ({ n }: { n: number }) =>
      now.has(n) && (this.#isDone || this.#seen.get(n) === now.get(n));
    for (const [n, { key }] of this.#refused) if (now.get(n) !== key) this.#refused.delete(n);
    for (const one of late.filter(isWhole)) this.#refuse(one, one.why);
    const end = found.findIndex((one) => !isWhole(one) || this.#refused.has(one.n));
    this.#seen = now;
    const next = end < 0 ? found : found.slice(0, end);
    const bad = next.findIndex(({ problem }) => problem !== undefined);
    if (bad < 0) return next;
    this.#refuse(next[bad] as HandedPiece, next[bad]?.problem);
    return next.slice(0, bad);
  }
}
