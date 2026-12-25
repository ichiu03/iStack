// What the engine takes of a run on GitHub's machines while that works: the newest of what its job sent
// (cloud-send.ts), its small pull requests by the checks one on this Mac gets (piece-going.ts), and its work
// saved for the ticket's next run. All of it is as untrusted as the file of a run that is over, and opened and
// read as that is (cloud-run.ts). Its commits go straight into the quarantine, never into the run's clone, which
// so holds nothing an engine that takes the run over would have to keep.
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Attempt } from "../api.ts";
import type { Gh } from "../gh.ts";
import { outbox, saidFiles } from "./claude-worker.ts";
import type { CloudResult, OpenedResult } from "./cloud-result.ts";
import {
  GithubError,
  readSent,
  type SeenSave,
  type Sent,
  type StartedRun,
  takeIn,
} from "./cloud-run.ts";
import { removeTemp } from "./delete.ts";
import { type Bring, type Clone, saveWork, serial } from "./isolation.ts";
import { Refused } from "./left-out.ts";
import { GoingParts } from "./piece-going.ts";
import type { TakenFiles } from "./piece-rows.ts";
import { piecesDir } from "./piece-take.ts";
import { writePrivate } from "./private-file.ts";
import type { GoingHanded, Saved } from "./worker.ts";

/** How often a look starts over when an upload took the place of what it was about to read. */
const LOOKS = 3;

/** A run that works on GitHub now, and how to ask for what it sent. */
export interface Working {
  gh: Gh;
  repo: string;
  run: StartedRun;
  attempt: number;
}

/** A save with only what is taken of it while the run works. */
export type Going = OpenedResult & SeenSave;

/** Whether that is the save `had`: a job that is run again counts its own from 1. */
const isSame = ({ save }: { save: number }, had: SeenSave | undefined, attempt: number) =>
  had?.attempt === attempt && had.save === save;

/** What a run sent so far, looked for now and then. */
export class SentSaves {
  readonly #working: () => Working | null;
  readonly #everyMs: number;
  readonly #log: (line: string) => void;
  #due: number;
  #attempt = 0;
  #sent: Sent = { read: new Set() };
  #newest?: Going;
  #looking?: Promise<void>;

  /** `working` answers null while there is nothing to look for, or no more. */
  constructor(working: () => Working | null, everyMs: number, log: (line: string) => void) {
    this.#working = working;
    this.#everyMs = everyMs;
    this.#log = log;
    this.#due = Date.now() + everyMs;
  }

  /** The newest one, after a look if one is due; whoever asks meanwhile waits for the same. */
  async newest(): Promise<Going | undefined> {
    this.#looking ??= this.#look().finally(() => {
      this.#looking = undefined;
    });
    await this.#looking;
    return this.#newest;
  }

  async #look(): Promise<void> {
    const at = this.#working();
    if (!at || Date.now() < this.#due) return;
    this.#due = Date.now() + this.#everyMs;
    const { attempt } = at;
    if (attempt !== this.#attempt) {
      this.#attempt = attempt; // whose saves are counted from 1 again
      this.#sent = { read: new Set() };
    }
    const sent = this.#sent;
    for (let looks = 1; (await this.#wasReplaced(at)) && looks < LOOKS; ) looks += 1;
    if (sent.problem) this.#log(`passed over what it sent while it works: ${sent.problem.message}`);
    sent.problem = undefined;
    const { newest } = sent;
    if (!newest || isSame(newest, this.#newest, attempt)) return;
    // What is only of use once it is over isn't kept in memory: it may be a great deal.
    this.#newest = { ...newest, attempt, conversation: "", transcript: null, evidence: null };
    sent.newest = this.#newest;
  }

  /** Reads what is there; answers whether one of it went, as when a newer took its place. */
  async #wasReplaced({ gh, repo, run, attempt }: Working): Promise<boolean> {
    const sent = this.#sent;
    return readSent(gh, repo, run, attempt, sent).then(
      () => sent.missed?.gone === true,
      (error: unknown) => {
        if (!(error instanceof GithubError)) throw error;
        return error.gone; // any other is GitHub's trouble, which whoever follows the run says
      },
    );
  }
}

/** Gets a save's commits up to `tip` into the quarantine, past the checks of a finished run's. */
const bringing =
  (attempt: Attempt, got: CloudResult, tip: string, env: NodeJS.ProcessEnv): Bring =>
  async (apart) => {
    const there = { ...apart, dir: apart.mirror, gitDir: apart.mirror };
    await takeIn(there, attempt, { ...got, tip }, env).catch((error: Error) => {
      // Whatever it was: the next one it sends, or its last file, has all of it again.
      throw new Refused(error.message);
    });
    return tip;
  };

/** The small pull requests of a save, up to the first the agent may still have been writing. */
const whole = ({ pieces, steady }: CloudResult): [string, string][] => {
  const all = Object.entries(pieces ?? {}).toSorted(([a], [b]) => Number(a) - Number(b));
  const end = all.findIndex(([n]) => !steady?.includes(Number(n)));
  return end < 0 ? all : all.slice(0, end);
};

/** Where the engine works, and how long git may take. */
interface Here {
  clone: Clone;
  env: NodeJS.ProcessEnv;
  fetchMs?: number;
}

/** Takes in the small pull requests of a save after `had`, as those of a run on this Mac. `asHere`: its words, with the paths here. */
export async function piecesSent(
  attempt: Attempt,
  got: Going,
  had: TakenFiles,
  { clone, env, fetchMs }: Here,
  asHere: (text: string) => string,
): Promise<GoingHanded> {
  const dir = await mkdtemp(join(tmpdir(), "istack-sent-"));
  try {
    const log = join(dir, "run.log");
    const { problem, trivial } = saidFiles(log);
    const files: [string, string | null | undefined][] = [
      [problem, got.ticketProblem],
      [trivial, got.trivial],
      ...whole(got).map(([n, text]): [string, string] => [join(piecesDir(log), `${n}.json`), text]),
    ];
    for (const [file, text] of files) {
      if (typeof text === "string") await writePrivate(outbox(log), file, asHere(text));
    }
    const going = new GoingParts({ ...attempt, log }, true);
    const bring = bringing(attempt, got, got.tip, env);
    const pieces = await going.take(clone, had, env, fetchMs, bring);
    return { base: clone.base, pieces, refused: going.refused };
  } finally {
    await removeTemp(dir);
  }
}

/**
 * Saves the work of a save here: what the agent had committed and, on top, what it hadn't, or its commits
 * alone when that doesn't pass. `saved` is null, and `lost` says why, when none of it can be; null when there is nothing.
 */
export async function saveSent(
  attempt: Attempt,
  got: Going,
  { clone, env, fetchMs }: Here,
): Promise<Saved | null> {
  const save = (commit: string, left: string | null) => {
    const bring = bringing(attempt, got, commit, env);
    return serial(clone.mirror, () => saveWork(clone, attempt, env, fetchMs, { left, bring }));
  };
  const all = await save(got.rest || got.tip, got.restProblem || null);
  if (all?.saved || !got.rest || got.rest === got.tip) return all;
  const commits = await save(got.tip, all?.lost ?? null);
  return commits?.saved ? commits : (all ?? commits);
}
