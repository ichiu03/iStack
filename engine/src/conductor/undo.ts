// The watch of the default branch after each merge the engine made. It looks and records whatever the
// settings are; only what it does on GitHub needs merging by itself to be on. When the required checks fail
// on a merge and passed on the commit before it, that merge broke the branch: from then on nothing else is
// merged by itself (`mainHolds`), and the engine opens the undo as a PR of its own. An undo that git shows
// to be exact is merged once its own checks pass; any other waits for the user. Then the ticket goes back to
// its agent, or to the user the second time. Each step is written down (`main_watches`, undo-rows.ts) before
// GitHub is asked, and what GitHub then shows settles it, so a restart or a second engine goes on and never
// does it twice. It pushes only to the undo's own branch, and never by force. See docs/architecture.md,
// "When main breaks".

import { APPROVED } from "../../../ci/test-guard.ts";
import type { RoutedTicket } from "../api.ts";
import { forRepo, type Gh } from "../gh.ts";
import { readRunLimits } from "../registry.ts";
import { NEEDS_LABEL } from "../review/done-check.ts";
import { plain } from "../review/plain.ts";
import { readAutoMerge, withLock } from "../settings.ts";
import { type Next, nextTry } from "./again.ts";
import { ghProblem } from "./gh-problem.ts";
import { type Checks, checksOn, RUN_THEM, whatBroke } from "./main-checks.ts";
import {
  AGAIN_MS,
  blocked,
  failureOf,
  later,
  type MergesDeps,
  SETTLE_MS,
  SOON_MS,
  viewMerge,
  WORKING_IT_OUT,
} from "./merges.ts";
import { routingInput, toUser } from "./route.ts";
import { NEEDS_USER_LABEL } from "./run.ts";
import { inStore, type TicketStore } from "./store.ts";
import { fetchIssue, UNRESOLVABLE } from "./sync.ts";
import {
  GitFailed,
  isOut,
  judgeUndo,
  type Merged,
  makeUndo,
  pushUndo,
  undoBranch,
} from "./undo-git.ts";
import type { WatchRow } from "./undo-rows.ts";
import { LABEL } from "./undo-words.ts";
import { Watch } from "./watch.ts";

const POLL_MS = 5_000;
/** How often to look at checks that run. */
const LOOK_MS = 30_000;
/** How long a merge whose checks give no answer is looked at. */
const MOST_MS = 24 * 60 * 60_000;
/** How long a check of the newest commit has to start. */
const START_MS = 10 * 60_000;
/** A merge the branch was repaired with is followed for a week, for it may still be taken out. */
const FOLLOW_MS = 7 * MOST_MS;
const HOUR_MS = 60 * 60_000;

type Change = Partial<WatchRow>;

/** The undo's PR as GitHub lists it. */
interface UndoPr {
  number: number;
  state: string;
  headRefOid: string;
  isCrossRepository: boolean;
}

// Each says why something waits and ends in the one thing the user can do about it.
const YOURS = "so repair main yourself";
const NOT_EXACT = "others changed the same files since, so look at it and merge it yourself";
const NOT_OURS = "its branch has commits iStack didn't make, so look at it and merge it yourself";
const IN_GITHUB = "it changes files in .github, so look at it and merge it yourself";
const CLASHES = `what others changed since clashes with it, ${YOURS}`;
const CLOSED = `you closed it, ${YOURS}`;
// Nothing for the user to do.
const NEWER = "main's newest commit is still being checked";
const GIT = "git failed on this Mac, and iStack tries again every 5 minutes";

/** A commit as GitHub tells of it. */
interface Commit {
  sha: string;
  parents: { sha: string }[];
  commit: { tree: { sha: string }; committer: { date: string } };
}

/** The states after which the ticket can't come back by itself. */
const OVER: readonly WatchRow["state"][] = ["fine", "unsure", "red"];

const mergeOf = ({ pr, merge_commit }: WatchRow): Merged => ({ pr, commit: merge_commit ?? "" });

/** What the undo's PR says: for people, since the engine judges it by git alone. */
const undoBody = ({ pr, merge_commit }: WatchRow) =>
  `## What and why
Main passed its required checks before pull request #${pr} was merged, and fails them since. This takes that one merge out again: \`git revert -m 1 ${merge_commit}\`.

## How it goes in
iStack merges it once its checks pass, if git shows that it gives back each file that merge touched exactly as it was, and changes nothing else. If anyone changed one of those files since, or it changes something in \`.github/\`, it waits for you. If \`test-guard\` fails on it, it waits for the \`tests-approved\` label, which only you add.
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
   * One look at each merge that isn't settled, the oldest first, whatever the settings are. Never throws:
   * what fails is kept with why, and tried again later.
   */
  async poll(): Promise<void> {
    const { repo } = this.deps;
    try {
      const rows = this.#store((store) => store.mainWatches(repo)).reverse();
      for (const row of rows) {
        if (this.stopped) return;
        if (this.#due(row)) await this.#look(row);
      }
    } catch (error) {
      this.#say(repo, (error as Error).message);
    }
  }

  /** Whether the engine may do something on GitHub by itself: an undo needs no review, so not even one. */
  async #may(): Promise<boolean> {
    return !this.stopped && (await readAutoMerge(this.#with.settingsFile)) === "on";
  }

  #due({ state, red, next_at, started_at }: WatchRow): boolean {
    const open = red || state === "watching" || state === "broke" || state === "undone";
    const followed = state === "red" && !this.#past(started_at, FOLLOW_MS);
    return (open || followed) && Date.parse(next_at) <= this.#now().getTime();
  }

  #past(since: string, ms: number): boolean {
    return this.#now().getTime() - Date.parse(since) > ms;
  }

  async #look(row: WatchRow): Promise<void> {
    const about = `PR #${row.pr}`;
    try {
      const change = row.state === "watching" ? await this.#watching(row) : await this.#after(row);
      this.#change(row, { next_at: this.#in(LOOK_MS), seen_at: this.#in(0), ...change });
      this.#said.delete(about);
    } catch (error) {
      this.#say(about, (error as Error).message);
      const git = error instanceof GitFailed;
      const why = git ? GIT : ghProblem(error).why;
      // Of a merge nobody blames, `why` says why not: that stays.
      const said = row.state === "red" ? {} : { why };
      this.#change(row, { ...said, next_at: this.#in(git ? AGAIN_MS : SOON_MS) });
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
  async #tip(): Promise<{ branch: string } & Commit> {
    const { repo } = this.deps;
    const branch = (await this.#gh(["api", `repos/${repo}`, "--jq", ".default_branch"])).trim();
    return { branch, ...(await this.#commit(branch)) };
  }

  async #commit(ref: string): Promise<Commit> {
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
    // Only a look made past the day gives up, for the Mac may have slept through it.
    if (this.#past(row.started_at, MOST_MS)) {
      const why = `${checks.why || "its checks never finished"}, so look at main yourself`;
      return { state: "unsure", merge_commit, why };
    }
    if (checks.state !== "unknown") return { merge_commit, why: null };
    const why = `${checks.why}, so ${checks.todo}`;
    return { merge_commit, why, next_at: this.#in(AGAIN_MS) };
  }

  async #mergeCommit(pr: number): Promise<string | null> {
    const view = JSON.parse(await this.#cli(["pr", "view", String(pr), "--json", "mergeCommit"]));
    return (view as { mergeCommit: { oid: string } | null }).mergeCommit?.oid ?? null;
  }

  /**
   * Whether a merge whose checks failed is what broke the branch: only if the commit before it passed, and
   * the merge's files aren't those of its own PR, on which the same checks had passed.
   */
  async #blame(row: WatchRow, branch: string, { failed }: Checks): Promise<Change> {
    const red = { merge_commit: row.merge_commit, red: true };
    const merge = await this.#commit(row.merge_commit as string);
    const [before, head] = merge.parents;
    if (!before || !head || merge.parents.length !== 2)
      return { ...red, state: "red", why: `GitHub didn't make a merge commit of it, ${YOURS}` };
    const { state, why } = await this.#checks(before.sha, branch);
    if (state === "red")
      return { ...red, state: "red", why: `they failed before it too, ${YOURS}` };
    if (state === "unknown")
      return { ...red, state: "red", why: `on the commit before it, ${why}, ${YOURS}` };
    if (state !== "green")
      return { ...red, why: "the checks on the commit before it haven't finished" };
    if (await this.#hadPassed(merge, head.sha, branch)) {
      const same = "the same files had passed on that pull request";
      return { ...red, state: "red", why: `${same}, so ${RUN_THEM}` };
    }
    const broke = await whatBroke(this.#gh, row.repo, failed);
    return { ...red, state: "broke", broke, why: null, next_at: this.#in(0) };
  }

  /** Whether a merge has the files of its PR's head, and the checks had passed there. */
  async #hadPassed(merge: Commit, head: string, branch: string): Promise<boolean> {
    const own = await this.#commit(head);
    if (own.commit.tree.sha !== merge.commit.tree.sha) return false;
    return (await this.#checks(head, branch, "pull_request")).state === "green";
  }

  // --- After it failed

  /** What to do about a merge since which the branch hasn't passed its checks, or that was repaired. */
  async #after(row: WatchRow): Promise<Change> {
    if (row.state === "undone") return this.#undone(row);
    const undo = row.state !== "returned" && row.undo_head ? await this.#undoPr(row.pr) : null;
    if (undo?.state === "MERGED") return this.#wentIn(undo);
    if (!row.red) return this.#followed(row);
    const tip = await this.#tip();
    const checks = await this.#checks(tip.sha, tip.branch);
    if (checks.state === "green") return this.#passes(row);
    const stuck = this.#stuck(checks, tip);
    return { stuck, ...(await this.#stillFails(row, undo, checks)) };
  }

  /** The branch passes again: somebody took the merge out, or repaired what it broke. */
  async #passes(row: WatchRow): Promise<Change> {
    const over = { red: false, why: null, stuck: null };
    if (row.state === "returned") return over;
    if (await isOut(this.#place, mergeOf(row))) return this.#takenOut(row, over);
    return this.#leave(row, { ...over, state: "red", next_at: this.#in(HOUR_MS) });
  }

  /** A merge the branch was repaired with may still be taken out: by hand, or with its undo. */
  async #followed(row: WatchRow): Promise<Change> {
    if (await isOut(this.#place, mergeOf(row))) return this.#takenOut(row);
    return { next_at: this.#in(HOUR_MS) };
  }

  /** Goes on with the undo only while the newest commit fails too: a repair may just be under way. */
  async #stillFails(row: WatchRow, undo: UndoPr | null, { state }: Checks): Promise<Change> {
    const failed = state === "red";
    if (row.state === "returned")
      return { why: failed ? `main still fails its checks, ${YOURS}` : null };
    if (row.state !== "broke") return {}; // not the engine's to undo
    return failed ? this.#undo(row, undo) : { why: NEWER, undo_pr: undo?.number ?? null };
  }

  /** Why the newest commit can't pass by itself, ending in what the user does about it; else null. */
  #stuck({ state, why, todo }: Checks, { commit }: Commit): string | null {
    if (state === "unknown") return `${why}, so ${todo}`;
    if (state !== "none" || !this.#past(commit.committer.date, START_MS)) return null;
    return "no check ran on its newest commit, so push one that starts them";
  }

  #wentIn(undo: UndoPr): Change {
    return { state: "undone", undo_pr: undo.number, why: null, next_at: this.#in(0) };
  }

  /** What the merge brought is out without the engine's undo, so its ticket goes back all the same. */
  #takenOut(row: WatchRow, change: Change = {}): Promise<Change> {
    const undone = { state: "undone", undo_pr: null, why: null, next_at: this.#in(0) } as const;
    return this.#leave(row, { ...change, ...undone });
  }

  /**
   * Goes on without the undo, whose PR is closed when it is still the engine's own. Asked for only now: it
   * may have gone in since, by the user or another engine, and be why.
   */
  async #leave(row: WatchRow, change: Change): Promise<Change> {
    const undo = row.undo_head ? await this.#undoPr(row.pr) : null;
    if (undo?.state === "MERGED") return this.#wentIn(undo);
    if (undo?.state === "OPEN" && undo.headRefOid === row.undo_head) {
      const why = "This undo isn't needed any more: main was repaired, or undone, without it.";
      const close = ["pr", "close", String(undo.number), "--comment", why];
      if (!(await this.#do(() => this.#cli(close))) && this.stopped) return {};
    }
    return change;
  }

  /** The undo's PR, whatever became of it: found by its branch, so another engine's is found too. */
  async #undoPr(pr: number): Promise<UndoPr | null> {
    const fields = "number,state,headRefOid,isCrossRepository";
    const list = ["pr", "list", "--head", undoBranch(pr), "--state", "all", "--json", fields];
    const found = JSON.parse(await this.#cli(list)) as UndoPr[];
    return found.find((one) => !one.isCrossRepository) ?? null;
  }

  async #undo(row: WatchRow, undo: UndoPr | null): Promise<Change> {
    if (!undo) return this.#open(row);
    if (undo.state === "OPEN") return this.#judge(row, undo);
    // Closed by the user, who may open it again: iStack doesn't, nor does it make another.
    if (await isOut(this.#place, mergeOf(row))) return this.#takenOut(row);
    return { undo_pr: undo.number, why: CLOSED, next_at: this.#in(AGAIN_MS) };
  }

  /** Makes the undo, notes it, then pushes it and opens its PR: whatever stopped is gone on with. */
  async #open(row: WatchRow): Promise<Change> {
    if (!row.undo_head) return this.#make(row);
    const pushed = await this.#push(row, row.undo_head);
    if (pushed) return pushed;
    const { branch } = await this.#tip();
    const title = `Undo #${row.pr}: main fails its checks since it was merged`;
    const where = ["--base", branch, "--head", undoBranch(row.pr)];
    const said = ["--title", title, "--body", undoBody(row)];
    await this.#do(() => this.#cli(["pr", "create", ...where, ...said]));
    return { why: null, next_at: this.#in(0) };
  }

  /** Makes the undo in the mirror and notes it; `onto` is the undo that a newer commit left behind. */
  async #make(row: WatchRow, onto?: string): Promise<Change> {
    const undo = await makeUndo(this.#place, mergeOf(row), onto);
    if ("head" in undo) return { undo_head: undo.head, why: null, next_at: this.#in(0) };
    if (undo.none === "gone") return this.#takenOut(row);
    const why =
      undo.none === "secret"
        ? `it would push what looks like a secret (${plain(undo.found, 120)}), ${YOURS}`
        : CLASHES;
    return { why, next_at: this.#in(AGAIN_MS) };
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
  async #judge(row: WatchRow, undo: UndoPr): Promise<Change> {
    const undo_pr = undo.number;
    const head = row.undo_head as string;
    if (undo.headRefOid !== head) {
      const pushed = await this.#push(row, head);
      return { undo_pr, why: null, ...pushed };
    }
    const { current, exact, github } = await judgeUndo(this.#place, mergeOf(row), head);
    if (!current) return { undo_pr, ...(await this.#make(row, head)) };
    if (!exact) return { undo_pr, why: NOT_EXACT, next_at: this.#in(AGAIN_MS) };
    const { branch } = await this.#tip();
    const { state, why, todo } = await this.#checks(head, branch, "pull_request");
    if (state === "red" || state === "unknown") {
      const says = `on it, ${why}, ${todo ? `so ${todo}` : YOURS}`;
      return { undo_pr, why: says, next_at: this.#in(AGAIN_MS) };
    }
    if (state !== "green") return { undo_pr, why: null };
    const waits = await this.#waits(undo, branch, github);
    return waits ? { undo_pr, why: waits } : this.#merge({ ...row, undo_pr }, head);
  }

  /** Why GitHub itself wouldn't merge the undo now, or null. */
  async #unready({ number, headRefOid }: UndoPr, base: string): Promise<string | null> {
    const view = await viewMerge(this.#gh, this.deps.repo, number);
    if (view.isDraft) return "it is a draft, so mark it ready on GitHub";
    if (view.baseRefName !== base)
      return `it no longer goes into ${base}, so set that back on GitHub`;
    if (view.headRefOid !== headRefOid) return NOT_OURS;
    const why = blocked(view);
    return why && why !== WORKING_IT_OUT ? `${why}, so see on GitHub what it needs` : why;
  }

  /**
   * Why the undo doesn't go in now, or null. The guard is taken at its word, never helped. One that changes
   * something in `.github/` goes in only on the user's own yes, which the guard then tells of.
   */
  async #waits(undo: UndoPr, base: string, github: boolean): Promise<string | null> {
    const path = `repos/${this.deps.repo}/commits/${undo.headRefOid}/status`;
    const { statuses } = JSON.parse(await this.#gh(["api", path])) as {
      statuses: { context: string; state: string; description: string | null }[];
    };
    const guard = statuses.find((one) => one.context === "test-guard");
    const said = plain(guard?.description ?? "");
    if (guard?.state === "failure" && NEEDS_LABEL.test(said)) return LABEL;
    if (guard?.state === "pending") return "`test-guard` is still looking at it";
    if (github && !(guard?.state === "success" && said.startsWith(APPROVED))) return IN_GITHUB;
    return this.#unready(undo, base);
  }

  /** Asks GitHub once to merge the undo at the commit judged. What it shows next settles it. */
  async #merge(row: WatchRow, head: string): Promise<Change> {
    const { undo_pr } = row;
    const args = ["pr", "merge", String(undo_pr), "--merge", "--match-head-commit", head];
    const asked = await this.#ask(() => (this.#claim(row) ? this.#cli(args) : null));
    if (!asked) return { undo_pr };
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

  /** Lets merging go on once the branch passes again without the merge, then sees to the ticket. */
  async #undone(row: WatchRow): Promise<Change> {
    if (row.red) {
      const tip = await this.#tip();
      const checks = await this.#checks(tip.sha, tip.branch);
      const red = checks.state !== "green";
      this.#change(row, { red, stuck: red ? this.#stuck(checks, tip) : null });
    }
    // Its ticket may need its issue opened or labelled, so all of it waits for the setting.
    if (await this.#may()) await this.#giveBack(row);
    return { why: null };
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
    const label = ["issue", "edit", String(number), "--add-label", NEEDS_USER_LABEL];
    if (users && issue) await this.#do(() => this.#cli(label));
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
    const undid = undo_pr ? `pull request #${undo_pr} undid it` : "it was taken out again";
    const what = `main broke after pull request #${pr} was merged, so ${undid}`;
    const held = issue ? this.#brokeBefore(store, row) : "Its issue is gone from GitHub";
    if (!held) return nextTry(store, ticket, { ...next, what });
    toUser(store, ticket, `${what}. ${held}, so iStack doesn't try again by itself`, next.now);
    return true;
  }

  /** That an earlier merge of the ticket broke the branch too, in words; null when none did. */
  #brokeBefore(store: TicketStore, { repo, number, pr }: WatchRow): string | null {
    const before = store.undoneMerges({ repo, number }).filter((one) => one.pr !== pr);
    return before.length ? `That happened with its pull request #${before.at(-1)?.pr} too` : null;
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
