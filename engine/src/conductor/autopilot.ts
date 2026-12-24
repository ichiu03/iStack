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
  MergeProof,
  RoutedTicket,
  TicketKey,
  TicketState,
} from "../api.ts";
import { plain } from "../review/plain.ts";
import { prOf } from "./approval.ts";
import type { AutopilotEnd } from "./autopilot-rows.ts";
import { groupPassed } from "./group.ts";
import { namedTests } from "./named-tests.ts";
import { builtUnread, needsOkay } from "./plan.ts";
import { FOR_LABEL } from "./pr-waits.ts";
import { isLevel, saysOneWay } from "./risk.ts";
import { Refusal, type TicketStore } from "./store.ts";

/** Whether autopilot merges the ticket's pull request, whatever merging by itself is set to. */
export const autopilotMerges = (store: TicketStore, key: TicketKey): boolean =>
  store.isCovered(key) && store.autopilot(key.repo)?.merges === true;

/** What is kept with a merge of what the user never okayed: the merge itself, when only autopilot lets it, and the plan. */
export function unasked(
  store: TicketStore,
  key: TicketKey,
  { by, autopilot }: { by: "setting" | "autopilot"; autopilot: boolean },
): Pick<MergeProof, "autopilot"> {
  const merge = by === "autopilot" || autopilot;
  const plan = builtUnread(store, key);
  if (!merge && !plan) return {};
  return { autopilot: { ...(merge && { merge: true }), ...(plan && { plan: true }) } };
}

/** The same in words, for the report and the ticket's page. */
export function unaskedWords(proof: MergeProof | null | undefined): { unasked?: string } {
  const { merge, plan } = proof?.autopilot ?? {};
  if (merge && plan)
    return { unasked: "Merged on autopilot: you okayed neither its plan nor this merge." };
  if (merge) return { unasked: "Merged on autopilot: you didn't okay this merge." };
  return plan ? { unasked: UNREAD } : {};
}
const UNREAD = "Built on autopilot: you didn't okay its plan.";

/** The same of a ticket whose pull request isn't merged yet: that its plan was built without their okay. */
export const builtWords = (store: TicketStore, key: TicketKey): { unasked?: string } =>
  builtUnread(store, key) ? { unasked: UNREAD } : {};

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
  const said = pr === null ? undefined : store.merge(repo, pr);
  const label =
    said?.head === store.latestReview(repo, number)?.head && said?.why?.endsWith(FOR_LABEL);
  if (label || namedTests(approved).length) return "changes existing tests";
  if (!isLevel(risk)) return "no risk label";
  return isHigh(store, { repo, number, risk }) && passedByOne(store, { repo, number }, pr)
    ? "high risk, and only one fresh agent passed it"
    : null;
}

/** Whether a check passed the pull request as it is without the whole group: no other is asked by itself. */
function passedByOne(store: TicketStore, key: TicketKey, pr: number | null): boolean {
  const last = store.latestReview(key.repo, key.number);
  if (pr === null || last?.verdict !== "ship" || last.stale) return false;
  return !groupPassed(store, key, { pr, head: last.head });
}

/** By its label, or by what a pull request of it changed. */
const isHigh = (
  store: TicketStore,
  { repo, number, risk }: TicketKey & Pick<RoutedTicket, "risk">,
) => risk === "high" || store.raisedRisk(repo, number) !== null;

const about = (store: TicketStore, ticket: RoutedTicket): AutopilotTicket => ({
  number: ticket.number,
  title: plain(ticket.title),
  waits: foreseen(store, ticket),
  ...(isHigh(store, ticket) && { group: true as const }),
  ...(needsOkay(store, ticket) && { plans: true as const }),
});

const list = new Intl.ListFormat("en", { type: "conjunction" });
const names = (tickets: AutopilotTicket[]) => list.format(tickets.map((one) => `#${one.number}`));

/** Which of the tickets merge without the user, and which wait for them and why. */
function whatHappens(tickets: AutopilotTicket[]): string {
  const merges = tickets.filter((one) => one.waits === null && !one.group);
  const risky = tickets.filter((one) => one.waits === null && one.group);
  const waits = Map.groupBy(
    tickets.filter((one) => one.waits !== null),
    (one) => one.waits as string,
  );
  const held = [...waits].map(([why, those]) => `${names(those)} (${why})`);
  const most = held.length && tickets.length - merges.length - risky.length;
  return [
    merges.length && `${goes(merges)} once every check and review has passed`,
    risky.length &&
      `${goes(risky, " (high risk)")} once a whole group of fresh agents has passed it too`,
    !merges.length && !risky.length && "none of it merges without you",
    most && `${list.format(held)} ${most > 1 ? "wait" : "waits"} for you to merge`,
  ]
    .filter(Boolean)
    .join(", ");
}
const goes = (tickets: AutopilotTicket[], what = "") =>
  `${names(tickets)}${what} ${tickets.length > 1 ? "merge" : "merges"} without you`;

const STILL =
  "whatever turns out to be high risk needs a whole group of fresh agents to pass it, and whatever can't be undone or changes existing tests waits for you";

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
    ...[
      number,
      title,
      type,
      risk,
      size,
      complexity,
      tickets[i]?.waits,
      tickets[i]?.group,
      tickets[i]?.plans,
    ],
    store.body(repo, number)?.hash,
  ]);
  const version = createHash("sha256").update(JSON.stringify(seen)).digest("hex").slice(0, 16);
  return { version, tickets, says: sentence(tickets, "covers") };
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

/** What goes on once it is off, for the user who turns it off now: merges GitHub has, and runs of its tickets. */
export function stillGoes(store: TicketStore, repo: string): { still?: string } {
  const on = store.autopilot(repo);
  const covered = on ? store.coveredBy(on.id).filter((one) => !one.ended) : [];
  const runs = covered.filter(({ number }) => store.ticket(repo, number)?.state === "running");
  const asked = store.openMerges(repo);
  const of = (all: TicketKey[]) => list.format(all.map(({ number }) => `#${number}`));
  const still = [
    asked.length &&
      `GitHub was already asked to merge ${of(asked)}, so ${asked.length > 1 ? "those" : "that"} may still go in.`,
    runs.length &&
      `${of(runs)} ${runs.length > 1 ? "are" : "is"} still being built, and that goes on until you press Stop there.`,
  ];
  const said = still.filter(Boolean).join(" ");
  return said ? { still: said } : {};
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
  return ended
    ? "Not covered any more: it changed, your yes to it did, or its merge was undone"
    : null;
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
