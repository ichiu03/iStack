// The watch that merges by itself, only while the user's `auto_merge` setting is on: a PR one of the
// conductor's runs opened, once a finished review shipped its head and the done check and GitHub's own
// checks pass, all read again right before (`readiness`). It asks GitHub once: the merge is written
// down (`merges`, merge-rows.ts) before gh is, and after that only what GitHub then shows of the PR
// settles it, whichever engine looks. See docs/architecture.md, "Merging by itself".
import type { AutoMergeSetting, EvidencePage, MergeProof, TicketKey } from "../api.ts";
import { forRepo, type Gh } from "../gh.ts";
import { plain } from "../review/plain.ts";
import { readAutoMerge, withLock } from "../settings.ts";
import { prOf } from "./approval.ts";
import { type GhProblem, ghProblem } from "./gh-problem.ts";
import type { MergeRow } from "./merge-rows.ts";
import { evidence, settlePr } from "./reviews.ts";
import type { Runner } from "./run.ts";
import { openStore, type TicketStore } from "./store.ts";
import { reviewsState } from "./verdict.ts";
import { watch } from "./watch.ts";

export interface MergesDeps {
  /** Its store, registry, settings, gh and clock are the watch's too. */
  runner: Runner;
  /** The GitHub repo the conductor works on. */
  repo: string;
  /** How often to look; shorter in tests. */
  pollMs?: number;
}

const POLL_MS = 5_000;
/** How long after what may pass by itself, such as GitHub being offline, a PR is looked at again. */
const SOON_MS = 60_000;
/** After anything else: a check that fails, a label that is missing. Doubles with each refusal. */
const AGAIN_MS = 5 * 60_000;
const MOST_AGAIN_MS = 60 * 60_000;
/** How long an unanswered merge is only looked at: past gh's own time limit (gh.ts), and then some. */
export const SETTLE_MS = 2 * 60_000;
const SETTLE_LOOK_MS = 15_000;

/** A reviewed PR of a ticket in review. */
interface Candidate extends TicketKey {
  pr: number;
  /** The commit its review shipped. */
  head: string;
}

/** What GitHub shows of a PR, as far as merging it goes. */
interface MergeView {
  state: string;
  isDraft: boolean;
  isCrossRepository: boolean;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  mergeable: string;
  mergeStateStatus: string;
}

const VIEW_FIELDS =
  "state,isDraft,isCrossRepository,baseRefName,headRefName,headRefOid,mergeable,mergeStateStatus";

const viewMerge = async (gh: Gh, repo: string, pr: number): Promise<MergeView> =>
  JSON.parse(await forRepo(gh, repo)(["pr", "view", String(pr), "--json", VIEW_FIELDS]));

/** The commit of the ticket's PR that a finished review shipped, while no other review runs. */
function shippedHead(store: TicketStore, { repo, number }: TicketKey, pr: number): string | null {
  const last = store.latestReview(repo, number);
  const open = store.openReviews().some((one) => one.repo === repo && one.number === number);
  const ships = last?.verdict === "ship" && last.pr === pr && !last.stale && !open;
  return ships ? last.head : null;
}

/** GitHub's word on whether it would merge, for each answer but yes (`CLEAN`, `HAS_HOOKS`). */
const BLOCKED: Record<string, string> = {
  BEHIND: "its branch is behind the one it goes into, and GitHub wants it up to date",
  BLOCKED: "GitHub's rules for the branch aren't met: a required check or approval is missing",
  DIRTY: "it has conflicts with the branch it goes into",
  UNSTABLE: "a check on it failed or is still running",
};
const WORKING_IT_OUT = "GitHub is still working out whether it can merge";

/** Why GitHub wouldn't merge it now, or null. */
function blocked({ mergeable, mergeStateStatus }: MergeView): string | null {
  if (mergeable === "CONFLICTING") return BLOCKED.DIRTY ?? null;
  const open = mergeStateStatus === "CLEAN" || mergeStateStatus === "HAS_HOOKS";
  if (mergeable === "MERGEABLE" && open) return null;
  return BLOCKED[mergeStateStatus] ?? WORKING_IT_OUT;
}

export interface Readiness {
  page: EvidencePage;
  /** The PR's state on GitHub: OPEN, MERGED or CLOSED. */
  state: string;
  /** It waits for the user's `tests-approved` label. */
  label: boolean;
  /** Why it isn't merged by itself as it stands, in plain words; null when it could be. */
  why: string | null;
}

/** The first of these that holds, or null. */
const first = (reasons: [boolean, string][]) => reasons.find(([holds]) => holds)?.[1] ?? null;

/**
 * Whether a ticket's PR may be merged by itself, all of it read from GitHub now: the done check, then
 * the PR, so what GitHub says of it is the newest. The setting is the caller's to read.
 */
export async function readiness(
  store: TicketStore,
  gh: Gh,
  ticket: TicketKey,
  pr: number,
): Promise<Readiness> {
  const { repo, number } = ticket;
  // From the store before anything is awaited: a caller that stops waiting may close it.
  const shipped = shippedHead(store, ticket, pr);
  const branch = store.attempts(repo, number).find((one) => one.pr === pr)?.branch;
  const page = await evidence(store, gh, repo, pr);
  const base = (await gh(["api", `repos/${repo}`, "--jq", ".default_branch"])).trim();
  const view = await viewMerge(gh, repo, pr);
  const label = page.guard.state === "needs-label";
  const why = first([
    [view.state !== "OPEN", `it is ${view.state.toLowerCase()} on GitHub`],
    [view.isDraft, "it is a draft"],
    [
      view.isCrossRepository || view.headRefName !== branch,
      "its branch isn't the one iStack's run opened it from",
    ],
    [view.baseRefName !== base, `it goes into ${plain(view.baseRefName, 80)}, not ${base}`],
    [view.headRefOid !== page.pr.head, "new commits arrived while it was checked"],
    [shipped !== view.headRefOid, "no finished review has passed its latest commit"],
    [label, "it changes existing tests, so it waits for your tests-approved label"],
    [!page.done, `the done check didn't pass: ${page.reasons.join("; ")}`],
  ]);
  return { page, state: view.state, label, why: why ?? blocked(view) };
}

/** What the merge went by, for the catch-up report. */
function proofOf(store: TicketStore, { repo, number }: TicketKey, page: EvidencePage): MergeProof {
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
    notes: page.flags,
  };
}

/** The user's setting, and why nothing would be merged even with it on. */
export async function autoMergeSetting(
  store: TicketStore,
  repo: string,
  { registryFile, settingsFile }: { registryFile: string; settingsFile: string },
): Promise<AutoMergeSetting> {
  const { state } = await reviewsState(store, repo, registryFile);
  const held = {
    on: null,
    off: "Automatic reviews are off, and iStack merges only what a review passed, so it merges nothing by itself.",
    paused:
      "Automatic reviews are paused, so iStack merges nothing by itself until you resume them.",
  }[state];
  return { auto_merge: await readAutoMerge(settingsFile), held };
}

const id = ({ repo, pr }: { repo: string; pr: number }) => `${repo} PR #${pr}`;
const later = (now: Date, ms: number) => new Date(now.getTime() + ms).toISOString();

/**
 * Claims a PR's merge in one write transaction, so two engines never both ask GitHub: its ticket is
 * still in review with that PR, whose head a finished review shipped, reviews aren't paused, and no
 * merge of it was ever asked for that GitHub hasn't answered.
 */
function claim(store: TicketStore, { head, ...of }: Candidate, proof: MergeProof, now: Date) {
  const { repo, number, pr } = of;
  const holds = () =>
    store.ticket(repo, number)?.state === "in_review" &&
    prOf(store, of) === pr &&
    shippedHead(store, of, pr) === head &&
    store.reviewPause(repo) === undefined;
  return store.transaction((): MergeRow | null => {
    const had = store.merge(repo, pr);
    if ((had && had.state !== "waiting") || !holds()) return null;
    const row: MergeRow = {
      ...{ repo, number, pr, head, state: "merging", why: null, proof },
      ...{ tries: had?.head === head ? had.tries : 0, claimed_at: now.toISOString() },
      next_at: later(now, SETTLE_LOOK_MS),
    };
    store.putMerge(row);
    return row;
  });
}

export class Merges {
  readonly #deps: MergesDeps;
  readonly #stop = new AbortController();
  /** The last thing said of each PR, so one that keeps failing is logged once. */
  readonly #said = new Map<string, string>();
  #loop: Promise<void> = Promise.resolve();

  constructor(deps: MergesDeps) {
    this.#deps = deps;
  }

  /** Looks now, then every `pollMs`, until `stop`. */
  start(): void {
    this.#loop = watch(this.#stop.signal, this.#deps.pollMs ?? POLL_MS, () => this.poll());
  }

  /** Asks for no merge from this call on; resolves once one already with GitHub has ended. */
  async stop(): Promise<void> {
    this.#stop.abort();
    await this.#loop;
  }

  get #with() {
    return this.#deps.runner.deps;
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
    const { repo } = this.#deps;
    try {
      for (const row of this.#inStore((store) => store.openMerges(repo))) {
        if (this.#due(row)) await this.#settle(row);
      }
      if (!(await this.#on())) return;
      for (const candidate of this.#inStore((store) => this.#candidates(store))) {
        if (this.#stop.signal.aborted) return;
        await this.#look(candidate);
      }
    } catch (error) {
      this.#say(repo, (error as Error).message);
    }
  }

  /** Whether the user lets it merge, and reviews, which every merge rests on, are on. */
  async #on(): Promise<boolean> {
    const store = openStore(this.#with.storeFile);
    try {
      const setting = await autoMergeSetting(store, this.#deps.repo, this.#with);
      return setting.auto_merge === "on" && setting.held === null;
    } finally {
      store.close();
    }
  }

  #due(row: MergeRow): boolean {
    return Date.parse(row.next_at) <= this.#deps.runner.now().getTime();
  }

  /** The reviewed PRs to look at now: never looked at, reviewed again since, or due another look. */
  #candidates(store: TicketStore): Candidate[] {
    const { repo } = this.#deps;
    const inReview = store.tickets().filter((t) => t.repo === repo && t.state === "in_review");
    return inReview.flatMap(({ number }) => {
      const pr = prOf(store, { repo, number });
      const head = pr === null ? null : shippedHead(store, { repo, number }, pr);
      if (pr === null || head === null) return [];
      const row = store.merge(repo, pr);
      const due = !row || (row.state === "waiting" && (row.head !== head || this.#due(row)));
      return due ? [{ repo, number, pr, head }] : [];
    });
  }

  /** Merges one PR if everything holds now, else keeps why not. */
  async #look(candidate: Candidate): Promise<void> {
    const store = openStore(this.#with.storeFile);
    try {
      const { page, why } = await readiness(store, this.#with.gh, candidate, candidate.pr);
      if (why === null) return await this.#merge(candidate, proofOf(store, candidate, page));
      this.#waits(candidate, why, why === WORKING_IT_OUT ? SOON_MS : AGAIN_MS);
    } catch (error) {
      this.#say(id(candidate), (error as Error).message);
      this.#waits(candidate, ghProblem(error).why, SOON_MS);
    } finally {
      store.close();
    }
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
          next_at: later(this.#deps.runner.now(), ms),
        });
      }),
    );
  }

  /**
   * Asks GitHub for the merge, once, of exactly the commit that was checked. The setting is read again,
   * the merge claimed and gh started under the settings lock, so once a write of `off` has ended,
   * nothing more starts.
   */
  async #merge(candidate: Candidate, proof: MergeProof): Promise<void> {
    const { repo, pr, head } = candidate;
    const asked = await withLock(this.#with.settingsFile, async () => {
      if (!(await this.#on()) || this.#stop.signal.aborted) return null;
      const now = this.#deps.runner.now();
      const row = this.#inStore((store) => claim(store, candidate, proof, now));
      if (!row) return null;
      const args = ["pr", "merge", String(pr), "--merge", "--match-head-commit", head];
      // Not awaited here: other settings mustn't wait for GitHub.
      const failure = forRepo(
        this.#with.gh,
        repo,
      )(args).then(
        () => null,
        (error: unknown) => error,
      );
      return { row, failure };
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
    if (view.state === "MERGED" && view.headRefOid === head) return this.#merged(row);
    // Closed, or merged by someone at another commit: the review watch moves its ticket.
    if (view.state !== "OPEN") return this.#inStore((store) => store.dropMerge(repo, pr));
    const asked = Date.parse(row.claimed_at ?? row.next_at);
    const passed = this.#deps.runner.now().getTime() - asked;
    if (!problem?.sure && passed < SETTLE_MS) return this.#unsettled({ ...row, why });
    this.#update(row, {
      ...{ state: "waiting", tries: row.tries + 1, claimed_at: null, proof: null },
      why: why ?? "GitHub took the request but hasn't merged it",
      next_at: this.#later(Math.min(AGAIN_MS * 2 ** row.tries, MOST_AGAIN_MS)),
    });
  }

  #later(ms: number): string {
    return later(this.#deps.runner.now(), ms);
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
        store.putMerge({ ...row, state: "merged", why: null });
        settlePr(store, row, { pr, merged: true }, this.#deps.runner.now());
      }),
    );
  }
}
