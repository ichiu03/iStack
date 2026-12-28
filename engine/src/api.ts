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

/** How hard an agent works on a ticket: low, medium or high, never higher. */
export const EFFORTS = ["low", "medium", "high"] as const;
export type Effort = (typeof EFFORTS)[number];

/**
 * The parts Claude plays: the builder of a ticket, also of its next tries and fixes; the final check,
 * whoever does it, and the changes planted to test it, which it must not be able to tell apart; Alfred;
 * his drafts of what agents report; and his rough versions.
 */
export const ROLES = ["builder", "checker", "alfred", "drafts", "rough"] as const;
export type Role = (typeof ROLES)[number];

/** What a role runs on: a model's id, and how hard it thinks. */
export interface RoleTerms {
  model: string;
  effort: Effort;
}

export interface RoleSetting extends RoleTerms {
  role: Role;
  /** While it isn't the usual: "not the usual Opus 5.6, medium effort". */
  not_usual?: string;
}

/** What each role's next run runs on (engine/src/roles.ts). */
export interface RolesSetting {
  /** What a role runs on that the user hasn't changed. */
  usual: RoleTerms;
  roles: RoleSetting[];
  /** The models a role may run on: those with a price in `.istack/prices.yaml`. */
  models: { id: string; name: string }[];
}

/** How the one-page window looks: one app, three skins. Midnight when nothing valid is saved. */
export const LOOKS = ["arcade", "kitchen", "midnight"] as const;
export type Look = (typeof LOOKS)[number];
export const DEFAULT_LOOK: Look = "midnight";

export interface LookSetting {
  look: Look;
}

/**
 * Whether tickets run on GitHub's machines, unless they say that they need the Mac. Off unless a valid
 * `on` is saved: it needs the repo's cloud workflow switched on too (.github/workflows/cloud-run.yml).
 */
export interface CloudSetting {
  cloud: Voice;
  /** Where a run there ends (cloud-limits.ts). */
  limit: { minutes: number; usd: number };
  /** Why it is off for a repo that can't have it, whatever is saved; left out for iStack's own. */
  why?: string;
}

/** A change that was wrong on purpose, which the final check passed (conductor/planted.ts). */
export interface PlantedMiss {
  id: number;
  /** What the change was called. */
  title: string;
  /** The way it was wrong ("it hides an error"), and what was wrong, in a sentence. */
  how: string;
  wrong: string;
  /** What the check said of it. */
  said: string;
  /** When (ISO). */
  at: string;
}

/** The pstack every run works by, and a newer one that waits for the user (pstack/newest.ts). */
export interface PstackView {
  /** The update it came by, for the user to go back from; null for the copy iStack ships. */
  id: number | null;
  version: string;
  commit: string;
  /** What was new in it, in the words of the agent that read it; null for the copy iStack ships. */
  changed: string | null;
  waiting: PstackWaiting | null;
}

export interface PstackWaiting {
  /** 0 for none: no look for a newer one has worked for a week, as `why` says. */
  id: number;
  /** "" when it couldn't be read as far as that. */
  version: string;
  /** False when runs couldn't work by it: then there is nothing to choose. */
  usable: boolean;
  changed: string;
  /** What is odd in it, or why runs couldn't work by it, each in a sentence. */
  why: string[];
}

/**
 * Whether the final check is now and then given a change that is wrong on purpose, to see if it is
 * caught. On unless a valid `off` is saved. It is never on GitHub, and nothing can merge it.
 */
export interface PlantedSetting {
  planted: Voice;
  /** One for about this many changes checked: `planted_every` in the settings file. */
  every: number;
  /** What the last ones came to: `held` was passed to the user, and `unknown` never got that far. */
  last: { caught: number; held: number; missed: number; unknown: number };
  /** Those that passed, until the user has seen them. */
  missed: PlantedMiss[];
}

/** Whether the engine merges by itself a PR that passed everything. Off when nothing valid is saved. */
export interface AutoMergeSetting {
  auto_merge: Voice;
  /**
   * Why nothing is merged by itself even while it is on, in plain words: automatic reviews are off
   * or paused, and only what a review passed is ever merged; or the default branch fails its checks
   * since something the engine merged. Null while neither is so.
   */
  held: string | null;
}

/**
 * What a run's dollars are, all counted at API prices: usage of the user's Claude plan, real charges,
 * some of each, or not known (`cost_kind` in `.istack/agents.yaml`).
 */
export type CostKind = "plan" | "charge" | "mixed" | "unknown";

/**
 * The daily money limit, the only limit there is: at it, runs that are going are saved and paused, and
 * nothing new starts. On unless a valid `off` is saved.
 */
export interface DailyLimitSetting {
  daily_limit: Voice;
  /** What today may cost, whether the limit is on or off: the user's own for today, else the usual. */
  limit_usd: number;
  /** The usual, `daily_cap_usd` in `.istack/agents.yaml`, while today has another: from tomorrow it counts again. */
  usual_usd?: number;
  /** Dollars spent since local midnight. */
  today_usd: number;
  /** What the engine's agents' dollars are. */
  cost: CostKind;
}

/**
 * The names agents go by in the window, the user's to edit: each run and each review is given one at
 * random as it starts. For people only: never in a prompt, a branch, a commit, on GitHub or in the
 * ledger. Alfred keeps his own.
 */
export const STARTING_NAMES: readonly string[] = [
  ...["Bob", "Ricky", "Sam", "Lucy", "Max", "Nina", "Joe", "Rosa", "Leo", "Molly"],
  ...["Gus", "Penny", "Hank", "Ruby", "Otto", "Daisy", "Frank", "Olive", "Walt", "Kim"],
];
/** The longest a name may be, in characters, and how many the list may hold. */
export const NAME_LENGTH = 20;
export const MOST_NAMES = 50;

/** The outside reviewer: whose own review on GitHub a pull request waits for before iStack merges it. */
export interface OutsideSetting {
  /** Its login on GitHub, such as `coderabbitai[bot]`; "" while there is none. */
  login: string;
}

/** What the user can settle of the outside reviewer's seat, on a ticket that came to them. */
export interface OutsideView {
  login: string;
  /** It gave neither a yes nor a no, so it can be asked again too; false when it still asked for changes. */
  silent: boolean;
  /** It left words then, which only the user can judge. */
  wrote?: true;
}

export interface NamesSetting {
  names: string[];
  /** Whether these are the starting names. */
  starting: boolean;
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

/** What one window of the ledger comes to: the report's "Overall" row as numbers, unrounded. */
export interface ResultNumbers {
  attempts: number;
  /** Tickets merged and not reverted. */
  shipped: number;
  /** Every attempt's dollars over the shipped tickets; null when none shipped. */
  usd_per_shipped: number | null;
  /** Attempts merged, those reverted since included, and how many of them were reverted. */
  merged: number;
  undone: number;
  /** undone / merged, from 0 to 1; null when none merged. */
  undone_rate: number | null;
  /** The user's minutes per shipped ticket: unknown when an attempt has none; null when none shipped. */
  review_minutes: number | "unknown" | null;
}

/** The results Shipped opens, from the code behind `pnpm ledger report`, so the two agree. */
export interface Results {
  window: ReportWindow;
  current: ResultNumbers;
  /** The window of the same length before it; null for `all`. */
  previous: ResultNumbers | null;
  /** What the user approved in the window; left out while they approved nothing in it. */
  approvals?: Approvals;
}

/** The changes the user approved: how long they looked first, and which went wrong later. */
export interface Approvals {
  approved: number;
  /** How many of them they looked at in the window, and the mean minutes of those; null for none. */
  looked: number;
  minutes: number | null;
  /** Those undone or fixed within 30 days, first approved first. */
  wrong: ApprovedWrong[];
  /** The code's history couldn't be read: only what the ticket store and the ledger know is in `wrong`. */
  no_history?: true;
}

/** A change the user approved that was undone or fixed later (docs/architecture.md says what counts). */
export interface ApprovedWrong {
  /** The ticket's number. */
  number: number;
  how: "undone" | "fixed";
  /** The ticket or pull request that did it; null when none is known. */
  by: number | null;
}

/** One visit of the user's to a ticket's page while it waits for their yes, as long as it is by now. */
export interface LookedAt {
  /** Names the visit: a name never used before. */
  visit: string;
  /** The pull request the page showed. */
  pr: number;
  /** What the page waited for: their merge, or their label. */
  waits: "check" | "label";
  ms: number;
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
 * agent; one in `needs_user` has only the reason (no agent available); a `new` ticket
 * has none.
 */
export interface Route {
  agent: string | null;
  /** The model id from the agent's `models:` in `.istack/agents.yaml`. */
  model: string | null;
  effort: Effort | null;
  /** Null. A route from before the daily limit was the only one still names the budget it had. */
  minutes: number | null;
  usd: number | null;
  /** The matched rule, the facts behind it, the fallback and what the user changed, in words. */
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
 * model and effort, and its issue's body: approving sends it back, so the user approves
 * only what they saw. `excerpt` is the start of the issue body, whitespace collapsed.
 */
export interface WaitingTicket extends RoutedTicket {
  version: string;
  excerpt: string;
  /** Why this agent and model and not the others, in plain words (explainRoute). */
  why: string;
  /** For a high-risk ticket: the plan approving it okays, or that it needs one first (PlanView). */
  plan?: PlanView;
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

/** One of a ticket's done criteria: C1, C2, … in order, as the done check numbers them. */
export interface DoneItem {
  id: string;
  text: string;
  /** The check it names ("Check: …"), or null. */
  check: string | null;
}

/**
 * What a ticket is for, from its issue's `### Goal`, `### Why` and `### Done criteria`: the body
 * the user approved once they have, else the issue as last synced. Untrusted text made plain and
 * length capped, as on the evidence page; show it only as text.
 */
export interface TicketBrief {
  goal: string | null;
  /** Its `### Why`, then what is already known and its limits, when it has those. */
  reasoning: string | null;
  /** The proof the user wants to see (`### Proof wanted`); left out for a ticket that doesn't say. */
  proof_wanted?: string;
  /** Empty when the ticket lists none. An id here names the same criterion in EvidencePage. */
  done: DoneItem[];
  /** The body's own text, for a ticket that lacks any of the three; null for one with all, or no body. */
  text: string | null;
}

/** An existing test a ticket names as changing, and why it does. */
export interface NamedTest {
  /** From the repo's root. */
  path: string;
  why: string;
}

/** What a file a run kept as evidence is: a video or a picture of the real window, or what a command printed. */
export type ShownKind = "video" | "picture" | "output";

/** One file of a Shown, in its folder. */
export interface ShownFile {
  file: string;
  kind: ShownKind;
  /** What it shows, in a few words: the steps filmed, the picture's name, the command. */
  says: string;
}

/**
 * What a run showed once with `prove.ts` (.claude/skills/verify-istack): the real window used on sample
 * data, or a command run. The run's own word for it, since its agent could write any of it.
 */
export interface Shown {
  v: 1;
  /** Its folder's name, by which a done criterion can point at a file: `<name>/<file>`. */
  name: string;
  /** ISO time. */
  at: string;
  /** The commit of the code it ran; `changed` when there were changes on top not committed yet. */
  commit: string;
  changed: boolean;
  /**
   * What was done, in order, and what each answered; a word with a space is quoted. A failed one is the
   * last; `unstarted`: its program couldn't be started or found, so its failing shows nothing.
   */
  steps: { line: string; ok: boolean; answer: string; unstarted?: true }[];
  /** Every step worked. */
  ok: boolean;
  files: ShownFile[];
}

/** What one run of a ticket showed, as it is kept on this Mac (conductor/evidence-kept.ts). */
export interface RunShown {
  attempt: number;
  /** ISO time it was kept. */
  at: string;
  /** What it left that isn't kept, and why, in plain words. */
  notes: string[];
  shown: Shown[];
}

/** What a PR names as proof of a done criterion, and whether GitHub bears it out. */
export interface Proof {
  /**
   * A test file at the head, a CI job or step, a screenshot in CI's `e2e-results`, or a file iStack kept of
   * what a run showed, for a ticket that says what proof the user wants.
   */
  kind: "test" | "ci" | "screenshot" | "shown";
  name: string;
  ok: boolean;
  /** What was checked, in words: "at the head; `Run pnpm test` passed". */
  note: string;
  link: string | null;
  /** A screenshot itself, as a `data:` address, on a finished ticket's page (try/finished.ts). */
  picture?: string;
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
  /** How the fresh agent checked it on this commit by running it, and what came out; only once met. */
  checked?: string;
  /** What it pictured then, as `data:` addresses, on a finished ticket's page (try/finished.ts). */
  pictures?: string[];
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
 * What a finished PR does to one file of the tests and checks that judge it, as its diff has it: no word
 * on whether they got looser. All of it is PR text made plain: text only.
 */
export interface ChangedCheck {
  file: string;
  /** What became of the file or a test in it, in sentences: "This file is gone." */
  facts: string[];
  changes: ChangedLines[];
  /** `changes` has only its lines that silence a check, or that ended that: the rest is code, and free. */
  lines_only?: true;
  /** It is no test or check itself: the guard asks about it for what it could get past one. */
  other?: true;
}

/** Lines that changed together, whole, how many, and up to two on each side of them as they are now. Null
 * for none: "" is one blank line. What doesn't show in a line is marked, as in "⟨U+000D⟩". */
export interface ChangedLines {
  above: string | null;
  before: string | null;
  after: string | null;
  below: string | null;
  lines: number;
}

export interface ChecksChanged {
  files: ChangedCheck[];
  /** There are test files too that only moved, to where the tests are run from; else left out. */
  moved?: true;
  /** Nothing GitHub left out could make for more of them. */
  all: boolean;
  /** What its agent says of them, in quotation marks; null for nothing. */
  says: string | null;
}

/**
 * Layer 6's done check on one PR, as the evidence page shows it, worked out from GitHub (through
 * gh) and an optional review verdict. Every link is built by the engine from the repo and IDs,
 * never taken from GitHub's answers or PR text; PR text is plain text, control characters removed
 * and length capped, and the window shows it only as text.
 */
export interface EvidencePage {
  repo: string;
  pr: {
    number: number;
    title: string;
    head: string;
    link: string;
    /**
     * What the PR's own description says it changed: its first sentence or two, without markup or
     * addresses. Null when it doesn't say, or not briefly.
     */
    changed: string | null;
  };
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
  /** Set once CI brings nothing more by itself; `why` when it gave no result at all. */
  ended?: { why: string | null };
  criteria: CriterionEvidence[];
  /** The PR's "Test changes" section, as the worker wrote it. */
  testChanges: string;
  /** What it does to the tests and checks that judge it. Null when GitHub couldn't say what the PR
   * changes; left out by the done check alone. */
  checks?: ChecksChanged | null;
  verdict: {
    verdict: string;
    reviewedHead: string;
    /** It judged the PR's current head. */
    current: boolean;
    summary: string;
    findings: number;
    adapter: string;
  } | null;
  /** What the user can see of the PR; left out by the done check's own command. */
  see?: ToSee;
}

/** One thing to click, and what should then happen. */
export interface TryStep {
  do: string;
  see: string;
}

/** A command as the PR wrote it (null when it names none), and what it printed or came to. */
export interface ShownRun {
  command: string | null;
  output: string;
}

/**
 * How the user sees what a PR did, read from its own description, which nothing here checked, so it is
 * always shown as the PR's words:
 * - `app`: it changes the app, so its version opens on sample data (`tryStart`). `steps` are the
 *   PR's own (`own`), or ones that only show that the app still works.
 * - `command`: `runs` are the commands to type, each with what it should print.
 * - `check`: nothing to look at, so `checks` are what the PR says ran, before the change and after
 *   it. `confirmed`: CI ran that test on the PR's commit too, and it passed.
 */
export interface ToSee {
  kind: "app" | "command" | "check";
  steps: TryStep[];
  own: boolean;
  runs: ShownRun[];
  checks: { before: ShownRun | null; after: ShownRun | null; confirmed: boolean }[];
  /** What the PR doesn't give, in plain words; null when nothing is missing. */
  missing: string | null;
  /** For `app`: a web app in another repo, which opens in the user's browser; left out for iStack's own. */
  web?: boolean;
  /** For `app`: that pressing the button runs an agent's code here, and what that code can't reach. */
  risk: string | null;
}

/**
 * The PR's version being tried, or the last one that was: at most one at a time. `says` is what is
 * going on in plain words; for `failed`, why it didn't open, with the last the app printed on lines of its own;
 * for `died`, the same of one that was open and stopped by itself; for `left`, that it is closed, and what
 * it started that couldn't be ended.
 */
export interface TryState {
  pr: number;
  phase: "preparing" | "open" | "stopping" | "closed" | "left" | "died" | "failed";
  says: string;
}

/**
 * How a run ended: still `running`; `pr` (it asked for a PR, which the engine opened); `failed`
 * (it ended without one, or with an error); `killed` (its agent crashed, or a run in the cloud used all it
 * may); `paused` (the daily limit was reached: its work is saved, and it goes on from there); `quiet` (nothing
 * was heard of it for long, so it was saved and goes on; the second time in a row with nothing new done, it
 * is `failed`);
 * `orphaned` (the engine stopped or restarted mid-run); `unstarted` (claude never ran: no
 * clone, no `claude`); `superseded` (a fix run whose PR was merged, closed or pushed to while it
 * ran, so nothing of it was pushed); `stopped` (by the user); `ticket_problem` (it handed in why the
 * ticket is wrong, unclear or impossible, in `reason`, so the ticket is with the user); `outside`
 * (the network, GitHub or Claude's API ended it or kept its work from being handed in); `looked` (the
 * last look after the last failed try, with what it found in `reason`); `planned` (a run that only
 * plans handed in its plan) and `unplanned` (it ended without one the user can read); `not_trivial` (it
 * called its change trivial and iStack doesn't, so nothing was pushed and the same agent does it with
 * pstack); and `waiting` (it handed in small pull requests, or the whole that ends them, which the engine
 * now has to open, check and land; once its ticket's one big pull request is open it is `pr`). Only `failed`,
 * and `killed` with no new work saved by anything but a crash, count toward `max_failed_attempts`.
 */
export const RUN_OUTCOMES = [
  "running",
  "pr",
  "failed",
  "killed",
  "orphaned",
  "unstarted",
  "superseded",
  "stopped",
  "ticket_problem",
  "outside",
  "paused",
  "quiet",
  "looked",
  "planned",
  "unplanned",
  "waiting",
  "not_trivial",
] as const;
export type RunOutcome = (typeof RUN_OUTCOMES)[number];

/**
 * How a ticket's last run ended when it ended without a pull request, for the user to try again or
 * change the ticket. Runs from before they last put it through routing again don't count.
 */
export interface LastTry {
  /** Which count as failed runs: see RUN_OUTCOMES. `stopped` is the user's own stop. */
  outcome: RunOutcome;
  /** Its failed runs so far. */
  failures: number;
  /**
   * In plain sentences, with what became of its work; the log has the run's own words. Those of a
   * `ticket_problem` are here too: what is wrong with the ticket.
   */
  why: string;
  /** It left new work, which is saved for the next try; else left out. */
  saved?: true;
  /** Its `ticket_problem` was about the issue as it was: the issue has changed since; else left out. */
  changed?: true;
  usd: number;
  /** Where it was, when it ran in the cloud; else left out. */
  cloud?: CloudRunView;
  /** The run's log file, as Attempt has it. */
  log: string;
}

/**
 * A ticket that goes on after an earlier run of it came to nothing, by itself: its agent fixes its own
 * work, covered by the user's one yes.
 */
export interface AgainView {
  /** Which try this is: one more than those that failed. */
  try: number;
  /** The most failed tries before it comes back to the user; null when that can't be read. */
  most: number | null;
  /** Why there is another, in a plain sentence. */
  why: string;
  /** Whether the run remembers the earlier ones; null until it has started. */
  same: boolean | null;
  /** Its tries are used up, and this is the last look: it changes nothing. */
  look?: true;
}

/** What a ticket whose tries are used up came to, for the user. */
export interface LastLookView {
  /** How each try went, in a plain sentence each. */
  tries: string[];
  /** What its agent says those tries took for granted, and what it found; null when it didn't say. */
  found: string | null;
}

/**
 * What an agent means to do on a high-risk ticket, in its own words as paragraphs: plain text with no
 * markup, paths or logins, still untrusted, so show it only as text and as the agent's. A part it said
 * nothing of is empty; what it wrote under other headings is with the part before it.
 */
export interface PlanWords {
  /** What will change. */
  changes: string[];
  /** What could break. */
  breaks: string[];
  /** How it will be proven. */
  proof: string[];
  /**
   * The plan as its agent wrote it, in markdown and still untrusted, when the parts above leave some of it
   * out, such as code; else left out.
   */
  whole?: string;
}

/**
 * Where a high-risk ticket stands with its plan. Its first run only plans; the user okays that plan by
 * approving the ticket again, or says what to change (conductorPlanChange), and the same agent goes on.
 * An okay is for that plan of the ticket as it was then.
 */
export interface PlanView {
  /**
   * `plans`: its next run, or the one going on, only plans; `waits`: for the user's okay; `okayed`: its
   * next run, or the one going on, builds.
   */
  step: "plans" | "waits" | "okayed";
  /** Its plan is built, or is to be, or was, without the user's okay: autopilot was on; else left out. */
  skips?: true;
  /** Its last plan, unless the ticket has changed since. */
  words: PlanWords | null;
  /** What the user asked to change in that plan, while another is due or being made. */
  asked: string | null;
  /** The ticket changed since its last plan, so it needs another; else left out. */
  changed?: true;
  /** Its run committed changes all the same, which iStack doesn't use (its copy is asked about); else left out. */
  thrown_away?: true;
  /** Its run was stopped before it ended, so there may be more to it: why, in a sentence; else left out. */
  cut_short?: string;
  /** The name of the agent whose plan it is; left out when it had none. */
  by?: string;
  /** Why it counts as high risk though its label says otherwise; else left out. */
  raised?: string;
}

/**
 * A question of looks or taste an agent met, answered by itself and left for the user, who may pick another
 * answer (conductorTaste); nothing waits for that. The question and its options are the agent's own words:
 * plain text with no markup, paths or logins, still untrusted, so show them only as text and as its.
 */
export interface TasteView {
  /** The run that left it, and which of its questions it is, from 0: they name it. */
  attempt: number;
  place: number;
  question: string;
  /** The answers, what its agent picked first. */
  options: string[];
  /** Which of them the ticket's pull request holds. */
  current: number;
  /** The one the user picked instead, if any that the pull request doesn't hold. */
  picked?: number;
  /**
   * What became of that pick. `queued`: its agent makes the change next, or is at it; `missed`: it wasn't
   * made, so nothing merges by itself until the user picks again or keeps it as it is; `drafted`: the pull request had merged, so it is a draft for a new
   * ticket, with Alfred.
   */
  went?: "queued" | "missed" | "drafted";
  /** For `missed`: why, which may quote its agent; left out when there is nothing plain to say. */
  why?: string;
  /** The name of the agent whose question it is; left out when it had none. */
  by?: string;
  /**
   * It is about the product, and the user was asked it before the work was handed in without their answer: iStack
   * doesn't merge the work by itself. Else left out.
   */
  asked?: true;
}

/**
 * A question about what the product should do, which its ticket doesn't answer: its agent put it to the user
 * and goes on with all that doesn't wait for it. The question, its answers and `why` are the agent's own words:
 * plain text with no markup, paths or logins, still untrusted, so show them only as text and as its.
 */
export interface QuestionView {
  /** The run that asked it, and which of its questions it is, from 0: they name it. */
  attempt: number;
  place: number;
  question: string;
  /** The answers, what its agent would do first. */
  options: string[];
  /** What a wrong guess would mean doing again. */
  why: string;
  /** The ticket's done criteria that wait for it, in the ticket's words; empty for a ticket without any. */
  waits: string[];
  /** What the user answered, as they said it; left out while it waits for them. */
  answer?: string;
  /** The name of the agent whose question it is; left out when it had none. */
  by?: string;
}

/** The most characters of an answer in the user's own words. */
export const MOST_ANSWER = 2000;

/** The user's answer: one of the question's own, their own words, or that its agent decides after all. */
export type QuestionAnswer = { choice: number } | { text: string } | { decide: true };

/** GET conductorQuestions: every question that waits for the user, by ticket. */
export interface OpenQuestions {
  questions: (QuestionView & TicketKey & { title: string })[];
}

/** The most questions of taste one run may leave, and the most answers to one, its own included. */
export const MOST_TASTE = { questions: 5, options: 6 };

/** The user's pick: a question of the ticket, by its run and place there, and another of its answers. */
export interface TastePick {
  attempt: number;
  place: number;
  choice: number;
}

/** What POST conductorTaste answers: the change's start, or for merged work the draft Alfred holds. */
export type TasteAnswer = { start: StartView } | { alfred: AlfredState };

/** The most characters the user may write to say what to change in a plan. */
export const MOST_PLAN_CHANGE = 4000;

/** One decision of a run, as its worker logged it: pstack's `show-me-your-work` columns. */
export interface DecisionRow {
  ts: string;
  phase: string;
  decision: string;
  why: string;
  evidence: string;
  result: string;
}

/** A run's decision log. */
export interface RunDecisions {
  attempt: number;
  /** None when no log was kept. */
  rows: DecisionRow[];
  /** Why there is none, or what is missing from it, in a sentence; else null. */
  note: string | null;
}

/** Whether any of a ticket's runs left a decision log; if none, why the last one's has none. */
export interface TicketDecisions {
  kept: boolean;
  note: string | null;
}

/** One run of a worker on a ticket: an attempt. Times are ISO strings. */
export interface Attempt {
  repo: string;
  number: number;
  /** 1 for the ticket's first run, counting up; never reused. */
  attempt: number;
  agent: string;
  model: string;
  effort: Effort;
  /** The most a run in the cloud may use (cloud-limits.ts); 0 for one on the Mac, which has no such limit. */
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

/** The group of fresh agents on a high-risk or disputed ticket, or code one failed, in plain words. */
export interface CheckersView {
  /** How many looked, and why several. */
  title: string;
  /** One for each of them. */
  lines: string[];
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

/** How long the user may undo an approval that starts the work. */
export const UNDO_MS = 6_000;

/**
 * An approval that starts the work (conductorApprove's `start`), until its run starts. `undo`: it
 * starts after `at` unless un-approved; `starting`: any moment now. The rest wait and start by
 * themselves: `slot` for a run to end, `daily_limit` for room in the daily money limit, tomorrow at
 * the latest, `paused` for the same with a run of it saved to go on from, `retrying` after something failed, such as reaching GitHub, `ticket` for the tickets its
 * issue says it waits for to merge, `piece` for its own small pull requests to be checked and land.
 */
export interface StartView {
  state:
    | "undo"
    | "starting"
    | "slot"
    | "daily_limit"
    | "paused"
    | "retrying"
    | "ticket"
    | "piece"
    | "question";
  /** When its undo time ends (ISO). */
  at: string;
  /** What it waits for, in plain words; null in `undo` and `starting`. */
  why: string | null;
}

/** What approving answers: the ticket and, only when `start: true` was sent, its queued start. */
export interface ApprovedTicket extends RoutedTicket {
  /** In `undo`; time the undo by its `at`, which began before this answer was sent. */
  start?: StartView;
}

/** What a yes or a "stop" on a call came to, in plain words for Alfred to say. */
export interface HeardAnswer {
  says: string;
}

/** CI's finished result on a PR's head. */
export interface CiFinished {
  head: string;
  passed: boolean;
}

/** Where a ticket is by its own state, in order. Whether it waits for the user is `Board.waiting`. */
export const CATEGORIES = ["needs_yes", "working", "ready", "shipped"] as const;
export type Category = (typeof CATEGORIES)[number];

/** What decides a ticket's category: its state and, in review, where its PR's checks stand. */
export interface CategoryFacts {
  state: TicketState;
  review: Pick<ReviewView, "done"> | null;
  ci: CiFinished | null;
  reviews: ReviewsState["state"];
  /** In review, with an answer the user picked that couldn't be made: theirs to settle. */
  missed?: boolean;
  /** Its agent asked the user something about the product, and some of the work waits for their answer. */
  asks?: boolean;
}

const CATEGORY: Record<Exclude<TicketState, "in_review">, Category | null> = {
  new: null,
  awaiting_approval: "needs_yes",
  needs_user: "needs_yes",
  approved: "working",
  running: "working",
  merged: "shipped",
};

/**
 * The one category a ticket is in; null only for a `new` one, which isn't shown until it is routed.
 * One in review is ready once the done check passes, or, with automatic reviews off, once CI has
 * finished (passed or not); paused reviews aren't off.
 */
export function ticketCategory(facts: CategoryFacts): Category | null {
  const { state, review, ci, reviews, missed, asks } = facts;
  if (asks) return "needs_yes";
  if (state !== "in_review") return CATEGORY[state];
  if (missed) return "needs_yes";
  return review?.done || (reviews === "off" && ci) ? "ready" : "working";
}

/** An id in words: "claude-code" is "Claude Code", "gpt-6-1-mini" is "GPT 6.1 Mini". */
export function plainName(id: string): string {
  const words = id
    .replace(/(\d)[-_](?=\d{1,2}(?!\d))/g, "$1.")
    .split(/[-_\s/]+/)
    .filter((word) => word && !/^\d{8}$/.test(word)); // a release date
  const named = words.map((word) =>
    word === "gpt" ? "GPT" : `${word.charAt(0).toUpperCase()}${word.slice(1)}`,
  );
  return named.join(" ");
}

/** A model id as the window says it: "claude-opus-5-6" is "Opus 5.6"; any other id in words. */
export const modelName = (id: string): string => plainName(id.replace(/^claude-(?=[a-z])/, ""));

/**
 * Where a run on GitHub's machines is: waiting for one of them, running, or finished; or `unlisted`, once
 * it ended here while GitHub didn't list or show it: GitHub may still run it, and iStack then stops it.
 */
export type CloudState = "waiting" | "running" | "finished" | "unlisted";

/** A run in the cloud, on GitHub's machines. */
export interface CloudRunView {
  state: CloudState;
  /**
   * What its conversation says it cost, once it is finished: only an estimate, since its agent could
   * have written it. The daily limit counts all the run may cost instead (`attempt.usd`).
   */
  about_usd: number | null;
  /** The user stopped it, and GitHub hasn't ended it yet; else left out. */
  stopping?: true;
}

/** A run as the window shows it, for a ticket running or in review; RunView has the raw names. */
export interface BoardRun extends Pick<RunView, "attempt" | "log_tail" | "review" | "review_wait"> {
  /**
   * Why the engine hasn't merged its reviewed PR by itself, in plain words: what makes it risky, that it
   * can't be undone, or which PR it waits for. From its last look, so only worth showing while
   * `auto_merge` is on; null when it hasn't looked.
   */
  merge_wait: string | null;
  /** The attempt's model, in plain words. */
  model: string;
  /** When its log last got a line, for one running: how long nothing was heard from it. */
  last_word?: string;
  /**
   * CI's result on the PR's head, kept while automatic reviews are off; else null. A `ready`
   * ticket with no `review` is one nobody reviewed, and its CI may have failed.
   */
  ci: CiFinished | null;
  /** Left out for a run on the Mac. */
  cloud?: CloudRunView;
}

/** A run or a review by its agent's name, for people. */
export interface AgentTag {
  name: string;
  /** It is at work now. */
  working: boolean;
}

/**
 * A ticket as the one-page window shows it. `route` and `run.attempt` keep the raw ids, which
 * requests need and the window never shows: it shows `model`, `why` and `reason`.
 */
export interface BoardTicket extends RoutedTicket {
  category: Category;
  brief: TicketBrief;
  /** Why it runs on the Mac though it would have run in the cloud, in plain words; else left out. */
  not_cloud?: string;
  /**
   * The existing tests its issue names as changing, from the text `brief` is of: a yes to the ticket
   * okays these and no others. Null when that line can't be read, so it okays none; left out when the
   * issue has no such line. Plain, length-capped text.
   */
  tests?: NamedTest[] | null;
  /** The route's model in plain words ("Opus 5.6"); null for a ticket with none. */
  model: string | null;
  /** While its run, or its next one, isn't on the usual: "not the usual Opus 5.6, medium effort". */
  not_usual?: string;
  /** The route's reason with plain names: for `needs_user`, why it stopped. */
  reason: string | null;
  /** While it waits for approval: what approving sends back, and why this model (WaitingTicket). */
  waiting: { version: string; why: string } | null;
  /** While `approved`: its start; null when approving it didn't ask for one (conductorDispatch does). */
  start: StartView | null;
  run: BoardRun | null;
  /** While it waits for the user after a run that opened no pull request; else left out. */
  last_try?: LastTry;
  /** While it goes on by itself after an earlier run, queued or running; else left out. */
  again?: AgainView;
  /** Why it didn't go on by itself after its last run, while it waits for a new yes; else left out. */
  yes_again?: string;
  /** Why the user's last yes started nothing, while it waits for another; else left out. */
  not_started?: string;
  /** While it is with the user because its tries are used up; else left out. */
  last_look?: LastLookView;
  /** For a high-risk ticket that waits, is approved or runs: its plan; else left out. */
  plan?: PlanView;
  /**
   * What the user never okayed, in a sentence: the plan its pull request was built by, and once iStack
   * merged that, the merge. Left out for nothing.
   */
  unasked?: string;
  /** What its agent asked the user about the product, as it was asked, until its PR is up; else left out. */
  questions?: QuestionView[];
  /** It came to the user over the outside reviewer's seat, for them to settle; else left out. */
  outside?: OutsideView;
  /** The questions of taste behind what its PR holds, once that is in review or merged; else left out. */
  taste?: TasteView[];
  /** With those: its PR ends in commits iStack didn't put there, which a change would go on top of. */
  others_commits?: true;
  /** What each of the group of fresh agents came to; left out for a ticket that got one. */
  checkers?: CheckersView;
  /** Whether a run of it that ended left a decision log (conductorDecisions); left out before one has. */
  decisions?: TicketDecisions;
  /**
   * That what its PR holds was made without pstack, or which part of it, as its agent called it trivial and
   * iStack agreed, with the agent's reason in quotation marks; else left out.
   */
  without_pstack?: string;
  /** That a small part of it got no answer by itself, such as one whose packages couldn't be installed, and why; else left out. */
  unchecked_part?: string;
  /** The user sent it back, and it waits for what to change, or to be put back; else left out. */
  sent_back?: true;
  /** The rough versions it names, the user's to open; left out for none. */
  rough?: RoughOnTicket[];
  /** The PR its runs opened, if any. */
  pr: number | null;
  /**
   * That iStack merged that PR by itself, how risky it was and why that was enough, in plain words; left
   * out for one the user merged, and for a merge from before its risk was kept.
   */
  why_merged?: string;
  /**
   * Who is building it now, else who built what its PR holds; left out when nobody did, or the run
   * is from before agents had names.
   */
  builder?: AgentTag;
  /** Who is reviewing it now, else whose verdict stands on its PR's head; left out as `builder` is. */
  reviewer?: AgentTag;
  /** What of its work is nowhere else and waits for the user's word; left out when there is none. */
  copies?: CopyQuestion[];
  /** Why not all of what iStack made for it could be deleted from this Mac; it is tried again. */
  not_deleted?: string;
}

/**
 * A copy of the project that a run of the ticket worked in, or the work its runs saved, that holds something
 * nowhere else, so it stays until the user says what becomes of it (`POST conductorCopy`).
 */
export interface CopyQuestion {
  /** The run the copy is of; null for what the ticket's runs saved, once it was closed without a merge. */
  attempt: number | null;
  /** What it holds that isn't on GitHub, in plain words: "1 commit and 2 changed or new files (a.ts, b.ts)". */
  holds: string;
  /** Names exactly what that is, down to each file's bytes: the user's word is only on that. */
  print: string;
  /** Where the copy is on this Mac; null for saved work, which is in iStack's own copy of the repo. */
  path: string | null;
  /** The user gave it up, and it is about to be deleted. */
  going: boolean;
}

/**
 * The checks every change must pass that are switched off on GitHub: no longer required on the default
 * branch, in a disabled workflow, or no longer reporting. Nothing merges by itself meanwhile. iStack
 * looks only while merging by itself is on, so this is what the last look found.
 */
export interface ChecksOff {
  /** Each in plain words, and when iStack first noticed (ISO). */
  off: { what: string; since: string }[];
  /** Why GitHub couldn't say whether they are on, and since when; null when it could. */
  unread: { why: string; since: string } | null;
}

/** What became of the default branch after something the engine merged, while that isn't simply fine. */
export interface MainView {
  /** It fails its checks, so nothing else is merged by itself; false when the engine can't tell. */
  broken: boolean;
  /** Which pull request, what is being done and what it waits for, in plain words. */
  says: string;
}

/** One of the repos iStack works on, or worked on. */
export interface RepoView {
  repo: string;
  /** iStack's own, which is always on. */
  own: boolean;
  /** Off, what is under way there ends and nothing new starts; every other route refuses it. */
  on: boolean;
  /** What waits for the user there: as many as its board's `waiting`; 0 while it is off. */
  waiting: number;
  /** How many runs go on there now. */
  running: number;
  /** Why iStack can't work on it, in plain words: GitHub refuses it, it is empty, or has no lockfile. */
  wrong: string | null;
}

/** GET repos. */
export interface ReposView {
  /** iStack's own first. */
  repos: RepoView[];
  /** Why the settings can't be read, so that no other repo gets new work; else null. */
  problem: string | null;
}

/** Everything the one-page window shows of one repo, read at once. */
export interface Board {
  repo: string;
  /**
   * Each routed ticket once, by number, and one whose issue is no longer open work while there is something
   * on this Mac to tell of (`copies`, `not_deleted`); of the shipped ones, the last `SHIPPED_SHOWN` to
   * change and any with that.
   */
  tickets: BoardTicket[];
  /**
   * What waits for the user, most urgent first, each with one pick: the list, the order and the picks a
   * catch-up made now would have, by what GitHub showed when this engine last read it.
   */
  waiting: BoardWaiting[];
  /** The finished PRs iStack merges by itself, as a catch-up made now would have them. */
  ready: CatchUpReady[];
  /** How many tickets have shipped in all. */
  shipped: number;
  /** The agents and models a ticket may be reassigned to, each with its model in plain words. */
  choices: (AgentChoice & { name: string })[];
  reviews: ReviewsState;
  /** Left out while there is nothing to say. */
  main?: MainView;
  /** Left out until a PR's version was tried since this engine started. */
  trying?: TryState;
  /** As GET dailyLimit; left out while it can't be read. */
  daily_limit?: DailyLimitSetting;
  /**
   * Why iStack can't tell what may run, such as a limit that is wrong in `.istack/agents.yaml`: nothing new
   * starts until that is put right. Left out while it can.
   */
  limits_wrong?: string;
  /** Left out while the checks are all on, as far as iStack knows, and while nothing merges by itself
   * anyway. */
  checks_off?: ChecksOff;
  /** As GET outside; left out while it can't be read. */
  outside?: OutsideSetting;
  /** As GET planted; left out while it can't be read. */
  planted?: PlantedSetting;
  /** As GET pstack; left out while it can't be read. */
  pstack?: PstackView;
  /** The tickets with a saved conversation that iStack should have deleted and couldn't; else left out. */
  left_conversations?: number[];
  /** As GET autopilot; left out while it can't be read. */
  autopilot?: AutopilotView;
}

/** A ticket autopilot covers, or would. */
export interface AutopilotTicket {
  number: number;
  title: string;
  /** Why it waits for the user even so, as far as is known now, in a few plain words; null when it merges. */
  waits: string | null;
  /** It is high risk, so it merges once a whole group of fresh agents has passed it; else left out. */
  group?: true;
  /** It is high risk, and its plan is built without the user's okay; else left out. */
  plans?: true;
}

/** What turning autopilot on would do: said to the user before their yes, which names its `version`. */
export interface AutopilotOffer {
  /** Stands for exactly these tickets as they read now. */
  version: string;
  tickets: AutopilotTicket[];
  /** One plain sentence: which tickets, what merges without the user, and what still waits. */
  says: string;
}

/** Autopilot, while it is on. */
export interface AutopilotOn {
  /** When it was turned on (ISO). */
  at: string;
  /** The user said they're going to bed: the Mac is kept awake until the work ends. */
  bed: boolean;
  /** What they said on the call, in their words; null for a press in the window. */
  words: string | null;
  /** The tickets it was turned on for; `over` once it no longer covers one, and why. */
  tickets: (AutopilotTicket & { over: string | null })[];
  says: string;
  /** What becomes of the Mac, in plain words; null when they aren't going to bed. */
  mac: string | null;
}

/** GET autopilot, and what turning it on or off answers. */
export interface AutopilotView {
  on: AutopilotOn | null;
  /** Null when there is no approved ticket to cover. */
  offer: AutopilotOffer | null;
  /** Why nothing would merge all the same, in plain words, such as paused reviews; else null. */
  held: string | null;
  /** Only in the answer to turning it off: what goes on all the same, in plain words; left out for nothing. */
  still?: string;
}

/**
 * POST autopilotOn: the user's yes to the offer of that `version`. `bed` is their press in the window;
 * `words` is what they said on a call, which must name autopilot or say that they're going to bed.
 */
export type AutopilotYes = { version: string } & ({ bed: boolean } | { words: string });

export const SHIPPED_SHOWN = 50;

/**
 * What to press for a pick, when that isn't the ticket's first button; `none` when it is to leave it as
 * it is.
 */
export type Press =
  | "change"
  | "review_again"
  | "without_outside"
  | "open_pr"
  | "open_first"
  | "try"
  | "resume"
  | "settings"
  | "draft"
  | "none";

export interface BoardWaiting extends CatchUpWaiting {
  /** Null for the ticket's first button. */
  press: Press | null;
}

/*
 * The catch-up: first what waits on the user, then what happened since they last read one. Made only
 * when asked for, as a session ends, or by the engine itself as a night's run ends; never after a PR.
 * It comes from the engine's own records and GitHub: no model is asked. No ticket is in it twice, in
 * one list or across them. Text in it is plain and length capped, with models named in words and no
 * local paths; show it only as text. The engine builds every link.
 */

/** Why a report was made, as the window may ask: by the user, or because the app is quitting. */
export const CATCH_UP_REASONS = ["requested", "session_end"] as const;
/** `night_end` is the engine's own: a night's run ended, with or without a window open. */
export type CatchUpReason = (typeof CATCH_UP_REASONS)[number] | "night_end";

/** The ticket an entry is about, and the PR its runs opened, if any. */
export interface CatchUpTicket {
  number: number;
  title: string;
  link: string;
  /** The PR its runs opened, or the one that its last run left something like a secret in. */
  pr: number | null;
  pr_link: string | null;
  /**
   * The questions of taste on its finished work that the user has picked no other answer to; left out when
   * there are none. Nothing waits for them, so they never make a ticket one that waits.
   */
  taste?: TasteView[];
  /** As `BoardTicket.without_pstack`. */
  without_pstack?: string;
  /** What the user never okayed, as `BoardTicket.unasked`: only on what waits, is ready or was merged. */
  unasked?: string;
}

/** What a merge went by, as it was when the engine merged. */
export interface MergeProof {
  done: Pick<CriterionEvidence, "id" | "text" | "status" | "why" | "proof">[];
  review: { verdict: "ship"; summary: string; findings: { severity: string; title: string }[] };
  /** What the done check would have flagged to the user, such as a criterion without proof. */
  notes: string[];
  /** What autopilot did without the user's okay: this merge, and building the plan. Left out for neither. */
  autopilot?: { merge?: true; plan?: true };
  /** How risky it was, by its files and its ticket's label; left out by a merge from before this was kept. */
  risk?: string | null;
}

/** A PR the engine merged by itself. */
export interface CatchUpMerged extends CatchUpTicket, MergeProof {
  at: string;
  /** How risky the change really was; its ticket's `risk:` label for a merge that didn't keep that. */
  risk: string | null;
  /** As `BoardTicket.why_merged`. */
  why_merged?: string;
}

/** A ticket shipped some other way: the user merged its PR. */
export interface CatchUpShipped extends CatchUpTicket {
  at: string;
}

/**
 * What iStack would do about something that waits, by plain rules (catch-up-picks.ts), and why. With
 * no good basis `pick` is null, and `why` says what is missing or that it is the user's own call.
 */
export interface CatchUpPick {
  /** An order, such as "Merge it." */
  pick: string | null;
  why: string;
}

/**
 * What waits for the user now: their `yes` to start, a look at why it `stopped`, a finished PR to
 * `check`, the `tests-approved` `label`, which only they may add, a press of Resume reviews
 * (`resume`): automatic reviews are paused, so its PR isn't reviewed; a PR with a `clash`, which nothing
 * checks until its branch is brought up to date; work that can never fit the daily `limit`; what to
 * change in a ticket they `sent_back`; or, for a ticket that waits for nothing else, whether to keep or
 * delete work that is only on this Mac (`copy`). A PR iStack is about to merge isn't here but in `ready`.
 */
export interface CatchUpWaiting extends CatchUpTicket {
  /**
   * `main`: main fails its checks since this ticket's merge, or iStack can't tell, and only the user can end
   * that. `pr` is then the undo's, when there is one, and `what` says it as `Board.main` does.
   */
  for:
    | "yes"
    | "stopped"
    | "check"
    | "label"
    | "unproven"
    | "resume"
    | "clash"
    | "limit"
    | "sent_back"
    | "question"
    | "main"
    | "copy";
  /** What it is, in one sentence. */
  what: string;
  /** The first sentence of the ticket's goal; null when it has none. */
  goal: string | null;
  /** Everything the user can do about it. */
  todo: string;
  recommended: CatchUpPick;
  /** Its `risk:` label; for a finished PR the higher of that and what its changed files make it. */
  risk: string | null;
  /** When it came to the user; null when that isn't kept, as for a PR that became ready. */
  at: string | null;
  /** What there is to say of it besides; null when `what` says it all. */
  why: string | null;
  /** The last words of the agent whose run ended without a pull request, if it left any. */
  said: string | null;
  /** What the review that sent it to the user said of it, in the reviewer's own words; else null. */
  reviewer_said: string | null;
  /** For `yes`: its last run ended without a pull request, and `why` says how. */
  again?: boolean;
  /** For `clash`: the other pull request to close or merge before it, when that is what is in its way. */
  first?: { pr: number; link: string };
  /** For a finished PR: what the done check found wanting or flagged; else empty. */
  notes: string[];
  /** For `check` and `label`: why the engine hasn't merged it; else null. */
  not_merged: string | null;
  /** For `check` and `label`: what makes merging it risky, a sentence each; empty when nothing does. */
  risky?: string[];
}

/** A PR that passed everything, which iStack merges by itself: to try, with nothing to decide. */
export interface CatchUpReady extends CatchUpTicket {
  /** As CatchUpWaiting has it. */
  risk: string | null;
  why: string;
  /** Where its merge is. */
  next: string;
  /** What the done check flagged; left out in reports from before it was kept. */
  notes?: string[];
}

/** What went wrong with a ticket since, though nothing of it waits for the user now. */
export interface CatchUpSetback extends CatchUpTicket {
  at: string;
  why: string;
  /** As CatchUpWaiting has it. */
  said: string | null;
  /** For one its review sent back, as CatchUpWaiting has it. */
  reviewer_said: string | null;
  /** Where it is now, in plain words. */
  doing: string;
}

export interface CatchUpWorking extends CatchUpTicket {
  /** The model it is with, in plain words. */
  model: string | null;
  /** Where it is, in plain words. */
  doing: string;
}

/** What each dollar is: use of a plan already paid for, a real charge, or iStack can't tell. */
export type PaidBy = "plan" | "money" | "unknown";

/** Dollars (API list-price equivalent) of runs and reviews: in the period, and today. */
export interface CatchUpSpent {
  usd: number;
  /** The same dollars, by what they are. */
  by: Record<PaidBy, number>;
  today_usd: number;
  /** Null while the user has it off, and when it can't be read. */
  daily_limit_usd: number | null;
}

/** A rough version or measurement that ended, by itself or not, when nobody was told. */
export interface CatchUpRough extends Pick<RoughWork, "id" | "kind" | "title" | "page"> {
  state: "done" | "failed";
  /** What it showed, or why it can't go on. */
  says: string;
  at: string;
}

/** A newer pstack that every run works by since, taken without the user's word (pstack/newest.ts). */
export interface CatchUpPstack {
  id: number;
  version: string;
  /** What the agent that read it said is new. */
  changed: string;
  at: string;
}

export interface CatchUp {
  id: string;
  reason: CatchUpReason;
  /** The period it covers: from the last report the user has seen (null: everything) to `made_at`. */
  since: string | null;
  made_at: string;
  seen: boolean;
  /** Nothing happened in that period; `summary` says so. What waits now is listed all the same. */
  empty: boolean;
  /** One line, what waits for the user first; before that, what is wrong with main, as `Board.main` says. */
  summary: string;
  /** Most urgent first. */
  waiting: CatchUpWaiting[];
  merged: CatchUpMerged[];
  shipped: CatchUpShipped[];
  ready: CatchUpReady[];
  /** A run of it failed. */
  stuck: CatchUpSetback[];
  /** Its review or CI sent its PR back for fixes. */
  sent_back: CatchUpSetback[];
  working: CatchUpWorking[];
  /** What the final check passed in that period though it was wrong on purpose; left out for none. */
  planted_missed?: PlantedMiss[];
  /** The rough versions and measurements that ended in the period, unheard of; left out for none. */
  rough?: CatchUpRough[];
  /** The last one in the period; left out for none. */
  pstack?: CatchUpPstack;
  spent: CatchUpSpent;
  auto_merge: AutoMergeSetting;
  /**
   * What couldn't be read, in plain words: GitHub, or not in time, so some of this is as the engine
   * last saw it; or the project's settings, so its daily limit is missing. Else null.
   */
  stale: string | null;
}

export interface CatchUpAnswer {
  /** The last report made; null when none ever was, or only by an iStack too old to read. */
  report: CatchUp | null;
  /**
   * The user hasn't seen it, and a new one may say more: something has happened since it was made, it
   * was made without all it needed (`stale`), or it is some minutes old, as GitHub isn't asked here.
   * Only GET says so.
   */
  behind?: true;
}

/*
 * Alfred, the intake agent, in the window's bar.
 * One request at a time: from what the user says, through his questions, to drafts the user files
 * or cancels. A request can take minutes, so every write answers at once with where it stands
 * (AlfredState), and the window polls `GET alfred`, which a reopened window reads the same way.
 */

export interface AlfredMessage {
  from: "user" | "alfred";
  /** The user's typed words; empty when an answer is ticks alone. */
  text: string;
  at: string;
  /** On an answer to a `tick_all` question: its choices, in their order, by whether they were ticked. */
  ticked?: string[];
  unticked?: string[];
}

/** What Alfred asks: one question on a call, a checklist of them when the user types. */
export interface AlfredQuestion {
  /** Sent back with the answer, so an answer never lands on a later question. */
  id: string;
  text: string;
  /**
   * Answers to offer, for `pick_one` with his recommendation first; empty for an open question and in
   * voice mode. The user may always answer in their own words instead.
   */
  choices: string[];
  /**
   * `pick_one`: the choices exclude each other, and one is the answer. `tick_all`: all can be true, and
   * the user ticks what applies. Left out in voice mode; missing reads as `pick_one`, as in a
   * conversation saved before there were kinds.
   */
  kind?: AlfredKind;
  /** For `tick_all`: the choices he recommends, which show as that and are never ticked beforehand. */
  recommended?: string[];
}

export const ALFRED_KINDS = ["pick_one", "tick_all"] as const;
export type AlfredKind = (typeof ALFRED_KINDS)[number];

/** A ticket Alfred drafted, or the change he drafted to one that was sent back. */
export interface AlfredDraft {
  title: string;
  goal: string;
  reasoning: string;
  /** As TicketBrief's. */
  proof_wanted?: string;
  done: DoneItem[];
  /** As BoardTicket's `tests`. */
  tests?: NamedTest[] | null;
  /** The whole issue body as it would be filed: on a public repo, what everyone will read. */
  body: string;
  /** The issue it changes; null for a new one. */
  number: number | null;
}

/**
 * Where the request stands: nothing asked yet (`idle`), Alfred at work (`thinking`), waiting for an
 * answer (`asking`) or a yes (`drafted`), writing to GitHub (`filing`), or ended: `filed`,
 * `cancelled` or `failed`.
 */
export type AlfredPhase =
  "idle" | "thinking" | "asking" | "drafted" | "filing" | "filed" | "cancelled" | "failed";

export interface AlfredState {
  phase: AlfredPhase;
  /** Names the request in every write about it; null when idle. */
  request: string | null;
  /** The ticket being revised; null when the request is for new ones. */
  revises: TicketKey | null;
  /** The conversation so far, oldest first. Plain, length-capped text. */
  messages: AlfredMessage[];
  /**
   * What he is saying while he is still `thinking`, as far as it is written: plain text that isn't
   * in `messages` yet, changes as he writes and is gone once he answers, fails or is stopped. Never
   * a draft's text. Left out when there is none.
   */
  speaking?: string;
  /** Set while `asking`. */
  question: AlfredQuestion | null;
  /** From `drafted` on; they stay while he changes them, with `version` null until he is done. */
  drafts: AlfredDraft[];
  /** Stands for exactly these drafts, as a WaitingTicket's does for its route; null with none. */
  version: string | null;
  /** The issues written so far: after a failure part-way, filing again does only the rest. */
  filed: number[];
  /**
   * Why it `failed`, or why the last filing or change did while it is still `drafted`. On a
   * `cancelled` one: that a ticket may already be on GitHub.
   */
  error: string | null;
  /** Dollars so far (API list-price equivalent); they count toward the daily cap. */
  usd: number;
  /** Whether what is filed will be public. */
  public_repo: boolean;
  /**
   * The request that was filed just before the engine opened this one, for a window that never saw it
   * `filed`. Left out when the user started this one.
   */
  after?: { request: string; revises: TicketKey | null; filed: number[] };
}

/** POST alfredSend: a new request, or more about the current one. */
export interface AlfredSend {
  /** May be empty when something is `ticked`. */
  text: string;
  /**
   * The current request; left out to start one. Naming one that `failed` carries on with it: the
   * answer's request has a new id, time and dollars, and the same messages and `revises`.
   */
  request?: string;
  /** The question it answers, if it answers one. */
  question?: string;
  /** The choices ticked, for a `tick_all` question; empty when the user only typed. */
  ticked?: string[];
}

/** POST alfredRevise: what to change in a ticket the user sent back; starts a request. */
export interface AlfredRevise extends TicketKey {
  text: string;
}

/** POST alfredFile: the user's yes to each of the drafts as they saw them. */
export interface AlfredFile {
  request: string;
  version: string;
}

/** POST alfredCancel. */
export interface AlfredCancel {
  request: string;
  /** True to stop only the change he is making to the drafts; does nothing once he is done. */
  changing?: boolean;
}

/*
 * "Clean up old leftovers": what iStack left on this Mac. `GET leftovers` lists it, which takes a while;
 * `POST leftovers` deletes, of what the list showed, what is `clean`, and what isn't only by a yes to it.
 */

/** One thing of iStack's on this Mac that nothing uses any more. */
export interface LeftoverItem {
  /** Names it as it is now: once it holds something else, it is another one. */
  id: string;
  /** In plain words: "Ticket #7, try 1: its copy of the project". */
  what: string;
  path: string;
  /** Its size on the disk, in KB. */
  kb: number;
  /**
   * `unsaved`: it holds something nowhere else; `unknown`: iStack couldn't check that now; `kept`: the user
   * said to keep it. Only a `clean` one goes without a yes of its own.
   */
  state: "clean" | "unsaved" | "unknown" | "kept";
  /** What it holds that is nowhere else, as in CopyQuestion; null when that is nothing, or isn't known. */
  holds: string | null;
}

/** One of the Mac's simulators; iStack never deletes one. */
export interface Simulator {
  name: string;
  kb: number;
}

export interface Leftovers {
  /** The largest first. */
  items: LeftoverItem[];
  /** The room left on the disk, in KB. */
  free_kb: number;
  /** The largest first; empty when there are none, or the Mac can't say. */
  simulators: Simulator[];
}

export interface CleanedLeftovers {
  deleted: number;
  freed_kb: number;
  /** Why something couldn't be deleted, one line each. */
  failed: string[];
  now: Leftovers;
}

/** An open question of a call, and what the user typed to it that the call hasn't read yet, or null. */
export interface CallQuestion {
  text: string;
  answer: string | null;
}

/** One job of a call: what it is, and what is still open in it. */
export interface CallJob {
  title: string;
  note: string | null;
  questions: CallQuestion[];
}

/**
 * One drafts folder a call saved that isn't finished, or holds a typed answer it hasn't read. All its
 * text is plain and cut to a length.
 */
export interface CallIntake {
  /** Names its folder in a CallAnswer; never a path. */
  id: string;
  name: string;
  /** When the call last saved something in it (ISO). */
  saved_at: string;
  jobs: CallJob[];
  /** Typed answers it hasn't read whose question it no longer has open. */
  answered: { question: string; answer: string }[];
  /** The tickets not filed yet. */
  drafts: { number: string; title: string; goal: string | null }[];
}

export interface CallsView {
  /** The last saved first. */
  intakes: CallIntake[];
  /** What was passed over and why, one plain sentence each. */
  passed: string[];
}

/** The longest an answer may be, in characters. */
export const CALL_ANSWER_LENGTH = 2_000;

/** An answer the user typed: `job` and `question` as CallsView gave them. */
export interface CallAnswer {
  intake: string;
  job: string;
  question: string;
  answer: string;
}

/** Where a draft made of what an agent reported stands (engine/src/problems/rows.ts). */
export type AgentDraftState =
  "waiting" | "writing" | "ready" | "raw" | "filing" | "filed" | "known";

/** A draft Alfred made of what an agent reported, or the agent's own words until he has. */
export interface AgentDraft {
  id: string;
  /** The ticket whose agent reported it. */
  from: { number: number; title: string };
  /** The ticket it would change, the same one; null for a new ticket. */
  changes: number | null;
  /**
   * `raw`: Alfred wrote none, so the agent's words are all there is. `filed` stays a few minutes, to say
   * what came of the user's yes. `known`: an open ticket covers it, by Alfred's judgement (`note` says
   * which), so there is no draft; it stays until the user has seen that.
   */
  state: AgentDraftState;
  title: string;
  /** The ticket's whole text as it would read; null until there is a draft. */
  body: string | null;
  /** What Alfred changed and why, or why it is worth a ticket. */
  what: string | null;
  /** What the engine itself reads off the draft: its labels, what it waits for, what can't be undone, ... */
  facts: string[];
  /** The agent's own words, and those of other runs that reported the same. */
  said: string;
  also: { number: number; said: string }[];
  /** What it waits for, or what went wrong, in a sentence. */
  note: string | null;
  /** Stands for exactly this draft: a yes names it. Null when there is nothing to say yes to. */
  version: string | null;
  /** When it was reported (ISO). */
  at: string;
}

export interface AgentDrafts {
  /** The oldest first, but what is wrong with a ticket before the rest. */
  drafts: AgentDraft[];
}

/** POST draftFile. */
export interface AgentDraftPick {
  id: string;
  version: string;
}

/** `sketch`: a rough version to look at. `measure`: a number or a finding, from running something. */
export const ROUGH_KINDS = ["sketch", "measure"] as const;
export type RoughKind = (typeof ROUGH_KINDS)[number];
export type RoughState = "waiting" | "building" | "done" | "failed";

/** A rough version or measurement Alfred makes to settle a question (engine/src/rough). */
export interface RoughWork {
  /** `rough-1a2b3c4d`, as its ticket names it. */
  id: string;
  kind: RoughKind;
  title: string;
  state: RoughState;
  /** What it showed or gave, once it is done. */
  says: string | null;
  /** What it waits for or why it failed, in a sentence. */
  note: string | null;
  /** It has a page to open (roughOpen). */
  page: boolean;
  /** Asked for on a call, and not in the window. */
  on_call: boolean;
  /** When it was asked for (ISO). */
  at: string;
}

/** One a ticket names, whose page the user can open. */
export type RoughOnTicket = Pick<RoughWork, "id" | "title">;

export interface RoughView {
  /** The repo iStack is on, which they are for. */
  repo: string;
  /** Why what a call asked for isn't among them, a sentence: it was for another repo. Else null. */
  left: string | null;
  /** The first asked for first; one that is over stays until the user has seen it. */
  rough: RoughWork[];
}

/**
 * The engine's routes. Answers are JSON; a write needs `content-type: application/json` and
 * answers 400 for a value it won't store, leaving the file unchanged.
 * Whatever is about one repo is about the one the request names, a read as `?repo=owner/name` and a write as
 * `repo` in its body, or about iStack's own when it names none: 400 for one that isn't in the settings, 409 for
 * one that is off there.
 * - GET repos: ReposView, for the switch between them
 * - GET health: Health
 * - GET settings: Settings. PUT settings {voice: "on" | "off"}: Settings
 * - GET agents: AgentSwitches. PUT `${agents}/<name>` {enabled: boolean}: AgentSwitches; 404
 *   for a name not in the registry
 * - GET look: LookSetting. PUT look {look}: LookSetting
 * - GET cloud: CloudSetting. PUT cloud {cloud: "on" | "off"}: CloudSetting. It holds for runs that start
 *   from then on. For another repo than iStack's own it is off, with why, and a PUT answers 409
 * - GET autoMerge: AutoMergeSetting. PUT autoMerge {auto_merge: "on" | "off"}: AutoMergeSetting. Once
 *   turning it off has answered, no merge starts; one already with GitHub still ends
 * - GET dailyLimit: DailyLimitSetting. PUT dailyLimit {daily_limit: "on" | "off"}: DailyLimitSetting.
 *   Off, what today has cost holds nothing up. What waits at the
 *   limit starts by itself once it is off. PUT dailyLimit {today}: DailyLimitSetting. The limit for today alone, as
 *   the user typed it, or null for the usual again; 400, saying why, for what can't be one
 * - GET outside: OutsideSetting. PUT outside {login}: OutsideSetting. "" for nobody; 400, saying why, for a
 *   login that GitHub doesn't know, or whose review couldn't count; 502 while GitHub can't be asked
 * - GET planted: PlantedSetting. PUT planted {planted: "on" | "off"}: PlantedSetting. Off, one that is
 *   running is stopped at the engine's next look. POST plantedSeen {id}: PlantedSetting. The user has seen
 *   that miss; 404 for an unknown one
 * - GET pstack: PstackView. POST pstackAnswer {id, use}: PstackView. The user's word on the one that waits: with
 *   `use` runs work by it from the next one on, else it is left; 404 when that one doesn't wait, or can't be used.
 *   Without it for the one in use, runs go back to the one before until there is a newer one
 * - GET roles: RolesSetting. PUT roles {role, model} or {role, effort}: RolesSetting, holding from that
 *   role's next run; 400 for a model with no price
 * - GET catchUp: CatchUpAnswer, the last report made, also after a restart, and whether it is
 *   `behind`. POST catchUp {reason?}: CatchUpAnswer. Makes one, `requested` unless `session_end`, which waits less long for GitHub.
 *   As a session ends, one the user hasn't seen stays, and is answered, if nothing happened since.
 *   Until a report is seen, the next one covers its period too
 * - POST catchUpSeen {id}: CatchUpAnswer. The user has seen that report; 404 for an unknown one
 * - GET names: NamesSetting. PUT names {names: string[]}, the whole list: NamesSetting, as cleaned.
 *   Spaces around a name, blanks, repeats (whatever the case), control and invisible characters go;
 *   a comma parts two names. 400, saying which, for one over `NAME_LENGTH`, more than `MOST_NAMES`,
 *   or Alfred. An empty list puts the starting names back
 * - GET `${ledgerReport}?window=7d|30d|all`: LedgerReport; 500 with the reader's error, naming
 *   the line, when the ledger can't be read
 * - GET `${ledgerResults}?window=7d|30d|all`: Results, the same ledger's, with what became of the
 *   changes the user approved; errors as ledgerReport's
 * - POST conductorSync {}: SyncResult. Pulls open `status:triage` issues through `gh` into the
 *   ticket store; 500 saying in plain words why gh failed (gh-words.ts), leaving the store unchanged
 * - POST conductorRoute {}: RouteResult. Routes the repo's `new` tickets whose issue is open, by
 *   `.istack/agents.yaml`, the user's switches and what the builder runs on (roles)
 * - GET conductorQueue: ApprovalQueue, for the repo the conductor works on
 * - GET conductorBoard: Board, what the one-page window shows of that repo
 * - The user's decisions on one ticket, each {repo, number, ...}: RoutedTicket. Each reads and
 *   changes the ticket in one transaction: 404 for an unknown ticket, 409 when it is no longer in
 *   the state the decision needs (it moved since the queue was read), 400 for a bad value or a
 *   repo other than the engine's. On an `awaiting_approval` ticket:
 *   - POST conductorApprove {repo, number, version, start?}: to `approved`, `version` being the
 *     queue's (WaitingTicket); also 409 when the route changed since, its agent can't take work, or
 *     its issue isn't open. `start: true` also starts its run, once: `UNDO_MS` later, or when a
 *     slot, the daily limit and the tickets it waits for allow (StartView), unless un-approved first;
 *     503 as conductorDispatch. On a ticket whose plan waits (PlanView) it is the okay to that plan.
 *     Answers ApprovedTicket
 *   - POST conductorHeard {repo, number, title, type, body, words, asker}: the user's yes on a call, in their own
 *     `words`, to the draft just filed as this ticket. Reads the ticket from GitHub and routes it, then
 *     approves it as conductorApprove with `start: true`, if it reads as that draft, was never worked on, is low or
 *     medium risk, the words are a plain yes, and the process that asks (`asker`, its pid) is still there. Answers
 *     HeardAnswer, also when it started nothing
 *   - POST conductorHeardStop {repo, number}: "stop" on a call: conductorUnapprove or conductorStop, whichever the
 *     ticket needs, then to `needs_user` if its PR is open, and any yes to it still being looked at starts nothing. 409 while
 *     its PR is being merged. Answers HeardAnswer
 *   - POST conductorPlanChange {repo, number, version, text}: has a waiting plan changed as `text`
 *     says, at most MOST_PLAN_CHANGE characters: to `approved`, its start queued as with `start: true`,
 *     for the same agent to plan again and show it. 409 as conductorApprove, or when no plan waits.
 *     Answers ApprovedTicket
 *   - POST conductorReassign {repo, number, agent, model?}: the agent and its model (a key under
 *     its `models:`, default "default"); 400 unless it is one of the queue's `choices`
 *   - POST conductorEffort {repo, number, effort}: low, medium or high, never higher
 *   - POST conductorSendBack {repo, number}: to `needs_user`, keeping why in the reason. Finished work
 *     whose pick (conductorTaste) waits for a yes is kept as it is instead: the pick is let go, and it is
 *     back `in_review`; so is an `in_review` ticket's pick that couldn't be made
 *   On others:
 *   - POST conductorUnapprove {repo, number}: an `approved` ticket back to `awaiting_approval`, its
 *     start cancelled, and what was approved with it as it was before; one that waits to be changed as
 *     conductorTaste says, back to `in_review` instead
 *   - POST conductorTaste {repo, number, attempt, place, choice}: another answer, by its place in the
 *     `options`, to a question of taste (TasteView): TasteAnswer. On an `in_review` ticket whose PR is
 *     open: to `approved`, its start queued as with `start: true`, for the same agent to change that PR;
 *     also while such a start waits. Once the PR has merged it changes nothing there: it is drafted with
 *     Alfred as a new ticket, filed only on the user's yes; 409 while he is on another request
 *   - POST conductorAnswer {repo, number, attempt, place, choice | text | decide: true}: the user's answer to
 *     a question about the product (QuestionView), kept as they said it: one of its `options` by place,
 *     their own words, or that its agent decides after all. Its work goes on from there by itself. The first
 *     stands: the same again changes nothing, another is a 409, as is one to a question nothing waits for.
 *     Answers the ticket's questions as `{questions?}`
 *   - POST conductorRequeue {repo, number, undo?}: a `needs_user` ticket back to `new`, for routing
 *     again, its failures forgotten. `undo: true` undoes a Send back instead: straight back to
 *     `awaiting_approval`, its route and failures as they were; 409 when the user didn't send it back
 *   - POST conductorDispatch {repo, number}: starts a worker on an `approved` ticket, answering
 *     its Attempt once the run has started. 409 when the agent is at its concurrency, the daily limit
 *     is reached, or the ticket no longer fits its route (issue not open,
 *     agent off, labels changed), which also sends it back to `awaiting_approval`
 *     with the reason, or to `in_review` when the PR it was to fix merged or got new commits; also
 *     when it waits for tickets that haven't merged, and then it starts by itself once they have,
 *     or goes to `needs_user` when it never could (a circle, or one closed unmerged or missing);
 *     503 when this engine runs no workers, or has the sandbox off
 *   - POST conductorStop {repo, number}: ends the run of a `running` ticket, as `stopped`, and answers
 *     once that is recorded: the ticket is back in `awaiting_approval`, its cost so far kept, nothing
 *     pushed, no failure counted, and nothing starts it again but another approval. A second one waits
 *     for the same end. A run already handing in its work ends as it would have. 409 when no run is
 *     going, or another engine has it
 *   - POST conductorLooked {repo, number, ...LookedAt}: how long the user's visit to a finished ticket's
 *     page is by now; told again as it goes on, and the longest it was told counts. 400 unless `pr` is
 *     one of the ticket's
 *   - POST conductorWithoutOutside {repo, number}: a `needs_user` ticket with an `outside` back to
 *     `in_review`, to go on without the outside reviewer's review of that commit; POST conductorAskOutside
 *     {repo, number}: the same to wait for it anew, once iStack has asked for it again; 409 for any other
 *   - POST conductorReviewAgain {repo, number}: a `needs_user` ticket back to `in_review`, its
 *     earlier reviews no longer counted; 409 unless its PR is open and reviews are on
 * - POST conductorResumeReviews {}: ReviewsState. Ends a pause of automatic reviews
 * - GET conductorQuestions: OpenQuestions, what agents asked the user about the product and still wait for
 * - GET conductorDecisions ?number=<issue>: RunDecisions[], the decision logs of the ticket's runs, the
 *   last run's first; 400 for a bad number
 * - GET conductorRuns: Runs, the running and in-review tickets with their log tails
 * - POST evidence {pr}: EvidencePage, Layer 6's done check on that PR of the engine's repo, read
 *   from GitHub through gh, with the conductor's stored verdict and the ticket body the user
 *   approved when one of its runs opened the PR; 400 for a bad number, 500 with gh's error when
 *   it fails. A POST with a JSON body so that no web page can make the engine run gh with the
 *   user's login (a GET could come from an <img>). A merged ticket's page is the one kept while it
 *   was ready when GitHub no longer gives as much
 * - POST tryStart {pr, head}: TryState. Runs `engine/src/try/cli.ts` on that PR of the engine's repo:
 *   its version, built here, on sample data. `head` is the commit the user looked at; when the PR has
 *   another by now, nothing runs and it is `failed`. 400 without a whole commit id, 409 while one is
 *   being tried, 503 when this engine can't
 * - POST tryStop {}: TryState. Closes the one being tried; its copy is deleted. 409 when there is none
 * - Alfred's. Each write answers AlfredState at once; 409 when it names a request,
 *   question or version that isn't the current one, or the phase doesn't allow it; 503 when this
 *   engine can't run him:
 *   - GET alfred: AlfredState
 *   - POST alfredSend AlfredSend: while `idle`, ended, `asking` or `drafted` (to change the drafts).
 *     With the id of a `failed` request it tries that one again (AlfredSend); if that was to change a
 *     ticket, 409 once the ticket isn't `needs_user` any more, as for alfredRevise
 *   - POST alfredRevise AlfredRevise: on a `needs_user` ticket; filing it changes the issue, then
 *     puts the ticket through routing again, so it comes back to Needs you
 *   - POST alfredFile AlfredFile: the only write that reaches GitHub. Filing the same version again
 *     files nothing twice
 *   - POST alfredCancel AlfredCancel: ends the request, at any phase before `filing` or once
 *     `failed`. While he is changing drafts it stops only that: back to `drafted`, with the same
 *     drafts and `version`, and what the user said to change them is dropped
 * - Calls with Alfred in Claude Code, read from the drafts they save (engine/src/calls):
 *   - GET calls: CallsView
 *   - POST callAnswer CallAnswer: keeps an answer typed to one of their open questions, for the call to
 *     read, and answers CallsView. Never a yes to file a ticket. 404 when nothing is open in that folder
 *     any more, 409 when it can't be written there
 * - Drafts Alfred makes by himself of what agents reported (engine/src/problems). Each write answers
 *   AgentDrafts, 404 for no such draft, 409 once it has moved on or changed since `version`:
 *   - GET drafts: AgentDrafts
 *   - POST draftFile AgentDraftPick: the user's yes. A new ticket is filed and waits for its own yes to
 *     start; a changed one gets its new text, which this yes approves, and starts. Twice files once
 *   - POST draftDrop {id}: never comes back. POST draftRetry {id}: Alfred tries a `raw` one again.
 *     POST draftSeen {id}: the user has seen a `known` one
 * - Rough versions and measurements Alfred makes, which go on whatever becomes of a call
 *   (engine/src/rough). Each write takes {id} and answers 404 for none of that id:
 *   - GET rough: RoughView
 *   - POST roughSeen: the user has heard how it ended. POST roughStop: ends it, or lets it go, for good.
 *     POST roughAgain: tries a `failed` one again. Each answers RoughView
 *   - POST roughOpen: {path}, the page on this Mac, for the app to show; 409 when it has none
 * Every write answers 400 for a body that isn't a JSON object.
 */
export const ROUTES = {
  health: "/health",
  repos: "/repos",
  settings: "/settings",
  agents: "/settings/agents",
  look: "/settings/look",
  autoMerge: "/settings/auto-merge",
  cloud: "/settings/cloud",
  dailyLimit: "/settings/daily-limit",
  outside: "/settings/outside-reviewer",
  planted: "/settings/planted",
  plantedSeen: "/settings/planted/seen",
  pstack: "/pstack",
  pstackAnswer: "/pstack/answer",
  roles: "/settings/roles",
  catchUp: "/catch-up",
  catchUpSeen: "/catch-up/seen",
  names: "/settings/names",
  autopilot: "/autopilot",
  autopilotOn: "/autopilot/on",
  autopilotOff: "/autopilot/off",
  ledgerReport: "/ledger/report",
  ledgerResults: "/ledger/results",
  conductorSync: "/conductor/sync",
  conductorRoute: "/conductor/route",
  conductorRequeue: "/conductor/requeue",
  conductorReviewAgain: "/conductor/review-again",
  conductorWithoutOutside: "/conductor/without-outside",
  conductorAskOutside: "/conductor/ask-outside",
  conductorResumeReviews: "/conductor/resume-reviews",
  conductorQueue: "/conductor/queue",
  conductorBoard: "/conductor/board",
  conductorDecisions: "/conductor/decisions",
  conductorApprove: "/conductor/approve",
  conductorHeard: "/conductor/heard",
  conductorHeardStop: "/conductor/heard/stop",
  conductorPlanChange: "/conductor/plan-change",
  conductorTaste: "/conductor/taste",
  conductorQuestions: "/conductor/questions",
  conductorAnswer: "/conductor/answer",
  conductorReassign: "/conductor/reassign",
  conductorEffort: "/conductor/effort",
  conductorSendBack: "/conductor/send-back",
  conductorUnapprove: "/conductor/unapprove",
  conductorDispatch: "/conductor/dispatch",
  conductorStop: "/conductor/stop",
  conductorCopy: "/conductor/copy",
  leftovers: "/leftovers",
  conductorLooked: "/conductor/looked",
  conductorRuns: "/conductor/runs",
  evidence: "/evidence",
  tryStart: "/try/start",
  tryStop: "/try/stop",
  alfred: "/alfred",
  alfredSend: "/alfred/send",
  alfredRevise: "/alfred/revise",
  alfredFile: "/alfred/file",
  alfredCancel: "/alfred/cancel",
  calls: "/calls",
  callAnswer: "/calls/answer",
  drafts: "/drafts",
  draftFile: "/drafts/file",
  draftDrop: "/drafts/drop",
  draftRetry: "/drafts/retry",
  draftSeen: "/drafts/seen",
  rough: "/rough",
  roughSeen: "/rough/seen",
  roughStop: "/rough/stop",
  roughAgain: "/rough/again",
  roughOpen: "/rough/open",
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
