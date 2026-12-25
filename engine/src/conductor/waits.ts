// The tickets a ticket waits for: read from its issue's body, and judged from the store alone, so the
// claim can judge inside its own transaction. See docs/architecture.md, "Waiting for other tickets".
import type { Ticket, TicketKey } from "../api.ts";
import type { Gh } from "../gh.ts";
import { section } from "../review/markdown.ts";
import { plain } from "../review/plain.ts";
import { NEEDS_MAC } from "./needs-mac.ts";
import type { TicketStore } from "./store.ts";
import { fetchAwaited } from "./sync.ts";
import type { Awaited, AwaitedStatus } from "./wait-rows.ts";

/** The sections that name them: old tickets have the first, new ones the second. */
const SECTIONS = ["### Depends on", "### Waits for"];
/** What a line may start with before its words: a list mark or number, a checkbox, emphasis. */
const MARKS = /^[\s>*+-]*(?:\d{1,3}[.)]\s+(?=\S))?(?:\[[ x]\]\s*)?[*_`]*/i;
const NONE = /^(?:none\b|n\/a\b|(?:nothing|no response)[._*]*$)/i;
/** A remark beside "none", such as "(its wiring waits for #39)". */
const REMARK = /\([^()]*\)/g;
/** Words that make a remark an exception to the "none" before it. */
const EXCEPTION = /\b(?:except|unless|until|but|besides|apart|only|after|before|first)\b/i;
/** Goes on the same line, but names no ticket (docs/plans/istack-plus-pstack-build.md). */
const ON_MAC = new RegExp(NEEDS_MAC, "gi");
/** That with what for, "needs the Mac: Xcode", to the end of the sentence: no ticket, unless it names one. */
const MAC_FOR = new RegExp(String.raw`${NEEDS_MAC}(?:[\s*]*[:(](?:\.(?!\s|$)|[^.;])*)?`, "gi");
/** A word for an order or a ticket: with one, what the Mac is for may say what the ticket waits for too. */
const WAITS =
  /\b(?:once|after|when|whenever|until|till|unless|before|first|then|later|follow(?:s|ing)|wait(?:s|ing)?|depend(?:s|ing)?|block(?:s|ed)|merge[sd]?|land(?:s|ed)|done|finish(?:es|ed)|tickets?|issues?|pull requests?|PRs?)\b/i;
const LINK =
  /https?:\/\/(?:www\.)?github\.com\/([\w.-]{1,100}\/[\w.-]{1,100})\/(?:issues|pull)\/(\d{1,9})(?!\w)[^\s)>\]]*/gi;
const SHORT = /(?:(?<![\w./-])([\w.-]{1,100}\/[\w.-]{1,100}))?#(\d{1,9})(?!\w)/g;
const RANGE = /#\d+(?:\s*(?:-|–|—|to|through)\s*#|[-–—])\d/i;
/** A ticket named another way: a draft's `#T02` or `T02`, `GH-12`, "issue 12". */
const OTHER_NAME = /#\w|\bT\d+\b|\bGH-\d|\b(?:issues?|tickets?|PRs?|pull requests?)\s+\d/i;
/** A bare `13` in a list of them, once those read are taken out. */
const BARE =
  /(?:^|[,;&+]|(?<!\S)\/|\b(?:and|or|plus)\b)\s*\d+\s*(?:$|[,;&+/.]|\b(?:and|or|plus)\b)/i;

export interface Named {
  numbers: number[];
  /** What names something else than this repo's tickets, or can't be read; null when nothing does. */
  unread: string | null;
}

/** A section that starts with "none": what it says, unread, when it names a ticket all the same. */
function readNone(said: string): Named {
  const rest = said.replace(REMARK, (remark) => (EXCEPTION.test(remark) ? remark : ""));
  const names = OTHER_NAME.test(rest) || rest.search(LINK) >= 0;
  return { numbers: [], unread: names ? said : null };
}

function readSection(lines: string[], repo: string): Named {
  const said = lines.map((line) => line.replace(MARKS, "").trim()).filter(Boolean);
  const numbers: number[] = [];
  if (NONE.test(said[0] ?? "none")) return readNone(said.join(" "));
  let unread: string | undefined;
  let words = "";
  for (const line of said) {
    let elsewhere = false;
    const take = (_: string, where: string | undefined, number: string) => {
      if (where && where.toLowerCase() !== repo.toLowerCase()) elsewhere = true;
      else numbers.push(Number(number));
      return "";
    };
    const rest = line.replace(ON_MAC, "").replace(LINK, take).replace(SHORT, take);
    if (elsewhere || [RANGE.test(line), OTHER_NAME.test(rest), BARE.test(rest)].includes(true))
      unread ??= line;
    const forMac = (said: string) => (WAITS.test(said.replace(ON_MAC, "")) ? said : "");
    words += line.replace(MAC_FOR, forMac).replace(LINK, "").replace(SHORT, "");
  }
  if (!numbers.length && /\w/.test(words)) unread ??= said.join(" ");
  return { numbers, unread: unread ?? null };
}

/** The tickets of `repo` an issue's body says it waits for. */
export function ticketsNamed(body: string, repo: string): Named {
  const read = SECTIONS.map((name) => readSection(section(body, name) ?? [], repo));
  return {
    numbers: [...new Set(read.flatMap((one) => one.numbers))],
    unread: read.find((one) => one.unread !== null)?.unread ?? null,
  };
}

/** What a ticket waits for: by the body the user approved once they have, never by a later edit. */
function namedBy(store: TicketStore, { repo, number, state }: Ticket): Named {
  const now = store.body(repo, number);
  const approved = state === "approved" ? store.approvedBody(repo, number) : now;
  // One approved before its text was kept: the same body, if it is still the one synced.
  const text = approved?.text ?? (approved?.hash === now?.hash ? now?.text : null);
  return ticketsNamed(text ?? "", repo);
}

/** What GitHub last said of an issue, unless its ticket has changed since. */
function lastSaid(store: TicketStore, repo: string, number: number): Awaited | undefined {
  const said = store.awaited(repo, number);
  const changed = store.ticket(repo, number)?.updated_at ?? "";
  return said && changed <= said.asked_at ? said : undefined;
}

/** What a ticket's own state settles, with no word from GitHub; null when only GitHub can tell. */
function settled(store: TicketStore, repo: string, number: number): "merged" | "going" | null {
  const state = store.ticket(repo, number)?.state;
  if (state === "running" || state === "in_review") return "going";
  return state === "merged" ? state : null;
}

/**
 * Where a ticket another waits for stands. `going`: its run or its PR is under way, and what comes of
 * it moves it. Only the ticket's own `merged` is for good: any other is as GitHub last said, since a
 * merge can be reverted and its issue reopened. `unasked`: its issue isn't open, and only GitHub can
 * say whether that was a merge.
 */
type Standing = AwaitedStatus | "going" | "unasked";

function standing(store: TicketStore, repo: string, number: number): Standing {
  const known = settled(store, repo, number) ?? lastSaid(store, repo, number)?.github;
  if (known) return known;
  const issue = store.ticket(repo, number)?.github;
  return issue === "closed" || issue === "gone" ? "unasked" : "open";
}

/** The numbers each ticket still waits for, of those that could start themselves. */
type Next = (number: number) => number[];

function nextIn(store: TicketStore, repo: string): Next {
  const read = new Map<number, number[]>();
  return (number) => {
    const known = read.get(number);
    if (known) return known;
    const ticket = store.ticket(repo, number);
    const starts = ticket && standing(store, repo, number) === "open";
    const next = starts
      ? namedBy(store, ticket).numbers.filter((one) => standing(store, repo, one) !== "merged")
      : [];
    read.set(number, next);
    return next;
  };
}

/** Every ticket `from` waits for, however far down, nearest first; with the one that led to each. */
function below(next: Next, from: number): Map<number, number> {
  const via = new Map<number, number>();
  const seen = [from];
  for (const at of seen) {
    for (const one of next(at).filter((to) => !via.has(to))) {
      via.set(one, at);
      if (one !== from) seen.push(one);
    }
  }
  return via;
}

/** The shortest way from a ticket back to itself, both ends included; null when there is none. */
function circle(next: Next, number: number): number[] | null {
  const via = below(next, number);
  if (!via.has(number)) return null;
  const path = [number];
  do path.unshift(via.get(path[0] as number) as number);
  while (path[0] !== number);
  return path;
}

const listed = (numbers: number[]) => {
  const names = numbers.map((one) => `#${one}`);
  const last = names.pop();
  return names.length ? `${names.join(", ")} and ${last}` : `${last}`;
};

/** Tickets that wait for each other, in words; null when `number` isn't in such a circle. */
function circleWords(next: Next, number: number): string | null {
  const path = circle(next, number);
  if (!path) return null;
  const others = path.slice(1, -1);
  if (!others.length) return "it waits for itself";
  const chain = others.map((one) => `#${one}`).join(", which waits for ");
  const none = others.length === 1 ? "neither" : "none of them";
  return `it waits for ${chain}, which waits for #${number} again, so ${none} can start`;
}

/** What waiting for a ticket can never lead to, by where it stands. */
const NEVER: Partial<Record<Standing, string>> = {
  closed: "was closed without being merged",
  gone: "doesn't exist",
};

/** Why a ticket can never start as it is written, or null when it can. */
function neverStarts(store: TicketStore, { repo, number }: Ticket, named: Named): string | null {
  if (named.unread !== null) {
    return `iStack can't tell which tickets it waits for from "${plain(named.unread, 100)}"`;
  }
  const words = circleWords(nextIn(store, repo), number);
  if (words) return words;
  const why = named.numbers.flatMap((one) => {
    const never = NEVER[standing(store, repo, one)];
    return never ? `it waits for #${one}, which ${never}` : [];
  });
  return why[0] ?? null;
}

/** What to say of a ticket waited for that can't move without the user; null when it can. */
function heldUp(store: TicketStore, repo: string, number: number, next: Next): string | null {
  const stuck = [number, ...below(next, number).keys()].find(
    (one) => store.ticket(repo, one)?.state === "needs_user" || circle(next, one),
  );
  if (stuck === undefined) return null;
  if (stuck === number) return `#${number} is stuck and needs you`;
  return `#${number} is held up by #${stuck}, which is stuck and needs you`;
}

/** Why a ticket can't start yet: `stuck` when it never will as it is written. */
export interface Waits {
  why: string;
  stuck: boolean;
}

/** The tickets it waits for that haven't merged, as the store has them now. */
export const awaitedBy = (store: TicketStore, ticket: Ticket): number[] =>
  namedBy(store, ticket).numbers.filter((one) => standing(store, ticket.repo, one) !== "merged");

/** What a ticket waits for as the store has it now, in plain words; null once all of it has merged. */
export function judgeWaits(store: TicketStore, ticket: Ticket): Waits | null {
  const { repo } = ticket;
  const named = namedBy(store, ticket);
  const never = neverStarts(store, ticket, named);
  if (never) return { why: `${never}; correct that on its issue, then try again`, stuck: true };
  const left = awaitedBy(store, ticket);
  if (!left.length) return null;
  const next = nextIn(store, repo);
  const held = left.flatMap((one) => heldUp(store, repo, one, next) ?? []);
  const merged = ["that has", "both have"][left.length - 1] ?? "all of them have";
  const then = `it starts by itself once ${merged} merged`;
  return { why: [`waiting for ${listed(left)}`, ...held, then].join("; "), stuck: false };
}

/** The issues only GitHub can tell of: those whose own ticket is neither merged nor under way. */
const toAsk = (store: TicketStore, ticket: Ticket) =>
  namedBy(store, ticket).numbers.filter((one) => !settled(store, ticket.repo, one));

/** Whether a ticket waits for others, or GitHub must say that it still doesn't. */
export const isAboutOthers = (store: TicketStore, ticket: Ticket): boolean =>
  judgeWaits(store, ticket) !== null || toAsk(store, ticket).length > 0;

/** How long what GitHub said of an issue is gone by, unless its ticket changes. */
const ASK_AGAIN_MS = 5 * 60_000;

/** Whether it is time to ask GitHub again about what a ticket waits for. */
export function askDue(store: TicketStore, ticket: Ticket, now: Date): boolean {
  return toAsk(store, ticket).some((one) => {
    const said = lastSaid(store, ticket.repo, one);
    return !said || now.getTime() - Date.parse(said.asked_at) >= ASK_AGAIN_MS;
  });
}

/** The questions each `gh` is on now, by issue: who asks the same meanwhile shares the answer. */
const underWay = new WeakMap<Gh, Map<string, { at: Date; answer: Promise<AwaitedStatus> }>>();

/** What GitHub says of an issue, asked no earlier than `since`, and when it was asked. */
async function ask(gh: Gh, repo: string, number: number, since: Date, now: Date) {
  const asking = underWay.get(gh) ?? new Map();
  underWay.set(gh, asking);
  const key = `${repo}#${number}`;
  const other = asking.get(key);
  if (other && other.at >= since) return { github: await other.answer, at: other.at };
  // Timed before the answer, so a change a sync sees meanwhile is asked about.
  const mine = { at: now, answer: fetchAwaited(gh, repo, number) };
  asking.set(key, mine);
  try {
    return { github: await mine.answer, at: now };
  } finally {
    if (asking.get(key) === mine) asking.delete(key);
  }
}

export interface Asking {
  now: () => Date;
  /** What GitHub said from then on needn't be asked again: when this start was looked at. */
  since: Date;
  signal?: AbortSignal;
}

/** Asks GitHub about each issue an approved ticket waits for that only GitHub can tell of. */
export async function askAwaited(
  store: TicketStore,
  gh: Gh,
  { repo, number }: TicketKey,
  { now, since, signal }: Asking,
): Promise<void> {
  const ticket = store.ticket(repo, number);
  if (ticket?.state !== "approved") return; // it can't start anyway
  for (const one of toAsk(store, ticket)) {
    if (signal?.aborted) return;
    if ((lastSaid(store, repo, one)?.asked_at ?? "") >= since.toISOString()) continue;
    const { github, at } = await ask(gh, repo, one, since, now());
    store.setAwaited(repo, one, github, at);
  }
}
