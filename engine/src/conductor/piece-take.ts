// What a run hands in as small pull requests: read from its outbox as anything an agent wrote, its commits
// checked in the engine's mirror as every push is, and their messages reworded always from where the run
// started, so that a piece's commit is the same one whoever asks and the next still descends from it. And the
// saved work of a ticket brought onto what landed. Nothing here asks GitHub; pieces.ts does.
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Attempt, TicketKey } from "../api.ts";
import { noComment } from "../review/markdown.ts";
import { outbox } from "./claude-worker.ts";
import { withoutMentions } from "./commit-words.ts";
import { isFolder } from "./delete.ts";
import {
  type Clone,
  checkIncoming,
  git,
  handedRef,
  hardened,
  type IsolationPlaces,
  isIn,
  mirrorOf,
  PR_LIMITS,
  readUntrusted,
  SAFE,
  savedRef,
  serial,
  takenBox,
} from "./isolation.ts";
import { Refused } from "./left-out.ts";
import type { NewPiece, TicketBranch } from "./piece-rows.ts";
import { publicText } from "./public-text.ts";
import { findSecret } from "./secrets.ts";
import type { Saved, SavePoint } from "./worker.ts";

/** Where a run's agent writes its pieces: `<n>.json` each. */
export const piecesDir = (log: string) => `${outbox(log)}/pieces`;
const FOLDER = "pieces";
const FILE = /^([1-9]\d?)\.json$/;
/** The most pieces one run may hand in, the checks each may name, and how long a check may be. */
export const PIECE_LIMITS = { pieces: 20, checks: 20, check: 500, title: 200 };

/** A piece as its agent wrote it, or why it can't be taken. */
export interface Asked extends Omit<NewPiece, "tip"> {
  commit: string;
}

const isText = (value: unknown, most: number): value is string =>
  typeof value === "string" && value.trim() !== "" && value.length <= most;

const areChecks = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= PIECE_LIMITS.checks &&
  value.every((one) => isText(one, PIECE_LIMITS.check));

/** What is wrong with a piece as it was written; null when nothing is. */
function wrongWith({ commit, title, body, checks }: Record<string, unknown>): string | null {
  if (typeof commit !== "string" || !/^[0-9a-f]{40}$/.test(commit))
    return "`commit` isn't a full commit id";
  if (!isText(title, PR_LIMITS.title)) return "it has no `title`, or one that is too long";
  if (typeof body !== "string") return "it has no `body`";
  if (!areChecks(checks)) {
    return `\`checks\` isn't a list of 1 to ${PIECE_LIMITS.checks} checks, each a sentence of at most ${PIECE_LIMITS.check} characters`;
  }
  return null;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Reads the text of the piece `n`, whose clone was `dir`: its words as they may be public. */
export function readPiece(n: number, text: string, dir: string): Asked {
  const none = { n, commit: "", title: `Small part ${n}`, body: "", checks: [] };
  let found: Record<string, unknown>;
  try {
    found = Object(JSON.parse(text));
  } catch {
    return { ...none, problem: `pieces/${n}.json isn't JSON` };
  }
  const wrong = wrongWith(found);
  if (wrong) return { ...none, problem: `pieces/${n}.json can't be used: ${wrong}` };
  const { commit, title, body, checks } = found as unknown as Asked;
  const secret = findSecret([title, body, ...checks].join("\n"));
  if (secret) return { ...none, problem: `its words hold what looks like a secret: ${secret}` };
  const words = (its: string) => noComment(publicText(its, dir)); // the engine's and the user's own come after them
  const said = (its: string) => oneLine(words(its));
  return {
    ...{ n, commit, title: said(title).slice(0, PIECE_LIMITS.title) },
    ...{ body: words(body).trim(), checks: checks.map(said) },
  };
}

/** The pieces a run that has ended left in its outbox, lowest first. */
export async function readPieces(log: string, dir: string): Promise<Asked[]> {
  const folder = join(await takenBox(log), FOLDER);
  if (!(await isFolder(folder))) return []; // a link to one is none
  const numbers = (await readdir(folder)).flatMap((name) => Number(FILE.exec(name)?.[1]) || []);
  const read = async (n: number, i: number): Promise<Asked> => {
    const none = { n, commit: "", title: `Small part ${n}`, body: "", checks: [] };
    if (i >= PIECE_LIMITS.pieces) {
      return { ...none, problem: `a run may hand in at most ${PIECE_LIMITS.pieces} pieces` };
    }
    try {
      const bytes = await readUntrusted(join(folder, `${n}.json`), PR_LIMITS.body);
      return readPiece(n, bytes?.toString("utf8") ?? "", dir);
    } catch (error) {
      return { ...none, problem: (error as Error).message };
    }
  };
  return Promise.all(numbers.sort((a, b) => a - b).map(read));
}

/**
 * The pieces with the commit each is pushed as, given the run's branch as it was snapshotted (`made`): each
 * after the one below it on that one line, and all since the run's start checked as a push is. After the
 * first that can't be taken, which `refused` hears of, none is looked at. Throws when that can't be told now, as on a full disk.
 */
export async function checkPieces(
  clone: Clone,
  made: string,
  asked: readonly Asked[],
  env: NodeJS.ProcessEnv,
  refused: (error: Refused) => Promise<void> = async () => {},
): Promise<NewPiece[]> {
  const g = (...args: string[]) => git(["-C", clone.mirror, ...SAFE, ...args], hardened(env));
  const line = await g("rev-list", `${clone.base}..${made}`);
  const since = new Set([clone.base, ...line.split("\n")]);
  const names = await clone.apart?.();
  const taken: NewPiece[] = [];
  let below = clone.base;
  let stopped = false;
  const check = async ({ commit, title, body, checks }: Asked) => {
    const named = await names?.([title, body, ...checks].join("\n"));
    if (named) throw new Refused(`its words name ${named}`);
    if (!since.has(commit)) throw new Refused("its commit isn't on the run's branch");
    // Empty when all of `below` is in `commit`; unlike a yes or no, it can't be mistaken for a git that failed.
    const missing = await g("rev-list", "--max-count=1", below, `^${commit}`);
    if (commit === below || missing.trim()) {
      throw new Refused(
        "its commit doesn't come after the piece below it, or after where the run started",
      );
    }
    await checkIncoming(clone, commit, env);
    return withoutMentions(clone, commit, env);
  };
  for (const one of asked) {
    const { commit, ...piece } = one;
    if (stopped || piece.problem !== undefined) {
      taken.push({ ...piece, tip: null });
      stopped = true;
      continue;
    }
    try {
      taken.push({ ...piece, tip: await check(one) });
      below = commit;
    } catch (error) {
      if (!(error instanceof Refused)) throw error; // nothing is wrong with the piece
      await refused(error);
      taken.push({ ...piece, tip: null, problem: error.message });
      stopped = true;
    }
  }
  return taken;
}

/** Keeps what a run handed in in the mirror until its ticket has merged. */
export async function keepHanded(clone: Clone, run: Attempt, tip: string, env: NodeJS.ProcessEnv) {
  await git(["-C", clone.mirror, ...SAFE, "update-ref", handedRef(run), tip], hardened(env));
}

/**
 * A ticket's saved work as its next run goes on from it once some of it landed: from the commit that landed,
 * and by the commits as they were pushed. What was saved has them as the agent made them, so without this
 * the run would start from before what is in, or do it twice. Null when it is that already; without a point
 * when what landed isn't part of it, so that it is only given as a tag. The ref moves first: the same again
 * after a crash in between.
 */
export async function savedOnLanded(
  places: IsolationPlaces,
  run: TicketKey & { attempt: number },
  { landed }: Pick<TicketBranch, "landed">,
  saved: Saved,
  env: NodeJS.ProcessEnv,
): Promise<Saved | null> {
  const { point } = saved;
  if (!point || point.base === landed) return null;
  const { point: _, ...tagged } = saved;
  if (point.merged) return tagged;
  const mirror = mirrorOf(places, run.repo);
  return serial(mirror, async () => {
    const at = { mirror, base: point.base };
    const g = (...args: string[]) => git(["-C", mirror, ...SAFE, ...args], hardened(env));
    const now = await withoutMentions(at, point.commit, env);
    const tip = point.tip === point.base ? point.base : await withoutMentions(at, point.tip, env);
    if (!(await isIn(g, landed, tip))) return tagged;
    await g("update-ref", savedRef(run), now);
    const moved: SavePoint = { ...point, commit: now, tip, base: landed };
    return { ...saved, saved: now, point: moved };
  });
}
