// "Clean up old leftovers", when the user asks: what iStack left on this Mac that the watch (cleanup.ts)
// didn't take, such as from before there was one. It goes by the steps of pstack's worktree cleanup
// (vendor/pstack, poteto-mode, worktree-cleanup.md), for iStack's own folders: list all of it with its
// size, delete what holds nothing that is nowhere else, and what does only on a yes to that one thing.
// The Mac's simulators are listed and never touched. See docs/architecture.md, "Cleaning up".
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, stat, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import type {
  Attempt,
  CleanedLeftovers,
  LeftoverItem,
  Leftovers,
  Simulator,
  TicketKey,
} from "../api.ts";
import { isOwnRepo } from "../repos.ts";
import { plain } from "../review/plain.ts";
import { deadTries, removeTry } from "../try/owner.ts";
import { isDone } from "./cleanup.ts";
import { nameOf, type Place, remove, removeIf, type Still } from "./delete.ts";
import { haltedRun } from "./pause.ts";
import type { Runner } from "./run.ts";
import { inStore } from "./store.ts";
import { type CopyFound, copiesIn, isThere } from "./traces.ts";
import { type Held, printOfAll, unseenIn } from "./unsaved.ts";

export interface LeftoversDeps {
  /** Its store, folders and gh say what there is. */
  runner: Runner;
  /** The system's temp folder, unless a test says. */
  temp?: string;
  /** What `xcrun simctl list devices --json` prints; only a Mac has it. */
  simctl?: () => Promise<string>;
}

/** Of what iStack doesn't know to be over, only what is this old is an old leftover. */
export const OLD_MS = 24 * 60 * 60_000;

/** Temp folders of reviews, checks and what a cloud run sent, as `mkdtemp` names them. Never the pages of a try, which stay. */
const TEMP = /^istack-(?:review|reviewer|done-check|sent)-\w{6}$/;
/** Try-it copies of before they said whose they are (try/owner.ts), as `mkdtemp` named them, */
const OLD_TRY = /^try-\w{6}$/;
/** and what one always had, which no other folder of that name has. */
const OF_TRY = ["clone", "app.log"];

/** Something of iStack's that may be deleted, and how. */
interface Candidate {
  path: string;
  what: string;
  /** What it holds at this path that is nowhere else, or null (Runner.holds); left out for what never does. */
  holds?: (at: string) => Promise<Held | null>;
  /** The user was asked about it, and keeps it. */
  kept?: boolean;
  /** Answers false when it stays, as it isn't `still` what the user was shown. */
  delete: (still: Still) => Promise<unknown>;
}

/** The list is of all repos at once, so what is of another than iStack's own says which. */
async function ofRun({ repo, number, attempt }: TicketKey & { attempt: number }): Promise<string> {
  const whose = (await isOwnRepo(repo)) ? "" : ` of ${repo}`;
  return `Ticket #${number}${whose}, try ${attempt}`;
}

const isOld = async (path: string, now: Date) => {
  const { mtimeMs } = await stat(path);
  return now.getTime() - mtimeMs > OLD_MS;
};

/** What is in a shared folder under a name of iStack's. */
const matching = async ({ in: folder, named }: Place) =>
  (await readdir(folder))
    .filter((name) => named?.test(nameOf(name)))
    .map((name) => join(folder, name));

/** What there is, from one look at iStack's folders. Nothing of a run that is going on is in it. */
class Scan {
  readonly #deps: LeftoversDeps;
  readonly #attempts: Attempt[];
  /** Those whose work couldn't be saved yet: their copies are where it still is. */
  readonly #unsaved: Attempt[];
  /** Those that are paused, whose tickets aren't over: they go on from there. */
  readonly #paused: Attempt[];
  readonly #now: Date;

  constructor(deps: LeftoversDeps) {
    const { runner } = deps;
    this.#deps = deps;
    this.#now = runner.now();
    [this.#attempts, this.#unsaved, this.#paused] = inStore(runner.deps.storeFile, (store) => [
      store.tickets().flatMap(({ repo, number }) => store.attempts(repo, number)),
      store.keptClones(),
      store.tickets().flatMap((one) => (isDone(store, one) ? [] : (haltedRun(store, one) ?? []))),
    ]);
  }

  get #places() {
    return this.#deps.runner.deps.isolation;
  }

  get #temp() {
    return this.#deps.temp ?? tmpdir();
  }

  /** Whether something of a run may be looked at: it has ended, or nobody knows it and it is old. */
  async #isOver(run: Attempt | undefined, path: string): Promise<boolean> {
    return run ? run.ended_at !== null : isOld(path, this.#now).catch(() => false);
  }

  #run({ repo, number, attempt }: { repo: string; number: number; attempt: number }) {
    const its = (one: Attempt) =>
      one.repo === repo && one.number === number && one.attempt === attempt;
    const inUse = this.#unsaved.some(its) || this.#paused.some(its);
    return { known: this.#attempts.find(its), inUse };
  }

  async #copy({ path, run, gone, aside }: CopyFound): Promise<Candidate[]> {
    const place: Place = { in: this.#places.workDir };
    if (!run) return []; // not a name iStack gives
    const about = { path, delete: () => remove(path, place) };
    if (gone) return [{ ...about, what: `${await ofRun(run)}: what is left of its copy` }];
    const { known, inUse } = this.#run(run);
    // One that was moved out of a later run's way isn't that run's.
    if (!aside && (inUse || !(await this.#isOver(known, path)))) return [];
    const { runner } = this.#deps;
    const { storeFile } = runner.deps;
    // The store may name another folder, such as after iStack's folder was moved: only what is in the one
    // that is deleted counts, and only of that one was the user asked on the ticket.
    const its = known?.worktree === path ? known : null;
    const asked = its && inStore(storeFile, (store) => store.keptCopies(run));
    return [
      {
        path,
        what: `${await ofRun(run)}: ${aside ? "an older" : "its"} copy of the project`,
        holds: (at) => runner.holds({ ...(known ?? (run as Attempt)), worktree: at }, true),
        kept: asked?.some((one) => one.attempt === run.attempt && one.choice === "keep") ?? false,
        async delete(still) {
          if (!(await removeIf(path, place, still))) return false;
          if (its) inStore(storeFile, (store) => store.dropCopy(run));
        },
      },
    ];
  }

  /** Temp folders of reviews and checks that were stopped, and of taking in what a cloud run sent. */
  async #reviewTemps(): Promise<Candidate[]> {
    const place = { in: this.#temp, named: TEMP };
    const found: Candidate[] = [];
    for (const path of await matching(place)) {
      if (!(await this.#isOver(undefined, path))) continue;
      const whose = basename(path).startsWith("istack-sent-") ? "A run on GitHub" : "A review";
      found.push({ path, what: `${whose}: temp files`, delete: () => remove(path, place) });
    }
    return found;
  }

  /** Try-it copies of an iStack before this one. Nobody can say what became of them, so each needs a yes. */
  async #oldTries(): Promise<Candidate[]> {
    const place = { in: this.#temp, named: OLD_TRY };
    const found: Candidate[] = [];
    for (const path of await matching(place)) {
      const its = await Promise.all(OF_TRY.map((name) => isThere(join(path, name))));
      if (!its.every(Boolean) || !(await this.#isOver(undefined, path))) continue;
      found.push({
        ...{ path, what: "An old copy to try a pull request in" },
        holds: async (at) => ({
          what: "what you may have changed in it by hand",
          print: await printOfAll(at),
        }),
        delete: (still) => removeIf(path, place, still),
      });
    }
    return found;
  }

  async candidates(): Promise<Candidate[]> {
    const copies = await copiesIn(this.#places);
    const temp = this.#temp;
    const tries = (await deadTries(this.#now, temp)).map((path) => ({
      ...{ path, what: "A copy to try a pull request in" },
      async delete() {
        const left = await removeTry(path, temp);
        if (left) throw new Error(left);
      },
    }));
    return [
      ...(await Promise.all(copies.map((copy) => this.#copy(copy)))).flat(),
      ...(await this.#reviewTemps()),
      ...tries,
      ...(await this.#oldTries()),
    ];
  }
}

/** What a folder takes on the disk, as the system counts it; 0 when it can't be told. */
async function sizeOf(path: string): Promise<number> {
  const du = promisify(execFile)("/usr/bin/du", ["-sk", path], { maxBuffer: 16 * 1024 * 1024 });
  // It fails for one folder in there it can't read, with the rest counted.
  const { stdout } = await du.catch((error: { stdout?: string }) => ({ stdout: error.stdout }));
  return Number.parseInt(stdout ?? "", 10) || 0;
}

/** What a look at one thing found, `at` its path of that moment: a print of all of it when that can't be told. */
async function lookAt({ holds }: Candidate, at: string) {
  try {
    const held = (await holds?.(at)) ?? null;
    return { state: held ? ("unsaved" as const) : ("clean" as const), held };
  } catch {
    const [what, print] = [await unseenIn(at), await printOfAll(at)];
    return { state: "unknown" as const, held: what === null ? null : { what, print }, print };
  }
}

/**
 * What there is to say of one thing. The id is of all that decides on it, so a yes to what was shown is no
 * yes to what it has become since.
 */
async function judged(one: Candidate, at = one.path) {
  const looked = await lookAt(one, at);
  const state = one.kept ? ("kept" as const) : looked.state;
  const id = createHash("sha256")
    .update(JSON.stringify([one.path, state, looked]))
    .digest("hex")
    .slice(0, 16);
  return { id, state, holds: looked.held?.what ?? null };
}

/** One thing as the user sees it. */
const itemOf = async (one: Candidate): Promise<LeftoverItem> => {
  const { path, what } = one;
  return { path, what, ...(await judged(one)), kb: await sizeOf(path) };
};

const realSimctl = async () => {
  if (process.platform !== "darwin") return "{}";
  const args = ["simctl", "list", "devices", "--json"];
  const limits = { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 };
  return (await promisify(execFile)("/usr/bin/xcrun", args, limits)).stdout;
};

/** "com.apple.CoreSimulator.SimRuntime.iOS-26-1" as "iOS 26.1". */
const runtimeName = (id: string) =>
  (id.split(".").at(-1) ?? "").replace(/^([A-Za-z]+)-/, "$1 ").replaceAll("-", ".");

/** The Mac's simulators, the largest first; none when it can't say. */
async function simulators(simctl: () => Promise<string>): Promise<Simulator[]> {
  try {
    const { devices = {} } = JSON.parse(await simctl()) as {
      devices?: Record<string, { name: string; dataPathSize?: number }[]>;
    };
    const all = Object.entries(devices).flatMap(([runtime, those]) =>
      those.map(({ name, dataPathSize = 0 }) => ({
        name: plain(`${name}, ${runtimeName(runtime)}`, 80),
        kb: Math.round(dataPathSize / 1024),
      })),
    );
    return all.toSorted((a, b) => b.kb - a.kb);
  } catch {
    return []; // Xcode isn't there, or not set up
  }
}

/** What there is to clean up now, the largest first, with the room there is on the disk. */
export async function findLeftovers(deps: LeftoversDeps): Promise<Leftovers> {
  const items = [];
  for (const one of await new Scan(deps).candidates()) items.push(await itemOf(one));
  const { bavail, bsize } = await statfs(dirname(deps.runner.deps.storeFile));
  return {
    items: items.toSorted((a, b) => b.kb - a.kb),
    free_kb: Math.floor((bavail * bsize) / 1024),
    simulators: await simulators(deps.simctl ?? realSimctl),
  };
}

/**
 * Deletes of what the user was shown (`shown`, by id) what is clean, and what isn't only when it is in
 * `yes`. Each is looked at again right before: one that changed since isn't what they were shown, and
 * stays. One that can't be deleted doesn't stop the rest. Answers what went and what there is now.
 */
export async function cleanLeftovers(
  deps: LeftoversDeps,
  { shown, yes }: { shown: string[]; yes: string[] },
): Promise<CleanedLeftovers> {
  const gone: LeftoverItem[] = [];
  const failed: string[] = [];
  for (const one of await new Scan(deps).candidates()) {
    const item = await itemOf(one);
    const may = item.state === "clean" ? shown.includes(item.id) : yes.includes(item.id);
    if (!may) continue;
    try {
      const went = await one.delete(async (at) => (await judged(one, at)).id === item.id);
      if (went !== false) gone.push(item);
    } catch (error) {
      failed.push((error as Error).message);
    }
  }
  const freed_kb = gone.reduce((sum, { kb }) => sum + kb, 0);
  return { deleted: gone.length, freed_kb, failed, now: await findLeftovers(deps) };
}
