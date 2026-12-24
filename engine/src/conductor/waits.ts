// The tickets a ticket waits for: read from its issue's body, and judged from the store alone, so the
// claim can judge inside its own transaction. See docs/architecture.md, "Waiting for other tickets".
import type { Ticket, TicketKey } from "../api.ts";
import type { Gh } from "../gh.ts";
import { section } from "../review/markdown.ts";
import { plain } from "../review/plain.ts";
import type { TicketStore } from "./store.ts";
import { fetchAwaited } from "./sync.ts";
import type { AwaitedStatus } from "./wait-rows.ts";

/** The sections that name them: old tickets have the first, new ones the second. */
const SECTIONS = ["### Depends on", "### Waits for"];
/** What a line may start with before its words: a list mark, a checkbox, emphasis. */
const MARKS = /^[\s>*+-]*(?:\[[ x]\]\s*)?[*_`]*/i;
const NONE = /^(?:none\b|n\/a\b|(?:nothing|no response)[._*]*$)/i;
/** Goes on the same line, but names no ticket (docs/plans/istack-plus-pstack-build.md). */
const NEEDS_MAC = /\bneeds (?:the|a|my|your|this) mac\b/gi;
const LINK =
  /https?:\/\/(?:www\.)?github\.com\/([\w.-]{1,100}\/[\w.-]{1,100})\/(?:issues|pull)\/(\d{1,9})(?!\w)[^\s)>\]]*/gi;
const SHORT = /(?:(?<![\w./-])([\w.-]{1,100}\/[\w.-]{1,100}))?#(\d{1,9})(?!\w)/g;
const RANGE = /#\d+(?:\s*(?:-|–|—|to|through)\s*#|[-–—])\d/i;
/** What looks like a ticket once those read are taken out: a draft's `#T02`, a bare `13`. */
const LEFT_OVER = /#\w|(?:^|[,;&]|\band\b)\s*\d+\s*(?:$|[,;&.]|\band\b)/i;

export interface Named {
  numbers: number[];
  /** What names something else than this repo's tickets, or can't be read; null when nothing does. */
  unread: string | null;
}

function readSection(lines: string[], repo: string): Named {
  const said = lines.map((line) => line.replace(MARKS, "").trim()).filter(Boolean);
  const numbers: number[] = [];
  if (!said.length || NONE.test(said[0] as string)) return { numbers, unread: null };
  let unread: string | undefined;
  let words = "";
  for (const line of said) {
    let elsewhere = false;
    const take = (_: string, where: string | undefined, number: string) => {
      if (where && where.toLowerCase() !== repo.toLowerCase()) elsewhere = true;
      else numbers.push(Number(number));
      return "";
    };
    const rest = line.replace(NEEDS_MAC, "").replace(LINK, take).replace(SHORT, take);
    if (elsewhere || RANGE.test(line) || LEFT_OVER.test(rest)) unread ??= line;
    words += rest;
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

/**
 * Where a ticket another waits for stands. `going`: its run or its PR is under way, and what comes of
 * it moves it. Any other is as GitHub last said, `open` until it was asked.
 */
function standing(store: TicketStore, repo: string, number: number): AwaitedStatus | "going" {
  const state = store.ticket(repo, number)?.state;
  if (state === "merged") return "merged";
  if (state === "running" || state === "in_review") return "going";
  return store.awaited(repo, number)?.github ?? "open";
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
const NEVER: Partial<Record<AwaitedStatus | "going", string>> = {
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

/** What a ticket waits for as the store has it now, in plain words; null once all of it has merged. */
export function judgeWaits(store: TicketStore, ticket: Ticket): Waits | null {
  const { repo } = ticket;
  const named = namedBy(store, ticket);
  const never = neverStarts(store, ticket, named);
  if (never) return { why: `${never}; correct that on its issue, then try again`, stuck: true };
  const left = named.numbers.filter((one) => standing(store, repo, one) !== "merged");
  if (!left.length) return null;
  const next = nextIn(store, repo);
  const held = left.flatMap((one) => heldUp(store, repo, one, next) ?? []);
  const merged = ["that has", "both have"][left.length - 1] ?? "all of them have";
  const then = `it starts by itself once ${merged} merged`;
  return { why: [`waiting for ${listed(left)}`, ...held, then].join("; "), stuck: false };
}

/** The issues only GitHub can tell of: neither merged nor under way here. */
const toAsk = (store: TicketStore, ticket: Ticket) =>
  namedBy(store, ticket).numbers.filter((one) =>
    ["open", "closed", "gone"].includes(standing(store, ticket.repo, one)),
  );

/** How long what GitHub said of an issue is gone by, unless a sync shows that it changed. */
const ASK_AGAIN_MS = 5 * 60_000;

/** Whether it is time to ask GitHub again about what a ticket waits for. */
export function askDue(store: TicketStore, ticket: Ticket, now: Date): boolean {
  return toAsk(store, ticket).some((one) => {
    const asked = store.awaited(ticket.repo, one)?.asked_at;
    if (!asked || now.getTime() - Date.parse(asked) >= ASK_AGAIN_MS) return true;
    return (store.ticket(ticket.repo, one)?.updated_at ?? "") > asked;
  });
}

/** Asks GitHub about each issue an approved ticket waits for that only GitHub can tell of. */
export async function askAwaited(
  store: TicketStore,
  gh: Gh,
  { repo, number }: TicketKey,
  now: () => Date,
  signal?: AbortSignal,
): Promise<void> {
  const ticket = store.ticket(repo, number);
  if (ticket?.state !== "approved") return; // it can't start anyway
  for (const one of toAsk(store, ticket)) {
    if (signal?.aborted) return;
    const asked = now(); // before the answer, so a change a sync sees meanwhile is asked about
    store.setAwaited(repo, one, await fetchAwaited(gh, repo, one), asked);
  }
}
