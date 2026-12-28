// `ledger record` and `ledger mark`: append an attempt row for a PR, or a later outcome for it.
// GitHub facts come through `gh`, injected so tests can fake it.
import { forRepo, type Gh, ticketLabels } from "../gh.ts";
import type { TranscriptReader } from "./claude-code.ts";
import {
  type AttemptRow,
  appendRow,
  foldAttempts,
  isOf,
  type Outcome,
  type OutcomeRow,
  readLedger,
  rowRepo,
  SCHEMA_VERSION,
} from "./ledger.ts";
import { type PriceTable, priceUsage } from "./prices.ts";

export type { Gh } from "../gh.ts";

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
  /** The GitHub repo, `owner/name`, named with `-R` on every gh call; see readRepo. */
  repo: string;
  /** iStack's own repo, whose rows name none; `repo` when left out. */
  own?: string;
}

export interface RecordDeps extends LedgerDeps {
  gh: Gh;
  reader: TranscriptReader;
  prices: PriceTable;
  /** Whether there is another repo, whose runs may be on branches of the same name. */
  several?: boolean;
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

async function labelsOf(gh: Gh, ticket: number | null) {
  if (ticket === null) return { type: null, risk: null, size: null };
  const issue = JSON.parse(await gh(["issue", "view", String(ticket), "--json", "labels"])) as {
    labels: { name: string }[];
  };
  return ticketLabels(issue.labels);
}

/** A run's branch, which is named alike in every repo (dispatch.ts). */
const RUN_BRANCH = /^istack\//;

export async function recordAttempt(options: RecordOptions, deps: RecordDeps): Promise<AttemptRow> {
  const { pr, transcript, from, to, reviewMinutes } = options;
  const gh = forRepo(deps.gh, deps.repo);
  const fields = "headRefName,state,closingIssuesReferences";
  const pull = JSON.parse(await gh(["pr", "view", String(pr), "--json", fields])) as PullRequest;
  const ticket = pull.closingIssuesReferences[0]?.number ?? null;
  if (deps.several && !transcript && RUN_BRANCH.test(pull.headRefName)) {
    throw new Error(
      `Branch ${pull.headRefName} may be a run's in another of your repos too, so its transcripts can't be told apart: name this one's with --transcript.`,
    );
  }
  const used = await deps.reader.read({ branch: pull.headRefName, transcript, from, to });
  const priced = priceUsage(deps.prices, used);
  const row: AttemptRow = {
    v: SCHEMA_VERSION,
    kind: "attempt",
    recorded_at: deps.now().toISOString(),
    ticket,
    pr,
    ...rowRepo(deps.repo, deps.own ?? deps.repo),
    ...(await labelsOf(gh, ticket)),
    agent: deps.reader.agent,
    models: priced.models,
    effort: priced.effort,
    tokens: priced.tokens,
    usd: priced.usd,
    started_at: priced.started_at,
    ended_at: priced.ended_at,
    wall_clock_s: priced.wall_clock_s,
    outcome: OUTCOME_OF_STATE[pull.state],
    review_minutes: reviewMinutes ?? null,
    sessions: priced.sessions,
  };
  await appendRow(deps.ledger, row);
  return row;
}

export async function markOutcome(
  pr: number,
  outcome: Outcome,
  deps: LedgerDeps,
): Promise<OutcomeRow> {
  const { repo, own = repo } = deps;
  const attempts = foldAttempts(await readLedger(deps.ledger));
  if (!attempts.some((attempt) => attempt.pr === pr && isOf(attempt, repo, own))) {
    throw new Error(`The ledger has no attempt for PR ${pr}; record it first.`);
  }
  const line: OutcomeRow = {
    v: SCHEMA_VERSION,
    kind: "outcome",
    recorded_at: deps.now().toISOString(),
    pr,
    ...rowRepo(repo, own),
    outcome,
  };
  await appendRow(deps.ledger, line);
  return line;
}
