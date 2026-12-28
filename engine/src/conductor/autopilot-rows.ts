// What the store keeps of autopilot: each time the user turned it on, with the tickets that covers, as
// they were then. The list is written down once and only ever gets shorter, so a restart or a second
// engine has the same one. See docs/architecture.md, "Autopilot".
import type { DatabaseSync } from "node:sqlite";
import type { Ticket, TicketKey } from "../api.ts";

/** What ends for good what covers a ticket, in the triggers below. */
const ENDS = (row: "NEW" | "OLD") =>
  `BEGIN UPDATE autopilot_tickets SET ended = 1
    WHERE repo = ${row}.repo AND number = ${row}.number AND ended = 0; END`;

/**
 * Made when missing as a store is opened, as `yeses` is (again-rows.ts): an engine without them opens the
 * store. Autopilot covers the yes a ticket had to the text it had, so whatever drops that yes, takes it
 * back, needs or says a new one, changes the ticket or undoes its merge ends it for good; as triggers, so that no code path, nor an
 * older engine on the same store, can leave that out.
 */
export const AUTOPILOT_TABLES = `CREATE TABLE IF NOT EXISTS autopilots (
    id TEXT NOT NULL PRIMARY KEY,
    repo TEXT NOT NULL,
    on_at TEXT NOT NULL,
    bed INTEGER NOT NULL,
    words TEXT,
    merges INTEGER NOT NULL DEFAULT 1,
    off_at TEXT,
    ended TEXT,
    told INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS one_autopilot ON autopilots (repo) WHERE off_at IS NULL;
  CREATE TABLE IF NOT EXISTS autopilot_tickets (
    id TEXT NOT NULL REFERENCES autopilots (id),
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    title TEXT NOT NULL,
    labels TEXT NOT NULL,
    body TEXT NOT NULL,
    ended INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (id, number),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT;
  CREATE TRIGGER IF NOT EXISTS yes_dropped AFTER DELETE ON yeses ${ENDS("OLD")};
  CREATE TRIGGER IF NOT EXISTS yes_said_again AFTER INSERT ON yeses ${ENDS("NEW")};
  CREATE TRIGGER IF NOT EXISTS yes_taken_back AFTER UPDATE OF waited ON yeses ${ENDS("NEW")};
  CREATE TRIGGER IF NOT EXISTS yes_asked_again AFTER UPDATE OF waits ON yeses
    WHEN NEW.waits IS NOT NULL ${ENDS("NEW")};
  CREATE TRIGGER IF NOT EXISTS ticket_changed
    AFTER UPDATE OF title, type, risk, size, complexity, github ON tickets
    WHEN json_array(OLD.title, OLD.type, OLD.risk, OLD.size, OLD.complexity, OLD.github)
      <> json_array(NEW.title, NEW.type, NEW.risk, NEW.size, NEW.complexity, NEW.github)
    ${ENDS("NEW")};
  CREATE TRIGGER IF NOT EXISTS merge_undone AFTER UPDATE OF state ON tickets
    WHEN OLD.state = 'merged' AND NEW.state <> 'merged' ${ENDS("NEW")};
  CREATE TRIGGER IF NOT EXISTS body_changed AFTER UPDATE OF hash ON bodies
    WHEN OLD.hash <> NEW.hash ${ENDS("NEW")}`;

/** Why autopilot went off: its tickets are finished, the user said so, or they turned it on anew. */
export type AutopilotEnd = "finished" | "user" | "replaced";

/** One time the user turned autopilot on. */
export interface Autopilot {
  id: string;
  repo: string;
  /** When (ISO). */
  on_at: string;
  /** They said they're going to bed, so the Mac is kept awake. */
  bed: boolean;
  /** What they said on the call; null for a press in the window. */
  words: string | null;
  /** It merges by itself; false once the user turned merging off while it was on. */
  merges: boolean;
}

/** A ticket as the user turned autopilot on for it. */
export interface Covered extends TicketKey {
  /** Something ended it for this ticket alone: it was finished, sent back, changed or approved anew. */
  ended: boolean;
}

/** What GitHub says of a ticket's issue now, to hold against what was covered. */
export type AsNow = Pick<Ticket, "title" | "type" | "risk" | "size" | "complexity"> & {
  /** The hash of its body (`bodyFacts`). */
  hash: string;
};

export interface AutopilotStore {
  /** The one that is on for the repo. */
  autopilot(repo: string): Autopilot | undefined;
  /** Turns it on for these tickets, as they are now, in place of any that was on. */
  startAutopilot(one: Omit<Autopilot, "merges">, numbers: number[]): void;
  /** Turns off the one that is on, and answers whether there was one. */
  endAutopilot(repo: string, why: AutopilotEnd, now: Date): boolean;
  /** The tickets autopilot `id` was turned on for. */
  coveredBy(id: string): Covered[];
  /** Whether the autopilot that is on covers the ticket. */
  isCovered(key: TicketKey): boolean;
  /** Whether what was covered reads as GitHub has it now; false for a ticket that isn't covered. */
  coveredAs(key: TicketKey, now: AsNow): boolean;
  /** Keeps the one that is on from merging: the user turned merging by itself off. */
  stopAutopilotMerges(repo: string): void;
  /** One that went off and whose catch-up report isn't made yet. */
  untold(repo: string): string | undefined;
  setTold(id: string): void;
}

type Row = Omit<Autopilot, "bed" | "merges"> & { bed: number; merges: number };

/** The store's methods for it, on its connection. */
export function autopilotStore(db: DatabaseSync): AutopilotStore {
  const on = db.prepare(
    `SELECT id, repo, on_at, bed, words, merges FROM autopilots
      WHERE repo = :repo AND off_at IS NULL`,
  );
  const start = db.prepare(
    "INSERT INTO autopilots (id, repo, on_at, bed, words) VALUES (:id, :repo, :on_at, :bed, :words)",
  );
  // One replaced has nothing of its own to tell: the one after it does.
  const end = db.prepare(
    `UPDATE autopilots SET off_at = :at, ended = :why, told = iif(:why = 'replaced', 1, 0)
      WHERE repo = :repo AND off_at IS NULL`,
  );
  const cover = db.prepare(
    `INSERT INTO autopilot_tickets (id, repo, number, title, labels, body)
      SELECT :id, repo, number, title, json_array(type, risk, size, complexity), bodies.approved
      FROM tickets JOIN bodies USING (repo, number) WHERE repo = :repo AND number = :number`,
  );
  const tickets = db.prepare(
    "SELECT repo, number, ended FROM autopilot_tickets WHERE id = :id ORDER BY number",
  );
  const one = `FROM autopilot_tickets AS was JOIN autopilots USING (id, repo)
    WHERE off_at IS NULL AND was.ended = 0 AND was.repo = :repo AND was.number = :number`;
  const covered = db.prepare(`SELECT 1 ${one}`);
  const same = db.prepare(
    `SELECT 1 ${one} AND was.title = :title AND was.body = :hash
      AND was.labels = json_array(:type, :risk, :size, :complexity)`,
  );
  const unmerge = db.prepare(
    "UPDATE autopilots SET merges = 0 WHERE repo = :repo AND off_at IS NULL",
  );
  const untold = db.prepare(
    `SELECT id FROM autopilots WHERE repo = :repo AND off_at IS NOT NULL AND told = 0
      ORDER BY off_at DESC LIMIT 1`,
  );
  // The report tells everything in its repo since the last one, so of any before it there too.
  const tell = db.prepare(
    `UPDATE autopilots SET told = 1 WHERE off_at IS NOT NULL AND told = 0
      AND repo = (SELECT repo FROM autopilots WHERE id = :id)
      AND off_at <= (SELECT off_at FROM autopilots WHERE id = :id)`,
  );
  const off = (repo: string, why: AutopilotEnd, now: string) =>
    end.run({ repo, why, at: now }).changes > 0;
  const only = ({ repo, number }: TicketKey) => ({ repo, number });
  return {
    autopilot(repo) {
      const row = on.get({ repo }) as Row | undefined;
      return row && { ...row, bed: row.bed === 1, merges: row.merges === 1 };
    },
    startAutopilot({ id, repo, on_at, bed, words }, numbers) {
      off(repo, "replaced", on_at);
      start.run({ id, repo, on_at, bed: Number(bed), words });
      for (const number of numbers) cover.run({ id, repo, number });
    },
    endAutopilot: (repo, why, now) => off(repo, why, now.toISOString()),
    coveredBy: (id) =>
      (tickets.all({ id }) as unknown as (TicketKey & { ended: number })[]).map((row) => ({
        ...row,
        ended: row.ended === 1,
      })),
    isCovered: (of) => covered.get(only(of)) !== undefined,
    coveredAs: (of, { title, type, risk, size, complexity, hash }) =>
      same.get({ ...only(of), title, type, risk, size, complexity, hash }) !== undefined,
    stopAutopilotMerges: (repo) => unmerge.run({ repo }),
    untold: (repo) => (untold.get({ repo }) as { id: string } | undefined)?.id,
    setTold: (id) => tell.run({ id }),
  };
}
