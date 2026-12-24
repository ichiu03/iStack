// The watch of the default branch after each merge the engine made, only while it may merge by itself.
// When the required checks fail on a merge and passed on the commit before it, that merge broke the
// branch: from then on nothing else is merged by itself (`mainHolds`), and the engine opens the undo as a
// PR of its own. An undo that git shows to be exact is merged once its own checks pass; any other waits
// for the user. Then the ticket goes back to its agent, or to the user the second time. Each step is
// written down (`main_watches`, undo-rows.ts) before GitHub is asked, and what GitHub then shows settles
// it, so a restart or a second engine goes on and never does it twice. It pushes only to the undo's own
// branch, and never by force. See docs/architecture.md, "When main breaks".
import type { RoutedTicket } from "../api.ts";
import { forRepo, type Gh } from "../gh.ts";
import { readRunLimits } from "../registry.ts";
import { NEEDS_LABEL } from "../review/done-check.ts";
import { plain } from "../review/plain.ts";
import { readAutoMerge, withLock } from "../settings.ts";
import { type Next, nextTry } from "./again.ts";
import { ghProblem } from "./gh-problem.ts";
import { type Checks, checksOn, whatBroke } from "./main-checks.ts";
import {
  AGAIN_MS,
  blocked,
  failureOf,
  later,
  type MergesDeps,
  reviewsHold,
  SETTLE_MS,
  SOON_MS,
  viewMerge,
} from "./merges.ts";
import { routingInput, toUser } from "./route.ts";
import { NEEDS_USER_LABEL } from "./run.ts";
import { inStore, openStore, type TicketStore } from "./store.ts";
import { fetchIssue, UNRESOLVABLE } from "./sync.ts";
import { judgeUndo, type Merged, makeUndo, pushUndo, undoBranch } from "./undo-git.ts";
import type { WatchRow } from "./undo-rows.ts";
import { Watch } from "./watch.ts";

const POLL_MS = 5_000;
/** How often to look at checks that run. */
const LOOK_MS = 30_000;
/** How long a merge whose checks give no answer is looked at. */
const MOST_MS = 24 * 60 * 60_000;

type Change = Partial<WatchRow>;

/** The undo's PR as GitHub lists it. */
interface UndoPr {
  number: number;
  state: string;
  headRefOid: string;
  isCrossRepository: boolean;
}

const LABEL = "it takes back tests or checks, so your tests-approved label is all it still needs";
const NOT_EXACT =
  "it changes more than that pull request did, since others changed the same files after it, so it waits for you";
const NOT_OURS = "its branch has commits iStack didn't make, so it waits for you";
const CLASHES =
  "what others changed since clashes with it, so main is yours to repair, or to undo by hand";
const NEWER = "main's newest commit is still being checked";

/** The states after which the ticket can't come back by itself. */
const OVER: readonly WatchRow["state"][] = ["fine", "unsure", "red"];

const mergeOf = ({ pr, merge_commit }: WatchRow): Merged => ({ pr, commit: merge_commit ?? "" });

/** What the undo's PR says: for people, since the engine judges it by git alone. */
const undoBody = ({ pr, merge_commit }: WatchRow, exact: boolean) =>
  `## What and why
Main passed its required checks before pull request #${pr} was merged, and fails them since. This takes that one merge out again: \`git revert -m 1 ${merge_commit}\`.

## How it goes in
${
  exact
    ? "It changes only what that merge changed, checked in git, so iStack merges it once its checks pass. If `test-guard` fails because it takes back tests or checks, it waits for the `tests-approved` label, which only you add."
    : "It changes more than that merge did, since others changed the same files after it. iStack doesn't merge it: look at it first."
}
`;

export class Undos extends Watch<MergesDeps> {
  /** The last thing that failed for each merge, so one that keeps failing is logged once. */
  readonly #said = new Map<string, string>();

  constructor(deps: MergesDeps) {
    super(deps, POLL_MS);
  }

  #now(): Date {
    return this.deps.runner.now();
  }

  get #with() {
    return this.deps.runner.deps;
  }

  get #gh(): Gh {
    return this.#with.gh;
  }

  /** gh on the repo, for the commands that take `-R`. */
  get #cli(): Gh {
    return forRepo(this.#gh, this.deps.repo);
  }

  get #place() {
    const { isolation, env } = this.#with;
    return { isolation, env, repo: this.deps.repo };
  }

  #store<T>(work: (store: TicketStore) => T): T {
    return inStore(this.#with.storeFile, work);
  }

  #say(about: string, what: string): void {
    if (this.#said.get(about) !== what)
      console.error(`istack engine: main after ${about}: ${what}`);
    this.#said.set(about, what);
  }

  /**
   * One look at each merge that isn't settled, the oldest first. Never throws: what fails is kept with
   * why, and tried again later.
   */
  async poll(): Promise<void> {
    const { repo } = this.deps;
    try {
      this.#giveUp();
      if (!(await this.#may())) return;
      const rows = this.#store((store) => store.mainWatches(repo)).reverse();
      for (const row of rows) {
        if (this.stopped) return;
        if (this.#due(row)) await this.#look(row);
      }
    } catch (error) {
      this.#say(repo, (error as Error).message);
    }
  }

  /** Whether the engine may merge by itself, but for what a broken default branch holds. */
  async #may(): Promise<boolean> {
    if (this.stopped) return false;
    if ((await readAutoMerge(this.#with.settingsFile)) !== "on") return false;
    const store = openStore(this.#with.storeFile);
    try {
      return (await reviewsHold(store, this.deps.repo, this.#with.registryFile)) === null;
    } finally {
      store.close();
    }
  }

  #due({ state, red, next_at }: WatchRow): boolean {
    const open = red || state === "watching" || state === "broke" || state === "undone";
    return open && Date.parse(next_at) <= this.#now().getTime();
  }

  /** Stops waiting for checks that never gave an answer, whatever the setting is. */
  #giveUp(): void {
    const old = later(this.#now(), -MOST_MS);
    for (const row of this.#store((store) => store.mainWatches(this.deps.repo))) {
      if (row.state !== "watching" || row.started_at > old) continue;
      const why = row.why ?? "its checks never finished";
      this.#change(row, { state: "unsure", why });
    }
  }

  async #look(row: WatchRow): Promise<void> {
    const about = `PR #${row.pr}`;
    try {
      const change = row.state === "watching" ? await this.#watching(row) : await this.#after(row);
      if (change) this.#change(row, { next_at: this.#in(LOOK_MS), ...change });
      this.#said.delete(about);
    } catch (error) {
      this.#say(about, (error as Error).message);
      this.#change(row, { why: ghProblem(error).why, next_at: this.#in(SOON_MS) });
    }
  }

  #in(ms: number): string {
    return later(this.#now(), ms);
  }

  /**
   * Changes a merge's row, unless another engine moved it on since `row` was read. Answers whether it
   * did. Once the merge is settled without an undo, its ticket's yes goes, as with any merged ticket.
   */
  #change(row: WatchRow, change: Change): boolean {
    return this.#store((store) =>
      store.transaction(() => {
        const now = store.mainWatch(row.repo, row.pr);
        if (now?.state !== row.state || now.undo_head !== row.undo_head) return false;
        store.putWatch({ ...now, ...change });
        const over = OVER.includes(change.state ?? now.state);
        if (over && store.ticket(row.repo, row.number)?.state === "merged") store.dropYes(row);
        return true;
      }),
    );
  }

  /** Starts something on GitHub, unless the engine may no longer; its failure, or null for none. */
  async #ask(start: () => Promise<unknown> | null): Promise<{ failure: unknown } | null> {
    // Under the settings lock only until it has started: once a write of `off` has ended, nothing does.
    const asked = await withLock(this.#with.settingsFile, async () => {
      const going = (await this.#may()) ? start() : null;
      return going && { failure: failureOf(going) };
    });
    return asked && { failure: await asked.failure };
  }

  /** As #ask, throwing what it failed with. Answers whether it was asked. */
  async #do(start: () => Promise<unknown>): Promise<boolean> {
    const asked = await this.#ask(start);
    if (asked?.failure) throw asked.failure;
    return asked !== null;
  }

  // --- Reading the default branch

  /** The default branch's name, and its newest commit. */
  async #tip(): Promise<{ branch: string; sha: string }> {
    const { repo } = this.deps;
    const branch = (await this.#gh(["api", `repos/${repo}`, "--jq", ".default_branch"])).trim();
    return { branch, sha: (await this.#commit(branch)).sha };
  }

  async #commit(ref: string): Promise<{ sha: string; parents: { sha: string }[] }> {
    return JSON.parse(await this.#gh(["api", `repos/${this.deps.repo}/commits/${ref}`]));
  }

  #checks(sha: string, branch: string, event: "push" | "pull_request" = "push") {
    return checksOn(this.#gh, this.deps.repo, { sha, branch, event });
  }

  /** What the checks on a merge say of it, while nobody knows yet. */
  async #watching(row: WatchRow): Promise<Change> {
    const merge_commit = row.merge_commit ?? (await this.#mergeCommit(row.pr));
    if (!merge_commit) return { why: "GitHub hasn't said which commit its merge made" };
    const { branch } = await this.#tip();
    const checks = await this.#checks(merge_commit, branch);
    if (checks.state === "red") return this.#blame({ ...row, merge_commit }, branch, checks);
    if (checks.state === "green") return { state: "fine", merge_commit, why: null };
    if (checks.state === "unknown")
      return { merge_commit, why: checks.why, next_at: this.#in(AGAIN_MS) };
    return { merge_commit, why: null };
  }

  async #mergeCommit(pr: number): Promise<string | null> {
    const view = JSON.parse(await this.#cli(["pr", "view", String(pr), "--json", "mergeCommit"]));
    return (view as { mergeCommit: { oid: string } | null }).mergeCommit?.oid ?? null;
  }

  /** Whether a merge whose checks failed is what broke the branch: only if the commit before it passed. */
  async #blame(
    { merge_commit, repo }: WatchRow,
    branch: string,
    { failed }: Checks,
  ): Promise<Change> {
    const red = { merge_commit, red: true };
    const { parents } = await this.#commit(merge_commit as string);
    const [before] = parents;
    if (!before || parents.length !== 2)
      return { ...red, state: "red", why: "GitHub didn't make a merge commit of it" };
    const { state, why } = await this.#checks(before.sha, branch);
    if (state === "green") {
      const broke = await whatBroke(this.#gh, repo, failed);
      return { ...red, state: "broke", broke, why: null, next_at: this.#in(0) };
    }
    if (state === "red") return { ...red, state: "red", why: "they failed before it too" };
    if (state === "unknown")
      return { ...red, state: "red", why: `on the commit before it, ${why}` };
    return { ...red, why: "the checks on the commit before it haven't finished" };
  }

  // --- After it failed

  /** What to do about a merge since which the branch hasn't passed its checks. */
  async #after(row: WatchRow): Promise<Change | null> {
    if (row.state === "undone") return this.#undone(row);
    const change = await this.#next(row);
    return change?.state === "red" && row.undo_head ? this.#notUndone(row, change) : change;
  }

  async #next(row: WatchRow): Promise<Change | null> {
    const undo = row.state === "broke" && row.undo_head ? await this.#undoPr(row.pr) : null;
    if (undo?.state === "MERGED") return this.#wentIn(undo);
    const { branch, sha } = await this.#tip();
    const checks = await this.#checks(sha, branch);
    if (checks.state === "green")
      // Somebody repaired or undid it, so nothing is left to undo.
      return { red: false, why: null, ...(row.state === "broke" && { state: "red" as const }) };
    if (row.state === "broke") return this.#stillBroken(row, undo, checks);
    // Not the engine's to undo: only the word on one that is undone changes.
    if (row.state !== "returned") return {};
    const why =
      checks.state === "red" ? "main still fails its checks, so look at it yourself" : checks.why;
    return { why: why || null };
  }

  /** Goes on with the undo only while the newest commit fails too: a repair may just be under way. */
  #stillBroken(row: WatchRow, undo: UndoPr | null, { state, why }: Checks) {
    if (state === "red") return this.#undo(row, undo);
    return { why: why || NEWER, undo_pr: undo?.number ?? null };
  }

  #wentIn(undo: UndoPr): Change {
    return { state: "undone", undo_pr: undo.number, why: null, next_at: this.#in(0) };
  }

  /**
   * Ends a merge's row without its undo, whose PR is closed when it is still the engine's own. Asked for
   * only now: the undo may have gone in since, by the user or another engine, and be why.
   */
  async #notUndone(row: WatchRow, change: Change): Promise<Change> {
    const undo = await this.#undoPr(row.pr);
    if (undo?.state === "MERGED") return this.#wentIn(undo);
    if (undo?.state === "OPEN" && undo.headRefOid === row.undo_head) {
      const why = "This undo isn't needed any more: main was repaired, or undone, without it.";
      const close = ["pr", "close", String(undo.number), "--comment", why];
      if (!(await this.#do(() => this.#cli(close)))) return {};
    }
    return { ...change, undo_pr: undo?.number ?? null };
  }

  /** The undo's PR, whatever became of it: found by its branch, so another engine's is found too. */
  async #undoPr(pr: number): Promise<UndoPr | null> {
    const fields = "number,state,headRefOid,isCrossRepository";
    const list = ["pr", "list", "--head", undoBranch(pr), "--state", "all", "--json", fields];
    const found = JSON.parse(await this.#cli(list)) as UndoPr[];
    return found.find((one) => !one.isCrossRepository) ?? null;
  }

  #undo(row: WatchRow, undo: UndoPr | null): Promise<Change | null> | Change {
    if (!undo) return this.#open(row);
    if (undo.state === "OPEN") return this.#judge(row, undo);
    const why = `you closed its undo, pull request #${undo.number}`;
    return { state: "red", undo_pr: undo.number, why };
  }

  /** Makes the undo, notes it, then pushes it and opens its PR: whatever stopped is gone on with. */
  async #open(row: WatchRow): Promise<Change | null> {
    if (!row.undo_head) return this.#make(row);
    const pushed = await this.#push(row, row.undo_head);
    if (pushed) return pushed;
    const { branch } = await this.#tip();
    const { exact } = await judgeUndo(this.#place, mergeOf(row), row.undo_head);
    const title = `Undo #${row.pr}: main fails its checks since it was merged`;
    const where = ["--base", branch, "--head", undoBranch(row.pr)];
    const said = ["--title", title, "--body", undoBody(row, exact)];
    await this.#do(() => this.#cli(["pr", "create", ...where, ...said]));
    return { why: null, next_at: this.#in(0) };
  }

  /** Makes the undo in the mirror and notes it; `onto` is the undo that a newer commit left behind. */
  async #make(row: WatchRow, onto?: string): Promise<Change | null> {
    const undo = await makeUndo(this.#place, mergeOf(row), onto);
    if ("head" in undo) return { undo_head: undo.head, why: null, next_at: this.#in(0) };
    if (undo.none === "clashes") return { why: CLASHES, next_at: this.#in(AGAIN_MS) };
    return { state: "red", why: "what it brought is out of main already" };
  }

  /** Pushes the undo noted; what to note when that can't be done, else null. */
  async #push({ pr }: WatchRow, head: string): Promise<Change | null> {
    let pushed: Awaited<ReturnType<typeof pushUndo>> | undefined;
    const asked = await this.#do(async () => {
      pushed = await pushUndo(this.#place, pr, head);
    });
    if (!asked) return {};
    if (pushed === "lost") return { undo_head: null, next_at: this.#in(0) };
    return pushed === "taken" ? { why: NOT_OURS, next_at: this.#in(AGAIN_MS) } : null;
  }

  /** Whether the undo's PR may go in now, all of it asked of git and GitHub again; then merges it. */
  async #judge(row: WatchRow, undo: UndoPr): Promise<Change | null> {
    const undo_pr = undo.number;
    const head = row.undo_head as string;
    if (undo.headRefOid !== head) {
      const pushed = await this.#push(row, head);
      return { undo_pr, why: null, ...pushed };
    }
    const { current, exact } = await judgeUndo(this.#place, mergeOf(row), head);
    if (!current) return { undo_pr, ...(await this.#make(row, head)) };
    if (!exact) return { undo_pr, why: NOT_EXACT, next_at: this.#in(AGAIN_MS) };
    const { branch } = await this.#tip();
    const { state, why } = await this.#checks(head, branch, "pull_request");
    if (state === "red" || state === "unknown")
      return { undo_pr, why: `on it, ${why}, so it waits for you`, next_at: this.#in(AGAIN_MS) };
    if (state !== "green") return { undo_pr, why: null };
    const waits = await this.#waits(undo, branch);
    return waits ? { undo_pr, why: waits } : this.#merge({ ...row, undo_pr }, head);
  }

  /** Why GitHub wouldn't merge the undo now, or null. The guard is taken at its word, never helped. */
  async #waits({ number, headRefOid }: UndoPr, base: string): Promise<string | null> {
    const path = `repos/${this.deps.repo}/commits/${headRefOid}/status`;
    const { statuses } = JSON.parse(await this.#gh(["api", path])) as {
      statuses: { context: string; state: string; description: string | null }[];
    };
    const guard = statuses.find((one) => one.context === "test-guard");
    if (guard?.state === "failure" && NEEDS_LABEL.test(plain(guard.description ?? "")))
      return LABEL;
    const view = await viewMerge(this.#gh, this.deps.repo, number);
    if (view.isDraft) return "it is a draft";
    if (view.baseRefName !== base) return `it no longer goes into ${base}`;
    if (view.headRefOid !== headRefOid) return NOT_OURS;
    return blocked(view);
  }

  /** Asks GitHub once to merge the undo at the commit judged. What it shows next settles it. */
  async #merge(row: WatchRow, head: string): Promise<Change | null> {
    const { undo_pr } = row;
    const args = ["pr", "merge", String(undo_pr), "--merge", "--match-head-commit", head];
    const asked = await this.#ask(() => (this.#claim(row) ? this.#cli(args) : null));
    if (!asked) return null;
    if (!asked.failure) return { undo_pr, next_at: this.#in(0) };
    this.#say(`PR #${row.pr}`, (asked.failure as Error).message);
    const { why, sure } = ghProblem(asked.failure);
    return { undo_pr, why, ...(sure && { claimed_at: null }), next_at: this.#in(SOON_MS) };
  }

  /** Notes that GitHub is asked for the undo's merge, unless it was a moment ago and may still do it. */
  #claim(row: WatchRow): boolean {
    const now = this.#store((store) => store.mainWatch(row.repo, row.pr));
    const asked = Date.parse(now?.claimed_at ?? "");
    if (now?.claimed_at !== row.claimed_at || this.#now().getTime() - asked < SETTLE_MS)
      return false;
    return this.#change(row, { claimed_at: this.#in(0), undo_pr: row.undo_pr });
  }

  // --- The ticket

  /** Lets merging go on once the undo has the branch pass again, then sees to the ticket. */
  async #undone(row: WatchRow): Promise<null> {
    if (row.red) {
      const { branch, sha } = await this.#tip();
      const { state } = await this.#checks(sha, branch);
      if (state === "green") this.#change(row, { red: false });
    }
    await this.#giveBack(row);
    return null;
  }

  /** Sends the ticket of a merge that was undone back to its agent, or the second time to the user. */
  async #giveBack(row: WatchRow): Promise<void> {
    const { number, repo } = row;
    const issue = await this.#reopened(repo, number);
    if (issue === "off") return;
    const { registryFile, settingsFile } = this.#with;
    const [{ max_failed_attempts: most }, input] = await Promise.all([
      readRunLimits(registryFile),
      routingInput(registryFile, settingsFile, this.deps.runner.agents),
    ]);
    const next = { most, input, now: this.#now() };
    const users = this.#store((store) =>
      store.transaction(() => {
        const at = store.mainWatch(repo, row.pr);
        if (at?.state !== "undone") return false; // another engine did it
        store.putWatch({ ...at, state: "returned", why: null, next_at: this.#in(LOOK_MS) });
        return this.#goesOn(store, row, issue, next);
      }),
    );
    if (users && issue)
      await this.#cli(["issue", "edit", String(number), "--add-label", NEEDS_USER_LABEL]);
  }

  /** Queues the ticket's next try, or gives it to the user. Answers whether the user has it now. */
  #goesOn(
    store: TicketStore,
    row: WatchRow,
    issue: Awaited<ReturnType<typeof fetchIssue>> | null,
    next: Omit<Next, "what">,
  ): boolean {
    const { repo, number, pr, undo_pr } = row;
    const known = store.ticket(repo, number);
    if (known?.state !== "merged") return false; // the user has moved it on already
    const { state, created_at, updated_at, ...facts } = known;
    store.upsert(issue?.facts ?? { ...facts, github: "gone" }, next.now);
    if (issue) store.setBody(repo, number, issue.body);
    const ticket = store.routedTicket(repo, number) as RoutedTicket;
    const what = `pull request #${pr} broke main, so pull request #${undo_pr} undid it`;
    const held = issue ? this.#brokeBefore(store, row) : "Its issue is gone from GitHub";
    if (!held) return nextTry(store, ticket, { ...next, what });
    toUser(store, ticket, `${what}. ${held}, so iStack doesn't try again by itself`, next.now);
    return true;
  }

  /** That an earlier merge of the ticket broke the branch too, in words; null when none did. */
  #brokeBefore(store: TicketStore, { repo, number, pr }: WatchRow): string | null {
    const before = store.undoneMerges({ repo, number }).filter((one) => one.pr !== pr);
    return before.length
      ? `Its pull request #${before.at(-1)?.pr} had broken main before it`
      : null;
  }

  /**
   * The ticket's issue, open again: GitHub closed it with the merge that is undone. Null when it is gone,
   * `off` when the engine may no longer open it.
   */
  async #reopened(repo: string, number: number) {
    const issue = await fetchIssue(this.#cli, repo, number).catch((error: Error) => {
      if (UNRESOLVABLE.test(error.message)) return null;
      throw error;
    });
    if (issue?.facts.github !== "closed") return issue;
    if (!(await this.#do(() => this.#cli(["issue", "reopen", String(number)])))) return "off";
    return fetchIssue(this.#cli, repo, number);
  }
}
