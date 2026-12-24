// The watch that merges by itself, only while the user's `auto_merge` setting is on or autopilot
// (autopilot.ts) covers its ticket: a PR one of the
// conductor's runs opened, once a finished review shipped its head and the done check and GitHub's own
// checks pass, all read again right before (`readiness`), unless its own files make it risky, can't be
// undone, or clash with a PR opened before it. It asks GitHub once: the merge is written
// down (`merges`, merge-rows.ts) before gh is, and after that only what GitHub then shows of the PR
// settles it, whichever engine looks. See docs/architecture.md, "Merging by itself".
import type {
  AutoMergeSetting,
  EvidencePage,
  GithubStatus,
  MergeProof,
  TicketKey,
} from "../api.ts";
import { forRepo, type Gh } from "../gh.ts";
import { leftToUser } from "../review/done-check.ts";
import { plain } from "../review/plain.ts";
import { readAutoMerge, withLock } from "../settings.ts";
import { prOf } from "./approval.ts";
import { autopilotMerges, unasked } from "./autopilot.ts";
import { CONFLICTS, clashOf, earlierThan, leftBefore } from "./clashes.ts";
import { type GhProblem, ghProblem } from "./gh-problem.ts";
import { groupPassed, riskWaits } from "./group.ts";
import type { MergeRow } from "./merge-rows.ts";
import { listed } from "./okayed-tests.ts";
import { type AlwaysAsks, alwaysAsks, FOR_LABEL, guarded, isOurs, PUSHED } from "./pr-waits.ts";
import type { Review } from "./review-rows.ts";
import { evidence, settlePr, unproven } from "./reviews.ts";
import { type ChangedFile, type ChangeRisk, changeRisk, isLevel, MOST_FILES } from "./risk.ts";
import type { Runner } from "./run.ts";
import { bodyFacts, openStore, type TicketStore } from "./store.ts";
import { fetchIssue, TRIAGE_LABEL } from "./sync.ts";
import { missedPick } from "./taste.ts";
import { mainHolds } from "./undo-words.ts";
import { reviewsState } from "./verdict.ts";
import { Watch } from "./watch.ts";

export interface MergesDeps {
  /** Its store, registry, settings, gh and clock are the watch's too. */
  runner: Runner;
  /** The GitHub repo the conductor works on. */
  repo: string;
  /** How often to look; shorter in tests. */
  pollMs?: number;
  /** The rules that rate a change's files; the engine's own `.istack/risk.yaml` unless a test says. */
  riskFile?: string;
}

const POLL_MS = 5_000;
/** How long after what may pass by itself, such as GitHub being offline, a PR is looked at again. */
export const SOON_MS = 60_000;
/** After anything else: a check that fails, a label that is missing. Doubles with each refusal. */
export const AGAIN_MS = 5 * 60_000;
const MOST_AGAIN_MS = 60 * 60_000;
/** How long an unanswered merge is only looked at: past gh's own time limit (gh.ts), and then some. */
export const SETTLE_MS = 2 * 60_000;
const SETTLE_LOOK_MS = 15_000;
/** How far GitHub's clock, in whole seconds, may be from this Mac's. */
const SKEW_MS = 5_000;
/** A reviewed PR of a ticket in review. */
interface Candidate extends TicketKey {
  pr: number;
  /** The commit its review shipped. */
  head: string;
}

/** What GitHub shows of a PR, as far as merging it goes. */
export interface MergeView {
  state: string;
  isDraft: boolean;
  isCrossRepository: boolean;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  mergeable: string;
  mergeStateStatus: string;
  labels: { name: string }[];
  /** When it was merged (ISO); null while it isn't. */
  mergedAt: string | null;
  body: string;
}

const VIEW_FIELDS =
  "state,isDraft,isCrossRepository,baseRefName,headRefName,headRefOid,mergeable,mergeStateStatus,labels,mergedAt,body";

export const viewMerge = async (gh: Gh, repo: string, pr: number): Promise<MergeView> =>
  JSON.parse(await forRepo(gh, repo)(["pr", "view", String(pr), "--json", VIEW_FIELDS]));

/** The finished review that shipped the ticket's PR, while no other review of it runs. */
function shipReview(store: TicketStore, { repo, number }: TicketKey, pr: number): Review | null {
  const last = store.latestReview(repo, number);
  const open = store.openReviews().some((one) => one.repo === repo && one.number === number);
  const ships = last?.verdict === "ship" && last.pr === pr && !last.stale && !open;
  return ships ? last : null;
}

/** GitHub's word on whether it would merge, for each answer but yes (`CLEAN`, `HAS_HOOKS`). */
const BLOCKED: Record<string, string> = {
  BEHIND: "its branch is behind the one it goes into, and GitHub wants it up to date",
  BLOCKED: "GitHub's rules for the branch aren't met: a required check or approval is missing",
  DIRTY: CONFLICTS,
  UNSTABLE: "a check on it failed or is still running",
};
export const WORKING_IT_OUT = "GitHub is still working out whether it can merge";

/** Why GitHub wouldn't merge it now, or null. */
export function blocked({ mergeable, mergeStateStatus }: MergeView): string | null {
  if (mergeable === "CONFLICTING") return CONFLICTS;
  const open = mergeStateStatus === "CLEAN" || mergeStateStatus === "HAS_HOOKS";
  if (mergeable === "MERGEABLE" && open) return null;
  return BLOCKED[mergeStateStatus] ?? WORKING_IT_OUT;
}

/** Why a ticket that is no longer the user's open work isn't merged, by what GitHub says of it. */
const WITHDRAWN: Record<Exclude<GithubStatus, "open">, string> = {
  closed: "its ticket was closed on GitHub",
  gone: "its ticket is gone from GitHub",
  unlabelled: `its ticket no longer has the ${TRIAGE_LABEL} label on GitHub`,
};

export const withdrawn = (github: GithubStatus) => (github === "open" ? null : WITHDRAWN[github]);

/** Why no review stands for merging into `base`, or null. */
function unreviewed(review: Review | null, head: string, base: string): string | null {
  if (review?.head !== head) return "no finished review has passed its latest commit";
  if (review.base === null)
    return "its review is from before iStack kept which branch a review was for, so it waits for you";
  return review.base === base ? null : `no finished review has passed it as a change to ${base}`;
}

/** Why autopilot doesn't merge a PR whose ticket is `edited`. */
export const EDITED =
  "its ticket changed on GitHub since you turned autopilot on, so it waits for you";

/** Why a PR isn't merged with an answer that the user turned down. */
export const MISSED = "the answer you picked couldn't be made, so pick again or keep it as it is";

/** Whether a reason a PR wasn't merged is that it waits for the label. */
export const waitsForLabel = (why: string) => why.endsWith(FOR_LABEL);

export interface Readiness extends Pick<AlwaysAsks, "label" | "label_why" | "one_way"> {
  page: EvidencePage;
  /** The default branch, which it has to go into. */
  base: string;
  /** The PR's state on GitHub: OPEN, MERGED or CLOSED. */
  state: string;
  /** By its files and its ticket's label. */
  risk: ChangeRisk;
  /** GitHub can't put its changes and its base's together, whatever else holds it. */
  conflicts: boolean;
  /**
   * Why it waits for the user whatever the switches say (`alwaysAsks`), or null. Autopilot merges only
   * a PR this is null for; one of high risk only once the group passed this commit (`riskWaits`).
   */
  always: string | null;
  /** Autopilot covers its ticket, and the ticket on GitHub still reads as it did then. */
  covered: boolean;
  /** Autopilot covers its ticket, but GitHub has the ticket otherwise by now: iStack hasn't seen that yet. */
  edited: boolean;
  /** Only autopilot lets it merge: it is high risk, and would wait for the user without it. */
  autopilot: boolean;
  /** Its newest commit is iStack's own (`isOurs`): what only autopilot lets in waits for the user otherwise. */
  ours: boolean;
  /** What `why` says is that it has to be checked again, with its base's newest changes. */
  recheck: boolean;
  /** Why it isn't merged by itself as it stands, in plain words; null when it could be. */
  why: string | null;
}

/** The first of these that holds, or null: a reason or null, or one with whether it holds. */
const first = (reasons: ([boolean, string] | string | null)[]) =>
  reasons.map((one) => (Array.isArray(one) ? one[0] && one[1] : one)).find(Boolean) || null;

/** Whether GitHub says a PR can't be merged as it stands, and why. */
const conflicts = ({ mergeable }: MergeView): [boolean, string] => [
  mergeable === "CONFLICTING",
  CONFLICTS,
];

/**
 * Whether a ticket's PR may be merged by itself, all of it read from GitHub now: the done check, then
 * the PR and its ticket, so what GitHub says of those is the newest. The setting is the caller's to read. The guard's
 * status isn't taken at its word, since a workflow the PR brings can post one: by its own rule, a PR
 * with protected changes needs the label on now, put there by a person.
 */
export async function readiness(
  store: TicketStore,
  gh: Gh,
  ticket: TicketKey,
  pr: number,
  riskFile?: string,
): Promise<Readiness> {
  const { repo, number } = ticket;
  // From the store before anything is awaited: a caller that stops waiting may close it.
  const shipped = shipReview(store, ticket, pr);
  const stored = store.ticket(repo, number)?.github ?? "gone";
  const branch = store.attempts(repo, number).find((one) => one.pr === pr)?.branch;
  const agreed = store.approvedBody(repo, number)?.text;
  const others = { earlier: earlierThan(store, ticket, pr), left: leftBefore(store, ticket, pr) };
  const missed = missedPick(store, ticket);
  const page = await evidence(store, gh, repo, pr);
  const filesOf = (of: number) => listed<ChangedFile>(gh, `repos/${repo}/pulls/${of}/files`);
  const [named, files] = await Promise.all([
    gh(["api", `repos/${repo}`, "--jq", ".default_branch"]),
    filesOf(pr),
  ]);
  const base = named.trim();
  const { head } = page.pr;
  const tests = await guarded(gh, repo, pr, base, files);
  const clash = await clashOf(gh, { repo, files, head, base }, others, filesOf);
  const ours = await isOurs(store, gh, ticket, head);
  // Last, and together: what the user did to either while the rest was read still counts.
  const [view, { facts, body }] = await Promise.all([
    viewMerge(gh, repo, pr),
    fetchIssue(forRepo(gh, repo), repo, number),
  ]);
  const risk = await changeRisk(facts.risk, files, riskFile);
  const asks = alwaysAsks(store, {
    ...{ repo, pr, tests, labels: view.labels, guard: page.guard.state === "needs-label" },
    ...{ agreed, now: body, body: view.body, files },
  });
  const { label, label_why, one_way } = asks;
  const why = first([
    [view.state !== "OPEN", `it is ${view.state.toLowerCase()} on GitHub`],
    [view.isDraft, "it is a draft"],
    [
      view.isCrossRepository || view.headRefName !== branch,
      "its branch isn't the one iStack's run opened it from",
    ],
    [view.baseRefName !== base, `it goes into ${plain(view.baseRefName, 80)}, not ${base}`],
    [view.headRefOid !== head, "new commits arrived while it was checked"],
    withdrawn(stored) ?? withdrawn(facts.github),
    unreviewed(shipped, view.headRefOid, base),
    [missed, MISSED],
    [files.length >= MOST_FILES, "it changes more files than GitHub lists, so it waits for you"],
    // Before the label: checking it again moves its head, which the label is for.
    clash.waits,
    clash.left,
    conflicts(view),
    clash.recheck,
    [label, label_why],
    [!page.done, `the done check didn't pass: ${page.reasons.join("; ")}`],
  ]);
  const now = { ...facts, hash: bodyFacts(body).hash };
  const covered = store.coveredAs(ticket, now);
  // One without a risk label stays the user's, whatever its files say: nobody rated it.
  const { waits, autopilot } = riskWaits(
    store,
    { ...ticket, pr, head },
    covered && isLevel(facts.risk),
    risk,
  );
  return {
    conflicts: view.mergeable === "CONFLICTING",
    ...{ page, base, state: view.state, label, label_why, risk, one_way, always: asks.why },
    ...{ covered, edited: !covered && store.isCovered(ticket), autopilot, ours },
    ...{ recheck: why !== null && why === clash.recheck },
    why: why ?? blocked(view) ?? asks.final ?? waits,
  };
}

/** Why a PR isn't merged by what lets it (`by`): autopilot alone never merges what ends in someone else's commit. */
export const whyNot = ({ why, ours, autopilot }: Readiness, by: LetsIn): string | null =>
  why ?? (!ours && (autopilot || by === "autopilot") ? PUSHED : null);

/** What the merge went by, for the catch-up report. */
function proofOf(
  store: TicketStore,
  { repo, number }: TicketKey,
  { page, risk }: Readiness,
): MergeProof {
  const result = store.latestReview(repo, number)?.result;
  return {
    done: page.criteria.map(({ id, text, status, why, proof }) => ({
      ...{ id, text, status, why, proof },
    })),
    review: {
      verdict: "ship",
      summary: page.verdict?.summary ?? "",
      findings: (result?.findings ?? []).map(({ severity, title }) => ({
        severity,
        title: plain(title),
      })),
    },
    notes: [...page.flags, ...(risk.raised ? [risk.raised] : [])],
  };
}

/** Why nothing is merged by itself while automatic reviews are off or paused; null while they are on. */
export async function reviewsHold(
  store: TicketStore,
  repo: string,
  registryFile: string,
): Promise<string | null> {
  const { state } = await reviewsState(store, repo, registryFile);
  return {
    on: null,
    off: "Automatic reviews are off, and iStack merges only what a review passed, so it merges nothing by itself.",
    paused:
      "Automatic reviews are paused, so iStack merges nothing by itself until you resume them.",
  }[state];
}

/** The user's setting, and why nothing would be merged even with it on. */
export async function autoMergeSetting(
  store: TicketStore,
  repo: string,
  { registryFile, settingsFile }: { registryFile: string; settingsFile: string },
  now: Date,
): Promise<AutoMergeSetting> {
  const held = (await reviewsHold(store, repo, registryFile)) ?? mainHolds(store, repo, now);
  return { auto_merge: await readAutoMerge(settingsFile), held };
}

/** Whether a merge at `mergedAt` is the one GitHub was asked for at `asked`, not the user's own later. */
const mergedByAsking = (asked: number, mergedAt: string | null): boolean => {
  const at = Date.parse(mergedAt ?? "");
  return at >= asked - SKEW_MS && at <= asked + SETTLE_MS;
};

/** What a call to GitHub failed with, or null: a promise nobody has to await at once. */
export const failureOf = (call: Promise<unknown>): Promise<unknown> =>
  call.then(
    () => null,
    (error: unknown) => error,
  );

const id = ({ repo, pr }: { repo: string; pr: number }) => `${repo} PR #${pr}`;
export const later = (now: Date, ms: number) => new Date(now.getTime() + ms).toISOString();

/** Forgets a merge that turned out not to be the engine's: nothing of its ticket comes back by itself. */
const notOurs = (store: TicketStore, { repo, number, pr }: MergeRow) =>
  store.transaction(() => {
    store.dropMerge(repo, pr);
    if (store.ticket(repo, number)?.state === "merged") store.dropYes({ repo, number });
  });

/** What lets iStack merge a PR by itself: the user's setting, or autopilot alone. */
type LetsIn = "setting" | "autopilot";

/** What a merge that is ready goes by, and the branch it goes into. */
interface Ready extends Pick<Readiness, "base" | "covered" | "autopilot"> {
  proof: MergeProof;
}

type Claiming = Ready & { by: LetsIn };

/**
 * Whether autopilot, when only that lets a PR merge, still covers its ticket, and the commit is iStack's own;
 * and for a high-risk one (`autopilot`), whether the group's pass of this very commit still counts.
 */
function stillMay(
  store: TicketStore,
  { pr, head, ...of }: Candidate,
  { autopilot, by }: Pick<Claiming, "autopilot" | "by">,
): boolean {
  if (!autopilot && by === "setting") return true;
  if (!store.isCovered(of) || !store.isOwnCommit(of, head)) return false;
  return !autopilot || groupPassed(store, of, { pr, head });
}

/**
 * Claims a PR's merge in one write transaction, so two engines never both ask GitHub: its ticket is
 * open and still in review with that PR, whose head a finished review shipped as a change to `base`,
 * reviews aren't paused, the default branch isn't broken, no pick of the user's is left unmade, and no
 * merge of it was ever asked for that GitHub hasn't answered; and `stillMay`.
 */
function claim(
  store: TicketStore,
  { head, ...of }: Candidate,
  { base, proof, ...ready }: Claiming,
  now: Date,
) {
  const { repo, number, pr } = of;
  const holds = () => {
    const ticket = store.ticket(repo, number);
    const inReview = ticket?.state === "in_review" && ticket.github === "open";
    if (!inReview || prOf(store, of) !== pr || missedPick(store, of)) return false;
    if (!stillMay(store, { ...of, head }, ready)) return false;
    const judged = unreviewed(shipReview(store, of, pr), head, base) === null;
    return judged && store.reviewPause(repo) === undefined && mainHolds(store, repo, now) === null;
  };
  return store.transaction((): MergeRow | null => {
    const had = store.merge(repo, pr);
    if ((had && had.state !== "waiting") || !holds()) return null;
    const row: MergeRow = {
      ...{ repo, number, pr, head, state: "merging", why: null },
      proof: { ...proof, ...unasked(store, of, ready) },
      ...{ tries: had?.head === head ? had.tries : 0, claimed_at: now.toISOString() },
      next_at: later(now, SETTLE_LOOK_MS),
    };
    store.putMerge(row);
    return row;
  });
}

export class Merges extends Watch<MergesDeps> {
  /** The last thing said of each PR, so one that keeps failing is logged once. */
  readonly #said = new Map<string, string>();

  constructor(deps: MergesDeps) {
    super(deps, POLL_MS);
  }

  get #with() {
    return this.deps.runner.deps;
  }

  #inStore<T>(work: (store: TicketStore) => T): T {
    const store = openStore(this.#with.storeFile);
    try {
      return work(store);
    } finally {
      store.close();
    }
  }

  #say(about: string, what: string): void {
    if (this.#said.get(about) !== what) console.error(`istack engine: merging ${about}: ${what}`);
    this.#said.set(about, what);
  }

  /**
   * One look: settles the merges GitHub was asked for, whatever the setting is now, then merges what is
   * ready, one at a time. Never throws: what fails is kept with why, and tried again later.
   */
  async poll(): Promise<void> {
    const { repo } = this.deps;
    try {
      for (const row of this.#inStore((store) => store.openMerges(repo))) {
        if (this.#due(row)) await this.#settle(row);
      }
      for (const candidate of this.#inStore((store) => this.#candidates(store))) {
        if (this.stopped) return;
        const by = await this.#may(candidate);
        if (by !== null) await this.#look(candidate, by);
      }
    } catch (error) {
      this.#say(repo, (error as Error).message);
    }
  }

  /**
   * What lets it merge this one: the user's setting, or autopilot; null for neither, or while reviews,
   * which every merge rests on, are off.
   */
  async #may(candidate: Candidate): Promise<LetsIn | null> {
    const store = openStore(this.#with.storeFile);
    try {
      const [{ repo, runner }, options] = [this.deps, this.#with];
      const setting = await autoMergeSetting(store, repo, options, runner.now());
      if (setting.held !== null) return null;
      if (setting.auto_merge === "on") return "setting";
      return autopilotMerges(store, candidate) ? "autopilot" : null;
    } finally {
      store.close();
    }
  }

  #due(row: MergeRow): boolean {
    return Date.parse(row.next_at) <= this.deps.runner.now().getTime();
  }

  /** The reviewed PRs to look at now: never looked at, reviewed again since, or due another look. */
  #candidates(store: TicketStore): Candidate[] {
    const { repo } = this.deps;
    const open = store.tickets().filter((t) => t.repo === repo && t.github === "open");
    const inReview = open.filter((t) => t.state === "in_review");
    return inReview.flatMap(({ number }) => {
      const pr = prOf(store, { repo, number });
      const head = pr === null ? undefined : shipReview(store, { repo, number }, pr)?.head;
      if (pr === null || head === undefined) return [];
      const row = store.merge(repo, pr);
      const due = !row || (row.state === "waiting" && (row.head !== head || this.#due(row)));
      return due ? [{ repo, number, pr, head }] : [];
    });
  }

  /** Merges one PR if everything holds now, else keeps why not. */
  async #look(candidate: Candidate, by: LetsIn): Promise<void> {
    const store = openStore(this.#with.storeFile);
    try {
      const { gh } = this.#with;
      const now = await readiness(store, gh, candidate, candidate.pr, this.deps.riskFile);
      const { base, covered, autopilot } = now;
      const mine = covered || (await this.#may(candidate)) === "setting";
      if (!mine && !now.edited) return; // autopilot went off meanwhile
      const why = mine ? whyNot(now, by) : EDITED;
      const proof = proofOf(store, candidate, now);
      if (why === null) return await this.#merge(candidate, { base, proof, covered, autopilot });
      this.#waits(candidate, why, why === WORKING_IT_OUT ? SOON_MS : AGAIN_MS);
      if (mine) await this.#after(store, candidate, now);
    } catch (error) {
      this.#say(id(candidate), (error as Error).message);
      this.#waits(candidate, ghProblem(error).why, SOON_MS);
    } finally {
      store.close();
    }
  }

  /** What a PR that can't merge now needs: the user, for what nobody proved, or its branch up to date. */
  async #after(store: TicketStore, candidate: Candidate, now: Readiness): Promise<void> {
    const open = now.state === "OPEN" && now.page.pr.head === candidate.head;
    const left = open ? leftToUser(now.page) : null;
    if (left === null) {
      if (now.recheck) await this.#refresh(candidate);
      return;
    }
    const at = this.deps.runner.now();
    store.transaction(() => unproven(store, candidate, left, at));
  }

  /**
   * Asks GitHub to bring a PR's branch up to date with its base. That is a new head, so CI, the review
   * and the done check all run again, on both changes together, before it can merge. Only at the
   * commit that was looked at, and never once iStack may no longer merge it.
   */
  async #refresh(candidate: Candidate): Promise<void> {
    const { repo, pr, head } = candidate;
    const path = `repos/${repo}/pulls/${pr}/update-branch`;
    const args = ["api", "--method", "PUT", path, "-f", `expected_head_sha=${head}`];
    const asked = await this.#whileMay(candidate, () => ({
      failure: failureOf(this.#with.gh(args)),
    }));
    const failure = await asked?.failure;
    if (asked && !failure) this.#inStore((store) => store.setUpdated(candidate, head));
    if (!failure) return;
    this.#say(id(candidate), (failure as Error).message);
    this.#waits(
      candidate,
      `${ghProblem(failure).why}, so its branch isn't up to date yet`,
      AGAIN_MS,
    );
  }

  /** Keeps why a PR wasn't merged and when to look again, unless a merge of it was asked for. */
  #waits(candidate: Candidate, why: string, ms: number): void {
    const { repo, pr, head } = candidate;
    this.#inStore((store) =>
      store.transaction(() => {
        const had = store.merge(repo, pr);
        if (had && had.state !== "waiting") return;
        store.putMerge({
          ...{ ...candidate, state: "waiting", why, claimed_at: null, proof: null },
          tries: had?.head === head ? had.tries : 0,
          next_at: later(this.deps.runner.now(), ms),
        });
      }),
    );
  }

  /** Starts something on GitHub under the settings lock; null once it may not merge it, or stops. */
  #whileMay<T>(candidate: Candidate, start: (by: LetsIn) => T): Promise<T | null> {
    return withLock(this.#with.settingsFile, async () => {
      const by = await this.#may(candidate);
      return by && !this.stopped ? start(by) : null;
    });
  }

  /**
   * Asks GitHub for the merge, once, of exactly the commit that was checked. The setting is read again,
   * the merge claimed and gh started under the settings lock, so once a write of `off`, or autopilot's
   * Turn off, has ended, nothing more starts.
   */
  async #merge(candidate: Candidate, ready: Ready): Promise<void> {
    const { repo, pr, head } = candidate;
    const asked = await this.#whileMay(candidate, (by) => {
      const now = this.deps.runner.now();
      if (by === "autopilot" && !ready.covered) return null;
      const row = this.#inStore((store) => claim(store, candidate, { ...ready, by }, now));
      if (!row) return null;
      const args = ["pr", "merge", String(pr), "--merge", "--match-head-commit", head];
      // Not awaited here: other settings mustn't wait for GitHub.
      return { row, failure: failureOf(forRepo(this.#with.gh, repo)(args)) };
    });
    if (!asked) return;
    const failure = await asked.failure;
    if (failure) this.#say(id(candidate), (failure as Error).message);
    await this.#settle(asked.row, failure ? ghProblem(failure) : undefined);
  }

  /**
   * What became of a merge GitHub was asked for, by what it shows of the PR and never by what gh said:
   * a merge may have happened though gh timed out or this engine's last one died. Only one GitHub
   * surely turned down, or that hasn't happened after `SETTLE_MS`, may be asked for again.
   */
  async #settle(row: MergeRow, problem?: GhProblem): Promise<void> {
    const { repo, pr, head } = row;
    const why = problem?.why ?? row.why;
    let view: MergeView;
    try {
      view = await viewMerge(this.#with.gh, repo, pr);
    } catch (error) {
      this.#say(id(row), (error as Error).message);
      return this.#unsettled({ ...row, why });
    }
    const asked = Date.parse(row.claimed_at ?? row.next_at);
    if (view.state === "MERGED" && view.headRefOid === head && mergedByAsking(asked, view.mergedAt))
      return this.#merged(row);
    // Closed, or merged by someone at another commit or time: the review watch moves its ticket.
    if (view.state !== "OPEN") return this.#inStore((store) => notOurs(store, row));
    const passed = this.deps.runner.now().getTime() - asked;
    if (!problem?.sure && passed < SETTLE_MS) return this.#unsettled({ ...row, why });
    this.#update(row, {
      ...{ state: "waiting", tries: row.tries + 1, proof: null },
      why: why ?? "GitHub took the request but hasn't merged it",
      next_at: this.#later(Math.min(AGAIN_MS * 2 ** row.tries, MOST_AGAIN_MS)),
    });
  }

  #later(ms: number): string {
    return later(this.deps.runner.now(), ms);
  }

  #unsettled(row: MergeRow): void {
    this.#update(row, { why: row.why, next_at: this.#later(SETTLE_LOOK_MS) });
  }

  /** Changes a merge still open, unless another engine has settled it. */
  #update({ repo, pr, claimed_at }: MergeRow, change: Partial<MergeRow>): void {
    this.#inStore((store) =>
      store.transaction(() => {
        const now = store.merge(repo, pr);
        if (now?.state !== "merging" || now.claimed_at !== claimed_at) return;
        store.putMerge({ ...now, ...change });
      }),
    );
  }

  /** GitHub shows it merged: kept for good, with its ticket moved, in one transaction. */
  #merged(row: MergeRow): void {
    const { repo, pr } = row;
    this.#said.delete(id(row));
    this.#inStore((store) =>
      store.transaction(() => {
        if (store.merge(repo, pr)?.state === "merged") return;
        const now = this.deps.runner.now();
        store.putMerge({ ...row, state: "merged", why: null });
        store.watchMerge(row, now); // what it does to the default branch is undo.ts's to see
        settlePr(store, row, { pr, merged: true }, now);
      }),
    );
  }
}
