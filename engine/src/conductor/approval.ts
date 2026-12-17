// The user's decisions on a routed ticket: approve it, reassign its agent, change its effort or
// send it back. Each reads and changes the ticket in one write transaction, so a ticket that moved
// since the user saw it is refused, never overwritten. See docs/architecture.md, "Conductor".
import type { AgentChoice, ApprovalQueue, Effort, RoutedTicket, TicketState } from "../api.ts";
import type { RoutingInput } from "./route.ts";
import type { TicketStore } from "./store.ts";

/** A request the conductor turns down, with the HTTP status that says why. */
export class Refusal extends Error {
  readonly status: 400 | 404 | 409;
  constructor(status: 400 | 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

/** Which ticket: the repo, `owner/name`, and the issue number. */
export type Key = { repo: string; number: number };

/**
 * Runs `work` on the ticket inside one write transaction (`BEGIN IMMEDIATE`), if it is still in
 * state `from`; otherwise refuses, saying why. Answers the ticket as `work` left it.
 */
export function onTicket(
  store: TicketStore,
  key: Key,
  from: TicketState,
  why: string,
  work: (ticket: RoutedTicket) => void,
): RoutedTicket {
  const { repo, number } = key;
  return store.transaction(() => {
    const ticket = store.routedTicket(repo, number);
    if (!ticket) throw new Refusal(404, `no ticket ${repo}#${number}`);
    if (ticket.state !== from) {
      throw new Refusal(409, `ticket ${repo}#${number} is ${ticket.state}; ${why}`);
    }
    work(ticket);
    return store.routedTicket(repo, number) as RoutedTicket;
  });
}

const waiting = (store: TicketStore, key: Key, work: (ticket: RoutedTicket) => void) =>
  onTicket(
    store,
    key,
    "awaiting_approval",
    "only an awaiting_approval ticket can be decided",
    work,
  );

/** Each model of each agent that can take work: on, and with an adapter. */
export function agentChoices({ table, unavailable }: RoutingInput): AgentChoice[] {
  return Object.entries(table.models)
    .filter(([agent]) => !unavailable.has(agent))
    .flatMap(([agent, models]) =>
      Object.entries(models).map(([model, id]) => ({ agent, model, id })),
    );
}

/** The repo's tickets waiting for approval, approved, and sent to the user, with the choices. */
export function approvalQueue(
  store: TicketStore,
  repo: string,
  input: RoutingInput,
): ApprovalQueue {
  const tickets = store.routedTickets().filter((t) => t.repo === repo);
  const inState = (state: TicketState) => tickets.filter((t) => t.state === state);
  return {
    repo,
    awaiting_approval: inState("awaiting_approval"),
    approved: inState("approved"),
    needs_user: inState("needs_user"),
    choices: agentChoices(input),
  };
}

/** Approves a waiting ticket whose issue is still open. Nothing runs it until phase 4. */
export const approve = (store: TicketStore, key: Key, now: Date) =>
  waiting(store, key, (ticket) => {
    if (ticket.github !== "open") {
      const name = `${key.repo}#${key.number}`;
      throw new Refusal(409, `ticket ${name}'s issue is ${ticket.github}; sync to withdraw it`);
    }
    store.setState(key.repo, key.number, "approved", now);
  });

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
  key: Key,
  pick: { agent: string; model: string },
  input: RoutingInput,
): RoutedTicket {
  const id = choice(input, pick.agent, pick.model);
  return waiting(store, key, ({ route }) => {
    if (!route || (route.agent === pick.agent && route.model === id)) return;
    const reason = `${route.reason}; reassigned by the user to ${pick.agent}/${pick.model}`;
    store.updateRoute(key.repo, key.number, { ...pick, model: id, effort: route.effort, reason });
  });
}

/** Sets a waiting ticket's effort (low, medium or high), noting in the reason that the user did. */
export const changeEffort = (store: TicketStore, key: Key, effort: Effort) =>
  waiting(store, key, ({ route }) => {
    if (!route || route.effort === effort) return;
    const reason = `${route.reason}; effort ${effort}, set by the user`;
    store.updateRoute(key.repo, key.number, {
      agent: route.agent,
      model: route.model,
      effort,
      reason,
    });
  });

/** Sends a waiting ticket to the user, keeping what its route was in the reason. */
export const sendBack = (store: TicketStore, key: Key, now: Date) =>
  waiting(store, key, ({ route }) => {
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
