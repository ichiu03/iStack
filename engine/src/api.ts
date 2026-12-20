// The engine's contract and shared configuration. The app may import this file, and nothing
// else from engine/.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const ENGINE_NAME = "istack-engine";
export const DEFAULT_PORT = 47474;

export type Voice = "on" | "off";
export type VoiceSetting = Voice | "unset";

export interface Health {
  name: typeof ENGINE_NAME;
  pid: number;
  /** Which build of the engine is running; see buildId. */
  build: string;
}

export interface Settings {
  voice: VoiceSetting;
}

/** Effort is low, medium or high, never higher; medium when nothing is saved. */
export const EFFORTS = ["low", "medium", "high"] as const;
export type Effort = (typeof EFFORTS)[number];
export const DEFAULT_EFFORT: Effort = "medium";

export interface EffortSetting {
  effort: Effort;
}

/** One agent from `.istack/agents.yaml`: on if the user said so, else the registry's `enabled`. */
export interface AgentSwitch {
  name: string;
  enabled: boolean;
}

export interface AgentSwitches {
  agents: AgentSwitch[];
}

export const REPORT_WINDOWS = ["7d", "30d", "all"] as const;
export type ReportWindow = (typeof REPORT_WINDOWS)[number];

/** `pnpm ledger report` as data: the same heading, notes, groups and figures, cell for cell. */
export interface LedgerReport {
  /** Attempts in the whole ledger; 0 means nothing has been recorded yet. */
  attempts: number;
  heading: string;
  notes: string[];
  columns: string[];
  sections: { title: string; rows: string[][] }[];
}

/**
 * A ticket's place in the conductor, from synced to merged. Transitions: `TRANSITIONS` in
 * engine/src/conductor/store.ts, drawn in docs/architecture.md.
 */
export const TICKET_STATES = [
  "new",
  "awaiting_approval",
  "approved",
  "running",
  "in_review",
  "merged",
  "needs_user",
] as const;
export type TicketState = (typeof TICKET_STATES)[number];

/**
 * The issue as GitHub last showed it: open and labelled `status:triage`, closed, open but no
 * longer labelled, or gone (deleted, or `gh` can't resolve it). A GitHub fact, kept apart from
 * the conductor's state; nothing is deleted.
 */
export type GithubStatus = "open" | "closed" | "unlabelled" | "gone";

/** One row of the conductor's ticket store, keyed by repo and number. Times are ISO strings. */
export interface Ticket {
  /** The GitHub repo, `owner/name`. */
  repo: string;
  number: number;
  title: string;
  /** From the issue's `type:`, `risk:`, `size:` and `complexity:` labels; null when it has none. */
  type: string | null;
  risk: string | null;
  size: string | null;
  complexity: string | null;
  state: TicketState;
  github: GithubStatus;
  /** When the issue was opened on GitHub. */
  filed_at: string;
  /** When the store first saw it. */
  created_at: string;
  /** When any field last changed; a sync that changes nothing leaves it. */
  updated_at: string;
}

/** What a sync of one repo did: its issues added or changed, then every ticket in the store. */
export interface SyncResult {
  repo: string;
  added: number[];
  updated: number[];
  tickets: Ticket[];
}

/**
 * Where the conductor sends a ticket, and why. A ticket in `awaiting_approval` has one with an
 * agent; one in `needs_user` has only the reason (too big, or no agent available); a `new` ticket
 * has none.
 */
export interface Route {
  agent: string | null;
  /** The model id from the agent's `models:` in `.istack/agents.yaml`. */
  model: string | null;
  effort: Effort | null;
  /** The soft budget, from `budgets` by the ticket's size. */
  minutes: number | null;
  usd: number | null;
  /** The matched rule, the facts behind it, the fallback, the effort and the budget, in words. */
  reason: string;
  routed_at: string;
}

export interface RoutedTicket extends Ticket {
  route: Route | null;
}

/**
 * What routing one repo did: its tickets sent to approval or to the user (a waiting ticket whose
 * labels changed since it was routed is routed again and counted here too), those withdrawn from
 * approval because their issue closed, lost its label or is gone (back to `new`), then every
 * ticket in the store with its route.
 */
export interface RouteResult {
  repo: string;
  routed: number[];
  needs_user: number[];
  withdrawn: number[];
  tickets: RoutedTicket[];
}

/** Names one ticket in a request: the repo, `owner/name`, and the issue number. */
export interface TicketKey {
  repo: string;
  number: number;
}

/** An agent and model the user may reassign a ticket to: the agent is on and has an adapter. */
export interface AgentChoice {
  agent: string;
  /** The model's key under the agent's `models:` in `.istack/agents.yaml`, e.g. "default". */
  model: string;
  /** The model id, as a route stores it. */
  id: string;
}

/**
 * A ticket waiting for approval as the queue shows it. `version` stands for its route's agent,
 * model, effort and budget, and its issue's body: approving sends it back, so the user approves
 * only what they saw. `excerpt` is the start of the issue body, whitespace collapsed.
 */
export interface WaitingTicket extends RoutedTicket {
  version: string;
  excerpt: string;
  /** Why this agent and model and not the others, in plain words (explainRoute). */
  why: string;
}

/** A ticket sent to the user. */
export interface StoppedTicket extends RoutedTicket {
  /** The PR its runs opened, if any: while it is open, the user may ask for another review. */
  pr: number | null;
}

/**
 * What the approval view shows for the conductor's repo: tickets waiting for the user's approval,
 * those approved and waiting for a run, those sent to the user, and the agents a ticket may be
 * reassigned to.
 */
export interface ApprovalQueue {
  repo: string;
  awaiting_approval: WaitingTicket[];
  approved: RoutedTicket[];
  needs_user: StoppedTicket[];
  choices: AgentChoice[];
}

/** What a PR names as proof of a done criterion, and whether GitHub bears it out. */
export interface Proof {
  /** A test file at the head, a CI job or step, or a screenshot in CI's `e2e-results`. */
  kind: "test" | "ci" | "screenshot";
  name: string;
  ok: boolean;
  /** What was checked, in words: "at the head; `Run pnpm test` passed". */
  note: string;
  link: string | null;
}

/**
 * proven: every proof the PR names for it checks out; unproven: none named, or one doesn't check
 * out; inconclusive: the PR says so (shown, never counted as proven); unmet: the reviewer says so.
 */
export type CriterionStatus = "proven" | "unproven" | "inconclusive" | "unmet";

/** One of the ticket's done criteria (C1, C2, … in order) with the PR's proof for it. */
export interface CriterionEvidence {
  id: string;
  text: string;
  /** The check the ticket names for it ("Check: …"), or null. */
  check: string | null;
  status: CriterionStatus;
  /** Why it has that status, in one line. */
  why: string;
  /** The PR's row for it in "Done criteria and proof": the worker's claim, or null. */
  claim: string | null;
  proof: Proof[];
  /** The reviewer's status and line for it, or null with no verdict. */
  review: string | null;
}

/** A gate on the head commit: CI, or `test-guard` (which may fail only for want of the label). */
export type GateState = "success" | "failure" | "pending" | "missing" | "needs-label";

export interface Gate {
  state: GateState;
  /** In words: "run 123 concluded success", or the guard's own description. */
  summary: string;
  link: string | null;
}

/**
 * Layer 6's done check on one PR, as the evidence page shows it, worked out from GitHub (through
 * gh) and an optional review verdict. Every link is built by the engine from the repo and IDs,
 * never taken from GitHub's answers or PR text; PR text is plain text, control characters removed
 * and length capped, and the window shows it only as text.
 */
export interface EvidencePage {
  repo: string;
  pr: { number: number; title: string; head: string; link: string };
  ticket: { number: number; title: string; goal: string; link: string } | null;
  /** Ready for the user. Flags still go with it; reasons say why it isn't. */
  done: boolean;
  /**
   * Everything but the review passes: CI, the guard, the proof comment, the ticket and its
   * criteria. Not done all the same until a ship verdict on the head (plan rule 4).
   */
  gatesPass: boolean;
  reasons: string[];
  flags: string[];
  ci: Gate;
  guard: Gate;
  /** CI's proof comment on the PR: for the head commit, for an older one, or none. */
  proofComment: { state: "current" | "stale" | "missing"; link: string | null };
  criteria: CriterionEvidence[];
  /** The PR's "Test changes" section, as the worker wrote it. */
  testChanges: string;
  verdict: {
    verdict: string;
    reviewedHead: string;
    /** It judged the PR's current head. */
    current: boolean;
    summary: string;
    findings: number;
    adapter: string;
  } | null;
}

/**
 * How a run ended: still `running`; `pr` (it asked for a PR, which the engine opened); `failed`
 * (it ended without one, or with an error); `killed` (past its hard time or dollar budget);
 * `orphaned` (the engine stopped or restarted mid-run); `unstarted` (claude never ran: no
 * clone, no `claude`); `superseded` (a fix run whose PR was merged, closed or pushed to while it
 * ran, so nothing of it was pushed). Only `failed` and `killed` count toward `max_failed_attempts`.
 */
export const RUN_OUTCOMES = [
  "running",
  "pr",
  "failed",
  "killed",
  "orphaned",
  "unstarted",
  "superseded",
] as const;
export type RunOutcome = (typeof RUN_OUTCOMES)[number];

/** One run of a worker on a ticket: an attempt. Times are ISO strings. */
export interface Attempt {
  repo: string;
  number: number;
  /** 1 for the ticket's first run, counting up; never reused. */
  attempt: number;
  agent: string;
  model: string;
  effort: Effort;
  /** The soft budget the brief states; the run is stopped at these × `hard_multiplier`. */
  minutes: number;
  usd_budget: number;
  branch: string;
  /** The run's private clone (`~/.istack/work/<repo>/issue-<n>-<a>`); named when it was a worktree. */
  worktree: string;
  /** The run's plain-text log file. */
  log: string;
  /** The Claude Code session id, so its transcript can be found. */
  session: string;
  /**
   * The engine process that supervises the run: its pid and start time (as `ps -o lstart`
   * prints it), so a restarted engine takes over only runs whose engine is gone.
   */
  owner_pid: number;
  owner_started: string;
  pid: number | null;
  started_at: string;
  ended_at: string | null;
  outcome: RunOutcome;
  /** Why it ended, in words, including any action it was denied. */
  reason: string | null;
  pr: number | null;
  /** Dollars so far (API list-price equivalent): from its stream while it runs, then its transcript. */
  usd: number;
  /**
   * The PR this run fixes after a review asked for it (its branch is that PR's, and it starts from
   * its head); null or absent for a run that opens its own.
   */
  fix_pr?: number | null;
}

/** Where the review of a ticket's PR at its current head stands. */
export interface ReviewView {
  /** Null while the review runs. Any other verdict moves the ticket out of review. */
  verdict: "ship" | null;
  head: string;
  adapter: string;
  /** Layer 6's done check after `ship`: ready for the user; null before it has run. */
  done: boolean | null;
  /** The done check's reasons, then its flags. */
  notes: string[];
}

/** A ticket that is running or in review, with its latest attempt and the end of its log. */
export interface RunView extends RoutedTicket {
  attempt: Attempt;
  log_tail: string[];
  /** For a ticket in review: its review, or null while CI hasn't finished on the PR's head. */
  review: ReviewView | null;
  /** For one in review: why its review hasn't started, when that isn't CI still running. */
  review_wait: string | null;
}

/**
 * Whether the engine reviews on its own: `off` by `review.enabled` in `.istack/agents.yaml` (or
 * because those settings can't be read, then with why), or `paused`, since the reviewer itself
 * failed (`why`), until the user resumes or an engine start's one try works.
 */
export interface ReviewsState {
  state: "on" | "off" | "paused";
  why: string | null;
}

/** The conductor repo's tickets that are running or in review. */
export interface Runs {
  repo: string;
  running: RunView[];
  in_review: RunView[];
  reviews: ReviewsState;
}

/**
 * The engine's routes. Answers are JSON; a write needs `content-type: application/json` and
 * answers 400 for a value it won't store, leaving the file unchanged.
 * - GET health: Health
 * - GET settings: Settings. PUT settings {voice: "on" | "off"}: Settings
 * - GET agents: AgentSwitches. PUT `${agents}/<name>` {enabled: boolean}: AgentSwitches; 404
 *   for a name not in the registry
 * - GET effort: EffortSetting. PUT effort {effort}: EffortSetting
 * - GET `${ledgerReport}?window=7d|30d|all`: LedgerReport; 500 with the reader's error, naming
 *   the line, when the ledger can't be read
 * - POST conductorSync {}: SyncResult. Pulls open `status:triage` issues through `gh` into the
 *   ticket store; 500 with gh's error when it fails, leaving the store unchanged
 * - POST conductorRoute {}: RouteResult. Routes the repo's `new` tickets whose issue is open, by
 *   `.istack/agents.yaml` and the user's switches and default effort
 * - GET conductorQueue: ApprovalQueue, for the repo the conductor works on
 * - The user's decisions on one ticket, each {repo, number, ...}: RoutedTicket. Each reads and
 *   changes the ticket in one transaction: 404 for an unknown ticket, 409 when it is no longer in
 *   the state the decision needs (it moved since the queue was read), 400 for a bad value or a
 *   repo other than the engine's. On an `awaiting_approval` ticket:
 *   - POST conductorApprove {repo, number, version}: to `approved`, `version` being the queue's
 *     (WaitingTicket); also 409 when the route changed since, its agent can't take work, or its
 *     issue isn't open
 *   - POST conductorReassign {repo, number, agent, model?}: the agent and its model (a key under
 *     its `models:`, default "default"); 400 unless it is one of the queue's `choices`
 *   - POST conductorEffort {repo, number, effort}: low, medium or high, never higher
 *   - POST conductorSendBack {repo, number}: to `needs_user`, keeping why in the reason
 *   On others:
 *   - POST conductorUnapprove {repo, number}: an `approved` ticket back to `awaiting_approval`
 *   - POST conductorRequeue {repo, number}: a `needs_user` ticket back to `new`, for routing again
 *   - POST conductorDispatch {repo, number}: starts a worker on an `approved` ticket, answering
 *     its Attempt once the run has started. 409 when the agent is at its concurrency, the day's
 *     spend has reached `daily_cap_usd`, or the ticket no longer fits its route (issue not open,
 *     agent off, labels changed, no budget), which also sends it back to `awaiting_approval`
 *     with the reason, or to `in_review` when the PR it was to fix merged or got new commits;
 *     503 when this engine runs no workers, or has the sandbox off
 *   - POST conductorReviewAgain {repo, number}: a `needs_user` ticket back to `in_review`, its
 *     earlier reviews no longer counted; 409 unless its PR is open and reviews are on
 * - POST conductorResumeReviews {}: ReviewsState. Ends a pause of automatic reviews
 * - GET conductorRuns: Runs, the running and in-review tickets with their log tails
 * - POST evidence {pr}: EvidencePage, Layer 6's done check on that PR of the engine's repo, read
 *   from GitHub through gh, with the conductor's stored verdict and the ticket body the user
 *   approved when one of its runs opened the PR; 400 for a bad number, 500 with gh's error when
 *   it fails. A POST with a JSON body so that no web page can make the engine run gh with the
 *   user's login (a GET could come from an <img>).
 * Every write answers 400 for a body that isn't a JSON object.
 */
export const ROUTES = {
  health: "/health",
  settings: "/settings",
  agents: "/settings/agents",
  effort: "/settings/effort",
  ledgerReport: "/ledger/report",
  conductorSync: "/conductor/sync",
  conductorRoute: "/conductor/route",
  conductorRequeue: "/conductor/requeue",
  conductorReviewAgain: "/conductor/review-again",
  conductorResumeReviews: "/conductor/resume-reviews",
  conductorQueue: "/conductor/queue",
  conductorApprove: "/conductor/approve",
  conductorReassign: "/conductor/reassign",
  conductorEffort: "/conductor/effort",
  conductorSendBack: "/conductor/send-back",
  conductorUnapprove: "/conductor/unapprove",
  conductorDispatch: "/conductor/dispatch",
  conductorRuns: "/conductor/runs",
  evidence: "/evidence",
} as const;

/** The engine's port: ISTACK_ENGINE_PORT if set, else DEFAULT_PORT. */
export function enginePort(env: NodeJS.ProcessEnv): number {
  const raw = env.ISTACK_ENGINE_PORT;
  if (raw === undefined || raw === "") return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`ISTACK_ENGINE_PORT must be a port number, got "${raw}"`);
  }
  return port;
}

/** The user's settings file, shared with Alfred's voice-mode.sh. */
export function settingsPath(env: NodeJS.ProcessEnv): string {
  return env.ISTACK_SETTINGS || join(homedir(), ".istack", "settings");
}

/** Where an engine the app starts writes its output: next to the settings file. */
export function engineLogPath(env: NodeJS.ProcessEnv): string {
  return join(dirname(settingsPath(env)), "engine.log");
}

/**
 * A fingerprint of the engine's code: a hash of the .js or .ts files in its folder and below
 * (the server serves the ledger's report). The app compares it with a running engine's, so after
 * a rebuild it replaces the old engine.
 */
export async function buildId(dir: string): Promise<string> {
  const hash = createHash("sha256");
  const all = await readdir(dir, { recursive: true });
  const files = all.filter((name) => /\.(js|ts)$/.test(name)).sort();
  for (const name of files) hash.update(name).update(await readFile(join(dir, name)));
  return hash.digest("hex").slice(0, 16);
}
