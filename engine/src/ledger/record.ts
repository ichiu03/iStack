// `ledger record` and `ledger mark`: append an attempt row for a PR, or a later outcome for it.
// GitHub facts come through `gh`, injected so tests can fake it.
import type { TranscriptReader } from "./claude-code.ts";
import {
  type AttemptRow,
  appendLine,
  foldAttempts,
  type Outcome,
  type OutcomeRow,
  readLedger,
  SCHEMA_VERSION,
} from "./ledger.ts";
import { costUsd, type PriceTable } from "./prices.ts";

/** Runs `gh` with these arguments and resolves to its stdout. */
export type Gh = (args: string[]) => Promise<string>;

export interface RecordOptions {
  pr: number;
  transcript?: string;
  from?: Date;
  to?: Date;
  reviewMinutes?: number;
}

export interface LedgerDeps {
  ledger: string;
  now: () => Date;
}

export interface RecordDeps extends LedgerDeps {
  gh: Gh;
  reader: TranscriptReader;
  prices: PriceTable;
}

interface PullRequest {
  headRefName: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  closingIssuesReferences: { number: number }[];
}

const OUTCOME_OF_STATE: Record<PullRequest["state"], Outcome> = {
  OPEN: "open",
  CLOSED: "closed",
  MERGED: "merged",
};

async function ticketLabels(gh: Gh, ticket: number | null) {
  if (ticket === null) return { type: null, risk: null, size: null };
  const issue = JSON.parse(await gh(["issue", "view", String(ticket), "--json", "labels"])) as {
    labels: { name: string }[];
  };
  const label = (prefix: string) =>
    issue.labels.find((l) => l.name.startsWith(`${prefix}:`))?.name.slice(prefix.length + 1) ??
    null;
  return { type: label("type"), risk: label("risk"), size: label("size") };
}

export async function recordAttempt(options: RecordOptions, deps: RecordDeps): Promise<AttemptRow> {
  const { pr, transcript, from, to, reviewMinutes } = options;
  const fields = "headRefName,state,closingIssuesReferences";
  const pull = JSON.parse(
    await deps.gh(["pr", "view", String(pr), "--json", fields]),
  ) as PullRequest;
  const ticket = pull.closingIssuesReferences[0]?.number ?? null;
  const used = await deps.reader.read({ branch: pull.headRefName, transcript, from, to });
  const row: AttemptRow = {
    v: SCHEMA_VERSION,
    kind: "attempt",
    recorded_at: deps.now().toISOString(),
    ticket,
    pr,
    ...(await ticketLabels(deps.gh, ticket)),
    agent: deps.reader.agent,
    models: used.models,
    effort: used.effort,
    tokens: used.tokens,
    usd: costUsd(deps.prices, used.byModel),
    started_at: used.startedAt,
    ended_at: used.endedAt,
    wall_clock_s: (Date.parse(used.endedAt) - Date.parse(used.startedAt)) / 1000,
    outcome: OUTCOME_OF_STATE[pull.state],
    review_minutes: reviewMinutes ?? null,
    sessions: used.sessions,
  };
  await appendLine(deps.ledger, row);
  return row;
}

export async function markOutcome(
  pr: number,
  outcome: Outcome,
  deps: LedgerDeps,
): Promise<OutcomeRow> {
  const attempts = foldAttempts(await readLedger(deps.ledger));
  if (!attempts.some((attempt) => attempt.pr === pr)) {
    throw new Error(`The ledger has no attempt for PR ${pr}; record it first.`);
  }
  const line: OutcomeRow = {
    v: SCHEMA_VERSION,
    kind: "outcome",
    recorded_at: deps.now().toISOString(),
    pr,
    outcome,
  };
  await appendLine(deps.ledger, line);
  return line;
}
