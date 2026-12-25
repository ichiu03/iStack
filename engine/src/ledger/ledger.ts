// The attempt ledger: an append-only JSON Lines file on the user's machine, never in the repo.
// Each line is one fact (an attempt, or a later outcome for it) and carries a schema version.
// Reading fails loudly on any line it can't trust; it never skips a line or rewrites the file.
import { appendFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { readLines } from "../lines.ts";
import { sameRepo } from "../repos.ts";

export const SCHEMA_VERSION = 1;

/** `failed`: a conductor run that ended without a PR (killed, errored, or no PR opened). */
export const OUTCOMES = ["merged", "closed", "open", "reverted", "failed"] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** Token counts; cache writes are split because 5-minute and 1-hour writes are priced apart. */
export interface Tokens {
  input: number;
  output: number;
  cache_read: number;
  cache_write_5m: number;
  cache_write_1h: number;
}

/**
 * Whose a row is, in the ledger that all repos share. Left out for iStack's own, as in every row from
 * before there were others, which an older version can then still read.
 */
interface OfRepo {
  repo?: string;
}

/** What the rows of a repo carry of it; `own` is iStack's. */
export const rowRepo = (repo: string, own: string): OfRepo =>
  sameRepo(repo, own) ? {} : { repo: repo.toLowerCase() };

/** Whether a row is of the pull request `pr` of a repo, by what its rows carry (rowRepo): never by its number alone. */
export const isOfPr = (row: OfRepo & { pr: number | null }, pr: number, of: OfRepo): boolean =>
  row.pr === pr && row.repo === of.repo;

/**
 * One attempt at a ticket, behind one PR, or a conductor run that opened none (`pr` null,
 * outcome `failed`). Numbers, labels and ids only: never transcript text.
 */
export interface AttemptRow extends OfRepo {
  v: typeof SCHEMA_VERSION;
  kind: "attempt";
  recorded_at: string;
  ticket: number | null;
  pr: number | null;
  type: string | null;
  risk: string | null;
  size: string | null;
  agent: string;
  models: string[];
  effort: string[];
  tokens: Tokens;
  usd: number;
  started_at: string;
  ended_at: string;
  wall_clock_s: number;
  outcome: Outcome;
  review_minutes: number | null;
  sessions: string[];
}

/** A later outcome for the attempt behind a PR, such as a revert. The latest one wins. */
export interface OutcomeRow extends OfRepo {
  v: typeof SCHEMA_VERSION;
  kind: "outcome";
  recorded_at: string;
  pr: number;
  outcome: Outcome;
}

export type LedgerLine = AttemptRow | OutcomeRow;

export function ledgerPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.ISTACK_LEDGER || join(homedir(), ".istack", "ledger.jsonl");
}

/** Appends one JSON line (a ledger line here; the benchmark's results file uses it too). */
export async function appendLine(path: string, line: LedgerLine | object): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${JSON.stringify(line)}\n`);
}

/** Appends a line to the ledger, once it is one that can be read back: one that isn't would spoil it all. */
export async function appendRow(path: string, row: LedgerLine): Promise<void> {
  const error = fieldError(JSON.parse(JSON.stringify(row)), FIELDS[row.kind], REPO_FIELD);
  if (error) throw new Error(`it can't go in the ledger: ${error}`);
  await appendLine(path, row);
}

export async function readLedger(path: string): Promise<LedgerLine[]> {
  return (await readLines(path)).map((line, index) =>
    checkedLine<LedgerLine>("Ledger", SCHEMA_VERSION, FIELDS, line, index + 1, {
      ...{ attempt: REPO_FIELD, outcome: REPO_FIELD },
    }),
  );
}

/**
 * Each attempt (the latest row per PR of a repo, and every row without one) with its outcome set by the
 * latest line about its PR.
 */
export function foldAttempts(lines: LedgerLine[]): AttemptRow[] {
  const attempts = new Map<string, AttemptRow>();
  for (const [index, line] of lines.entries()) {
    const key = line.pr === null ? `line ${index}` : `${line.repo ?? ""}#${line.pr}`;
    const attempt = line.kind === "attempt" ? { ...line } : attempts.get(key);
    if (!attempt) continue;
    attempt.outcome = line.outcome;
    attempts.set(key, attempt);
  }
  return [...attempts.values()];
}

// Field checks, shared with the benchmark's results file (engine/src/bench/results.ts).
export type Check = (value: unknown) => boolean;

export const count: Check = (v) => Number.isSafeInteger(v) && (v as number) >= 0;
export const amount: Check = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
export const text: Check = (v) => typeof v === "string";
export const time: Check = (v) => typeof v === "string" && !Number.isNaN(Date.parse(v));
export const nullable =
  (check: Check): Check =>
  (v) =>
    v === null || check(v);
export const oneOf =
  (values: readonly unknown[]): Check =>
  (v) =>
    values.includes(v);
export const texts: Check = (v) => Array.isArray(v) && v.every(text);
const outcome: Check = oneOf(OUTCOMES);
export const tokens: Check = (v) => fieldError(v, TOKEN_FIELDS) === null;

const TOKEN_FIELDS: Record<keyof Tokens, Check> = {
  input: count,
  output: count,
  cache_read: count,
  cache_write_5m: count,
  cache_write_1h: count,
};

const FIELDS: Record<LedgerLine["kind"], Record<string, Check>> = {
  attempt: {
    v: count,
    kind: text,
    recorded_at: time,
    ticket: nullable(count),
    pr: nullable(count),
    type: nullable(text),
    risk: nullable(text),
    size: nullable(text),
    agent: text,
    models: texts,
    effort: texts,
    tokens,
    usd: amount,
    started_at: time,
    ended_at: time,
    wall_clock_s: amount,
    outcome,
    review_minutes: nullable(amount),
    sessions: texts,
  },
  outcome: { v: count, kind: text, recorded_at: time, pr: count, outcome },
};

/** What every kind of row may leave out. */
const REPO_FIELD: Record<keyof OfRepo, Check> = {
  repo: (v) => typeof v === "string" && /^[^/\sA-Z]+\/[^/\sA-Z]+$/.test(v),
};

/** The first field that is missing, unexpected or of the wrong type, or null if all are fine. */
function fieldError(
  value: unknown,
  fields: Record<string, Check>,
  optional: Record<string, Check> = {},
): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "not an object";
  const record = value as Record<string, unknown>;
  const extra = Object.keys(record).find((key) => !Object.hasOwn({ ...fields, ...optional }, key));
  if (extra) return `unexpected field "${extra}"`;
  const bad =
    Object.entries(fields).find(
      ([key, check]) => !(Object.hasOwn(record, key) && check(record[key])),
    ) ??
    Object.entries(optional).find(
      ([key, check]) => Object.hasOwn(record, key) && !check(record[key]),
    );
  return bad ? `field "${bad[0]}" is missing or invalid` : null;
}

/**
 * One line of a versioned JSON Lines file (`file` names it in errors), checked against the fields
 * of its `kind` (and those in `optional`, which it may leave out). Throws on anything it can't trust, naming the line; never skips one.
 */
export function checkedLine<T>(
  file: string,
  version: number,
  kinds: Record<string, Record<string, Check>>,
  line: string,
  number: number,
  optional: Record<string, Record<string, Check>> = {},
): T {
  const bad = (why: string): never => {
    throw new Error(
      `${file} line ${number}: ${why}. Fix or remove it by hand; nothing was changed.`,
    );
  };
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    bad("not valid JSON");
  }
  const { v, kind } = (value ?? {}) as { v?: unknown; kind?: unknown };
  if (v !== version) bad(`unknown schema version ${JSON.stringify(v)}`);
  if (!Object.hasOwn(kinds, String(kind))) bad(`unknown kind ${JSON.stringify(kind)}`);
  const error = fieldError(value, kinds[String(kind)] ?? {}, optional[String(kind)]);
  if (error) bad(error);
  return value as T;
}
