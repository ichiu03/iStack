// The user's yes on a call to a ticket Alfred just said back to them: it starts the work, as Approve in the
// window does, when the ticket reads as they heard it, is low or medium risk and was never worked on. What it
// doesn't start waits for Approve. See docs/architecture.md, "Calls".
import type { Draft } from "../alfred/rows.ts";
import type { RoutedTicket, TicketKey, TicketState } from "../api.ts";
import { isDraft } from "../problems/file.ts";
import type { Holds } from "../repos.ts";
import { plain } from "../review/plain.ts";
import { wordsChanged } from "./again.ts";
import { approveHeard, keepFromMerging, unapprove, waitingOn } from "./approval.ts";
import { MOST_WORDS, partsOf, spoken, whole } from "./autopilot-words.ts";
import { limitReached, startLimits } from "./dispatch.ts";
import type { RoutingInput } from "./route.ts";
import { isAlive, type Runner } from "./run.ts";
import { waitFor } from "./starts.ts";
import { Refusal, type TicketStore } from "./store.ts";
import { judgeWaits } from "./waits.ts";

const FIRST = "(?:(?:just|let's|go ahead and|you can|i want you to) )*";
/** What each part of a yes may be. Anything else, such as "but", "later" or "that one", makes it none. */
const YES = whole("yes|yeah|yep|yup|absolutely|definitely|of course|approved");
const BEGIN = whole(`${FIRST}(?:start|build) (?:it|(?:(?:the|its) )?work)(?: (?:now|right away))?`);
const GO = whole(
  `(?:just |let's )?go(?: ahead)?(?: now)?|go for it|${FIRST}do it(?: (?:now|right away))?|do`,
);
/** A yes when it stands alone: beside a goodbye, thanks or "file it" it may be only to those. */
const AGREES = whole(
  "ok|okay|cool|alright|all right|sure|great|perfect|correct|exactly|(?:that|it|this)(?:'s| is) (?:right|correct|perfect)|(?:(?:that|it|this) )?(?:sounds|looks) (?:good|great|right|perfect)(?: to me)?",
);
const FILES = whole(`${FIRST}(?:only )?file(?: it)?(?: now)?`);
const FILES_ONLY = /\b(?:just|only) (?:.* )?file\b/;
const LEAVES = whole(
  "thanks|thank you|(?:good)?bye|(?:good ?)?night|(?:see you|talk to you)(?: tomorrow| later| in the morning)?",
);
const BESIDE = whole("|please|hey|alfred|now|right|well");

const OPENS =
  /^(yes|yeah|yep|yup|ok|okay|cool|alright|all right|sure|great|perfect|please|hey|alfred|right|well) (.+)$/;
const ENDS = /^(.+) (please|alfred|thanks|thank you)$/;

/** A part as those it is made of: "yes please start it" is three. */
function peeled(part: string): string[] {
  const cut = OPENS.exec(part) ?? ENDS.exec(part);
  return cut ? cut.slice(1).flatMap(peeled) : [part];
}

/** Whether those parts, each known, say to start it. */
function starts(parts: string[]): boolean {
  const has = (what: RegExp) => parts.some((part) => what.test(part));
  if (has(BEGIN)) return true;
  if (has(FILES_ONLY)) return false; // "go ahead, just file it" is a go to filing
  if (has(GO) || has(YES)) return true;
  return has(AGREES) && !has(FILES) && !has(LEAVES);
}

/** What the user said, when all of it is a plain yes to starting the ticket; else refuses, with why. */
export function readYes(said: string): string {
  const words = plain(said, MOST_WORDS).trim(); // one cut short ends in "…", which is no yes either
  const parts = partsOf(spoken(words)).flatMap(peeled);
  const known = [YES, BEGIN, GO, AGREES, FILES, LEAVES, BESIDE];
  const isPlain =
    !words.includes("?") && parts.every((part) => known.some((one) => one.test(part)));
  if (isPlain && starts(parts)) return words;
  const files = isPlain && parts.some((part) => FILES.test(part));
  throw new Refusal(
    400,
    `“${words}” ${files ? "only says to file it" : "is no plain yes to starting it"}`,
  );
}

export interface Heard {
  draft: Draft;
  /** The user's own. */
  words: string;
  /** The process that asked, which says to the user what came of it. */
  asker: number;
}

/** What Alfred's file-drafts.sh sends of the draft it filed and the yes to it. */
export function readHeard({ title, type, body, words, asker }: Record<string, unknown>): Heard {
  const sent = [title, type, body, words];
  if (!sent.every((one) => typeof one === "string") || !Number.isInteger(asker)) {
    throw new Refusal(400, "the draft, the user's words or who asks is missing");
  }
  const [name = "", kind = "", text = "", said = ""] = sent;
  const draft = { title: name.trim(), type: kind, body: text };
  return { draft, words: said, asker: asker as number };
}

/** How often they said "stop" to each ticket: a yes that is still being looked at then starts nothing. */
const stops = new Map<string, number>();
const nameOf = (store: TicketStore, { repo, number }: TicketKey) =>
  `${store.file} ${repo}#${number}`;

/** Answers, from now on, whether they have said "stop" to the ticket since. */
export function untilStop(store: TicketStore, key: TicketKey): () => boolean {
  const before = stops.get(nameOf(store, key));
  return () => stops.get(nameOf(store, key)) !== before;
}

/** Nothing is known of the ticket from before this draft. */
const NEW = {
  ...{ number: 0, title: "", body: "" },
  labels: { type: null, risk: null, size: null, complexity: null },
};
const reads = (store: TicketStore, { repo, number }: TicketKey, draft: Draft) =>
  isDraft(store, { repo, number, draft, base: { ...NEW, number } });

/** Why the ticket the user heard waits for Approve; undefined when their yes on the call may start it. */
function holdsBack(store: TicketStore, ticket: RoutedTicket, draft: Draft): string | undefined {
  const { repo, number, risk } = ticket;
  if (!reads(store, ticket, draft)) return "it doesn't read on GitHub as you heard it";
  // A fix, a plan or a picked answer may be what waits: this yes is to none of those.
  if (store.attempts(repo, number).length)
    return "it was worked on before, so see what it asks now";
  if (risk === "high" || store.raisedRisk(repo, number) !== null) return "it is high risk";
  if (risk !== "low" && risk !== "medium") return "it doesn't say how risky it is";
}

/** What starting a yes takes, beside what was heard. */
interface Start {
  input: RoutingInput;
  runner: Runner;
  holds: Holds | undefined;
  /** See untilStop. */
  stopped: () => boolean;
}

/** What the ticket will wait for once it is approved, as far as is known, in plain words; null for nothing. */
async function waitsFor(store: TicketStore, ticket: RoutedTicket, { runner, holds }: Start) {
  const held = (await holds?.()) ?? judgeWaits(store, ticket)?.why;
  if (held) return held;
  const [limits, cloud] = await Promise.all([
    startLimits(runner.deps),
    runner.cloudRoom(ticket.repo),
  ]);
  const limit = limitReached(store, ticket, { limits, cloud }, runner.now());
  return limit && waitFor(limit).why;
}

const TAKE_BACK = 'Until it is done, you can say "stop" to take that back.';

/**
 * Starts the ticket as the store has it now, if that is the draft word for word; answers what the user is told.
 * Refuses, with why, what it doesn't start (notStarted).
 */
export async function startHeard(
  store: TicketStore,
  key: TicketKey,
  { draft, words, asker }: Heard,
  start: Start,
): Promise<string> {
  const said = readYes(words);
  const ticket = store.routedTicket(key.repo, key.number);
  if (ticket?.state !== "awaiting_approval") throw new Refusal(409, "it can't start yet");
  const left = await waitsFor(store, ticket, start); // before the yes, so that no failure here hides one
  if (start.stopped()) throw new Refusal(409, "you said stop");
  if (!isAlive(asker)) throw new Refusal(409, "nobody is there to hear what came of it");
  const { version } = waitingOn(store, ticket, start.input);
  const holds = (now: RoutedTicket) => holdsBack(store, now, draft);
  const heard = { version, words: said, holdsBack: holds };
  approveHeard(store, key, heard, start.input, start.runner.now());
  const what = left ? `has your yes, but can't start yet: ${left}` : "starts now";
  return `#${key.number} is filed, and ${what}. ${TAKE_BACK}`;
}

/** Whether a yes that stands is to the ticket as it reads now, and that is the draft just heard. */
const isToThis = (store: TicketStore, ticket: RoutedTicket, draft: Draft) =>
  reads(store, ticket, draft) && !wordsChanged(store, ticket);

/** Where a ticket that had their yes may be. */
const PAST: readonly TicketState[] = ["approved", "in_review", "merged"];

/** What the user is told when this yes started nothing, and why, by where the ticket is now. */
export function notStarted(
  store: TicketStore,
  { repo, number }: TicketKey,
  draft: Draft,
  why: string,
): string {
  const ticket = store.routedTicket(repo, number);
  const { state = "new", github = "open" } = ticket ?? {};
  const past = state === "running" ? store.yes(repo, number) : PAST.includes(state); // one being stopped has none
  if (ticket && past) {
    const has = `#${number} has your yes already`;
    if (isToThis(store, ticket, draft)) return `${has}.`;
    return `${has}, but it reads otherwise now. Look at it in the window.`;
  }
  if (state === "running" || state === "needs_user" || github !== "open") {
    return `#${number} is filed, but can't start as it is now. The window says why.`;
  }
  const its = why.replace(/^ticket \S+'s /, "its ");
  return `#${number} is filed, but not started: ${its}. It waits for Approve in the window.`;
}

/** Stops the ticket's run; answers what the user is told when it can't, though their yes is gone all the same. */
async function runGoesOn(
  store: TicketStore,
  { repo, number }: TicketKey,
  stopRun: () => Promise<unknown>,
): Promise<string | undefined> {
  try {
    await stopRun();
  } catch (error) {
    if (!(error instanceof Refusal) || store.yes(repo, number)) throw error;
    const why = `its work couldn't be stopped: ${error.message}`;
    return `Your yes to #${number} is taken back, so nothing merges it by itself, but ${why}.`;
  }
}

/**
 * "Stop" on a call: takes back the yes that started the ticket, also one still being looked at. Before its work
 * begins as Undo does, else by `stopRun`; what it has made by then goes no further by itself. Answers what the user
 * is told.
 */
export async function stopHeard(
  store: TicketStore,
  key: TicketKey,
  now: Date,
  stopRun: () => Promise<unknown>,
): Promise<string> {
  stops.set(nameOf(store, key), (stops.get(nameOf(store, key)) ?? 0) + 1);
  const state = store.ticket(key.repo, key.number)?.state;
  if (state === "merged") {
    store.dropYes(key); // or an undo of it would have iStack try again
    return `#${key.number} is merged already, so there is nothing to stop.`;
  }
  if (state === "approved") unapprove(store, key, now);
  const goesOn = state === "running" && (await runGoesOn(store, key, stopRun));
  if (goesOn) return goesOn;
  const kept = keepFromMerging(store, key, now);
  if (!kept && state !== "approved" && state !== "running") {
    return `No work is going on #${key.number}, so there is nothing to stop.`;
  }
  return `#${key.number} is stopped. It waits for you in the window.`;
}
