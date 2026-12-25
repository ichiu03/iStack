// A run's decision log, as pstack's `show-me-your-work` has its worker keep it: a TSV with a row per
// decision, in its outbox. The engine takes it once the run ended, however it did, and keeps it with
// the attempt (decision-rows.ts) for the user to read from the ticket. Untrusted text. Nothing wrong
// with it ever fails a run: then none is kept, and the ticket says why. See docs/architecture.md, "Runs".
import type { Attempt, DecisionRow, RunDecisions, TicketDecisions, TicketKey } from "../api.ts";
import { outbox } from "./claude-worker.ts";
import type { KeptLog } from "./decision-rows.ts";
import { handedText } from "./handed-in.ts";
import { readHanded } from "./isolation.ts";
import { findSecret } from "./secrets.ts";
import type { TicketStore } from "./store.ts";

/** Where the worker writes it. */
export const decisionsFile = (log: string) => `${outbox(log)}/decisions.tsv`;
/** The most of it, in bytes, that is kept: over it, none is. */
export const DECISIONS_LIMIT = 128 * 1024;
/** The most characters of a cell that are kept. */
const CELL = 1000;
/** pstack's columns, in order (references/decision-log-template.tsv). */
export const DECISIONS_HEADER = "ts\tphase\tdecision\twhy\tevidence\tresult";
/** What `ts` starts with: its log.sh writes the full time, a worker by hand maybe only the day. */
const TIME = /^\d{4}-\d\d-\d\d/;

const none = (note: string): KeptLog => ({ log: null, note });

/** The log of a run that has ended, checked and cleaned, or why there is none; never throws. */
export async function takeDecisions({
  log,
  worktree,
}: Pick<Attempt, "log" | "worktree">): Promise<KeptLog> {
  let text: string | null;
  try {
    text = await readHanded(log, decisionsFile(log), DECISIONS_LIMIT);
  } catch (error) {
    const huge = / is over \d+ bytes$/.test((error as Error).message);
    return none(huge ? "The one it left was too long to keep." : "The one it left can't be read.");
  }
  if (text === null) return none("The run left none.");
  if (findSecret(text)) {
    return none("The one it left holds something that looks like a password or a key.");
  }
  return cleaned(text, worktree);
}

/** Its rows with no path of this Mac: one in the run's clone is given as in the repo. */
function cleaned(text: string, clone: string): KeptLog {
  // A header may come again: log.sh writes one more when it can't see that the file has any.
  const lines = text.split(/\r\n?|\n/).filter((line) => line.trim() && line !== DECISIONS_HEADER);
  if (!lines.length) return none("The one it left is empty.");
  const cell = (words: string) => handedText(words, clone, CELL);
  const rows = lines
    .map((line) => line.split("\t"))
    .filter((cells) => cells.length === 6 && TIME.test(cells[0] ?? "") && cells[2]?.trim());
  if (!rows.length) return none("The one it left can't be read.");
  const left = lines.length - rows.length;
  const lost = left === 1 ? "1 line of it" : `${left} lines of it`;
  return {
    log: [DECISIONS_HEADER, ...rows.map((cells) => cells.map(cell).join("\t"))].join("\n"),
    note: left ? `${lost} can't be read, so not every decision is here.` : null,
  };
}

/** Whether any of the ticket's runs left one, for the board; none before a run has ended. */
export function ticketDecisions(
  store: TicketStore,
  { repo, number }: TicketKey,
): { decisions?: TicketDecisions } {
  const runs = store.decisionNotes(repo, number);
  const last = runs.at(-1);
  if (!last) return {};
  const kept = runs.some((one) => one.kept);
  return { decisions: { kept, note: kept ? null : last.note } };
}

/** Every run's log, the last run's first. */
export function runDecisions(store: TicketStore, repo: string, number: number): RunDecisions[] {
  return store
    .decisionLogs(repo, number)
    .map(({ attempt, log, note }) => ({ attempt, note, rows: rowsOf(log) }))
    .reverse();
}

const rowsOf = (log: string | null): DecisionRow[] =>
  (log?.split("\n").slice(1) ?? []).map((line) => {
    const [ts = "", phase = "", decision = "", why = "", evidence = "", result = ""] =
      line.split("\t");
    return { ts, phase, decision, why, evidence, result };
  });
