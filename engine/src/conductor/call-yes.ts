// The user's yes on a call to a ticket Alfred just said back to them: it starts the work, as Approve in the
// window does, when the ticket reads as they heard it and is low or medium risk. What it doesn't start waits for
// Approve. See docs/architecture.md, "Calls".
import type { Draft } from "../alfred/rows.ts";
import type { RoutedTicket, TicketKey } from "../api.ts";
import { isDraft } from "../problems/file.ts";
import { plain } from "../review/plain.ts";
import { approveHeard, waitingOn } from "./approval.ts";
import { BESIDE, MOST_WORDS, partsOf, says, spoken, whole } from "./autopilot-words.ts";
import { limitReached, startLimits } from "./dispatch.ts";
import type { RoutingInput } from "./route.ts";
import type { Runner } from "./run.ts";
import { waitFor } from "./starts.ts";
import { Refusal, type TicketStore } from "./store.ts";
import { judgeWaits } from "./waits.ts";

const SURE =
  "(?:yes|yeah|yep|yup|ok|okay|sure|alright|all right|absolutely|definitely|of course|correct|exactly|perfect|great|approved)";
const IT = "(?:it|that|this|that one|this one)";
const DO = `(?:do|file|start|build|ship|approve) ${IT}`;
/** A plain yes, or having it filed or started. Anything beside it, such as "but" or "later", is none. */
const YES = whole(
  [
    `${SURE}(?: (?:please|thanks|thank you|alfred))*`,
    `(?:(?:please|just|let's|go ahead and|you can|i want you to) )*(?:go|go ahead|go for it|${DO}(?: and ${DO})?)(?: (?:now|please|alfred))*`,
    `(?:(?:(?:that|it|this)(?:'s| is| sounds| looks))|sounds|looks) (?:good|great|right|fine|perfect|correct)(?: to me)?`,
  ].join("|"),
);

/** What the user said, when all of it is a plain yes; else why it starts nothing. */
function readYes(said: string): string {
  const words = plain(said, MOST_WORDS).trim(); // one cut short ends in "…", which is no yes either
  const parts = partsOf(spoken(words));
  const yes = parts.some((part) => says(part, YES));
  const more = parts.some((part) => !says(part, YES) && !says(part, BESIDE));
  if (yes && !more && !words.includes("?")) return words;
  throw new Refusal(400, `“${words}” is no plain yes to starting it`);
}

export interface Heard {
  draft: Draft;
  /** The user's own. */
  words: string;
}

/** What Alfred's file-drafts.sh sends of the draft it filed and the yes to it. */
export function readHeard({ title, type, body, words }: Record<string, unknown>): Heard {
  const sent = [title, type, body, words];
  if (!sent.every((one) => typeof one === "string")) {
    throw new Refusal(400, "the draft's title, type and text, or the user's words, are missing");
  }
  const [name = "", kind = "", text = "", said = ""] = sent;
  return { draft: { title: name.trim(), type: kind, body: text }, words: readYes(said) };
}

/** Nothing is known of the ticket from before this draft. */
const NEW = {
  ...{ number: 0, title: "", body: "" },
  labels: { type: null, risk: null, size: null, complexity: null },
};

/** Why the ticket the user heard waits for Approve; undefined when their yes on the call may start it. */
function holdsBack(store: TicketStore, ticket: RoutedTicket, draft: Draft): string | undefined {
  const { repo, number, risk } = ticket;
  if (!isDraft(store, { repo, number, draft, base: { ...NEW, number } })) {
    return "it doesn't read on GitHub as you heard it";
  }
  if (risk === "high" || store.raisedRisk(repo, number) !== null) return "it is high risk";
  if (risk !== "low" && risk !== "medium") return "it doesn't say how risky it is";
}

/** What the ticket will wait for once it is approved, as far as the store knows, in plain words; undefined for nothing. */
async function waitsFor(store: TicketStore, ticket: RoutedTicket, runner: Runner) {
  const others = judgeWaits(store, ticket);
  if (others) return others.why;
  const [limits, cloud] = await Promise.all([
    startLimits(runner.deps),
    runner.cloudRoom(ticket.repo),
  ]);
  const limit = limitReached(store, ticket, { limits, cloud }, runner.now());
  return limit ? waitFor(limit).why : undefined;
}

const TAKE_BACK = 'Until it is done, you can say "stop" to take that back.';

/**
 * Starts the ticket as the store has it now, if that is `draft` word for word; answers what the user is told.
 * Refuses, with why, one that waits for Approve instead.
 */
export async function startHeard(
  store: TicketStore,
  { repo, number }: TicketKey,
  { draft, words }: Heard,
  input: RoutingInput,
  runner: Runner,
): Promise<string> {
  const ticket = store.routedTicket(repo, number);
  if (ticket?.github !== "open" || ticket.state === "needs_user") {
    return `#${number} is filed, but can't start as it is now. The window says why.`;
  }
  if (ticket.state !== "awaiting_approval") return `#${number} has your yes already.`;
  const left = await waitsFor(store, ticket, runner); // before the yes, so that no failure here hides one
  const { version } = waitingOn(store, ticket, input);
  const heard = { version, words, holdsBack: (now: RoutedTicket) => holdsBack(store, now, draft) };
  approveHeard(store, ticket, heard, input, runner.now());
  const starts = left ? `has your yes, but can't start yet: ${left}` : "starts now";
  return `#${number} is filed, and ${starts}. ${TAKE_BACK}`;
}
