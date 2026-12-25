// The store's tables for a ticket's small pull requests (pieces.ts): `pieces`, one row for each piece a run
// handed in, with the file it came in in `piece_files`; `piece_told`, the noes each one's check was told of when
// it said yes; and `ticket_branches`, the branch they land in, which its one big pull request then comes from.
// A row is written before GitHub is asked for anything, so an engine that dies in between leaves enough to go
// on from. `attempts.pr` never holds a small one, so nothing else in iStack takes one for the ticket's work.
// See docs/architecture.md, "Small pull requests".
import type { DatabaseSync } from "node:sqlite";
import type { TicketKey } from "../api.ts";
import type { BeginDay } from "./day-spend.ts";

/** Made when missing as a store is opened, as `saved_work` is: an engine without them opens the store. */
export const PIECE_TABLES = `CREATE TABLE IF NOT EXISTS pieces (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    n INTEGER NOT NULL,
    tip TEXT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    checks TEXT NOT NULL,
    state TEXT NOT NULL,
    reason TEXT,
    pr INTEGER,
    opened_at TEXT,
    answered_at TEXT,
    over INTEGER NOT NULL DEFAULT 0,
    added INTEGER NOT NULL DEFAULT 0,
    tries INTEGER NOT NULL DEFAULT 0,
    owner_pid INTEGER,
    owner_started TEXT,
    pid INTEGER,
    pid_started TEXT,
    usd REAL NOT NULL DEFAULT 0,
    started_at TEXT,
    PRIMARY KEY (repo, number, attempt, n),
    FOREIGN KEY (repo, number, attempt) REFERENCES attempts (repo, number, attempt)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS piece_files (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    n INTEGER NOT NULL,
    hash TEXT,
    made TEXT,
    named_by INTEGER,
    PRIMARY KEY (repo, number, attempt, n)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS piece_told (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    n INTEGER NOT NULL,
    no_attempt INTEGER NOT NULL,
    no_n INTEGER NOT NULL,
    PRIMARY KEY (repo, number, attempt, n, no_attempt, no_n)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS earlier_piece_checks (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    n INTEGER NOT NULL,
    usd REAL NOT NULL,
    started_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ticket_branches (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    branch TEXT NOT NULL,
    landed TEXT NOT NULL,
    on_github INTEGER NOT NULL DEFAULT 0,
    attempt INTEGER,
    title TEXT,
    body TEXT,
    tip TEXT,
    pr INTEGER,
    tries INTEGER NOT NULL DEFAULT 0,
    problem TEXT,
    retake INTEGER NOT NULL DEFAULT 0,
    has_work INTEGER NOT NULL DEFAULT 0,
    opened INTEGER,
    closed INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (repo, branch),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT`;

/**
 * Where a piece is. On its way, in order: `handed` in; `opening` its PR; `open`, while CI runs; `checking`,
 * by a fresh agent; `landing`, which has its yes. Over: `landed`; `no`, with why; `stopped`, above one that
 * got a no; `folded`, as nobody could answer, so it goes in with the big PR; `theirs`, as someone else
 * pushed to it or closed it.
 */
export type PieceState =
  | ("handed" | "opening" | "open" | "checking" | "landing")
  | ("landed" | "no" | "stopped" | "folded" | "theirs");

const PENDING = "('handed', 'opening', 'open', 'checking', 'landing')";
/** Those with a PR open, which is one in CI or in a check. */
const OPEN = "('opening', 'open', 'checking', 'landing')";

/** Why a piece that was never answered is over: for the agent, beside its state. */
const TAKEN_BACK = "the user took the ticket back before it was answered";

export type RunKey = TicketKey & { attempt: number };

export interface PieceRow extends RunKey {
  n: number;
  /** The commit it ends in, as it is pushed; null for one that couldn't be taken. */
  tip: string | null;
  title: string;
  body: string;
  checks: string[];
  state: PieceState;
  reason: string | null;
  pr: number | null;
  opened_at: string | null;
  answered_at: string | null;
  /** Its PR is no longer open on GitHub, or was never asked for: nothing is left to close. */
  over: boolean;
  /** Someone else pushed something to its PR that the ticket's branch doesn't have. */
  added: boolean;
  /** How often a step of it (opening it, checking it, landing it) came to nothing. */
  tries: number;
  owner_pid: number | null;
  owner_started: string | null;
  pid: number | null;
  pid_started: string | null;
  /** What its last check has cost so far; one before it is kept apart. */
  usd: number;
  started_at: string | null;
  /** The part of its run that says it puts right what was found in this one, unless that was sent back too. */
  by: number | null;
  /** What was found in it is put right, by a part that is in and whose check was asked of it; or its run's whole sees to it. */
  righted: boolean;
}

/** A no that its run hasn't named since, as far as nothing that did was sent back too: it may not have heard of it. */
export const isOpenNo = ({ state, by, righted }: Pick<PieceRow, "state" | "by" | "righted">) =>
  state === "no" && by === null && !righted;

/** The file a piece came in, as it was taken. */
export interface PieceFile {
  /** Null for one noted by an engine from before these were kept. */
  hash: string | null;
  /** The commit it names, as its agent made it; null when it names none that could be taken, or none is known. */
  made: string | null;
}

/** What is known of the files of a run's pieces that are taken, by the piece's number. */
export type TakenFiles = ReadonlyMap<number, PieceFile>;

/** A ticket's own branch. */
export interface TicketBranch extends TicketKey {
  branch: string;
  /** Its newest commit as iStack left it: where its first run started, then each piece that landed. */
  landed: string;
  on_github: boolean;
  /** The run that handed in the whole, with its words and its last commit; null while none has. */
  attempt: number | null;
  title: string | null;
  body: string | null;
  tip: string | null;
  /** The big PR, once open: the branch is then its, and the ticket's next work gets another. */
  pr: number | null;
  /** How often opening that came to nothing. */
  tries: number;
  /** Why what its last run asked for as the whole couldn't be taken, or opened as a pull request. */
  problem: string | null;
  /** The user sent the ticket on again: its next run takes the branch as GitHub has it, whoever changed it. */
  retake: boolean;
  /** It holds work beside what landed: the whole of a run, or what someone else put there. */
  has_work: boolean;
  /** The big PR as GitHub answered it, before the ticket is known to go on with it (`pr`). */
  opened: number | null;
  /** The newest PR from it that was over as the user sent the ticket on: none up to that is the ticket's. */
  closed: number;
}

/** What a run hands in. */
export type NewPiece = Pick<PieceRow, "n" | "tip" | "title" | "body" | "checks"> & {
  /** Why it couldn't be taken, which is its no. */
  problem?: string;
  file?: PieceFile;
  /** The parts of its run that it says it puts right; what names none that got a no is passed over. */
  rights?: readonly number[];
};
export type Whole = { title: string; body: string; tip: string; rights?: readonly number[] };

/** What a run hands in, on top of what it did before. */
export interface HandIn {
  branch: string;
  /** Where the run started. */
  base: string;
  /** Nothing it hands in now puts right what was sent back. */
  shut?: boolean;
}

export interface PieceStore {
  /** The ticket's branch that no big PR is open from yet. */
  ticketBranch(key: TicketKey): TicketBranch | undefined;
  /**
   * Notes what a run hands in, on top of what is noted of it. While a no is open it counts only when it says
   * that it puts that right, every one of them: else a part is stopped, as all above a no, and a whole isn't taken.
   */
  takePieces(
    run: RunKey,
    from: HandIn,
    pieces: readonly NewPiece[],
    whole: Whole | null,
    at: string,
    problem?: string,
  ): void;
  /**
   * Ends what the ticket waits for, as the user sent it back or its issue closed: what isn't answered won't
   * be, and its next run starts from the branch as GitHub has it by then.
   */
  dropWaiting(key: TicketKey, at: string): void;
  /** Makes a run whose whole couldn't be opened as a pull request a failed one, for that reason. */
  failHanded(run: RunKey, reason: string, at: string): void;
  /** What a run handed in, lowest first. */
  piecesOf(run: RunKey): PieceRow[];
  /** The files those came in. */
  pieceFiles(run: RunKey): TakenFiles;
  /**
   * The noes of checks on a ticket's own branch, from any run, that are still open: no part has landed since whose
   * check was told of them and said yes. On that of the big pull request `pr`, all there were: such a yes may only
   * have said that what was found isn't in that part, and it can be back in a later one.
   */
  openNoes(of: Pick<TicketBranch, "repo" | "branch"> | { repo: string; pr: number }): PieceRow[];
  /**
   * Notes what a part's check was told of, all that is open on its branch, once it says yes: its landing puts that
   * right. Until then nothing is noted: a part can get into the branch unanswered, below the whole of its run.
   */
  tellCheck(piece: PieceRow): void;
  /** All of a ticket's, oldest first. */
  ticketPieces(key: TicketKey): PieceRow[];
  changePiece(key: RunKey & { n: number }, change: Partial<PieceRow>): void;
  /** Notes what a piece's check has cost so far, at `at`: only of the check that began when the piece says. */
  setPieceSpent(piece: PieceRow, usd: number, at: Date): void;
  /** Keeps what a piece's last check cost by its own time, before another begins: the day it counts in. */
  keepCheckCost(key: RunKey & { n: number }): void;
  changeBranch(of: Pick<TicketBranch, "repo" | "branch">, change: Partial<TicketBranch>): void;
  /** Those with a PR open: of the repo, or of all of them. */
  openPieces(repo?: string): PieceRow[];
  /** Those whose PR iStack still has to see closed; without `pr`, one it never learnt the number of. */
  leftOpen(repo: string): PieceRow[];
  /** The branches whose big PR is open for a ticket whose issue isn't, and that never went on with it. */
  leftWhole(repo: string): TicketBranch[];
  /** The noes its pieces got since the last one landed, oldest first: each is a failed try. */
  refused(key: TicketKey): { attempt: number; reason: string }[];
  /** When its last piece landed: the failed tries before that no longer count. */
  lastLanded(key: TicketKey): string | null;
  /** Ends a run whose pieces are all in as one with this PR, its ticket's big one. */
  handedInAs(run: RunKey, pr: number): void;
}

type Row = Omit<PieceRow, "checks" | "over" | "added" | "righted" | "by"> & {
  checks: string;
  over: number;
  added: number;
  by?: number | null;
  righted?: number;
};
const asPiece = (row: unknown): PieceRow => {
  const { checks, over, added, righted, by = null, ...rest } = row as Row;
  const flags = { over: over === 1, added: added === 1, righted: righted === 1 };
  return { ...rest, ...flags, by, checks: JSON.parse(checks) as string[] };
};
const asBranch = (row: unknown): TicketBranch => {
  type Flags = { on_github: number; retake: number; has_work: number };
  const { on_github, retake, has_work, ...rest } = row as Omit<TicketBranch, keyof Flags> & Flags;
  const flags = { on_github: on_github === 1, retake: retake === 1, has_work: has_work === 1 };
  return { ...rest, ...flags };
};

/** A value as SQLite has it. */
const stored = (value: unknown) => {
  if (typeof value === "boolean") return value ? 1 : 0;
  return Array.isArray(value) ? JSON.stringify(value) : (value as string | number | null);
};

/** The pieces as they are noted first: from one that can't be taken on, none goes any further. */
function asHanded(pieces: readonly NewPiece[], at: string) {
  const found = pieces.findIndex((one) => one.problem !== undefined);
  const bad = found < 0 ? pieces.length : found;
  return pieces.map(({ checks, problem = null, ...piece }, i) => {
    const row = { ...piece, checks: JSON.stringify(checks), noted: at };
    if (i < bad) return { ...row, state: "handed", reason: null, at: null };
    if (i === bad) return { ...row, state: "no", reason: problem, at };
    return { ...row, state: "stopped", reason: null, at };
  });
}

/** Another row of the same run. */
const SAME_RUN =
  "its.repo = pieces.repo AND its.number = pieces.number AND its.attempt = pieces.attempt";
/** How `named_by` names the whole of a run, which is no part. */
const THE_WHOLE = 0;
/** The part that named this one's no (PieceRow.by). */
const NAMER = `(SELECT its.n FROM piece_files AS file JOIN pieces AS its USING (repo, number, attempt)
    WHERE ${SAME_RUN} AND file.n = pieces.n AND its.n = file.named_by
      AND its.state IN ('landed', 'folded', ${PENDING.slice(1)})`;
/** Whether a part has landed whose check was told of this one's no, and said yes. */
const IS_RIGHTED = `EXISTS (SELECT 1 FROM piece_told AS told JOIN pieces AS its USING (repo, number, attempt, n)
    WHERE its.repo = pieces.repo AND its.number = pieces.number AND its.state = 'landed'
      AND told.no_attempt = pieces.attempt AND told.no_n = pieces.n)`;
const IN_WHOLE = `EXISTS (SELECT 1 FROM ticket_branches AS its WHERE ${SAME_RUN})`;
const WHOLE_NAMES = `EXISTS (SELECT 1 FROM piece_files AS its
    WHERE ${SAME_RUN} AND its.n = pieces.n AND its.named_by = ${THE_WHOLE})`;
/**
 * A piece with `by` and `righted` (PieceRow). What was stopped above a no has none of its own to put right: it is in
 * with any part above it, or with the whole. That goes nowhere while its run hasn't named a no.
 */
const PIECE = `pieces.*, ${NAMER} AS "by",
  CASE state
    WHEN 'no' THEN ${IS_RIGHTED} OR (${IN_WHOLE} AND (${NAMER} IS NOT NULL OR ${WHOLE_NAMES}))
    WHEN 'stopped' THEN ${IN_WHOLE}
      OR EXISTS (SELECT 1 FROM pieces AS its WHERE ${SAME_RUN} AND its.state = 'landed' AND its.n > pieces.n)
    ELSE 0 END AS righted`;

/** What a part or a whole is told that doesn't say it puts right what was found. */
const UNSAID = "it doesn't say that it puts right what was found in part";

/** The store's methods for them, on its connection. */
export function pieceStore(db: DatabaseSync, beginDay: BeginDay): PieceStore {
  const ticket = "repo = :repo AND number = :number";
  const only = ({ repo, number }: TicketKey) => ({ repo, number });
  const run = (key: RunKey) => ({ ...only(key), attempt: key.attempt });
  /** Changes a row's columns, whose names are the callers' own and never anyone's words. */
  const change = (table: string, where: string, keys: object, to: object) => {
    const sets = Object.entries(to).filter(([, value]) => value !== undefined);
    if (!sets.length) return;
    const text = sets.map(([name]) => `${name} = :to_${name}`).join(", ");
    const values = Object.fromEntries(sets.map(([name, value]) => [`to_${name}`, stored(value)]));
    db.prepare(`UPDATE ${table} SET ${text} WHERE ${where}`).run({ ...keys, ...values });
  };
  const current = db.prepare(
    `SELECT * FROM ticket_branches WHERE ${ticket} AND pr IS NULL ORDER BY rowid DESC LIMIT 1`,
  );
  const make = db.prepare(
    `INSERT INTO ticket_branches (repo, number, branch, landed)
      VALUES (:repo, :number, :branch, :base) ON CONFLICT (repo, branch) DO NOTHING`,
  );
  const add = db.prepare(
    `INSERT INTO pieces (repo, number, attempt, n, tip, title, body, checks, state, reason, answered_at,
      over) VALUES (:repo, :number, :attempt, :n, :tip, :title, :body, :checks, :state, :reason, :at, 1)`,
  );
  const addFile = db.prepare(
    `INSERT INTO piece_files (repo, number, attempt, n, hash, made)
      VALUES (:repo, :number, :attempt, :n, :hash, :made)`,
  );
  // From `pieces`: an engine from before `piece_files` noted no file, and what it took is taken all the same.
  const files = db.prepare(
    `SELECT n, hash, made FROM pieces LEFT JOIN piece_files USING (repo, number, attempt, n)
      WHERE ${ticket} AND attempt = :attempt`,
  );
  // Also for one that an engine from before noted without its file.
  const name = db.prepare(
    `INSERT INTO piece_files (repo, number, attempt, n, named_by) VALUES (:repo, :number, :attempt, :n, :by)
      ON CONFLICT DO UPDATE SET named_by = :by`,
  );
  // One that couldn't be taken has no commit, and no check that found anything in it.
  const openOn = db.prepare(
    `SELECT ${PIECE} FROM pieces JOIN attempts USING (repo, number, attempt)
      WHERE repo = :repo AND state = 'no' AND tip IS NOT NULL AND (:pr IS NOT NULL OR NOT ${IS_RIGHTED})
        AND attempts.branch IN (SELECT branch FROM ticket_branches
          WHERE repo = :repo AND (branch = :branch OR ticket_branches.pr = :pr))
      ORDER BY attempt, n`,
  );
  const tell = db.prepare(
    `INSERT INTO piece_told (repo, number, attempt, n, no_attempt, no_n)
      VALUES (:repo, :number, :attempt, :n, :no_attempt, :no_n) ON CONFLICT DO NOTHING`,
  );
  const ofRun = db.prepare(
    `SELECT ${PIECE} FROM pieces WHERE ${ticket} AND attempt = :attempt ORDER BY n`,
  );
  const all = db.prepare(`SELECT ${PIECE} FROM pieces WHERE ${ticket} ORDER BY attempt, n`);
  const open = db.prepare(`SELECT * FROM pieces WHERE :repo IN ('', repo) AND state IN ${OPEN}`);
  const left = db.prepare(
    `SELECT pieces.* FROM pieces JOIN tickets USING (repo, number) WHERE repo = :repo AND over = 0
      AND pieces.state NOT IN ${PENDING}
      AND (pieces.state <> 'theirs' OR tickets.state = 'merged' OR github <> 'open')`,
  );
  const whole = db.prepare(
    `SELECT ticket_branches.* FROM ticket_branches JOIN tickets USING (repo, number)
      WHERE repo = :repo AND opened IS NOT NULL AND pr IS NULL AND github <> 'open'`,
  );
  const last = db.prepare(
    `SELECT max(answered_at) AS at FROM pieces WHERE ${ticket} AND state = 'landed'`,
  );
  const no = db.prepare(
    `SELECT attempt, pieces.reason FROM pieces JOIN attempts USING (repo, number, attempt)
      WHERE ${ticket} AND state = 'no' AND counted = 1 AND answered_at > coalesce(
        (SELECT max(answered_at) FROM pieces WHERE ${ticket} AND state = 'landed'), '')
      ORDER BY attempt, n`,
  );
  const handed = db.prepare(
    `UPDATE attempts SET outcome = 'pr', pr = :pr
      WHERE ${ticket} AND attempt = :attempt AND outcome = 'waiting'`,
  );
  const end = db.prepare(
    `UPDATE pieces SET state = 'stopped', reason = '${TAKEN_BACK}', answered_at = :at
      WHERE ${ticket} AND state IN ${PENDING}`,
  );
  const retake = db.prepare(
    `UPDATE ticket_branches SET attempt = NULL, tip = NULL, retake = 1 WHERE ${ticket} AND pr IS NULL`,
  );
  const failed = db.prepare(
    `UPDATE attempts SET outcome = 'failed', reason = :reason, ended_at = :at
      WHERE ${ticket} AND attempt = :attempt AND outcome = 'waiting'`,
  );
  const notWhole = db.prepare(
    `UPDATE ticket_branches SET attempt = NULL, tip = NULL, problem = :reason
      WHERE ${ticket} AND attempt = :attempt`,
  );
  const spent = db.prepare(
    `UPDATE pieces SET usd = :usd
      WHERE ${ticket} AND attempt = :attempt AND n = :n AND started_at = :started_at`,
  );
  const keepCost = db.prepare(
    `INSERT INTO earlier_piece_checks SELECT repo, number, attempt, n, usd, started_at FROM pieces
      WHERE ${ticket} AND attempt = :attempt AND n = :n AND usd > 0 AND started_at IS NOT NULL`,
  );
  const ticketBranch = (key: TicketKey) => {
    const row = current.get(only(key));
    return row && asBranch(row);
  };
  const changeBranch: PieceStore["changeBranch"] = ({ repo, branch }, to) =>
    change("ticket_branches", "repo = :repo AND branch = :branch", { repo, branch }, to);
  const piecesOf = (key: RunKey) => ofRun.all(run(key)).map(asPiece);
  /**
   * Whether the part `n` of a run, or its whole, counts given what is open of what was sent back: it does when it
   * names all of that, which is then noted. Else `why` it doesn't, where the run can help that.
   */
  const counts = (key: RunKey, n: number, rights: readonly number[] = [], shut = false) => {
    const before = piecesOf(key);
    const bad = before.filter(isOpenNo).map((one) => one.n);
    const isTheirs = before.some(({ state }) => state === "theirs");
    if (isTheirs || (shut && bad.length)) return { is: false, why: null };
    const left = bad.filter((one) => !rights.includes(one));
    if (left.length) return { is: false, why: `${UNSAID} ${left.join(" and ")}` };
    for (const one of bad) name.run({ ...run(key), n: one, by: n });
    return { is: true, why: null };
  };
  const openNoes: PieceStore["openNoes"] = (of) => {
    const { repo, branch = null, pr = null } = of as { repo: string; branch?: string; pr?: number };
    return openOn.all({ repo, branch, pr }).map(asPiece);
  };
  /** Notes a piece as it is handed in, with its file. */
  const note = (key: RunKey, row: ReturnType<typeof asHanded>[number], shut?: boolean) => {
    const { file, rights, noted, ...piece } = row;
    const { n } = piece;
    const on = piece.state === "handed" ? counts(key, n, rights, shut) : { is: true, why: null };
    const its = on.is ? piece : { ...piece, state: "stopped", at: noted, reason: on.why };
    add.run({ ...run(key), ...its });
    addFile.run({ ...run(key), n, hash: file?.hash ?? null, made: file?.made ?? null });
  };
  /** What a run's branch says of its whole, taken or not. */
  const wholeOn = (key: RunKey, all: Whole | null, how: { shut?: boolean; problem?: string }) => {
    const none = { attempt: null, tip: null, problem: how.problem ?? null };
    if (!all) return none;
    const { rights, ...whole } = all;
    const { is, why } = counts(key, THE_WHOLE, rights, how.shut);
    if (!is) return { ...none, problem: how.problem ?? why };
    return { attempt: key.attempt, tries: 0, ...whole, problem: how.problem ?? null };
  };
  return {
    ticketBranch,
    takePieces(key, { branch, base, shut }, pieces, all, at, problem) {
      make.run({ ...only(key), branch, base });
      const now = ticketBranch(key);
      // Nothing of it is on GitHub, so it starts where this run did.
      if (now && !now.on_github) changeBranch(now, { landed: base });
      for (const row of asHanded(pieces, at)) note(key, row, shut);
      changeBranch({ repo: key.repo, branch }, wholeOn(key, all, { shut, problem }));
    },
    dropWaiting(key, at) {
      end.run({ ...only(key), at });
      retake.run(only(key));
    },
    failHanded(key, reason, at) {
      failed.run({ ...run(key), reason, at });
      notWhole.run({ ...run(key), reason });
    },
    piecesOf,
    pieceFiles(key) {
      type File = PieceFile & { n: number };
      const rows = files.all(run(key)) as unknown as File[];
      return new Map(rows.map(({ n, ...file }) => [n, file]));
    },
    openNoes,
    tellCheck(piece) {
      const own = ticketBranch(piece);
      for (const { attempt, n } of own ? openNoes(own) : [])
        tell.run({ ...run(piece), n: piece.n, no_attempt: attempt, no_n: n });
    },
    ticketPieces: (key) => all.all(only(key)).map(asPiece),
    changePiece: (key, to) =>
      change(
        "pieces",
        `${ticket} AND attempt = :attempt AND n = :n`,
        { ...run(key), n: key.n },
        to,
      ),
    setPieceSpent(piece, usd, at) {
      beginDay(at);
      spent.run({ ...run(piece), n: piece.n, started_at: piece.started_at, usd });
    },
    keepCheckCost: (key) => keepCost.run({ ...run(key), n: key.n }),
    changeBranch,
    openPieces: (repo = "") => open.all({ repo }).map(asPiece),
    leftOpen: (repo) => left.all({ repo }).map(asPiece),
    leftWhole: (repo) => whole.all({ repo }).map(asBranch),
    refused: (key) => no.all(only(key)) as unknown as ReturnType<PieceStore["refused"]>,
    lastLanded: (key) => (last.get(only(key)) as { at: string | null }).at,
    handedInAs: (key, pr) => handed.run({ ...run(key), pr }),
  };
}
