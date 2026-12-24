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
import { realRisk } from "./pr-waits.ts";
import type { Review } from "./review-rows.ts";
import { reviewWords } from "./review-words.ts";
import { type ChangedFile, changeRisk, pathsOf } from "./risk.ts";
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

/** What a line may start with before its words: a quote's, a list's or a number's mark. */
const MARKS = /^(?:[\s>]|[-*+]\s|\d{1,3}[.)]\s)+/;
/** What the builder writes in the PR's body of a finding it thinks is wrong (brief.ts), or close to it. */
const DISPUTED = /^[*_]{0,3}Disputed[*_]{0,3}\s{0,9}:[*_]{0,3}(.*)$/i;
const NOTHING = /^(?:#.*|(?:none|nothing|no|n\/a)\b[\s.]*)?$/i;

/** Whether a line of the PR's body disputes something, there or on the next line that says anything. */
function disputes(body: string): boolean {
  const lines = body
    .split("\n")
    .map((line) => line.replace(MARKS, "").trim())
    .filter(Boolean);
  return lines.some((line, i) => {
    const said = DISPUTED.exec(line)?.[1]?.trim();
    return said !== undefined && !NOTHING.test(said || (lines[i + 1] ?? ""));
  });
}

/**
 * Notes the ticket as contested when a fresh agent failed the very commit that is to be checked again: one
 * agent's word would stand against another's. As the user asks, since CI's failure may take that row next.
 */
export function askedAgain(
  store: TicketStore,
  key: TicketKey,
  { head, base }: Pick<Now, "head" | "base">,
) {
  const had = store.review({ ...key, head });
  if (had?.verdict !== "fix" || had.base !== base || had.adapter === "ci") return;
  store.contest(key, "a check failed this very commit, and it was asked again");
}

/**
 * Why the ticket's check is contested, kept from then on; null when it isn't. By what the engine has:
 * the builder disputes a finding, or a commit a fresh agent failed is to be checked again as it is.
 */
function contested(store: TicketStore, key: TicketKey, now: Now): string | null {
  if (disputes(now.body)) store.contest(key, "its builder says a problem a check found isn't one");
  askedAgain(store, key, now);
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

/** Whether a file's change can be counted in lines, in a file the PR had already, by its name then. */
const counts = ({ filename, previous_filename, status, patch }: ChangedFile, had: string[]) =>
  patch !== undefined && status !== "renamed" && !previous_filename && had.includes(filename);

/**
 * Whether what came on top of the commit the whole group judged is small, as GitHub shows it: few lines, in
 * files it saw, none of them high risk. Throws when GitHub can't say.
 */
async function isSmall(gh: Gh, repo: string, whole: Review, to: string): Promise<boolean> {
  const said = await gh(["api", `repos/${repo}/compare/${whole.head}...${to}`]);
  const { status, files } = JSON.parse(said) as { status: string; files: ChangedFile[] };
  const had = whole.result?.group?.files ?? [];
  if (files.length > SMALL.files || !files.every((one) => counts(one, had))) return false;
  const lines = files.reduce((sum, { changes = Number.POSITIVE_INFINITY }) => sum + changes, 0);
  if (status !== "ahead" || lines > SMALL.lines) return false;
  return (await changeRisk(null, files)).level !== "high"; // what GitHub leaves out counts as high too
}

/** Why the ticket gets the group, or null, and what its PR changes. Throws when GitHub can't say. */
async function whyGroup(store: TicketStore, gh: Gh, key: TicketKey, now: Now) {
  const { level, raised, files } = await realRisk(store, gh, key, now.pr);
  const risk = store.raisedRisk(key.repo, key.number) ?? raised;
  const doubt = contested(store, key, now);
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
  const { why, files } = await whyGroup(store, gh, { repo, number }, now);
  if (why === null) return null;
  const all = store.judgedReviews(repo, number);
  const whole = lastWhole(all, now.base);
  const fixed = whole && whole.head !== now.head;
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
  const { why } = await whyGroup(store, gh, { repo, number }, now);
  if (why === null) return true;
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
