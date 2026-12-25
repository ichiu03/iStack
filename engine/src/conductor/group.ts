// Who gets the group of fresh agents (review/group.ts), and whether it passed. A ticket that is high risk,
// by its label or by what its pull request changes, or whose builder disputes a check, gets all of them, and
// so does code a check failed already; after a small fix, and nothing else, one looks again. Every other
// ticket gets one fresh agent. See docs/architecture.md, "The group".
import type { CheckersView, Ticket, TicketKey } from "../api.ts";
import type { Gh } from "../gh.ts";
import { ASKS, type Asked, checkerLine, GROUP } from "../review/group.ts";
import { plain } from "../review/plain.ts";
import { type Checker, OUTSIDE } from "../review/result.ts";
import { findings, quoted } from "./brief.ts";
import { bothSides } from "./dispute.ts";
import { realRisk, risky } from "./pr-waits.ts";
import type { Review } from "./review-rows.ts";
import { reviewWords } from "./review-words.ts";
import { type ChangedFile, type ChangeRisk, changeRisk, pathsOf, rulesOf } from "./risk.ts";
import type { TicketStore } from "./store.ts";

/** The most that may have changed since the whole group looked, for one of them to look again. */
const SMALL = { files: 3, lines: 50, characters: 10_000 };

/** The pull request as it is now. */
export interface Now {
  pr: number;
  head: string;
  /** The branch it goes into. */
  base: string;
}

/** The sha git gives any empty file. */
const EMPTY = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";

/**
 * What a commit's files hold, whatever their names and modes: two commits with the same have no line that
 * differs. Throws when GitHub doesn't give them all.
 */
async function contents(gh: Gh, repo: string, commit: string): Promise<string> {
  const { tree, truncated } = JSON.parse(
    await gh(["api", `repos/${repo}/git/trees/${commit}?recursive=1`]),
  ) as { tree: { type: string; sha: string }[]; truncated: boolean };
  if (truncated) throw new Error(`GitHub listed only part of ${commit}'s files`);
  const files = tree.filter(({ type, sha }) => type !== "tree" && sha !== EMPTY);
  return files
    .map(({ sha }) => sha)
    .sort()
    .join();
}

/**
 * Whether a fresh agent failed the very code there is now, in any commit, but for want of proof handed in
 * since. Throws when GitHub can't say.
 */
async function failedAsIs(store: TicketStore, gh: Gh, key: TicketKey, now: Now): Promise<boolean> {
  const heads = store.failedHeads(key.repo, key.number, now.base);
  if (!heads.length || heads.includes(now.head)) return heads.length > 0;
  const code = await contents(gh, key.repo, now.head);
  for (const head of heads) if ((await contents(gh, key.repo, head)) === code) return true;
  return false;
}

/** Why the group checks this very code, whatever its ticket is; null when no check failed it. */
const failedWhy = (store: TicketStore, gh: Gh, key: TicketKey, now: Now): Promise<string | null> =>
  failedAsIs(store, gh, key, now).then(
    (failed) => (failed ? "a check failed this very code before" : null),
    () => "GitHub couldn't say whether a check failed this very code before",
  );

/** What changed from one commit to another, as GitHub says it. */
const compared = async (gh: Gh, repo: string, from: string, to: string) =>
  JSON.parse(await gh(["api", `repos/${repo}/compare/${from}...${to}`])) as {
    status: string;
    files: ChangedFile[];
    /** At most 250 of them. */
    commits?: { parents?: unknown[] }[];
    total_commits?: number;
  };

const passed = ({ said }: Checker) => said === "pass" || said === "notes";
const answered = (one: Checker) => passed(one) || one.said === "fail";

/** Whether the whole group judged it, each of them with a pass or a proven problem. */
function isWhole({ verdict, result }: Review): boolean {
  const { checkers = [], after } = result?.group ?? {};
  const done = GROUP.every((id) => checkers.some((one) => one.angle === id && answered(one)));
  return (verdict === "ship" || verdict === "fix") && after === undefined && done;
}

/**
 * Whether a file's change can be counted in lines, in a file the PR had already, by its name then. One that is
 * added wasn't there for the group to see, though the PR may have named it, as when it had deleted it.
 */
const counts = ({ filename, previous_filename, status, patch }: ChangedFile, had: string[]) =>
  patch !== undefined &&
  ["modified", "removed"].includes(status) &&
  !previous_filename &&
  had.includes(filename);

/**
 * Whether what came on top of the commit the whole group judged is small, as GitHub shows it: few lines, in
 * files it saw, none of them high risk, and no other branch's work, as when it was brought up to date. Throws
 * when GitHub can't say.
 */
async function isSmall(gh: Gh, repo: string, whole: Review, to: string): Promise<boolean> {
  const { status, files, commits = [], total_commits } = await compared(gh, repo, whole.head, to);
  const joins = commits.some(({ parents = [] }) => parents.length > 1);
  if (joins || (total_commits ?? 0) > commits.length) return false;
  const had = whole.result?.group?.files ?? [];
  if (files.length > SMALL.files || !files.every((one) => counts(one, had))) return false;
  const lines = files.reduce((sum, { changes = Number.POSITIVE_INFINITY }) => sum + changes, 0);
  const characters = files.reduce((sum, { patch = "" }) => sum + patch.length, 0);
  if (status !== "ahead" || lines > SMALL.lines || characters > SMALL.characters) return false;
  const { level } = await changeRisk(null, files, await rulesOf(gh, repo));
  return level !== "high"; // what GitHub leaves out counts as high too
}

/**
 * What builders dispute that is the group's to settle. Not what the outside reviewer asked for: that is the
 * user's, and once they have it go on without, nobody looks at it again.
 */
const inDoubt = (store: TicketStore, { repo, number }: TicketKey) =>
  store.disputes(repo, number).filter(({ review }) => review.adapter !== OUTSIDE);

/** Why the ticket gets the group, or null, what its PR changes and its risk by that. Throws when GitHub can't say. */
async function whyGroup(store: TicketStore, gh: Gh, { repo, number }: TicketKey, now: Now) {
  const { level, raised, files } = await realRisk(store, gh, { repo, number }, now.pr);
  const risk = store.raisedRisk(repo, number) ?? (level === "high" ? raised : null);
  const doubt = inDoubt(store, { repo, number }).length
    ? "its builder says that a problem a check found isn't one"
    : null;
  const high = risk === null ? "its ticket says it is high risk" : `it is high risk: ${risk}`;
  if (risk === null && level !== "high") return { why: doubt, files, level };
  return { why: high, files, level: "high" }; // also for a risk noted before, whatever the files are now
}

/**
 * The whole group's check that a small fix may follow, for one of them to look at: the last one, going into the
 * same branch, in which each of them answered and the change failed, when no fix run has disputed anything
 * since and the ticket still says what they judged it by. Undefined after anything else.
 */
function toFollow(store: TicketStore, { repo, number }: TicketKey, base: string) {
  const all = store.judgedReviews(repo, number);
  const last = all.find(({ result }) => result?.group && result.group.after === undefined);
  if (last?.verdict !== "fix" || last.base !== base || !isWhole(last)) return undefined;
  if (inDoubt(store, { repo, number }).some(({ at }) => at >= last.started_at)) return undefined;
  const text = store.approvedBody(repo, number)?.hash;
  return text !== undefined && last.result?.group?.ticket === text ? last : undefined;
}

/** What a check starts with. */
export interface Asking {
  /** What to ask of the group; null for a ticket that gets one fresh agent. */
  group: Asked | null;
  /** How risky the change is by its label and its files; null when nobody rated it. */
  level: string | null;
}

/** What to ask for the ticket's pull request as it is now. Throws when GitHub can't be read: nobody knows then. */
export async function groupFor(
  store: TicketStore,
  gh: Gh,
  { repo, number }: TicketKey,
  now: Now,
): Promise<Asking> {
  const key = { repo, number };
  const failed = await failedWhy(store, gh, key, now);
  const { why: always, files, level } = await whyGroup(store, gh, key, now);
  const why = always ?? failed;
  if (why === null) return { group: null, level };
  const whole = failed === null ? toFollow(store, key, now.base) : undefined;
  if (!whole || !(await isSmall(gh, repo, whole, now.head).catch(() => false))) {
    const disputed = inDoubt(store, { repo, number }).at(-1);
    const earlier = disputed && { earlier: bothSides(disputed) };
    return { group: { angles: GROUP, why, files: files.flatMap(pathsOf), ...earlier }, level };
  }
  const all = store.judgedReviews(repo, number);
  const review = all.find((one) => one.verdict === "fix" && one.result?.group)?.result;
  const earlier = review && quoted(findings({ review }), 20_000);
  const group = { angles: ["fix" as const], why, after: whole.head, ...(earlier && { earlier }) };
  return { group, level };
}

/**
 * Whether a `ship` is still enough for the ticket as it is now: one agent's isn't once the ticket is high risk
 * or disputed, or for code another one failed, nor is that of the one that looked again once what it looked
 * at isn't a small fix and nothing else. Throws when GitHub can't say.
 */
export async function stillEnough(
  store: TicketStore,
  gh: Gh,
  review: Review,
  now: Now,
): Promise<boolean> {
  if (isWhole(review)) return true;
  const { repo, number, head, result } = review;
  if (await failedAsIs(store, gh, { repo, number }, now)) return false;
  const { why } = await whyGroup(store, gh, { repo, number }, now);
  if (why === null) return true;
  const whole = toFollow(store, { repo, number }, now.base);
  return !!whole && whole.head === result?.group?.after && isSmall(gh, repo, whole, head);
}

/**
 * Whether the group passed the ticket's pull request at this very commit: all of it, each with a pass, or
 * the one that looked again after a small fix of a commit all of it had judged. What a switch that merges
 * high-risk work asks, besides all that `readiness` does (merges.ts).
 */
export function groupPassed(
  store: TicketStore,
  { repo, number }: TicketKey,
  { pr, head }: Pick<Now, "pr" | "head">,
): boolean {
  const at = store.review({ repo, number, head });
  if (at?.verdict !== "ship" || at.pr !== pr || at.stale || !at.counted) return false;
  const { checkers = [], after } = at.result?.group ?? {};
  if (!checkers.every(passed)) return false;
  if (after === undefined) return isWhole(at);
  return at.base !== null && toFollow(store, { repo, number }, at.base)?.head === after;
}

/** Why a pull request whose builder disputes a check isn't merged by itself: only the group's pass settles that. */
export function inDispute(store: TicketStore, key: TicketKey, ship: Review | null): string | null {
  if (!ship || !inDoubt(store, key).length || groupPassed(store, key, ship)) return null;
  return "a problem a check found is in dispute, and no group of fresh agents has passed it since";
}

/** All a review may cost: of a group, each asked twice, so that it never stops halfway for money. */
export const mayCost = ({ usd }: { usd: number }, group: Pick<Asked, "angles"> | null) =>
  usd * (group ? group.angles.length * ASKS : 1);

/**
 * What the ticket's next review may cost, as far as the store knows who gets the group: the `most`, and
 * the `least` when a small fix since the whole group looked needs only one of them, or when the group is
 * only for code that a check failed and that has changed since.
 */
export function nextCost(
  store: TicketStore,
  { repo, number, risk }: TicketKey & Pick<Ticket, "risk">,
  budget: { usd: number },
): { most: number; least: number } {
  const [group, one] = [mayCost(budget, { angles: GROUP }), mayCost(budget, null)];
  const judged = store.judgedReviews(repo, number);
  const high = risk === "high" || store.raisedRisk(repo, number) !== null;
  if (high || inDoubt(store, { repo, number }).length)
    return {
      most: group,
      least: judged.some(isWhole) ? mayCost(budget, { angles: ["fix"] }) : group,
    };
  const base = judged[0]?.base ?? "";
  return { most: store.failedHeads(repo, number, base).length ? group : one, least: one };
}

/** What a high-risk pull request that autopilot covers says besides, while the group hasn't passed it. */
export const NO_GROUP = ", and no whole group of fresh agents has passed it as it is now";

/**
 * Why a pull request of this risk is the user's to merge at this commit, or null (`risky`). For a ticket
 * autopilot covers, high risk waits for the group to pass that very commit, and not for the user; while it
 * hasn't, it is theirs. `autopilot` says that only this lets it merge. A risk iStack doesn't know is no
 * agent's to judge.
 */
export function riskWaits(
  store: TicketStore,
  { pr, head, ...key }: TicketKey & Pick<Now, "pr" | "head">,
  covered: boolean,
  risk: ChangeRisk,
) {
  const waits = risky(risk);
  if (risk.level !== "high" || !covered) return { waits, autopilot: false };
  if (groupPassed(store, key, { pr, head })) return { waits: null, autopilot: true };
  const raised = `${risk.raised ?? "it is high risk"}${NO_GROUP}`;
  return { waits: risky({ ...risk, raised }), autopilot: false };
}

/** What each of the group came to, for the ticket; nothing for one a single fresh agent checked. */
export function checkersView(
  store: TicketStore,
  { repo, number }: TicketKey,
): { checkers?: CheckersView } {
  const last = store.judgedReviews(repo, number).find((one) => one.result?.group);
  const group = last?.result?.group;
  if (!group) return {};
  const { after, checkers, why } = group;
  const what = after
    ? "A fresh agent looked again after a small fix. The whole group had looked before it."
    : `${checkers.length} fresh agents checked it, each by itself, because ${why}.`;
  const title = last.stale ? `${what} New commits have come since.` : what;
  const said = (text: string) => plain(reviewWords(text));
  return { checkers: { title: said(title), lines: checkers.map((one) => said(checkerLine(one))) } };
}
