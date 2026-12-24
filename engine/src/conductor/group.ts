// Who gets the group of fresh agents (review/group.ts), and whether it passed. A ticket that is high risk,
// by its label or by what its pull request changes, or whose check is contested, gets all of them; after
// a small fix one looks again. Every other ticket gets one fresh agent. See docs/architecture.md, "The
// group".
import type { CheckersView, TicketKey } from "../api.ts";
import type { Gh } from "../gh.ts";
import { type Asked, checkerLine, GROUP } from "../review/group.ts";
import { plain } from "../review/plain.ts";
import type { Checker } from "../review/result.ts";
import { findings, quoted } from "./brief.ts";
import { disputes } from "./disputes.ts";
import { realRisk } from "./pr-waits.ts";
import type { Review } from "./review-rows.ts";
import { reviewWords } from "./review-words.ts";
import { type ChangedFile, changeRisk, pathsOf } from "./risk.ts";
import type { TicketStore } from "./store.ts";

/** The most that may have changed since the whole group looked, for one of them to look again. */
const SMALL = { files: 3, lines: 50, characters: 10_000 };

/** The pull request as it is now. */
export interface Now {
  pr: number;
  head: string;
  /** The branch it goes into. */
  base: string;
  body: string;
}

/** Notes the ticket as contested when its pull request's description, as it is or will be, disputes something. */
export function noteDispute(store: TicketStore, key: TicketKey, body: string): void {
  if (disputes(body)) store.contest(key, "its builder says a problem a check found isn't one");
}

/**
 * Whether a fresh agent failed the very code there is now, by any commit: nothing changed since, or its
 * commits were replaced, so that GitHub can't compare the two. Throws when GitHub doesn't answer.
 */
async function failedAsIs(store: TicketStore, gh: Gh, key: TicketKey, now: Now): Promise<boolean> {
  const heads = store.failedHeads(key.repo, key.number, now.base);
  if (heads.includes(now.head)) return true;
  for (const head of heads) {
    const { status, files } = await compared(gh, key.repo, head, now.head);
    if (status !== "ahead" || !files.length) return true;
  }
  return false;
}

/** What changed from one commit to another, as GitHub says it. */
const compared = async (gh: Gh, repo: string, from: string, to: string) =>
  JSON.parse(await gh(["api", `repos/${repo}/compare/${from}...${to}`])) as {
    status: string;
    files: ChangedFile[];
  };

const passed = ({ said }: Checker) => said === "pass" || said === "notes";
const answered = (one: Checker) => passed(one) || one.said === "fail";

/** Whether the whole group judged it, each of them with a pass or a proven problem. */
function isWhole({ verdict, result }: Review): boolean {
  const { checkers = [], after } = result?.group ?? {};
  const done = GROUP.every((id) => checkers.some((one) => one.angle === id && answered(one)));
  return (verdict === "ship" || verdict === "fix") && after === undefined && done;
}

/** Whether a file's change can be counted in lines, in a file the PR had already, by its name then. */
const counts = ({ filename, previous_filename, status, patch }: ChangedFile, had: string[]) =>
  patch !== undefined && status !== "renamed" && !previous_filename && had.includes(filename);

/**
 * Whether what came on top of the commit the whole group judged is small, as GitHub shows it: few lines, in
 * files it saw, none of them high risk. Throws when GitHub can't say.
 */
async function isSmall(gh: Gh, repo: string, whole: Review, to: string): Promise<boolean> {
  const { status, files } = await compared(gh, repo, whole.head, to);
  const had = whole.result?.group?.files ?? [];
  if (files.length > SMALL.files || !files.every((one) => counts(one, had))) return false;
  const lines = files.reduce((sum, { changes = Number.POSITIVE_INFINITY }) => sum + changes, 0);
  const characters = files.reduce((sum, { patch = "" }) => sum + patch.length, 0);
  if (status !== "ahead" || lines > SMALL.lines || characters > SMALL.characters) return false;
  return (await changeRisk(null, files)).level !== "high"; // what GitHub leaves out counts as high too
}

/**
 * Why the ticket gets the group, or null, and what its PR changes; `asIs` says whether a fresh agent failed the
 * same code, which contests its check from then on. Throws when GitHub can't say what the PR changes.
 */
async function whyGroup(store: TicketStore, gh: Gh, key: TicketKey, now: Now, asIs: boolean) {
  const { level, raised, files } = await realRisk(store, gh, key, now.pr);
  const risk = store.raisedRisk(key.repo, key.number) ?? raised;
  if (asIs) store.contest(key, "a check failed this very code, and it was asked again");
  const doubt = store.contested(key.repo, key.number);
  const high = risk === null ? "its ticket says it is high risk" : `it is high risk: ${risk}`;
  return { why: risk === null && level !== "high" ? doubt : high, files };
}

/** The last commit the whole group judged, going into the same branch. */
const lastWhole = (all: Review[], base: string) =>
  all.find((one) => isWhole(one) && one.base === base);

/**
 * What to ask of the group for the ticket's pull request as it is now; null for a ticket that gets one
 * fresh agent. Throws when GitHub can't be read: nobody knows then.
 */
export async function groupFor(
  store: TicketStore,
  gh: Gh,
  { repo, number }: TicketKey,
  now: Now,
): Promise<Asked | null> {
  const key = { repo, number };
  const asIs = await failedAsIs(store, gh, key, now).catch(() => true); // nobody knows: ask them all
  const { why, files } = await whyGroup(store, gh, key, now, asIs);
  if (why === null) return null;
  const all = store.judgedReviews(repo, number);
  const whole = lastWhole(all, now.base);
  const fixed = whole && whole.head !== now.head && !asIs;
  if (!fixed || !(await isSmall(gh, repo, whole, now.head).catch(() => false))) {
    return { angles: GROUP, why, files: files.flatMap(pathsOf) };
  }
  const review = all.find((one) => one.verdict === "fix" && one.result?.group)?.result;
  const earlier = review && quoted(findings({ review }), 20_000);
  return { angles: ["fix"], why, after: whole.head, ...(earlier && { earlier }) };
}

/**
 * Whether a `ship` is still enough for the ticket as it is now: one agent's isn't once the ticket is high risk
 * or contested, nor is that of the one that looked again once what it looked at isn't small. Throws when
 * GitHub can't say.
 */
export async function stillEnough(
  store: TicketStore,
  gh: Gh,
  review: Review,
  now: Now,
): Promise<boolean> {
  if (isWhole(review)) return true;
  const { repo, number, head, result } = review;
  const asIs = await failedAsIs(store, gh, { repo, number }, now);
  const { why } = await whyGroup(store, gh, { repo, number }, now, asIs);
  if (why === null || asIs) return why === null;
  const whole = lastWhole(store.judgedReviews(repo, number), now.base);
  return whole?.head === result?.group?.after && !!whole && isSmall(gh, repo, whole, head);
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
  const whole = after === undefined ? at : store.review({ repo, number, head: after });
  return whole?.counted === true && whole.base === at.base && isWhole(whole);
}

/**
 * Whether the fix that was asked for may be answered with a dispute and no commit: one fresh agent failed the
 * code, so the group settles it. Not when the group did, or CI: they would only say it again.
 */
export function mayDispute(store: TicketStore, { repo, number }: TicketKey): Review | null {
  const last = store.latestReview(repo, number);
  const one = last?.verdict === "fix" && last.adapter !== "ci" && !isWhole(last);
  return one ? last : null;
}

/** Why a pull request that is contested isn't merged by itself: only the group's pass settles that. */
export function inDispute(
  store: TicketStore,
  key: TicketKey,
  { body, ship }: { body: string; ship: Review | null },
): string | null {
  const doubt = disputes(body) || store.contested(key.repo, key.number) !== null;
  if (!doubt || !ship || groupPassed(store, key, ship)) return null;
  return "a problem a check found is in dispute, and no group of fresh agents has passed it since";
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
