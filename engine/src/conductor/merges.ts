// The watch that merges by itself, only while the user's `auto_merge` setting is on or autopilot
// (autopilot.ts) covers its ticket: a PR one of the
// conductor's runs opened, once a finished review shipped its head and the done check and GitHub's own
// checks pass, all read again right before (`readiness`), unless its own files make it risky, can't be
// undone or clash with a PR opened before it, or a check is switched off on GitHub. A change to the tests
// or checks needs the user's label first. It asks GitHub once: the merge is written down (`merges`,
// merge-rows.ts) before gh is, and after that only what GitHub then shows of the PR settles it, whichever
// engine looks. See docs/architecture.md, "Merging by itself".
import type {
  AutoMergeSetting,
  EvidencePage,
  GithubStatus,
  MergeProof,
  TicketKey,
} from "../api.ts";
import { forRepo, type Gh } from "../gh.ts";
import type { Holds } from "../repos.ts";
import { leftToUser } from "../review/done-check.ts";
import { plain } from "../review/plain.ts";
import { readAutoMerge, withLock } from "../settings.ts";
import { wordsChanged } from "./again.ts";
import { prOf } from "./approval.ts";
import { autopilotMerges, unasked } from "./autopilot.ts";
import { checksChanged } from "./check-lines.ts";
import { CONFLICTS, clashOf, earlierThan, FIRST, leftBefore } from "./clashes.ts";
import { type GhProblem, ghProblem } from "./gh-problem.ts";
import { groupPassed, inDispute, riskWaits } from "./group.ts";
import { type Standing, stillStands } from "./latest.ts";
import type { MergeRow } from "./merge-rows.ts";
import { changedFiles } from "./okayed-tests.ts";
import { outsiderOf, seatOf, seatWhy, withSeat } from "./outside-review.ts";
import {
  type AlwaysAsks,
  alwaysAsks,
  CHANGED,
  FOR_LABEL,
  guarded,
  isOurs,
  isUpdate,
  noteUpdate,
  PUSHED,
} from "./pr-waits.ts";
import type { SeenTip } from "./retest-rows.ts";
import type { Review } from "./review-rows.ts";
import { evidence, settlePr, unproven } from "./reviews.ts";
import {
  type ChangedFile,
  type ChangeRisk,
  changeRisk,
  isLevel,
  MOST_FILES,
  rulesOf,
} from "./risk.ts";
import type { Runner } from "./run.ts";
import { bodyFacts, openStore, type TicketStore } from "./store.ts";
import {
  checksDue,
  checksOff,
  heldByChecks,
  isHeldByChecks,
  lookAtChecks,
} from "./switched-off.ts";
import { fetchIssue, TRIAGE_LABEL } from "./sync.ts";
import { isUnanswered, missedPick } from "./taste.ts";
import {
  afterWhy,
  type Finished,
  inTurn,
  type Recheck,
  recheckOf,
  riskStep,
  type Step,
  shipReview,
  stepOf,
  turnBefore,
} from "./turns.ts";
import { mainHolds } from "./undo-words.ts";
import { reviewsState } from "./verdict.ts";
import { Watch } from "./watch.ts";

export interface MergesDeps {
  /** Its store, registry, settings, gh and clock are the watch's too. */
  runner: Runner;
  /** The GitHub repo the conductor works on. */
  repo: string;
  /** What keeps the next merge from that repo, though one GitHub was asked for is settled; nothing when left out. */
  holds?: Holds;
  /** How often to look; shorter in tests. */
  pollMs?: number;
  /** iStack's own rules that rate a change's files: the engine's `.istack/risk.yaml` unless a test says. */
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
/** For how long after a merge GitHub's answers may still be from before it. After that, a branch that lacks it
 * was taken back. */
const SEEN_BY_MS = 10 * 60_000;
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
  if (review.base === null) return BEFORE_BASES;
  return review.base === base ? null : `no finished review has passed it as a change to ${base}`;
}

/** Why autopilot doesn't merge a PR whose ticket is `edited`. */
export const EDITED =
  "its ticket changed on GitHub since you turned autopilot on, so it waits for you";

/** Why a PR isn't merged with an answer that the user turned down. */
export const MISSED = "the answer you picked couldn't be made, so pick again or keep it as it is";

/** Why a PR isn't merged that stands on an answer its agent gave to a question of the user's. */
export const UNANSWERED =
  "its agent went on with its own answer to a question it asked you, so it waits for you";

/** Why a PR isn't merged that only the user can get any further. */
export const DRAFT = "it is a draft";
export const OTHER_BRANCH = "its branch isn't the one iStack's run opened it from";
export const TOO_MANY = "it changes more files than GitHub lists, so it waits for you";
export const BEFORE_BASES =
  "its review is from before iStack kept which branch a review was for, so it waits for you";

export const elsewhere = (into: string) => `it goes into ${plain(into, 80)}, not `;
/** Whether a reason a PR wasn't merged is that it goes into another branch than the default one. */
export const goesElsewhere = (why: string) => why.startsWith("it goes into ");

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
  /** What `why` says is that it has to be checked again, with its base's newest changes, and iStack does. */
  recheck: boolean;
  /** What `why` says is that it has to be checked again as the risk it has now (`riskStep`), and iStack does. */
  rejudge: boolean;
  /**
   * That it is medium risk now, and that nothing its check said shows what makes it safe, whatever else holds it;
   * null when that isn't so. For the user, who may merge it themselves.
   */
  unsafe: string | null;
  /** It waits for the user, or for another PR to be out of its way, so it holds up no other (turns.ts). */
  held: boolean;
  /** Nothing but its base's newest code, or its turn, is still to come. */
  ready: boolean;
  /** The outside reviewer it was judged with ("" for none), and why its seat still keeps the PR, or null. */
  outside: { login: string; waits: string | null };
  /** Its verdict against its base's newest commit, and since when that is; null when nobody compared them. */
  latest: Latest | null;
  /** Why it isn't merged by itself as it stands, in plain words; null when it could be. */
  why: string | null;
  /** The same as if there were no other PRs to take turns with, as while the user merges by hand. */
  alone: string | null;
}

/** Whether the PR's verdict still stands (`stillStands`), as of `at` (ISO): what merges after that may change it. */
export interface Latest extends Standing {
  at: string;
}

/** What `readiness` goes by besides the store and GitHub. */
export interface ReadinessTerms {
  now: () => Date;
  /** iStack's own rules that rate a change's files; the engine's unless a test says. */
  riskFile?: string;
  /** The user's setting merges by itself, as when left out; else only what autopilot covers takes turns. */
  setting?: boolean;
  /** The outside reviewer's login; none when left out, and then iStack merges it only while the user names none. */
  outside?: string;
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
 * Whether the PR's verdict still stands on its base's newest commit, and what to do when it doesn't. Asked
 * last, so that the base has the least time to move again before the merge; not at all without `review`,
 * for a PR that isn't to go in anyway.
 */
async function compared(
  store: TicketStore,
  gh: Gh,
  review: Review | null,
  { now, ...of }: { base: string; files: ChangedFile[]; now: () => Date },
): Promise<{ latest: Latest | null; recheck: Recheck | null; old: string | null }> {
  if (!review) return { latest: null, recheck: null, old: null };
  const { repo, pr, head } = review;
  const { base } = of;
  const from = now();
  const at = from.toISOString();
  const last = store.lastMerged(repo, later(from, -SEEN_BY_MS), at);
  // Its branch got that commit of its base each time it was brought up to date, whatever was checked since.
  const got = store.retests(repo, pr).map(({ tip }): SeenTip => ({ head: null, tip }));
  const seen = [...store.seenTips(repo, pr, base), ...got];
  const standing = await stillStands(gh, { ...of, repo, head, seen, last });
  if (!standing) return { latest: null, recheck: null, old: WORKING_IT_OUT };
  const latest = { at, ...standing };
  if (standing.moved === null) return { latest, recheck: null, old: null };
  await noteUpdate(store, gh, review, { headRefOid: head, baseRefName: base });
  return { latest, recheck: recheckOf(store, review, { ...standing, base }), old: null };
}

/** What nobody but iStack has to do before a PR goes in, each in plain words or null, and what holds it first. */
interface ToDo extends Pick<Step, "after" | "again"> {
  held: string | null;
  old: string | null;
  /** The outside reviewer's word is still to come. */
  seat: string | null;
}

/**
 * Why a PR isn't merged, by what comes first, given what its risk asks for (`riskStep`). A check for that costs
 * money, so it is for one that nothing else holds. One on the newest code comes before it, as that is a check of
 * the risk there is now too. The outside reviewer comes last, so that what it reviews is what goes in.
 */
function leftToDo(more: Recheck | null, { held, after, again, old, seat }: ToDo) {
  const stuck = held === null && more?.again === false;
  const reason = stuck ? more.why : held;
  const asRisky = held === null && more?.again ? more.why : null;
  const why = first([reason, after, again, old, asRisky, seat]);
  return {
    ...{ why, alone: first([reason, again, old, seat]), held: stuck },
    ...{ recheck: why !== null && why === again, rejudge: why !== null && why === asRisky },
    ready: reason === null && asRisky === null && seat === null,
  };
}

/** Whether iStack merges a ticket's PR by itself at all, so that others wait for its turn. */
const takesTurns =
  (store: TicketStore, setting = true) =>
  (of: TicketKey) =>
    setting || autopilotMerges(store, of);

/** Whether autopilot covers a PR's ticket as GitHub has it now, and why the PR's risk is the user's all the same. */
function coverOf(
  store: TicketStore,
  of: Candidate,
  { facts, body }: Pick<Awaited<ReturnType<typeof fetchIssue>>, "facts" | "body">,
  risk: ChangeRisk,
) {
  const covered = store.coveredAs(of, { ...facts, hash: bodyFacts(body).hash });
  const edited = !covered && store.isCovered(of);
  // One without a risk label stays the user's, whatever its files say: nobody rated it.
  return { covered, edited, ...riskWaits(store, of, covered && isLevel(facts.risk), risk) };
}

/** The outside reviewer's seat of a PR, and what of it the merge goes by. */
async function seated(store: TicketStore, gh: Gh, of: Candidate, login = "") {
  const seat = await seatOf(store, gh, of, login);
  return { seat, outside: { login: seat.login, waits: seatWhy(store, of, seat) } };
}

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
  terms: ReadinessTerms = { now: () => new Date() },
): Promise<Readiness> {
  const { repo, number } = ticket;
  // From the store before anything is awaited: a caller that stops waiting may close it.
  const shipped = shipReview(store, ticket, pr);
  const stored = store.ticket(repo, number)?.github ?? "gone";
  const branch = store.attempts(repo, number).find((one) => one.pr === pr)?.branch;
  const agreed = store.approvedBody(repo, number)?.text;
  const others = { earlier: earlierThan(store, ticket, pr), left: leftBefore(store, ticket, pr) };
  const missed = missedPick(store, ticket);
  const unanswered = isUnanswered(store, ticket);
  const checked = await evidence(store, gh, repo, pr);
  const filesOf = (of: number) => changedFiles(gh, repo, of);
  const [named, files] = await Promise.all([
    gh(["api", `repos/${repo}`, "--jq", ".default_branch"]),
    filesOf(pr),
  ]);
  const base = named.trim();
  const { head } = checked.pr;
  const tests = await guarded(gh, repo, pr, base, files);
  const page = { ...checked, checks: checksChanged(files, tests.changes, checked) };
  const rules = await rulesOf(gh, repo, terms.riskFile);
  const { waits, left } = await clashOf(gh, { repo, files }, others, filesOf);
  const ours = await isOurs(store, gh, ticket, { headRefOid: head, baseRefName: base });
  // Last, and together: what the user did to either while the rest was read still counts.
  const [view, { facts, body }] = await Promise.all([
    viewMerge(gh, repo, pr),
    fetchIssue(forRepo(gh, repo), repo, number),
  ]);
  const risk = await changeRisk(facts.risk, files, rules);
  const asks = alwaysAsks(store, {
    ...{ repo, pr, tests, labels: view.labels, guard: page.guard.state === "needs-label" },
    ...{ agreed, now: body, body: view.body, files },
  });
  const { label, label_why, one_way } = asks;
  const gone = first([
    [view.state !== "OPEN", `it is ${view.state.toLowerCase()} on GitHub`],
    [view.isDraft, DRAFT],
    [view.isCrossRepository || view.headRefName !== branch, OTHER_BRANCH],
    [view.baseRefName !== base, `${elsewhere(view.baseRefName)}${base}`],
    [view.headRefOid !== head, "new commits arrived while it was checked"],
    withdrawn(stored) ?? withdrawn(facts.github),
    unreviewed(shipped, view.headRefOid, base),
    inDispute(store, ticket, shipped),
    [missed, MISSED],
    [unanswered, UNANSWERED],
    [files.length >= MOST_FILES, TOO_MANY],
    waits,
    left,
    conflicts(view),
  ]);
  const changed = first([[wordsChanged(store, ticket, { title: facts.title, body }), CHANGED]]);
  const judged = first([gone, changed]) === null ? shipped : null; // else no other check is paid for
  const { latest, recheck, old } = await compared(store, gh, judged, {
    ...{ base, files, now: terms.now },
  });
  const mine = { repo, number, pr, head: view.headRefOid };
  const may = takesTurns(store, terms.setting);
  const { stuck, again, after } = stepOf(store, mine, recheck, terms.now(), may);
  const pilot = coverOf(store, { repo, number, pr, head }, { facts, body }, risk);
  const held = first([
    gone,
    // Before the label: the user moves its head, which the label is for.
    stuck,
    [label, label_why],
    [!page.done, `the done check didn't pass: ${page.reasons.join("; ")}`],
    // Being behind is what the check on the newest code settles.
    again && view.mergeStateStatus === "BEHIND" ? null : blocked(view),
    asks.final,
    changed,
    pilot.waits,
  ]);
  const more = judged && riskStep(store, judged, risk);
  // The very last: what it says now is what counts.
  const { seat, outside } = await seated(store, gh, mine, terms.outside);
  const todo = leftToDo(more, { held, after, again, old, seat: outside.waits });
  return {
    conflicts: view.mergeable === "CONFLICTING",
    ...{ page: withSeat(store, mine, seat, page), outside },
    ...{ base, state: view.state, label, label_why, risk, one_way, always: asks.why },
    ...{ covered: pilot.covered, edited: pilot.edited, autopilot: pilot.autopilot, ours },
    ...{ latest, ...todo, unsafe: (risk.level === "medium" && more?.what) || null },
    held: todo.held || first([gone, changed, stuck, asks.why, pilot.waits]) !== null,
  };
}

/**
 * Why a PR isn't merged by what lets it (`by`): autopilot alone never merges what ends in someone else's
 * commit. That is said once nothing else holds the PR, and before any check that is still to come: the
 * check would cost money, or a turn, for one that is the user's to merge.
 */
export function whyNot(
  { why, ours, autopilot, ready, rejudge }: Readiness,
  by: LetsIn,
): string | null {
  const theirs = !ours && (autopilot || by === "autopilot");
  return theirs && (ready || rejudge) ? PUSHED : why;
}

/** What the merge went by, for the catch-up report. */
function proofOf(store: TicketStore, candidate: Candidate, now: Readiness): MergeProof {
  const { repo, number, pr } = candidate;
  const { page, risk } = now;
  const result = store.latestReview(repo, number)?.result;
  return {
    risk: risk.level,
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
    notes: [
      ...page.flags,
      ...(risk.raised ? [risk.raised] : []),
      ...store
        .retests(repo, pr)
        .map((one) => `It was checked again before it went in: since it was checked, ${one.why}.`),
    ],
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
const notOurs = (store: TicketStore, { repo, number, pr }: MergeRow, view: MergeView, at: string) =>
  store.transaction(() => {
    store.dropMerge(repo, pr);
    store.endMerge(repo, pr, at, view.state === "MERGED" ? view.headRefOid : null);
    if (store.ticket(repo, number)?.state === "merged") store.dropYes({ repo, number });
  });

/** What lets iStack merge a PR by itself: the user's setting, or autopilot alone. */
type LetsIn = "setting" | "autopilot";

/** Why a PR isn't merged that was ready as another's merge came in between. */
export const GOING_IN = `another pull request is going in, ${FIRST}`;

/** What is kept of a PR that is the user's to merge: it holds up no other. */
const YOURS = { held: true, ready: false };

/** What a merge that is ready goes by, and the branch it goes into. */
interface Ready extends Pick<Readiness, "base" | "covered" | "autopilot"> {
  /** The outside reviewer whose word was asked for; "" for none. */
  outsider: string;
  proof: MergeProof;
  /** Since when nothing else may have gone in: its verdict was compared with its base then. */
  at: string;
}

/** What a merge goes by, when nothing holds it and its verdict stands; else null. */
function readyOf(now: Readiness, proof: MergeProof): Ready | null {
  const { base, covered, autopilot, latest, why, outside } = now;
  const by = { base, covered, autopilot, outsider: outside.login };
  return why === null && latest ? { ...by, proof, at: latest.at } : null;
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
 * open, says what the user said yes to and is still in review with that PR, whose head a finished review
 * shipped as a change to `base`,
 * reviews aren't paused, the default branch isn't broken, no pick of the user's is left unmade, the user was
 * asked nothing they haven't answered, no merge of it was ever asked for that GitHub hasn't answered, no other
 * PR's turn has begun, and no merge of another was asked for since its verdict was compared with that branch;
 * and `stillMay`. So they go in one at a time. Says why when it is for another PR, which is soon over.
 */
function claim(
  store: TicketStore,
  { head, ...of }: Candidate,
  { base, proof, at, ...ready }: Claiming,
  now: Date,
) {
  const { repo, number, pr } = of;
  const holds = () => {
    const ticket = store.ticket(repo, number);
    const inReview = ticket?.state === "in_review" && ticket.github === "open";
    if (!inReview || prOf(store, of) !== pr || missedPick(store, of)) return false;
    if (isUnanswered(store, of) || wordsChanged(store, of)) return false;
    if (!stillMay(store, { ...of, head }, ready)) return false;
    const judged = unreviewed(shipReview(store, of, pr), head, base) === null;
    return judged && store.reviewPause(repo) === undefined && mainHolds(store, repo, now) === null;
  };
  const waitsFor = () => {
    const turn = inTurn(store, repo, now, takesTurns(store, ready.by === "setting"));
    if (turn && turn.pr !== pr) return afterWhy(turn);
    const time = now.toISOString();
    if (at > time) return WORKING_IT_OUT; // the clock was set back in between: nobody knows what went in
    return store.mergingSince(repo, pr, at, time) ? GOING_IN : null;
  };
  return store.transaction((): MergeRow | string | null => {
    const had = store.merge(repo, pr);
    if ((had && had.state !== "waiting") || !holds()) return null;
    const waits = waitsFor();
    if (waits) return waits;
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

/** How long to leave a PR that wasn't merged: one checked again at this commit goes in as soon as it has passed. */
function nextLook({ why, rejudge, outside }: Readiness): number {
  if (rejudge) return 0;
  return why === WORKING_IT_OUT || (why !== null && why === outside.waits) ? SOON_MS : AGAIN_MS;
}

/**
 * Has the ticket go to the user when no wait will settle what its open PR leaves unproven (leftToUser). Not
 * while that clashes: its agent settles the clash first (reviews.ts), and it is all judged anew then.
 */
function settleUnproven(store: TicketStore, candidate: Candidate, now: Readiness, at: Date): void {
  // What only waits for the outside reviewer isn't left to the user: the review watch counts that wait.
  if (now.why === CONFLICTS || now.outside.waits !== null) return;
  const open = now.state === "OPEN" && now.page.pr.head === candidate.head;
  const left = open ? leftToUser(now.page) : null;
  if (left !== null) store.transaction(() => unproven(store, candidate, left, at));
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
      if ((await this.#may()) === null) return;
      await this.#lookAtAll(this.#inStore((store) => this.#candidates(store)));
    } catch (error) {
      this.#say(repo, (error as Error).message);
    }
  }

  /**
   * What lets it merge this one, or any at all when none is named: the user's setting, or autopilot; null
   * for neither, or while reviews, which every merge rests on, are off, or the repo takes no new work.
   */
  async #may(candidate?: Candidate): Promise<LetsIn | null> {
    if (await this.deps.holds?.()) return null;
    const store = openStore(this.#with.storeFile);
    try {
      const [{ repo, runner }, options] = [this.deps, this.#with];
      const setting = await autoMergeSetting(store, repo, options, runner.now());
      if (setting.held !== null) return null;
      if (setting.auto_merge === "on") return "setting";
      const covers = candidate ? autopilotMerges(store, candidate) : store.autopilot(repo)?.merges;
      return covers ? "autopilot" : null;
    } finally {
      store.close();
    }
  }

  /**
   * Looks at each PR that is due, and at the checks right before each merge or update, as one before it takes a
   * while; first of all, once, while the last look found one off or unreadable. While they hold merging nothing is asked of
   * GitHub for each PR, which only keeps that as why. With no PR to merge they are looked at less often,
   * for the window.
   */
  async #lookAtAll(candidates: Candidate[]): Promise<void> {
    const { repo, runner } = this.deps;
    const store = openStore(this.#with.storeFile);
    try {
      const checks = async () => {
        await lookAtChecks(store, this.#with.gh, repo, () => runner.now());
        return heldByChecks(checksOff(store, repo));
      };
      const isDue = () => checksDue(store, repo, runner.now());
      if (checksOff(store, repo) && isDue()) await checks();
      for (const candidate of candidates) {
        if (this.stopped) return;
        // While GitHub hasn't said what became of a merge, nobody knows what the next would go into.
        if (store.openMerges(repo).length > 0) break;
        await this.#lookOrHold(store, candidate, checks);
      }
      if (isDue()) await checks();
    } finally {
      store.close();
    }
  }

  async #lookOrHold(
    store: TicketStore,
    candidate: Candidate,
    checks: () => Promise<string | null>,
  ): Promise<void> {
    const by = await this.#may(candidate);
    if (by === null) return;
    const off = heldByChecks(checksOff(store, candidate.repo));
    if (off) this.#holds(store.merge(candidate.repo, candidate.pr), candidate, off);
    else await this.#look(candidate, by, checks);
  }

  /** Keeps that a PR waits for the checks, unless something of its own held it already. */
  #holds(row: MergeRow | undefined, candidate: Candidate, off: string): void {
    const same = row?.head === candidate.head ? row : undefined;
    const own = same && same.why !== null && !isHeldByChecks(same.why);
    if (!own) this.#waits(candidate, off, SOON_MS, same);
  }

  #due(row: MergeRow): boolean {
    const ms = Date.parse(row.next_at) - this.deps.runner.now().getTime();
    return ms <= 0 || ms > MOST_AGAIN_MS; // nothing waits longer: that is from a clock that was set back since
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

  /** Merges one PR if everything holds now, else keeps why not; `checks` says why they hold it, if they do. */
  async #look(
    candidate: Candidate,
    by: LetsIn,
    checks: () => Promise<string | null>,
  ): Promise<void> {
    const store = openStore(this.#with.storeFile);
    try {
      const { runner, riskFile } = this.deps;
      const outside = await outsiderOf(this.#with, candidate.repo);
      const terms = { now: () => runner.now(), riskFile, setting: by === "setting", outside };
      const now = await readiness(store, this.#with.gh, candidate, candidate.pr, terms);
      if (!now.covered && (await this.#may(candidate)) !== "setting") {
        // Edited on GitHub since autopilot covered it; or autopilot went off meanwhile.
        if (now.edited) this.#waits(candidate, EDITED, AGAIN_MS, YOURS);
      } else if (whyNot(now, by) === PUSHED) this.#waits(candidate, PUSHED, AGAIN_MS, YOURS);
      else await this.#goOn(store, candidate, now, checks);
    } catch (error) {
      this.#say(id(candidate), (error as Error).message);
      this.#waits(candidate, ghProblem(error).why, SOON_MS);
    } finally {
      store.close();
    }
  }

  /** What a PR that iStack may merge needs next: its merge, another check, or to be left as it is for now. */
  async #goOn(
    store: TicketStore,
    candidate: Candidate,
    now: Readiness,
    checks: () => Promise<string | null>,
  ): Promise<void> {
    const again = now.recheck || now.rejudge;
    const ready = readyOf(now, proofOf(store, candidate, now));
    // Another check is no use while nothing may go in.
    const off = ready || again ? await checks() : null;
    if (off) return this.#waits(candidate, off, SOON_MS, now);
    if (ready) return await this.#merge(candidate, ready, now);
    this.#waits(candidate, now.why ?? WORKING_IT_OUT, nextLook(now), now);
    if (again) return await this.#checkAgain(candidate, now);
    settleUnproven(store, candidate, now, this.deps.runner.now());
  }

  #checkAgain(candidate: Candidate, now: Readiness): Promise<void> {
    return now.rejudge ? this.#judgeAgain(candidate, now) : this.#refresh(candidate, now);
  }

  /**
   * Has a PR checked again at the same commit, as the risk it has now: the review that passed it counts no
   * more, so the review watch starts another. Written down with that, so that it happens once.
   */
  async #judgeAgain(candidate: Candidate, { risk }: Readiness): Promise<void> {
    const { pr, head } = candidate;
    await this.#whileMay(candidate, () =>
      this.#inStore((store) =>
        store.transaction(() => {
          const ship = shipReview(store, candidate, pr);
          if (ship?.head !== head || riskStep(store, ship, risk)?.again !== true) return;
          store.keepRiskCheck({ ...candidate, risk: risk.level ?? "" });
          store.withdrawReview(ship);
        }),
      ),
    );
  }

  /**
   * Asks GitHub to bring a PR's branch up to date with its base. That is a new head, so CI, the review
   * and the done check all run again, on both changes together, before it can merge. Only at the
   * commit that was looked at, and never once iStack may no longer merge it.
   */
  async #refresh(candidate: Candidate, now: Readiness): Promise<void> {
    const { repo, pr, head } = candidate;
    const path = `repos/${repo}/pulls/${pr}/update-branch`;
    const args = ["api", "--method", "PUT", path, "-f", `expected_head_sha=${head}`];
    // Written down before gh is asked, so that one that times out, or that this engine dies on, counts too.
    const asked = await this.#whileMay(candidate, (by) => {
      const turn = this.#inStore((store) => this.#takeTurn(store, candidate, now, by));
      return "pr" in turn ? turn : { ...turn, failure: failureOf(this.#with.gh(args)) };
    });
    if (asked && "pr" in asked) return this.#waits(candidate, afterWhy(asked), AGAIN_MS, now);
    const failure = await asked?.failure;
    if (!failure) return;
    this.#say(id(candidate), (failure as Error).message);
    const { why, sure } = ghProblem(failure);
    if (sure && asked?.isNew && !(await this.#isUpdated(candidate, now.base)))
      this.#inStore((store) =>
        store.transaction(() => {
          store.setUpdated(candidate, head, false);
          store.dropRetest(repo, pr, head);
        }),
      );
    this.#waits(candidate, `${why}, so its branch isn't up to date yet`, AGAIN_MS);
  }

  /**
   * Counts a PR's being checked again at this commit, once, and answers whether it is the first time; or
   * the PR whose turn it is, which another engine may have given it since.
   */
  #takeTurn(
    store: TicketStore,
    candidate: Candidate,
    { latest }: Readiness,
    by: LetsIn,
  ): Finished | { isNew: boolean } {
    const { repo, number, pr, head } = candidate;
    return store.transaction(() => {
      const may = takesTurns(store, by === "setting");
      const other = turnBefore(store, candidate, this.deps.runner.now(), may);
      if (other) return other;
      store.setUpdated(candidate, head);
      const attempt = store.latestReview(repo, number)?.attempt ?? 0;
      const { tip = "", moved } = latest ?? {};
      const at = this.#later(0);
      const row = { repo, number, pr, head, attempt, tip, why: moved ?? "", at };
      return { isNew: store.keepRetest(row) };
    });
  }

  /** Whether the PR's branch was brought up to date on top of this commit all the same, or nobody can tell. */
  async #isUpdated({ repo, pr, head }: Candidate, base: string): Promise<boolean> {
    const { gh } = this.#with;
    try {
      const { headRefOid } = await viewMerge(gh, repo, pr);
      const now = { headRefOid, baseRefName: base };
      return headRefOid !== head && (await isUpdate(gh, repo, now, [head]));
    } catch {
      return true;
    }
  }

  /**
   * Keeps why a PR wasn't merged and when to look again, unless a merge of it was asked for. After a look
   * that failed, or an update that did, whether it is `held` stays as it was, and it isn't `ready`.
   */
  #waits(
    candidate: Candidate,
    why: string,
    ms: number,
    { held, ready }: Partial<Pick<Readiness, "held" | "ready">> = {},
  ): void {
    const { repo, pr, head } = candidate;
    this.#inStore((store) =>
      store.transaction(() => {
        const had = store.merge(repo, pr);
        if (had && had.state !== "waiting") return;
        const same = had?.head === head ? had : undefined;
        store.putMerge({
          ...{ ...candidate, state: "waiting", why, claimed_at: null, proof: null },
          ...{ held: held ?? same?.held ?? false, ready, tries: same?.tries ?? 0 },
          next_at: later(this.deps.runner.now(), ms),
        });
      }),
    );
  }

  /** Starts something on GitHub under the settings lock; null once it may not merge it, or stops. */
  #whileMay<T>(
    candidate: Candidate,
    start: (by: LetsIn, outsider: string) => T,
  ): Promise<T | null> {
    return withLock(this.#with.settingsFile, async () => {
      const by = await this.#may(candidate);
      const outsider = await outsiderOf(this.#with, candidate.repo);
      return by && !this.stopped ? start(by, outsider) : null;
    });
  }

  /**
   * Asks GitHub for the merge, once, of exactly the commit that was checked. The setting is read again,
   * the merge claimed and gh started under the settings lock, so once a write of `off`, or autopilot's
   * Turn off, has ended, nothing more starts; nor once the user has named another outside reviewer.
   */
  async #merge(candidate: Candidate, ready: Ready, seen: Readiness): Promise<void> {
    const { repo, pr, head } = candidate;
    const asked = await this.#whileMay(candidate, (by, outsider) => {
      const now = this.deps.runner.now();
      if (outsider !== ready.outsider) return null;
      if (by === "autopilot" && !ready.covered) return null;
      const row = this.#inStore((store) => claim(store, candidate, { ...ready, by }, now));
      if (row === null || typeof row === "string") return row;
      const args = ["pr", "merge", String(pr), "--merge", "--match-head-commit", head];
      // Not awaited here: other settings mustn't wait for GitHub.
      return { row, failure: failureOf(forRepo(this.#with.gh, repo)(args)) };
    });
    if (typeof asked === "string") return this.#waits(candidate, asked, SOON_MS, seen);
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
  async #settle(was: MergeRow, problem?: GhProblem): Promise<void> {
    const row = this.#onTime(was);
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
    if (view.state !== "OPEN")
      return this.#inStore((store) => notOurs(store, row, view, this.#later(0)));
    const passed = this.deps.runner.now().getTime() - asked;
    if (!problem?.sure && passed < SETTLE_MS) return this.#unsettled({ ...row, why });
    this.#update(row, {
      ...{ state: "waiting", tries: row.tries + 1, proof: null },
      why: why ?? "GitHub took the request but hasn't merged it",
      next_at: this.#later(Math.min(AGAIN_MS * 2 ** row.tries, MOST_AGAIN_MS)),
    });
  }

  /** The row, asked for now when it says later than that: from a clock that was set back since, it never ends. */
  #onTime(row: MergeRow): MergeRow {
    const claimed_at = this.#later(0);
    if (!row.claimed_at || row.claimed_at <= claimed_at) return row;
    this.#update(row, { claimed_at });
    return { ...row, claimed_at };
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
        store.endMerge(repo, pr, now.toISOString(), row.head);
        store.watchMerge(row, now); // what it does to the default branch is undo.ts's to see
        settlePr(store, row, { pr, merged: true }, now);
      }),
    );
  }
}
