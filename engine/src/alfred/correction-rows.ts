// The store's `corrections` table: each mistake the user corrected in a request that is filed, until and
// after its row is in `docs/mistakes.md`. See docs/architecture.md, "Corrections".
import type { DatabaseSync } from "node:sqlite";
import { FIX, type Row } from "../mistakes.ts";

/** Made when missing as a store is opened, like Alfred's other tables, not a numbered migration. */
export const CORRECTIONS_TABLE = `CREATE TABLE IF NOT EXISTS corrections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    repo TEXT NOT NULL,
    data TEXT NOT NULL
  ) STRICT`;

/** A mistake the user corrected, in Alfred's public words, checked and made harmless. */
export interface Correction {
  /** The user's own day, `2026-12-23`. */
  date: string;
  /** How they made it; `#T01` is a draft of the request, until that is filed. */
  by: string;
  what: string;
  /** What the user wants instead. */
  fix: string;
  /** A few words that name the kind of mistake. */
  kind: string;
  /** What it concerns, from the repo's root. */
  files: string[];
  /** The ticket the user named; null when they named none. */
  ticket: number | null;
  /** The mistake Alfred takes for the same kind, with its id if it is a kept one: his guess, for the user to judge. */
  like: (Row & { id?: number }) | null;
  /** The tickets filed to write its row or its check: while all are closed unmerged, or none is, it waits. */
  tickets?: number[];
  /** Its row was in the log when Alfred last read that. */
  logged?: boolean;
  /** It was in a log ticket that iStack offered by itself: only new ones make it offer another. */
  offered?: boolean;
  /** The user was asked whether the two are the same. */
  asked?: boolean;
}

export type KeptCorrection = Correction & { id: number };

/** A correction as a row of the file. It claims no match and no check. */
export function rowOf({ date, by, what, fix, files }: Correction): Row {
  const named = files.length ? ` In ${files.map((one) => `\`${one}\``).join(", ")}.` : "";
  const said = /[.!?…]$/.test(what) ? what : `${what}.`;
  // Spaced as the file has it, so that the two can be compared.
  const row = `${said}${named} ${FIX}${fix}`.replace(/\s+/g, " ");
  return { date, what: row, by, check: "none yet" };
}

export interface CorrectionStore {
  /** The repo's corrections, oldest first. */
  corrections(repo: string): KeptCorrection[];
  /** Keeps a new one, or one that has an id as it is now. */
  putCorrection(repo: string, correction: Correction & { id?: number }): void;
  dropCorrection(id: number): void;
}

/** The store's methods for it, on its connection. */
export function correctionStore(db: DatabaseSync): CorrectionStore {
  const all = db.prepare("SELECT id, data FROM corrections WHERE repo = :repo ORDER BY id");
  const put = db.prepare(
    `INSERT INTO corrections (id, repo, data) VALUES (:id, :repo, :data)
      ON CONFLICT (id) DO UPDATE SET data = excluded.data`,
  );
  const drop = db.prepare("DELETE FROM corrections WHERE id = :id");
  return {
    corrections: (repo) =>
      (all.all({ repo }) as { id: number; data: string }[]).map(({ id, data }) => ({
        ...(JSON.parse(data) as Correction),
        id,
      })),
    putCorrection: (repo, { id = null, ...data }: Correction & { id?: number | null }) =>
      put.run({ id, repo, data: JSON.stringify(data) }),
    dropCorrection: (id) => drop.run({ id }),
  };
}
