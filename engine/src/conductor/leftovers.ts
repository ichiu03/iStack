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
import type { Attempt, CleanedLeftovers, LeftoverItem, Leftovers, Simulator } from "../api.ts";
import { plain } from "../review/plain.ts";
import { deadTries, removeTry } from "../try/owner.ts";
import { claudeTemp } from "./claude-worker.ts";
import { type Place, remove, removeCopy } from "./delete.ts";
import { CLAUDE_TEMP, mirrorOf, runsDirOf } from "./isolation.ts";
import type { Runner } from "./run.ts";
import { inStore } from "./store.ts";
import { type CopyFound, copiesIn, isThere, runsInMirror, runsWithFiles } from "./traces.ts";

export interface LeftoversDeps {
  /** Its store, folders and gh say what there is. */
  runner: Runner;
  /** The system's temp folder, unless a test says. */
  temp?: string;
  /** Where Claude Code's temp folders of unknown runs are looked for: `/tmp`, unless a test says. */
  shared?: string;
  /** What `xcrun simctl list devices --json` prints; only a Mac has it. */
  simctl?: () => Promise<string>;
}

/** Of what iStack doesn't know to be over, only what is this old is an old leftover. */
export const OLD_MS = 24 * 60 * 60_000;

/** Temp folders of reviews and checks, as `mkdtemp` names them. Never the pages of a try, which stay. */
const TEMP = /^istack-(?:review|reviewer|done-check)-\w{6}$/;
/** Temp files beside a run's log; the rest there is its record. */
const RUN_TEMP = /\.(?:tmp|playbooks)$/;

/** Something of iStack's that may be deleted, and how. */
interface Candidate {
  path: string;
  what: string;
  /** What it holds that is nowhere else, or null (Runner.holds); left out for what never does. */
  holds?: () => Promise<string | null>;
  delete: () => Promise<void>;
}

const ofRun = ({ number, attempt }: { number: number; attempt: number }) =>
  `Ticket #${number}, try ${attempt}`;

const isOld = async (path: string, now: Date) => {
  const { mtimeMs } = await stat(path);
  return now.getTime() - mtimeMs > OLD_MS;
};

const temp = (path: string, whose: string, place: Place): Candidate => ({
  ...{ path, what: `${whose}: temp files`, delete: () => remove(path, place) },
});

/** What is in a shared folder under a name of iStack's. */
const matching = async ({ in: folder, named }: Place) =>
  (await readdir(folder)).filter((name) => named?.test(name)).map((name) => join(folder, name));

/** What there is, from one look at iStack's folders. Nothing of a run that is going on is in it. */
class Scan {
  readonly #deps: LeftoversDeps;
  readonly #attempts: Attempt[];
  readonly #now: Date;

  constructor(deps: LeftoversDeps) {
    const { runner } = deps;
    this.#deps = deps;
    this.#now = runner.now();
    this.#attempts = inStore(runner.deps.storeFile, (store) =>
      store.tickets().flatMap(({ repo, number }) => store.attempts(repo, number)),
    );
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
    return this.#attempts.find(its);
  }

  async #copy({ path, run, gone }: CopyFound): Promise<Candidate[]> {
    const place: Place = { in: this.#places.workDir };
    if (!run) return []; // not a name iStack gives
    const about = { path, delete: () => remove(path, place) };
    if (gone) return [{ ...about, what: `${ofRun(run)}: what is left of its copy` }];
    const known = this.#run(run);
    if (!(await this.#isOver(known, path))) return [];
    const { runner } = this.#deps;
    const copy = known ?? ({ ...run, worktree: path } as Attempt);
    return [
      {
        path,
        what: `${ofRun(run)}: its copy of the project`,
        holds: () => runner.holds(copy, true),
        async delete() {
          await removeCopy(path, place);
          inStore(runner.deps.storeFile, (store) => store.dropCopy(run));
        },
      },
    ];
  }

  /** Temp files beside the logs of runs that are over. */
  async #runTemps(): Promise<Candidate[]> {
    const place = { in: runsDirOf(this.#places) };
    const found: Candidate[] = [];
    for (const { path, ...run } of await runsWithFiles(this.#places)) {
      if (!RUN_TEMP.test(path) || !(await this.#isOver(this.#run(run), path))) continue;
      found.push(temp(path, ofRun(run), place));
    }
    return found;
  }

  /** Claude Code's temp folders of runs that are over, and old ones that nobody knows. */
  async #claudeTemps(): Promise<Candidate[]> {
    const found: Candidate[] = [];
    const known = new Set(this.#attempts.map(({ session }) => basename(claudeTemp(session))));
    for (const run of this.#attempts) {
      const path = claudeTemp(run.session);
      if (run.ended_at !== null && (await isThere(path)))
        found.push(temp(path, ofRun(run), CLAUDE_TEMP));
    }
    const place = { ...CLAUDE_TEMP, in: this.#deps.shared ?? CLAUDE_TEMP.in };
    for (const path of await matching(place)) {
      if (known.has(basename(path)) || !(await this.#isOver(undefined, path))) continue;
      found.push(temp(path, "An agent", place));
    }
    return found;
  }

  /** Temp folders of reviews and checks that were stopped. */
  async #reviewTemps(): Promise<Candidate[]> {
    const place = { in: this.#temp, named: TEMP };
    const found: Candidate[] = [];
    for (const path of await matching(place)) {
      if (await this.#isOver(undefined, path)) found.push(temp(path, "A review", place));
    }
    return found;
  }

  /** What a run's work was checked in before it was saved (saveWork), when its engine was stopped. */
  async #quarantines(): Promise<Candidate[]> {
    const { env } = this.#deps.runner.deps;
    const found: Candidate[] = [];
    for (const repo of new Set(this.#attempts.map((one) => one.repo))) {
      const mirror = mirrorOf(this.#places, repo);
      for (const { quarantine, ...run } of await runsInMirror(this.#places, repo, env)) {
        if (!quarantine || !(await this.#isOver(this.#run(run), quarantine))) continue;
        found.push(temp(quarantine, ofRun(run), { in: mirror }));
      }
    }
    return found;
  }

  async candidates(): Promise<Candidate[]> {
    const copies = await copiesIn(this.#places);
    const tries = (await deadTries(this.#now, this.#temp)).map((path) => ({
      ...{ path, what: "A copy to try a pull request in" },
      delete: () => removeTry(path, this.#temp),
    }));
    return [
      ...(await Promise.all(copies.map((copy) => this.#copy(copy)))).flat(),
      ...(await this.#runTemps()),
      ...(await this.#claudeTemps()),
      ...(await this.#reviewTemps()),
      ...(await this.#quarantines()),
      ...tries,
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

/**
 * One thing as the user sees it. Its id is of all that decides on it, so a yes to what was shown is no
 * yes to what it has become since.
 */
async function itemOf({ path, what, holds }: Candidate): Promise<LeftoverItem> {
  const found = await (holds?.() ?? Promise.resolve(null)).then(
    (has) => ({ state: has === null ? ("clean" as const) : ("unsaved" as const), holds: has }),
    () => ({ state: "unknown" as const, holds: null }),
  );
  const id = createHash("sha256")
    .update(JSON.stringify([path, found]))
    .digest("hex")
    .slice(0, 16);
  return { id, path, what, ...found, kb: await sizeOf(path) };
}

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
      await one.delete();
      gone.push(item);
    } catch (error) {
      failed.push((error as Error).message);
    }
  }
  const freed_kb = gone.reduce((sum, { kb }) => sum + kb, 0);
  return { deleted: gone.length, freed_kb, failed, now: await findLeftovers(deps) };
}
