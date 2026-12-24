// Who gets the group of fresh agents (review/group.ts), and whether it passed. A ticket that is high risk,
// by its label or by what its pull request changes, or whose check is contested, gets all of them; after
// a small fix one looks again. Every other ticket gets one fresh agent. See docs/architecture.md, "The
// group".
import type { CheckersView, Ticket, TicketKey } from "../api.ts";
import type { Gh } from "../gh.ts";
import { ASKS, type Asked, checkerLine, GROUP } from "../review/group.ts";
import { plain } from "../review/plain.ts";
import type { Checker } from "../review/result.ts";
import { findings, quoted } from "./brief.ts";
import { realRisk, risky } from "./pr-waits.ts";
import type { Review } from "./review-rows.ts";
import { reviewWords } from "./review-words.ts";
import { type ChangedFile, type ChangeRisk, leftOut } from "./risk.ts";
import type { TicketStore } from "./store.ts";

/** The most that may have changed since the whole group looked, for one of them to look again. */
const SMALL = { files: 3, lines: 50 };

/** The pull request as it is now. */
export interface Now {
  pr: number;
  head: string;
  /** The branch it goes into. */
  base: string;
  body: string;
}

/** What the builder writes in the PR's body of a finding it thinks is wrong (brief.ts). */
const DISPUTED = /^[ \t]*(?:[-*+] )?\*\*Disputed:\*\*[ \t]*(\S.*)$/gim;
const NOTHING = /^(?:none|nothing|no|n\/a)\b[\s.]*$/i;

const disputes = (body: string) =>
  [...body.matchAll(DISPUTED)].some(([, what = ""]) => !NOTHING.test(what));

/**
 * Why the ticket's check is contested, kept from then on; null when it isn't. By what the engine has:
 * the builder disputes a finding, or a commit a fresh agent failed is to be checked again as it is, so
 * that one agent's word would stand against another's.
 */
function contested(store: TicketStore, key: TicketKey, now: Now): string | null {
  const had = store.review({ ...key, head: now.head });
  const failed = had?.verdict === "fix" && had.base === now.base && had.adapter !== "ci";
  if (disputes(now.body)) store.contest(key, "its builder says a problem a check found isn't one");
  if (failed) store.contest(key, "a check failed this very commit, and it was asked again");
  return store.contested(key.repo, key.number);
}

const passed = ({ said }: Checker) => said === "pass" || said === "notes";
const answered = (one: Checker) => passed(one) || one.said === "fail";

/** Whether the whole group judged it, each of them with a pass or a proven problem. */
function isWhole({ verdict, result }: Review): boolean {
  const { checkers = [], after } = result?.group ?? {};
  const done = GROUP.every((id) => checkers.some((one) => one.angle === id && answered(one)));
  return (verdict === "ship" || verdict === "fix") && after === undefined && done;
}

/** Whether what came on top of `from` is small, as GitHub shows it; not when it can't say. */
async function isSmall(gh: Gh, repo: string, from: string, to: string): Promise<boolean> {
  try {
    const said = await gh(["api", `repos/${repo}/compare/${from}...${to}`]);
    const { status, files } = JSON.parse(said) as { status: string; files: ChangedFile[] };
    if (status !== "ahead" || leftOut(files) || files.length > SMALL.files) return false;
    const lines = files.reduce((sum, { changes = Number.POSITIVE_INFINITY }) => sum + changes, 0);
    return lines <= SMALL.lines;
  } catch {
    return false;
  }
}

/** Why the ticket gets the group, or null. Throws when GitHub doesn't say what its PR changes. */
async function whyGroup(store: TicketStore, gh: Gh, key: TicketKey, now: Now) {
  const { level, raised } = await realRisk(store, gh, key, now.pr);
  const risk = store.raisedRisk(key.repo, key.number) ?? raised;
  const doubt = contested(store, key, now);
  if (risk === null && level !== "high") return doubt;
  return risk === null ? "its ticket says it is high risk" : `it is high risk: ${risk}`;
}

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
  const why = await whyGroup(store, gh, { repo, number }, now);
  if (why === null) return null;
  const all = store.judgedReviews(repo, number);
  const whole = all.find((one) => isWhole(one) && one.base === now.base);
  if (!whole || whole.head === now.head || !(await isSmall(gh, repo, whole.head, now.head))) {
    return { angles: GROUP, why };
  }
  const review = all.find((one) => one.verdict === "fix" && one.result?.group)?.result;
  const earlier = review && quoted(findings({ review }), 20_000);
  return { angles: ["fix"], why, after: whole.head, ...(earlier && { earlier }) };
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

/** All a review may cost: of a group, each asked twice, so that it never stops halfway for money. */
export const mayCost = ({ usd }: { usd: number }, group: Pick<Asked, "angles"> | null) =>
  usd * (group ? group.angles.length * ASKS : 1);

/**
 * What the ticket's next review may cost, as far as the store knows who gets the group: the `most`, and
 * the `least` when a small fix since the whole group looked needs only one of them.
 */
export function nextCost(
  store: TicketStore,
  { repo, number, risk }: TicketKey & Pick<Ticket, "risk">,
  budget: { usd: number },
): { most: number; least: number } {
  const known = store.raisedRisk(repo, number) ?? store.contested(repo, number);
  const most = mayCost(budget, risk === "high" || known !== null ? { angles: GROUP } : null);
  const again = store.judgedReviews(repo, number).some(isWhole);
  return { most, least: again ? mayCost(budget, { angles: ["fix"] }) : most };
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
