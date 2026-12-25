// What a run hands in as small pull requests: read from its outbox as anything an agent wrote, its commits
// checked in the engine's mirror as every push is, and their messages reworded always from where the run
// started, so that a piece's commit is the same one whoever asks and the next still descends from it. And the
// saved work of a ticket brought onto what landed. Nothing here asks GitHub; pieces.ts does.
import { createHash } from "node:crypto";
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
  writtenAt,
} from "./isolation.ts";
import { Refused } from "./left-out.ts";
import type { NewPiece, TakenFiles, TicketBranch } from "./piece-rows.ts";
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
export interface Asked extends Omit<NewPiece, "tip" | "file"> {
  commit: string;
}
/** The same with the file it came in. */
export interface HandedPiece extends Asked {
  /** `written`: when, so that one written again with the same words is seen as new. */
  file: { hash: string; written: number };
}

const isText = (value: unknown, most: number): value is string =>
  typeof value === "string" && value.trim() !== "" && value.length <= most;

const areChecks = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= PIECE_LIMITS.checks &&
  value.every((one) => isText(one, PIECE_LIMITS.check));

/** Whether these are parts of a run, by number, each below `n`. */
const areParts = (value: unknown, n: number): value is number[] =>
  Array.isArray(value) &&
  value.length <= PIECE_LIMITS.pieces &&
  value.every((one) => Number.isInteger(one) && one > 0 && one < n);

/** What is wrong with the piece `n` as it was written; null when nothing is. */
function wrongWith(
  n: number,
  { commit, title, body, checks, rights = [] }: Record<string, unknown>,
): string | null {
  if (typeof commit !== "string" || !/^[0-9a-f]{40}$/.test(commit))
    return "`commit` isn't a full commit id";
  if (!isText(title, PR_LIMITS.title)) return "it has no `title`, or one that is too long";
  if (typeof body !== "string") return "it has no `body`";
  if (!areChecks(checks)) {
    return `\`checks\` isn't a list of 1 to ${PIECE_LIMITS.checks} checks, each a sentence of at most ${PIECE_LIMITS.check} characters`;
  }
  if (!areParts(rights, n)) return "`rights` isn't a list of the numbers of parts below it";
  return null;
}

/** The parts the whole of a run says it puts right, as its agent wrote them; none for no file. */
export function readRights(text: string | null): number[] {
  if (!text?.trim()) return [];
  let found: unknown;
  try {
    found = JSON.parse(text);
  } catch {}
  if (areParts(found, PIECE_LIMITS.pieces + 1)) return found;
  throw new Refused(`pr-rights.json isn't a list of the numbers of your parts, as [1]`);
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
  const wrong = wrongWith(n, found);
  if (wrong) return { ...none, problem: `pieces/${n}.json can't be used: ${wrong}` };
  const { commit, title, body, checks, rights } = found as unknown as Asked;
  const secret = findSecret([title, body, ...checks].join("\n"));
  if (secret) return { ...none, problem: `its words hold what looks like a secret: ${secret}` };
  const words = (its: string) => noComment(publicText(its, dir)); // the engine's and the user's own come after them
  const said = (its: string) => oneLine(words(its));
  return {
    ...{ n, commit, title: said(title).slice(0, PIECE_LIMITS.title) },
    ...{ body: words(body).trim(), checks: checks.map(said), ...(rights?.length && { rights }) },
  };
}

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");

/** The files in a run's folder of pieces, lowest first: what each says, or why that can't be read. */
async function filesIn(folder: string) {
  if (!(await isFolder(folder))) return []; // a link to one is none
  const names = await readdir(folder);
  const numbers = names.flatMap((name) => Number(FILE.exec(name)?.[1]) || []).sort((a, b) => a - b);
  const read = async (n: number) => {
    const path = join(folder, `${n}.json`);
    const got = await readUntrusted(path, PR_LIMITS.body).then(
      (bytes) => ({ text: bytes?.toString("utf8") ?? "", problem: undefined }),
      (error: Error) => ({ text: "", problem: error.message }),
    );
    return { n, ...got, file: { hash: hashOf(got.text), written: (await writtenAt(path)) ?? 0 } };
  };
  return Promise.all(numbers.map(read));
}

/** The pieces in a run's folder of them that come after `had`, those it handed in before, lowest first. */
export async function piecesIn(
  folder: string,
  dir: string,
  had: TakenFiles,
): Promise<HandedPiece[]> {
  const newest = Math.max(0, ...had.keys());
  const next = (await filesIn(folder)).filter(({ n }) => n > newest);
  return next.map(({ n, text, problem, file }, i) => {
    const none = { n, commit: "", title: `Small part ${n}`, body: "", checks: [], file };
    if (had.size + i >= PIECE_LIMITS.pieces) {
      return { ...none, problem: `a run may hand in at most ${PIECE_LIMITS.pieces} pieces` };
    }
    return problem === undefined ? { ...readPiece(n, text, dir), file } : { ...none, problem };
  });
}

/** What there is among `had` that came too late: a file written anew, or one below what was taken. */
export async function lateIn(folder: string, had: TakenFiles) {
  const newest = Math.max(0, ...had.keys());
  return (await filesIn(folder)).flatMap(({ n, file }) => {
    const was = had.get(n);
    if (n > newest || was?.hash === file.hash || was?.hash === null) return [];
    const why = was
      ? "it changed after iStack took it, and what was taken stands"
      : `part ${newest} was taken before it came`;
    return [{ n, file, why: `${why}: what is new goes in the next number` }];
  });
}

/** The pieces a run that has ended left in its outbox beside those it handed in before, lowest first. */
export const readPieces = async (log: string, dir: string, had: TakenFiles = new Map()) =>
  piecesIn(join(await takenBox(log), FOLDER), dir, had);

/** The commit of the last piece it handed in, as its agent made it: the next comes after that. */
const lastMade = (had: TakenFiles): string | undefined =>
  [...had.entries()]
    .sort(([a], [b]) => b - a)
    .flatMap(([, { made }]) => made ?? [])
    .at(0);

const NOT_BELOW = "the commit of the piece below it is no longer on the run's branch";

/** Throws unless the run's branch, as it was snapshotted (`made`), holds the last piece that was taken of it. */
export async function holdsTaken(
  clone: Clone,
  made: string,
  had: TakenFiles,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const below = lastMade(had);
  const g = (...args: string[]) => git(["-C", clone.mirror, ...SAFE, ...args], hardened(env));
  if (below && !(await isIn(g, below, made))) throw new Refused(NOT_BELOW);
}

/**
 * The pieces with the commit each is pushed as, given the run's branch as it was snapshotted (`made`): each
 * after the one below it on that one line, `had` first, and all since the run's start checked as a push is. After the
 * first that can't be taken, which `refused` hears of, none is looked at. Throws when that can't be told now, as on a full disk.
 */
export async function checkPieces(
  clone: Clone,
  made: string,
  asked: readonly HandedPiece[],
  env: NodeJS.ProcessEnv,
  had: TakenFiles = new Map(),
  refused: (error: Refused) => Promise<void> = async () => {},
): Promise<NewPiece[]> {
  const g = (...args: string[]) => git(["-C", clone.mirror, ...SAFE, ...args], hardened(env));
  const line = await g("rev-list", `${clone.base}..${made}`);
  const since = new Set([clone.base, ...line.split("\n")]);
  const names = await clone.apart?.();
  const taken: NewPiece[] = [];
  let below = lastMade(had) ?? clone.base;
  let stopped = false;
  const check = async ({ commit, title, body, checks }: Asked) => {
    const named = await names?.([title, body, ...checks].join("\n"));
    if (named) throw new Refused(`its words name ${named}`);
    if (!since.has(commit)) throw new Refused("its commit isn't on the run's branch");
    if (!since.has(below)) throw new Refused(NOT_BELOW);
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
    const { commit, file, ...rest } = one;
    const { hash } = file;
    const piece = { ...rest, file: { hash, made: null } };
    if (stopped || piece.problem !== undefined) {
      taken.push({ ...piece, tip: null });
      stopped = true;
      continue;
    }
    try {
      const tip = await check(one);
      taken.push({ ...piece, tip, file: { hash, made: commit } });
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
