// Autopilot: the user turns it on, by name or as they go to bed, for the tickets they have approved by
// then. Until those are finished or they turn it off, their yes to a high-risk plan and to a merge isn't
// asked for. What can't be undone and changes to existing tests still wait for them (risk.ts,
// pr-waits.ts). Nothing but the two routes in server.ts turns it on. See docs/architecture.md,
// "Autopilot".
import { createHash, randomUUID } from "node:crypto";
import type {
  AutoMergeSetting,
  AutopilotOffer,
  AutopilotTicket,
  AutopilotView,
  RoutedTicket,
  TicketKey,
  TicketState,
} from "../api.ts";
import { plain } from "../review/plain.ts";
import { prOf } from "./approval.ts";
import type { AutopilotEnd } from "./autopilot-rows.ts";
import { namedTests } from "./named-tests.ts";
import { needsOkay } from "./plan.ts";
import { saysOneWay } from "./risk.ts";
import { Refusal, type TicketStore } from "./store.ts";

/** Whether autopilot merges the ticket's pull request, whatever merging by itself is set to. */
export const autopilotMerges = (store: TicketStore, key: TicketKey): boolean =>
  store.isCovered(key) && store.autopilot(key.repo)?.merges === true;

/** The states in which the user's yes to a ticket is being used. */
const APPROVED: readonly TicketState[] = ["approved", "running", "in_review"];

/** Whether the user's yes to the ticket as it reads now stands: what "approved by then" means. */
function standsApproved(store: TicketStore, { repo, number, state, github }: RoutedTicket) {
  const body = store.body(repo, number);
  const same = store.yes(repo, number)?.same && body && body.hash === body.approved;
  return Boolean(same) && github === "open" && APPROVED.includes(state);
}

/**
 * Why a ticket waits for the user with autopilot on, as far as can be told before its pull request is
 * looked at; what decides it then is `readiness` (merges.ts).
 */
function foreseen(store: TicketStore, { repo, number, risk }: RoutedTicket): string | null {
  const approved = store.approvedBody(repo, number)?.text;
  const pr = prOf(store, { repo, number });
  if (saysOneWay(approved).length || (pr !== null && store.oneWay(repo, pr)))
    return "can't be undone";
  if (namedTests(approved).length) return "changes existing tests";
  if (risk === "high" || store.raisedRisk(repo, number) !== null) return "high risk";
  return risk === "low" || risk === "medium" ? null : "no risk label";
}

const about = (store: TicketStore, ticket: RoutedTicket): AutopilotTicket => ({
  number: ticket.number,
  title: plain(ticket.title),
  waits: foreseen(store, ticket),
  ...(needsOkay(store, ticket) && { plans: true as const }),
});

const list = new Intl.ListFormat("en", { type: "conjunction" });
const names = (tickets: AutopilotTicket[]) => list.format(tickets.map((one) => `#${one.number}`));

/** Which of the tickets merge without the user, and which wait for them and why. */
function whatHappens(tickets: AutopilotTicket[]): string {
  const merges = tickets.filter((one) => one.waits === null);
  const waits = Map.groupBy(
    tickets.filter((one) => one.waits !== null),
    (one) => one.waits as string,
  );
  const held = [...waits].map(([why, those]) => `${names(those)} (${why})`);
  const go = merges.length
    ? `${names(merges)} ${merges.length > 1 ? "merge" : "merges"} without you once every check and review has passed`
    : "none of it merges without you";
  if (!held.length) return go;
  return `${go}, ${list.format(held)} ${tickets.length - merges.length > 1 ? "wait" : "waits"} for you to merge`;
}

const STILL =
  "and whatever turns out to be high risk, can't be undone or changes existing tests waits for you too";

/** Whose plan is built without the user's okay. */
function unread(tickets: AutopilotTicket[]): string {
  const plans = tickets.filter((one) => one.plans);
  if (!plans.length) return "";
  return `${names(plans)} ${plans.length > 1 ? "are" : "is"} built without waiting for your okay to the plan, `;
}

const sentence = (tickets: AutopilotTicket[], verb: string) =>
  `Autopilot ${verb} ${names(tickets)} and no ticket you approve later: ${unread(tickets)}${whatHappens(tickets)}, ${STILL}.`;

/** What autopilot would cover now; null for nothing. */
export function offerNow(store: TicketStore, repo: string): AutopilotOffer | null {
  const all = store.routedTickets().filter((one) => one.repo === repo);
  const approved = all.filter((one) => standsApproved(store, one));
  if (!approved.length) return null;
  const tickets = approved.map((one) => about(store, one));
  const seen = approved.map(({ number, title, type, risk, size, complexity }, i) => [
    ...[number, title, type, risk, size, complexity, tickets[i]?.waits, tickets[i]?.plans],
    store.body(repo, number)?.hash,
  ]);
  const version = createHash("sha256").update(JSON.stringify(seen)).digest("hex").slice(0, 16);
  return { version, tickets, says: sentence(tickets, "covers") };
}

/** Going to bed, in the user's words and of themselves: "I'm off to bed", never "the kids are". */
const BED =
  /(?:^|[.,;:!]\s*|\b(?:i(?:['\u2019]ve)? (?:(?:really|just|now) )?(?:have to|need to|got to|gotta)|i['\u2019]?m|i am|i['\u2019]ll|i will|we['\u2019]re|it['\u2019]?s|ok|okay|alright|right|well|so|now|just|and|then|yes|yeah)\s+)(?:(?:just|now|really|finally|about|gonna|going|to|be|time to)\s+){0,3}?(?:(?:go(?:ing)?|head(?:ing|ed)?|off|time)\s+(?:(?:off|up|back|straight)\s+)?(?:to|for)\s+(?:bed|sleep)\b|bed\s?time\b|(?:turning in|calling it a night|hitting the (?:hay|sack))\b)|\bgood\s?night\b/i;
const NAMED = /\bauto[-\s]?pilot\b/i;
/** Asking for it: its name alone, in "I hate autopilot" or "explain autopilot", does not. */
const WANTED =
  /\b(?:turn|switch|put|start|use|enable|activate|engage|go ahead (?:with|and))\b.{0,40}\bauto[-\s]?pilot\b|\b(?:yes|ok|okay|sure)\W+(?:please\W+)?auto[-\s]?pilot\b|\bauto[-\s]?pilot\W+(?:on|please|yes)\b/i;
/** Any no, any later and any question: those words are asked about again, which costs one answer. */
const MAY_BE_NO =
  /\b(?:no|nope|nah|not|never|none|cannot|without|stop|cancel|end|disabled?|kill|pause|refuse|leave|skip|avoid|hold|wait|hate|bad|maybe|perhaps|might|instead|except|unless|until|if|when|before|after|later|soon|tomorrow|in an? (?:\w+ )?(?:minutes?|hours?|bit|while)|how|why|explain|tell|recommend|wonder|(?<!\bi['\u2019]?m )off(?!\s+to\s+(?:bed|sleep)))\b|n['\u2019]t\b|\b(?:dont|cant|wont)\b|^\W*(?:what|should|is|does|do|did|are)\b/i;
/** A goodbye, not a later. */
const GOODBYE = /\b(?:see you|talk to you) (?:tomorrow|later|in the morning)\b/gi;
/** A request put as a question is still one. */
const ASKS = /^\W*(?:(?:and|so|ok|okay|now|then|alfred)\W+)*(?:can|could|would|will) you\b/i;
const MOST_WORDS = 300;

/** What the user said on a call, if that asks for autopilot; else why it can't count as their yes. */
export function readWords(said: string): { words: string; bed: boolean } {
  const words = plain(said, said.length).trim();
  const bed = BED.test(words);
  if (!bed && !NAMED.test(words)) {
    throw new Refusal(
      400,
      "autopilot turns on only when the user names it or says they're going to bed, and those words do neither",
    );
  }
  const asks = words.includes("?") && !ASKS.test(words);
  if (asks || !(bed || WANTED.test(words)) || MAY_BE_NO.test(words.replace(GOODBYE, ""))) {
    throw new Refusal(
      400,
      "those words may ask, say no or say later: ask the user, and give the words of their plain yes",
    );
  }
  return { words: plain(words, MOST_WORDS), bed };
}

/**
 * Turns autopilot on for the tickets of the offer the user said yes to, in place of any that is on. A
 * ticket approved with no start of its own gets one, and each PR is looked at anew. Answers whether they
 * are in bed: they still are when they had said so and only ask it to cover more.
 */
export function turnOn(
  store: TicketStore,
  repo: string,
  { version, bed, words = null }: { version: string; bed: boolean; words?: string | null },
  now: Date,
): boolean {
  return store.transaction(() => {
    const offer = offerNow(store, repo);
    if (!offer) throw new Refusal(409, "there is no approved ticket for autopilot to cover");
    if (offer.version !== version) {
      throw new Refusal(409, "the approved tickets changed since you saw this: look again first");
    }
    const at = now.toISOString();
    const numbers = offer.tickets.map((one) => one.number);
    const inBed = bed || store.autopilot(repo)?.bed === true;
    store.startAutopilot({ id: randomUUID(), repo, on_at: at, bed: inBed, words }, numbers);
    for (const number of numbers) getGoing(store, { repo, number }, at);
    return inBed;
  });
}

function getGoing(store: TicketStore, key: TicketKey, at: string): void {
  const { repo, number } = key;
  const idle = store.ticket(repo, number)?.state === "approved" && !store.start(repo, number);
  if (idle) store.queueStart({ ...key, id: randomUUID(), due_at: at });
  const pr = prOf(store, key);
  // Why it wasn't merged was before this: gone, so that it is asked again now.
  if (pr !== null && store.merge(repo, pr)?.state === "waiting") store.dropMerge(repo, pr);
}

/** Turns off the one that was looked at (`id`), or whichever is on; false when it was off already. */
export const turnOff = (
  store: TicketStore,
  repo: string,
  why: AutopilotEnd,
  now: Date,
  id?: string,
): boolean =>
  store.transaction(() => {
    if (id !== undefined && store.autopilot(repo)?.id !== id) return false;
    return store.endAutopilot(repo, why, now);
  });

/** What became of a ticket that autopilot no longer covers; null while it does. */
function over({ state }: RoutedTicket, ended: boolean): string | null {
  if (state === "merged") return "Merged";
  if (state === "needs_user") return "It came back to you";
  if (ended && state === "awaiting_approval") return "It needs your yes again";
  return ended ? "Not covered any more: it changed, or your yes to it did" : null;
}

const MERGES_OFF = "You turned merging by itself off, so autopilot merges nothing.";

/** Autopilot as the window and the call show it; `mac` says what becomes of the Mac. */
export function autopilotView(
  store: TicketStore,
  repo: string,
  { auto_merge, held }: AutoMergeSetting,
  mac: (bed: boolean) => string | null,
): AutopilotView {
  const offer = offerNow(store, repo);
  const now = store.autopilot(repo);
  if (!now) return { on: null, offer, held };
  const tickets = store.coveredBy(now.id).flatMap(({ number, ended }) => {
    const ticket = store.routedTicket(repo, number);
    return ticket ? [{ ...about(store, ticket), over: over(ticket, ended) }] : [];
  });
  const left = tickets.filter((one) => one.over === null);
  const { on_at: at, bed, words } = now;
  const off = !now.merges && auto_merge === "off" ? MERGES_OFF : null;
  const says = left.length ? sentence(left, "covers") : "Everything autopilot covered is over.";
  return { on: { at, bed, words, tickets, says, mac: mac(bed) }, offer, held: held ?? off };
}
