// The user's decisions on a routed ticket: approve it, reassign its agent, change its effort, send
// it back, or un-approve it. Each reads and changes the ticket in one write transaction, so a ticket that moved
// since the user saw it is refused, never overwritten. See docs/architecture.md, "Conductor".
import { createHash, randomUUID } from "node:crypto";
import {
  type AgentChoice,
  type ApprovalQueue,
  type ApprovedTicket,
  type Effort,
  MOST_PLAN_CHANGE,
  type Route,
  type RoutedTicket,
  type TicketKey,
  type TicketState,
  UNDO_MS,
  type WaitingTicket,
} from "../api.ts";
import { plain } from "../review/plain.ts";
import { isAgain } from "./again.ts";
import { piecesWaiting } from "./piece-words.ts";
import { okayPlan, planPart, planStep, planView } from "./plan.ts";
import {
  explainRoute,
  heardYes,
  pickedEffort,
  pickedModel,
  type RoutingInput,
  toUser,
  withoutHeard,
} from "./route.ts";
import { onTicket, Refusal, type TicketStore } from "./store.ts";
import { missedPick, picksOf, queuedTastes } from "./taste.ts";
import { fixesAsked } from "./verdict.ts";

const waiting = (store: TicketStore, key: TicketKey, work: (ticket: RoutedTicket) => void) =>
  onTicket(
    store,
    key,
    "awaiting_approval",
    "only an awaiting_approval ticket can be decided",
    work,
  );

/**
 * Stands for what the user approves: the route's agent, model, effort and budget, and what `more` the
 * run answers: the commit whose review it fixes, the plan it builds (planPart).
 */
export function routeVersion(route: Route | null, ...more: string[]): string {
  const { agent, model, effort, minutes, usd } = route ?? {};
  const seen = JSON.stringify([agent, model, effort, minutes, usd, ...more]);
  return createHash("sha256").update(seen).digest("hex").slice(0, 16);
}

/** The first 8 characters of the issue body's hash as last synced; zeros when none was. */
const bodyPart = (store: TicketStore, { repo, number }: TicketKey) =>
  store.body(repo, number)?.hash.slice(0, 8) ?? "00000000";

const routePart = (store: TicketStore, ticket: RoutedTicket) => {
  const picks = picksOf(store, ticket).map((one) => JSON.stringify(one));
  const { head } = store.pendingFix(ticket.repo, ticket.number) ?? {};
  const more = [...(picks.length ? picks : head ? [head] : []), ...planPart(store, ticket)];
  return routeVersion(ticket.route, ...more).slice(0, 8);
};

/** For a ticket waiting on a fix: what the run would do, before why its agent was picked. */
function fixNote(store: TicketStore, { repo, number }: TicketKey): string {
  if (queuedTastes(store, { repo, number }).length) {
    return "Changes its pull request to the answer you picked, not a new run. ";
  }
  const fix = store.pendingFix(repo, number);
  if (!fix) return "";
  return `Fixes PR #${fix.pr}, not a new run: ${fixesAsked(fix.review)}. `;
}

/**
 * What the queue shows a waiting ticket as: 16 hex characters, the first 8 of its route version
 * and the first 8 of its body's hash, so a refusal can say which changed.
 */
const queueVersion = (store: TicketStore, ticket: RoutedTicket) =>
  `${routePart(store, ticket)}${bodyPart(store, ticket)}`;

/** Each model of each agent that can take work: on, and with an adapter. */
export function agentChoices({ table, unavailable }: RoutingInput): AgentChoice[] {
  return Object.entries(table.models)
    .filter(([agent]) => !unavailable.has(agent))
    .flatMap(([agent, models]) =>
      Object.entries(models).map(([model, id]) => ({ agent, model, id })),
    );
}

/** What the user decides a waiting ticket on: the version approving sends back, and why its route. */
export const waitingOn = (store: TicketStore, ticket: RoutedTicket, input: RoutingInput) => ({
  version: queueVersion(store, ticket),
  why: `${fixNote(store, ticket)}${explainRoute(ticket, input)}`,
});

/** The PR a ticket's runs opened, if any. */
export const prOf = (store: TicketStore, { repo, number }: TicketKey): number | null =>
  store.attempts(repo, number).findLast((one) => one.pr !== null)?.pr ?? null;

/** The repo's tickets waiting for approval, approved, and sent to the user, with the choices. */
export function approvalQueue(
  store: TicketStore,
  repo: string,
  input: RoutingInput,
): ApprovalQueue {
  const tickets = store.routedTickets().filter((t) => t.repo === repo);
  const inState = (state: TicketState) => tickets.filter((t) => t.state === state);
  const waitingTickets: WaitingTicket[] = inState("awaiting_approval").map((t) => ({
    ...t,
    ...waitingOn(store, t, input),
    ...planView(store, t),
    excerpt: store.body(t.repo, t.number)?.excerpt ?? "",
  }));
  return {
    repo,
    awaiting_approval: waitingTickets,
    approved: inState("approved"),
    needs_user: inState("needs_user").map((t) => ({ ...t, pr: prOf(store, t) })),
    choices: agentChoices(input),
  };
}

/** Why a waiting ticket can't be approved as it stands, or undefined when it can. */
function approvalRefusal(
  store: TicketStore,
  ticket: RoutedTicket,
  version: string,
  input: RoutingInput,
) {
  const [route, body] = [version.slice(0, 8), version.slice(8)];
  if (routePart(store, ticket) !== route) {
    const what = planPart(store, ticket).length ? "route or plan" : "route";
    return `${what} changed since you saw it; look again before approving`;
  }
  if (bodyPart(store, ticket) !== body) {
    return "issue changed since you saw it; look again before approving";
  }
  const off = input.unavailable.get(ticket.route?.agent ?? "");
  if (off) return `agent can't take work: ${off}; reassign it`;
  if (ticket.github !== "open") return `issue is ${ticket.github}; sync to withdraw it`;
}

/** What the user says a waiting ticket's yes to: what they saw of it, and what goes with the yes. */
interface Saying {
  version: string;
  input: RoutingInput;
  now: Date;
  /** Also queues its run, for when the undo time is up. */
  start: boolean;
  /** Writes what the yes is to, in the same transaction, before the ticket moves. */
  notes(ticket: RoutedTicket): void;
}

function sayYes(store: TicketStore, key: TicketKey, saying: Saying): ApprovedTicket {
  const { version, input, now, start, notes } = saying;
  const at = new Date(now.getTime() + UNDO_MS).toISOString();
  const approved = waiting(store, key, (ticket) => {
    const refused = approvalRefusal(store, ticket, version, input);
    if (refused) throw new Refusal(409, `ticket ${key.repo}#${key.number}'s ${refused}`);
    notes(ticket);
    store.setState(key.repo, key.number, "approved", now);
    store.keepYes(key, queuedTastes(store, key).length > 0);
    store.allowCloud(key); // a new yes asks GitHub again
    if (start) store.queueStart({ ...key, id: randomUUID(), due_at: at });
  });
  return start ? { ...approved, start: { state: "undo", at, why: null } } : approved;
}

/**
 * Approves a waiting ticket as the user saw it (`version`, from the queue: its route, its plan and its
 * issue's body), if its agent can still take work and its issue is still open. Notes the body
 * approved, so a run refuses an issue edited since, the okay to its plan, if one waits (plan.ts), and the
 * yes, which covers its next tries (again.ts). With `start`, also queues its run for when the undo time
 * is up (starts.ts), and answers that start; without, nothing runs it until the user presses Run.
 */
export const approve = (
  store: TicketStore,
  key: TicketKey,
  version: string,
  input: RoutingInput,
  now: Date,
  start = false,
): ApprovedTicket =>
  sayYes(store, key, { version, input, now, start, notes: (ticket) => okayPlan(store, ticket) });

/** The user's yes on a call to the ticket they heard: their words, and why it may not start by them. */
interface Heard {
  version: string;
  words: string;
  /** Looked at in the transaction that approves, so that no other text gets the yes. */
  holdsBack(ticket: RoutedTicket): string | undefined;
}

/** Approves and starts a waiting ticket as `approve` does, on a call (call-yes.ts); its route's reason keeps the words. */
export const approveHeard = (
  store: TicketStore,
  key: TicketKey,
  { version, words, holdsBack }: Heard,
  input: RoutingInput,
  now: Date,
): ApprovedTicket => {
  const notes = (ticket: RoutedTicket) => {
    const why = holdsBack(ticket);
    if (why) throw new Refusal(409, why);
    const { agent, model, effort, reason } = ticket.route as Route;
    const said = `${reason}${heardYes(words)}`;
    store.updateRoute(key.repo, key.number, { agent, model, effort, reason: said });
  };
  return sayYes(store, key, { version, input, now, start: true, notes });
};

/**
 * Has the plan that waits for the user changed as they say: approved and queued as `approve` does, but
 * for a run that plans again. Refuses (409) a ticket with no plan waiting.
 */
export function changePlan(
  store: TicketStore,
  key: TicketKey,
  { version, text }: { version: string; text: string },
  input: RoutingInput,
  now: Date,
): ApprovedTicket {
  const asked = plain(text.trim(), MOST_PLAN_CHANGE + 1, true);
  if (!asked) throw new Refusal(400, "say what to change in the plan");
  if (asked.length > MOST_PLAN_CHANGE) {
    throw new Refusal(400, `that is over ${MOST_PLAN_CHANGE} characters; say it in fewer`);
  }
  const notes = (ticket: RoutedTicket) => {
    const plan = planStep(store, ticket) === "okay" && store.plan(key.repo, key.number);
    if (!plan) throw new Refusal(409, `ticket ${key.repo}#${key.number} has no plan that waits`);
    store.askPlanChange({ ...key, attempt: plan.attempt }, asked);
  };
  return sayYes(store, key, { version, input, now, start: true, notes });
}

/**
 * Moves an approved ticket back to waiting, its route as it was and any start of it cancelled, also one
 * that iStack queued by itself: the yes is taken back, with what it said to a plan, and it says again why it
 * waited for that yes. One whose tries are used up, and that only waits for its last look, goes to the user,
 * as it would after that; and one whose PR waits to be changed to an answer the user picked goes back to
 * review, with that pick undone and the yes there was before it.
 */
export const unapprove = (store: TicketStore, key: TicketKey, now: Date) =>
  onTicket(store, key, "approved", "only an approved ticket can be un-approved", (ticket) =>
    takeBack(store, ticket, now),
  );

/**
 * Gives the user a ticket whose open PR they said "stop" to on a call, and drops their yes, so that nothing fixes it,
 * checks it or merges it by itself; answers whether it did. Refuses (409) once GitHub was asked to merge it.
 */
export const keepFromMerging = (store: TicketStore, key: TicketKey, now: Date): boolean =>
  store.transaction(() => {
    const ticket = store.routedTicket(key.repo, key.number);
    const pr = prOf(store, key);
    if (!ticket || pr === null || !["awaiting_approval", "in_review"].includes(ticket.state))
      return false;
    if (store.undoneMerges(key).some((one) => one.pr === pr)) return false; // no longer open
    if (store.merge(key.repo, pr)?.state === "merging") {
      throw new Refusal(409, `PR #${pr} is being merged right now, so it is too late to stop it`);
    }
    store.dropYes(ticket);
    toUser(store, ticket, `you stopped it on a call, with PR #${pr} open`, now);
    return true;
  });

/** Has a route's reason say no longer that the user approved it on a call. */
function dropHeard(store: TicketStore, { repo, number, route }: RoutedTicket): void {
  if (!route) return;
  const { agent, model, effort, reason } = route;
  store.updateRoute(repo, number, { agent, model, effort, reason: withoutHeard(reason) });
}

function takeBack(store: TicketStore, ticket: RoutedTicket, now: Date): void {
  const { repo, number } = ticket;
  const look = store.lastLook(repo, number);
  const picks = queuedTastes(store, ticket).length > 0;
  const used = isAgain(store, ticket);
  store.setState(repo, number, "awaiting_approval", now);
  if (picks) {
    store.undoYes(ticket);
    store.undoTastes(ticket);
    store.setState(repo, number, "in_review", now);
    return;
  }
  if (used) store.dropYes(ticket);
  else store.undoYes(ticket);
  dropHeard(store, ticket);
  store.takePlanBack(ticket);
  if (look) toUser(store, ticket, look.why, now);
}

/**
 * The user's Stop, in one step, so that no next try is queued between the look and the act: the yes is
 * taken back, and with it the next try iStack queued by itself. Answers the ticket: one still `running`
 * has a run to stop.
 */
export const stopTicket = (store: TicketStore, { repo, number }: TicketKey, now: Date) =>
  store.transaction(() => {
    const ticket = store.routedTicket(repo, number);
    if (!ticket) throw new Refusal(404, `no ticket ${repo}#${number}`);
    if (ticket.state === "running") {
      store.dropYes(ticket);
      dropHeard(store, ticket);
    } else if (ticket.state === "approved" && goesOnAlone(store, ticket))
      takeBack(store, ticket, now);
    else throw new Refusal(409, "no work is going on it now");
    return store.routedTicket(repo, number) as RoutedTicket;
  });

/** Whether iStack goes on with an approved ticket by itself: with its next try, or its small pull requests. */
const goesOnAlone = (store: TicketStore, ticket: TicketKey) =>
  isAgain(store, ticket) || piecesWaiting(store, ticket) !== undefined;

/** The model id of `agent`'s `model`, if the user may reassign a ticket to it. */
function choice(input: RoutingInput, agent: string, model: string): string {
  const models = Object.hasOwn(input.table.models, agent) ? input.table.models[agent] : undefined;
  const why = !models
    ? `no agent "${agent}" in .istack/agents.yaml`
    : (input.unavailable.get(agent) ??
      (Object.hasOwn(models, model) ? undefined : `${agent} has no model "${model}"`));
  if (why) throw new Refusal(400, `can't reassign to ${agent}/${model}: ${why}`);
  return models?.[model] as string;
}

/** Gives a waiting ticket another agent and model, noting in the reason that the user chose it. */
export function reassign(
  store: TicketStore,
  key: TicketKey,
  pick: { agent: string; model: string },
  input: RoutingInput,
): RoutedTicket {
  const id = choice(input, pick.agent, pick.model);
  return waiting(store, key, ({ route }) => {
    if (!route || (route.agent === pick.agent && route.model === id)) return;
    const reason = `${route.reason}${pickedModel(pick.agent, pick.model)}`;
    store.updateRoute(key.repo, key.number, { ...pick, model: id, effort: route.effort, reason });
  });
}

/** Sets a waiting ticket's effort (low, medium or high), noting in the reason that the user did. */
export const changeEffort = (store: TicketStore, key: TicketKey, effort: Effort) =>
  waiting(store, key, ({ route }) => {
    if (!route || route.effort === effort) return;
    const reason = `${route.reason}${pickedEffort(effort)}`;
    store.updateRoute(key.repo, key.number, {
      agent: route.agent,
      model: route.model,
      effort,
      reason,
    });
  });

/**
 * Sends a waiting ticket to the user, keeping its route, for `undoSendBack`, and that one's reason. Of
 * finished work whose pick waits for a yes, or couldn't be made, it lets that go instead: the work is in
 * review as it is.
 */
export function sendBack(store: TicketStore, key: TicketKey, now: Date): RoutedTicket {
  if (store.ticket(key.repo, key.number)?.state === "in_review" && missedPick(store, key)) {
    const only = "only an in_review ticket is kept as it is";
    return onTicket(store, key, "in_review", only, () => store.dropTastes(key));
  }
  return waiting(store, key, ({ route }) => {
    if (queuedTastes(store, key).length) {
      store.undoYes(key);
      store.dropTastes(key);
      store.setState(key.repo, key.number, "in_review", now);
      return;
    }
    store.keepRoute(key.repo, key.number);
    store.setRoute(key.repo, key.number, {
      agent: null,
      model: null,
      effort: null,
      minutes: null,
      usd: null,
      reason: `sent back by the user; it was: ${route?.reason ?? "unrouted"}`,
      routed_at: now.toISOString(),
    });
    store.setState(key.repo, key.number, "needs_user", now);
  });
}

/** Whether the ticket is with the user because they sent it back, and not since a run or a route. */
export const isSentBack = ({ state, route }: Pick<RoutedTicket, "state" | "route">) =>
  state === "needs_user" && /^sent back by the user\b/.test(route?.reason ?? "");

/**
 * Puts a ticket the user sent back in the queue as it was: its route, what they chose on it, and its
 * runs so far, still counted. One whose labels changed since is routed anew by the next route pass, as
 * is one sent back before routes were kept. Refuses (409) a ticket the user didn't send back.
 */
export const undoSendBack = (store: TicketStore, key: TicketKey, now: Date) =>
  onTicket(store, key, "needs_user", "only a needs_user ticket is put back", (ticket) => {
    const { repo, number } = key;
    if (!isSentBack(ticket)) {
      throw new Refusal(409, `ticket ${repo}#${number} has no Send back to undo`);
    }
    const kept = store.bringRouteBack(repo, number);
    if (!kept) store.clearRoute(repo, number);
    store.setState(repo, number, kept ? "awaiting_approval" : "new", now);
  });
