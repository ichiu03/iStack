// What the store keeps so that one yes covers a ticket's next tries (again.ts): the user's yes, the words they
// agreed to last, and both as they were before that; the one last look after the last failed try; which runs went
// on with an earlier one's conversation (conversations.ts), and which conversations couldn't be deleted; and the
// commits iStack itself put on a ticket's PR. See docs/architecture.md, "One agent per ticket".
import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { TicketKey } from "../api.ts";

/**
 * Made when missing as a store is opened, as `sent_back` is: an engine without them opens the store. `waited` is
 * such an older engine's; `yeses_before_picks` holds the yes from before an approval too.
 */
export const AGAIN_TABLES = `CREATE TABLE IF NOT EXISTS yeses (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    title TEXT NOT NULL,
    labels TEXT NOT NULL,
    after INTEGER NOT NULL,
    waits TEXT,
    waited TEXT,
    PRIMARY KEY (repo, number),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS yeses_before_picks (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    title TEXT NOT NULL,
    labels TEXT NOT NULL,
    after INTEGER NOT NULL,
    waits TEXT,
    waited TEXT,
    PRIMARY KEY (repo, number),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS agreed (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    title TEXT NOT NULL,
    body TEXT,
    approved_title TEXT,
    PRIMARY KEY (repo, number),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS agreed_before (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    title TEXT,
    body TEXT,
    approved_title TEXT,
    approved TEXT,
    approved_text TEXT,
    PRIMARY KEY (repo, number),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS last_looks (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    why TEXT NOT NULL,
    attempt INTEGER,
    PRIMARY KEY (repo, number),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS resumed_runs (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    resumed INTEGER NOT NULL,
    PRIMARY KEY (repo, number, attempt),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS own_commits (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    sha TEXT NOT NULL,
    attempt INTEGER,
    updated INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (repo, number, sha),
    FOREIGN KEY (repo, number) REFERENCES tickets (repo, number)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS left_conversations (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    PRIMARY KEY (repo, number)
  ) STRICT`;

/** The user's yes on a ticket, while it stands. */
export interface Yes {
  /** Whether the ticket's title and labels are still those it was said to. */
  same: boolean;
  /** The ticket's last run when it was said: the runs after it are the ones it covers. */
  after: number;
  /** Why the next try needs a new yes all the same, in plain words, once it does. */
  waits: string | null;
}

/** The words the user last had a ticket go on by: its title, and the hash of its text. */
export interface Agreed {
  title: string;
  body: string | null;
  /** The title they approved last, with the text of `approvedBody`; null when nobody knows. */
  approved_title: string | null;
}

/** The last look a ticket gets after its last failed try. */
export interface LastLook {
  /** Why the ticket goes to the user after it, as its route's reason says it. */
  why: string;
  /** The run that does it, once claimed. */
  attempt: number | null;
}

type AttemptOf = TicketKey & { attempt: number };

export interface AgainStore {
  /**
   * Keeps the user's yes, to the ticket as the store has it now, in place of any before it, and its title and text
   * as what they approved. That yes and those words are kept aside for undoYes; not when this one lets a pick that
   * waits be made (`forPick`), as undoing that goes back to before the pick.
   */
  keepYes(key: TicketKey, forPick?: boolean): void;
  /** The same for a pick of another answer, which is a yes to that alone, and to no words. */
  keepPickYes(key: TicketKey): void;
  /** Takes back a yes no run has used, or a pick's: the yes and the words from before it stand again. */
  undoYes(key: TicketKey): void;
  yes(repo: string, number: number): Yes | undefined;
  /**
   * Notes that the user approved the issue body as last synced, and with it the title: keepYes does. By itself it is
   * only for tests.
   */
  approveBody(repo: string, number: number): void;
  /**
   * Notes the ticket's words as the ones the user has it go on by, beside those they approved, which stay. keepYes
   * notes both. They outlive the yes.
   */
  agree(key: TicketKey): void;
  /** Those words; undefined when nobody knows, as for a ticket an older iStack put back in review. */
  agreed(repo: string, number: number): Agreed | undefined;
  dropYes(key: TicketKey): void;
  /** Notes why the ticket's next try needs a new yes, for the window; null for nothing to say. */
  setYesWaits(key: TicketKey, why: string | null): void;
  keepLastLook(key: TicketKey, why: string): void;
  lastLook(repo: string, number: number): LastLook | undefined;
  /** Notes the run that does the ticket's last look. */
  claimLastLook(run: AttemptOf): void;
  dropLastLook(key: TicketKey): void;
  /** Notes whether a run went on with an earlier one's conversation. */
  setResumed(run: AttemptOf, resumed: boolean): void;
  /** Whether it did; null until that is known, and for a ticket's first run. */
  resumed(run: AttemptOf): boolean | null;
  /** Notes a commit iStack puts on the ticket's PR: a run's (`attempt`), or an update of its branch. */
  keepOwnCommit(key: TicketKey, sha: string, attempt: number | null): void;
  /** Whether iStack put this commit on the ticket's PR: any other is someone else's. */
  isOwnCommit(key: TicketKey, sha: string): boolean;
  /** Whether a commit of the run's is noted; or this very one. */
  hasPushed(run: AttemptOf, sha?: string): boolean;
  /** Notes that iStack had GitHub bring the PR's branch up to date on top of this commit of its own. */
  setUpdated(key: TicketKey, sha: string, updated?: boolean): void;
  /** Those commits. */
  updatedCommits(key: TicketKey): string[];
  /** Notes whether a conversation of the ticket's that should be gone couldn't be deleted. */
  setLeft(key: TicketKey, left: boolean): void;
  /** The tickets with such a conversation. */
  left(): TicketKey[];
}

const LABELS = "json_array(type, risk, size, complexity)";

/** The store's methods for them, on its connection. */
export function againStore(db: DatabaseSync): AgainStore {
  const key = "WHERE repo = :repo AND number = :number";
  const keep = db.prepare(
    `INSERT OR REPLACE INTO yeses (repo, number, title, labels, after)
      SELECT repo, number, title, ${LABELS}, (SELECT coalesce(max(attempt), 0) FROM attempts ${key})
      FROM tickets ${key}`,
  );
  const whole = "repo, number, title, labels, after, waits";
  const setAside = db.prepare(
    `INSERT INTO yeses_before_picks (${whole}) SELECT ${whole} FROM yeses ${key}`,
  );
  const bringBack = db.prepare(
    `INSERT INTO yeses (${whole}) SELECT ${whole} FROM yeses_before_picks ${key}`,
  );
  const dropAside = db.prepare(`DELETE FROM yeses_before_picks ${key}`);
  const yes = db.prepare(
    `SELECT yeses.title = tickets.title AND yeses.labels = ${LABELS} AS same, after, waits
      FROM yeses JOIN tickets USING (repo, number) ${key}`,
  );
  const approveText = db.prepare(`UPDATE bodies SET approved = hash, approved_text = text ${key}`);
  const withBody = "LEFT JOIN bodies USING (repo, number)";
  const agree = db.prepare(
    `INSERT INTO agreed (repo, number, title, body)
      SELECT repo, number, title, hash FROM tickets ${withBody} ${key}
      ON CONFLICT (repo, number) DO UPDATE SET title = excluded.title, body = excluded.body`,
  );
  const approveTitle = db.prepare(`UPDATE agreed SET approved_title = title ${key}`);
  // An older iStack kept no words but the yes's own; a pick's isn't to them, but the one kept aside for it is.
  const agreed = db.prepare(
    `SELECT title, body, approved_title FROM agreed ${key}
      UNION ALL SELECT coalesce(aside.title, yeses.title) AS title, approved,
        coalesce(aside.title, yeses.title) FROM yeses LEFT JOIN yeses_before_picks AS aside USING (repo, number) ${withBody} ${key} LIMIT 1`,
  );
  const wordsAside = db.prepare(
    `INSERT OR REPLACE INTO agreed_before
      SELECT repo, number, agreed.title, agreed.body, approved_title, approved, approved_text
      FROM tickets LEFT JOIN agreed USING (repo, number) ${withBody} ${key}`,
  );
  const had = db.prepare(`SELECT title FROM agreed_before ${key}`);
  const textBack = db.prepare(
    `UPDATE bodies SET (approved, approved_text) =
      (SELECT approved, approved_text FROM agreed_before ${key}) ${key}`,
  );
  const disagree = db.prepare(`DELETE FROM agreed ${key}`);
  const wordsBack = db.prepare(
    `INSERT INTO agreed SELECT repo, number, title, body, approved_title FROM agreed_before ${key}
      AND title IS NOT NULL`,
  );
  const dropWords = db.prepare(`DELETE FROM agreed_before ${key}`);
  const dropYes = db.prepare(`DELETE FROM yeses ${key}`);
  const waits = db.prepare(`UPDATE yeses SET waits = :why ${key}`);
  const look = db.prepare(
    "INSERT OR REPLACE INTO last_looks (repo, number, why) VALUES (:repo, :number, :why)",
  );
  const oneLook = db.prepare(`SELECT why, attempt FROM last_looks ${key}`);
  const claim = db.prepare(`UPDATE last_looks SET attempt = :attempt ${key}`);
  const dropLook = db.prepare(`DELETE FROM last_looks ${key}`);
  const run = `${key} AND attempt = :attempt`;
  const resume = db.prepare(
    "INSERT OR REPLACE INTO resumed_runs VALUES (:repo, :number, :attempt, :resumed)",
  );
  const went = db.prepare(`SELECT resumed FROM resumed_runs ${run}`);
  const own = db.prepare(
    "INSERT OR IGNORE INTO own_commits (repo, number, sha, attempt) VALUES (:repo, :number, :sha, :attempt)",
  );
  const commit = `${key} AND sha = :sha`;
  const oneOwn = db.prepare(`SELECT 1 FROM own_commits ${commit}`);
  const updated = db.prepare(`SELECT sha FROM own_commits ${key} AND updated = 1`);
  const pushed = db.prepare(`SELECT 1 FROM own_commits ${run} AND sha = coalesce(:sha, sha)`);
  const update = db.prepare(`UPDATE own_commits SET updated = :updated ${commit}`);
  const leave = db.prepare("INSERT OR IGNORE INTO left_conversations VALUES (:repo, :number)");
  const unleave = db.prepare(`DELETE FROM left_conversations ${key}`);
  const left = db.prepare("SELECT repo, number FROM left_conversations ORDER BY repo, number");
  const only = ({ repo, number }: TicketKey) => ({ repo, number });
  const runKey = ({ repo, number, attempt }: AttemptOf) => ({ repo, number, attempt });
  const inOrder = (of: TicketKey, ...all: StatementSync[]) => {
    for (const one of all) one.run(only(of));
  };
  const aside = [dropAside, setAside, wordsAside];
  const words = [approveText, agree, approveTitle];
  return {
    keepYes(of, forPick = false) {
      if (!forPick) inOrder(of, ...aside);
      // An older iStack kept only the yes as it was before the pick.
      else if (!had.get(only(of))) inOrder(of, wordsAside);
      inOrder(of, keep, ...words);
    },
    keepPickYes: (of) => inOrder(of, ...aside, keep),
    undoYes(of) {
      inOrder(of, dropYes, bringBack, dropAside);
      if (had.get(only(of))) inOrder(of, textBack, disagree, wordsBack, dropWords);
    },
    yes(repo, number) {
      const row = yes.get({ repo, number }) as (Yes & { same: unknown }) | undefined;
      return row && { ...row, same: Boolean(row.same) };
    },
    approveBody: (repo, number) => inOrder({ repo, number }, ...words),
    agree: (of) => agree.run(only(of)),
    agreed: (repo, number) => agreed.get({ repo, number }) as Agreed | undefined,
    dropYes: (of) => dropYes.run(only(of)),
    setYesWaits: (of, why) => waits.run({ ...only(of), why }),
    keepLastLook: (of, why) => look.run({ ...only(of), why }),
    lastLook: (repo, number) => oneLook.get({ repo, number }) as LastLook | undefined,
    claimLastLook: (of) => claim.run(runKey(of)),
    dropLastLook: (of) => dropLook.run(only(of)),
    setResumed: (of, resumed) => resume.run({ ...runKey(of), resumed: Number(resumed) }),
    resumed(of) {
      const row = went.get(runKey(of)) as { resumed: number } | undefined;
      return row ? row.resumed === 1 : null;
    },
    keepOwnCommit: (of, sha, attempt) => own.run({ ...only(of), sha, attempt }),
    isOwnCommit: (of, sha) => oneOwn.get({ ...only(of), sha }) !== undefined,
    hasPushed: (of, sha) => pushed.get({ ...runKey(of), sha: sha ?? null }) !== undefined,
    setUpdated: (of, sha, updated = true) =>
      update.run({ ...only(of), sha, updated: Number(updated) }),
    updatedCommits: (of) => (updated.all(only(of)) as { sha: string }[]).map(({ sha }) => sha),
    setLeft: (of, is) => (is ? leave : unleave).run(only(of)),
    left: () => left.all() as unknown as TicketKey[],
  };
}
