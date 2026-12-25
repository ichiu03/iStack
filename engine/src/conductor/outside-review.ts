// The seat of an outside reviewer: a login on GitHub that the user named (`outside_reviewer`), whose own
// review of a PR's newest commit iStack waits for once its own check has passed that. It adds a check and
// takes none away: with nobody named, GitHub isn't asked. What it asks to change goes to the ticket's agent
// as iStack's own findings do, and one that never answers makes the ticket the user's, never a merge. See
// docs/architecture.md, "An outside reviewer".
import type { EvidencePage, OutsideView, RoutedTicket, TicketKey } from "../api.ts";
import type { Gh } from "../gh.ts";
import { reposOf, sameRepo } from "../repos.ts";
import { givenReviews, type Word, type Wrote, wordOf } from "../review/outside.ts";
import { plain, quoted } from "../review/plain.ts";
import { OUTSIDE } from "../review/result.ts";
import { readOutsideReviewer } from "../settings.ts";
import { prOf } from "./approval.ts";
import { clockTime } from "./clock-time.ts";
import type { OutsideWait } from "./outside-review-rows.ts";
import { toUser } from "./route.ts";
import { onTicket, Refusal, type TicketStore } from "./store.ts";
import { toReview } from "./verdict.ts";

/**
 * How long a PR waits for it before its ticket is the user's. The services answer within minutes, and one that
 * is held up by its own limit on reviews says so by the hour: two hours has room for that, and is as long as a
 * turn to be merged lasts (turns.ts), so a silent reviewer holds up no other PR for longer than that.
 */
const WAIT_MS = 2 * 60 * 60_000;
/** How long before iStack asks for it, once: some review a PR as it is opened, and no later commit unasked. */
const ASK_MS = 10 * 60_000;

/** The most of its words that a ticket quotes. */
const WORDS = 1_000;

/** A PR's newest commit, whose word is looked for. */
export interface Judged extends TicketKey {
  pr: number;
  head: string;
}

/** What the outside reviewer's seat says of a PR. */
export interface Seat {
  /** Whose seat it is; "" while nobody is named. */
  login: string;
  /** What GitHub shows of it; null when it wasn't asked: nobody is named, or the user goes on without it. */
  word: Word | null;
}

const NOBODY: Seat = { login: "", word: null };

/**
 * Whose seat a repo's PRs wait for; "" for nobody. The user names one for iStack's own repo, so another repo's
 * PRs wait for nobody, and no request goes to somebody who may not see it. While the settings can't say
 * which repos those are, it counts as iStack's own, which waits.
 */
export async function outsiderOf(
  { settingsFile, registryFile }: { settingsFile: string; registryFile: string },
  repo: string,
): Promise<string> {
  const login = await readOutsideReviewer(settingsFile);
  if (!login) return "";
  const { others } = await reposOf(settingsFile, registryFile).catch(() => ({ others: [] }));
  return others.some((one) => sameRepo(one.repo, repo)) ? "" : login;
}

/** Whether the user has that commit go on without it: the one they saw, or iStack's update of its branch since. */
function isSkipped(store: TicketStore, { repo, number, pr, head }: Judged, login: string): boolean {
  const skip = store.outsideSkip(repo, pr);
  if (skip?.login !== login) return false;
  if (skip.head === head) return true;
  const last = store.attempts(repo, number).at(-1)?.attempt;
  return skip.attempt === last && store.isOwnCommit({ repo, number }, head);
}

/** What the seat says of a PR's newest commit, read from GitHub now; not at all with nobody in it. */
export async function seatOf(store: TicketStore, gh: Gh, of: Judged, login: string): Promise<Seat> {
  if (!login) return NOBODY;
  if (isSkipped(store, of, login)) return { login, word: null };
  const given = await givenReviews(gh, of.repo, of.pr);
  // Of a commit that came in meanwhile, nothing counts for this one.
  if (given.big && given.head !== of.head)
    return { login, word: { says: "waits", stands: false, words: null } };
  return { login, word: wordOf(given, login) };
}

const ASKED = "asked for changes, which its agent is given next";
const OWN = "'s own review of its newest commit";
const REFUSED = ". GitHub didn't take iStack's request for that review";

/** The wait of a PR that is for this login and commit. */
const waitOf = (store: TicketStore, { repo, pr, head }: Judged, login: string) => {
  const row = store.outsideWait(repo, pr);
  return row?.login === login && row.head === head ? row : undefined;
};

/** Why the seat keeps a PR from going in, in plain words; null when it doesn't. */
export function seatWhy(store: TicketStore, of: Judged, { login, word }: Seat): string | null {
  if (!word || word.says === "passes") return null;
  if (word.says === "changes") return `${login} ${ASKED}`;
  const { words, stands } = word;
  if (words)
    return `${login}${OWN} neither approves it nor asks for a change, and says: ${quoted(words.body)}`;
  const { since, refused } = waitOf(store, of, login) ?? {};
  const old = stands ? ". It asked for changes before, and hasn't taken that back" : "";
  return `it waits for ${login}${OWN}${since ? `, since ${clockTime(since)}` : ""}${old}${refused ? REFUSED : ""}`;
}

/** What the user is to know of the seat of a PR that it lets go in. */
const seatNotes = ({ login, word }: Seat): string[] =>
  login && !word ? [`you have it go on without ${login}${OWN}`] : [];

/** All the seat adds to a PR's done check. */
const seatSays = (store: TicketStore, of: Judged, seat: Seat): string[] =>
  [seatWhy(store, of, seat) ?? [], seatNotes(seat)].flat();

/** Whether a note on a review is the seat's own. */
const isSeats = (note: string) => note.includes(OWN) || note.endsWith(ASKED);

/** Whether a review's notes say what the seat says now. */
export const saysSo = (store: TicketStore, of: Judged, seat: Seat, notes: string[]): boolean =>
  notes.filter(isSeats).join("\n") === seatSays(store, of, seat).join("\n");

/** The done check of a PR with the seat's word in it: it isn't done while that is still to come. */
export function withSeat(
  store: TicketStore,
  of: Judged,
  seat: Seat,
  page: EvidencePage,
): EvidencePage {
  const why = seatWhy(store, of, seat);
  const flags = [...page.flags, ...seatNotes(seat)];
  return why === null
    ? { ...page, flags }
    : { ...page, flags, done: false, reasons: [...page.reasons, why] };
}

/** Keeps whose word a PR got, for what the user may still settle; a wait after it begins anew. */
export function noteAnswer(store: TicketStore, of: Judged, { login, word }: Seat, now: Date): void {
  if (word?.says === "passes") store.dropOutsideWait(of.repo, of.pr);
  else store.putOutsideWait({ ...begun(of, login, now, ASK_MS), over: true });
}

const later = (now: Date, ms: number) => new Date(now.getTime() + ms).toISOString();

/** A wait that begins now. */
const begun = (of: Judged, login: string, now: Date, askIn: number): OutsideWait => ({
  ...{ repo: of.repo, number: of.number, pr: of.pr, head: of.head, login },
  ...{ since: now.toISOString(), ask_at: later(now, askIn), asked: false, over: false },
});

/** A PR's wait as it goes on, or a new one: for one that ended, and is looked at again as the user had it reviewed. */
function going(had: OutsideWait | undefined, of: Judged, login: string, now: Date): OutsideWait {
  const anew = begun(of, login, now, ASK_MS);
  if (!had || had.over) return anew;
  if (had.since <= anew.since) return had;
  // The clock was set back: it is counted from now, and what was asked is.
  const { asked, refused, heard } = had;
  return { ...anew, ...{ asked, refused, heard }, ...(asked && { ask_at: anew.since }) };
}

/**
 * Counts a PR's wait for the seat's word, from the first look that found none: `ask` once iStack is to ask
 * for it, which this look then does, and `over` once its ticket has gone to the user. That is when it left
 * words that only they can judge, or long enough after iStack asked: a Mac that slept in between asks first.
 */
export function waitFor(
  store: TicketStore,
  of: Judged,
  { login, words }: { login: string; words: Wrote | null },
  now: Date,
): "waits" | "ask" | "over" {
  return store.transaction(() => {
    const row = going(waitOf(store, of, login), of, login, now);
    store.putOutsideWait(row);
    if (isUp(row, words, now)) return giveUp(store, row, words, now);
    if (row.asked || row.ask_at > now.toISOString()) return "waits";
    // Before GitHub is asked, so that it happens once.
    store.putOutsideWait({ ...row, asked: true, ask_at: now.toISOString() });
    return "ask";
  });
}

/** Whether nothing is left to wait for: it left words the user hasn't had yet, or took too long once asked. */
const isUp = ({ heard, asked, ask_at }: OutsideWait, words: Wrote | null, now: Date) =>
  (words !== null && words.id !== heard) || (asked && ask_at <= later(now, -WAIT_MS));

const DECIDE = "so you decide: go on without it, or ask it again";
/** How the reason begins that a ticket goes to the user with, by whether the seat left words. */
const cameFor = (login: string, pr: number, wrote: boolean) =>
  wrote
    ? `${login} reviewed PR #${pr} without approving it or asking for a change, `
    : `${login} hasn't reviewed the newest commit of PR #${pr} in `;

/** Has the ticket of a PR that got no yes or no go to the user, unless it has moved on meanwhile. */
function giveUp(
  store: TicketStore,
  row: OutsideWait,
  words: Wrote | null,
  now: Date,
): "waits" | "over" {
  if (store.ticket(row.repo, row.number)?.state !== "in_review") return "waits";
  store.putOutsideWait({ ...row, over: true, heard: words?.id ?? row.heard });
  const came = cameFor(row.login, row.pr, words !== null);
  const silent = `${WAIT_MS / 3_600_000} hours, ${DECIDE}${row.refused ? REFUSED : ""}`;
  const why = words ? `${DECIDE}. It wrote: ${quoted(words.body, WORDS)}` : silent;
  toUser(store, row, `${came}${why}`, now);
  return "over";
}

/** Notes that GitHub didn't take iStack's request for a review, for the ticket to say. */
export function noteRefused(store: TicketStore, of: Judged, login: string): void {
  const row = waitOf(store, of, login);
  if (row) store.putOutsideWait({ ...row, refused: true });
}

/** What each service takes as a request for a review, by its own docs (docs/architecture.md). */
const ASKS: Record<string, string> = {
  "coderabbitai[bot]": "@coderabbitai review",
  "greptile-apps[bot]": "@greptileai review",
  "chatgpt-codex-connector[bot]": "@codex review",
};

/**
 * Asks for a review on GitHub: a service by the comment it listens for, a person as GitHub does. Not one whose
 * way of being asked iStack doesn't know.
 */
export async function askFor(gh: Gh, { repo, pr }: Judged, login: string): Promise<void> {
  const post = ["api", "--method", "POST"];
  const words = ASKS[login.toLowerCase()];
  if (words) await gh([...post, `repos/${repo}/issues/${pr}/comments`, "-f", `body=${words}`]);
  else if (!login.endsWith("[bot]"))
    await gh([
      ...post,
      `repos/${repo}/pulls/${pr}/requested_reviewers`,
      "-f",
      `reviewers[]=${login}`,
    ]);
}

/** Whether what the seat asked to change still stands on that commit: with nobody named any more, it doesn't. */
export async function stillAsks(gh: Gh, repo: string, pr: number, login: string) {
  return login !== "" && wordOf(await givenReviews(gh, repo, pr), login).says === "changes";
}

/** The ticket's last verdict, when it is what the outside reviewer asked to change. */
function lastAsked(store: TicketStore, { repo, number }: TicketKey) {
  const last = store.latestReview(repo, number);
  return last?.verdict === "fix" && last.result?.adapter === OUTSIDE ? last : undefined;
}

/** What the user can settle of the seat on a ticket that came to them; left out for any other. */
export function outsideView(store: TicketStore, ticket: RoutedTicket): { outside?: OutsideView } {
  const { repo, state, github } = ticket;
  const pr = prOf(store, ticket);
  if (state !== "needs_user" || github !== "open" || pr === null) return {};
  const wait = store.outsideWait(repo, pr);
  const came = wait?.over && cameWith(ticket, wait);
  if (came) return { outside: { login: plain(wait.login, 60), silent: true, ...came } };
  const asked = lastAsked(store, ticket);
  return asked && wait ? { outside: { login: plain(wait.login, 60), silent: false } } : {};
}

/** What the ticket is with the user for, when it is that wait and not something later; else null. */
function cameWith({ route }: RoutedTicket, { login, pr }: OutsideWait): { wrote?: true } | null {
  if (route?.reason.startsWith(cameFor(login, pr, true))) return { wrote: true };
  return route?.reason.startsWith(cameFor(login, pr, false)) ? {} : null;
}

const NOT_NOW = "only one that waits for you over the outside reviewer can be settled so";

/** The ticket the user settles the seat of, and the wait it is about. */
function settling(
  store: TicketStore,
  key: TicketKey,
  work: (wait: OutsideWait, silent: boolean) => void,
): RoutedTicket {
  return onTicket(store, key, "needs_user", NOT_NOW, (ticket) => {
    const { outside } = outsideView(store, ticket);
    const wait = store.outsideWait(key.repo, prOf(store, key) ?? 0);
    if (!outside || !wait) throw new Refusal(409, `ticket ${key.repo}#${key.number}: ${NOT_NOW}`);
    work(wait, outside.silent);
  });
}

/** Notes on the ticket's route what the user answered. */
const answered = (store: TicketStore, { repo, number }: TicketKey, reason: string) => {
  const {
    agent = null,
    model = null,
    effort = null,
  } = store.routedTicket(repo, number)?.route ?? {};
  store.updateRoute(repo, number, { agent, model, effort, reason });
};

/**
 * The user's word that a PR goes on without the outside reviewer's: that commit, and iStack's updates of its
 * branch on top of it. Everything else still holds it, iStack's own check first of all: a commit whose
 * pass the outside reviewer's changes took the place of is checked again.
 */
export function goWithout(store: TicketStore, key: TicketKey, now: Date): RoutedTicket {
  return settling(store, key, ({ login, pr, head }, silent) => {
    const asked = lastAsked(store, key);
    const of = !silent && asked ? asked.head : head;
    const attempt = store.attempts(key.repo, key.number).at(-1)?.attempt ?? 0;
    store.putOutsideSkip({ ...key, pr, login, head: of, attempt });
    if (asked) store.withdrawReview(asked);
    answered(store, key, `you have PR #${pr} go on without ${login}'s review`);
    toReview(store, key, now);
  });
}

/** The user's word to ask the outside reviewer again: iStack does at its next look, and the wait begins anew. */
export function askAgain(store: TicketStore, key: TicketKey, now: Date): RoutedTicket {
  return settling(store, key, (wait, silent) => {
    if (!silent) throw new Refusal(409, `${wait.login} has answered: it asked for changes`);
    store.putOutsideWait({ ...begun(wait, wait.login, now, 0), heard: wait.heard });
    answered(store, key, `you asked ${wait.login} for a review of PR #${wait.pr} again`);
    toReview(store, key, now);
  });
}
