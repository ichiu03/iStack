// Routing: each new ticket gets an agent, model and effort from `.istack/agents.yaml`, with
// a plain reason, and waits for the user's approval. Rules: docs/architecture.md, "Conductor".
import {
  type AgentSwitch,
  EFFORTS,
  type Effort,
  type RoleTerms,
  type Route,
  type RoutedTicket,
  type RouteResult,
  type Ticket,
  type TicketKey,
  type TicketState,
} from "../api.ts";
import {
  MATCH_KEYS,
  type RoutingTable,
  type Rule,
  readRegistry,
  readRoutingTable,
} from "../registry.ts";
import { section } from "../review/markdown.ts";
import { CLAUDE, changedTerms, type RoleFiles } from "../roles.ts";
import { roughOn } from "../rough/on-ticket.ts";
import { readAgentChoices } from "../settings.ts";
import { NEEDS_MAC } from "./needs-mac.ts";
import { onTicket, type TicketStore } from "./store.ts";
import { ADAPTERS } from "./workers.ts";

export interface RoutingInput {
  table: RoutingTable;
  /** Each agent that can't take work, with why, in words. */
  unavailable: Map<string, string>;
  /** What the builder runs on unless the user changed it (roles.ts); `table` has what it does run on. */
  usual?: RoleTerms;
}

type Labels = Pick<Ticket, "type" | "risk" | "size" | "complexity">;

export interface Decision {
  state: Extract<TicketState, "awaiting_approval" | "needs_user">;
  route: Omit<Route, "routed_at">;
}

/**
 * Why each agent can't take work: switched off (in settings, else in the registry) or not among
 * `adapters`, the agents this engine has an adapter for.
 */
export function unavailableAgents(
  registry: AgentSwitch[],
  choices: Record<string, boolean>,
  adapters: readonly string[] = ADAPTERS,
): Map<string, string> {
  const why = new Map<string, string>();
  for (const { name, enabled } of registry) {
    const choice = choices[name];
    if (choice === false) why.set(name, `${name} is switched off in settings`);
    else if (choice === undefined && !enabled) why.set(name, `${name} is off in the registry`);
    else if (!adapters.includes(name)) why.set(name, `${name} has no adapter yet`);
  }
  return why;
}

/** The table with what the user has the builder run on (roles.ts), and what that usually is. */
async function withBuilder(table: RoutingTable, files: RoleFiles) {
  const { default: model, ...others } = table.models[CLAUDE] ?? {};
  const effort = table.efforts[CLAUDE];
  if (!model || !effort) return { table };
  const usual: RoleTerms = { model, effort };
  const now = { ...usual, ...(await changedTerms("builder", files)) };
  const models = { ...table.models, [CLAUDE]: { default: now.model, ...others } };
  return {
    table: { ...table, models, efforts: { ...table.efforts, [CLAUDE]: now.effort } },
    usual,
  };
}

/** Reads the routing table, the user's agent switches and what the builder runs on. */
export async function routingInput(
  registryFile: string,
  settingsFile: string,
  adapters: readonly string[] = ADAPTERS,
) {
  const [table, registry, choices] = await Promise.all([
    readRoutingTable(registryFile),
    readRegistry(registryFile),
    readAgentChoices(settingsFile),
  ]);
  const input: RoutingInput = {
    ...(await withBuilder(table, { registryFile, settingsFile })),
    unavailable: unavailableAgents(registry, choices, adapters),
  };
  return input;
}

/** The ticket's complexity, when its label is one the ticket format allows. */
const rated = (ticket: Labels) => EFFORTS.find((level) => level === ticket.complexity);

/** What rules match on: the ticket's labels, a missing or unknown complexity counting as medium. */
const matchable = (ticket: Labels): Labels => ({
  ...ticket,
  complexity: rated(ticket) ?? "medium",
});

const matches = (rule: Rule, ticket: Labels) =>
  MATCH_KEYS.every((key) => {
    const wanted = rule.match[key];
    return !wanted || wanted.includes(matchable(ticket)[key] ?? "");
  });

/** The ticket's labels the rule matched on, e.g. "type docs, size S". */
function facts(rule: Rule, ticket: Labels): string {
  const has = matchable(ticket);
  const used = MATCH_KEYS.filter((key) => rule.match[key]).map((key) => `${key} ${has[key]}`);
  return used.join(", ") || "any ticket";
}

const userDecision = (reason: string): Decision => ({
  state: "needs_user",
  route: { agent: null, model: null, effort: null, minutes: null, usd: null, reason },
});

/** Moves a ticket to the user, its route dropped but for why. */
export function toUser(store: TicketStore, { repo, number }: TicketKey, why: string, now: Date) {
  const { route } = userDecision(why);
  store.setRoute(repo, number, { ...route, routed_at: now.toISOString() });
  store.setState(repo, number, "needs_user", now);
}

/**
 * Where a ticket goes: the first matching rule's agent, or its fallback when that agent can't
 * take work; to the user when neither can. How hard the agent thinks
 * is the agent's own (roles.ts), whatever the ticket and its earlier tries.
 */
export function decideRoute(ticket: Labels, input: RoutingInput): Decision {
  const { table, unavailable } = input;
  const rule = table.rules.find((one) => matches(one, ticket));
  if (!rule) return userDecision("no routing rule matches");
  const { fallback } = rule;
  let reason = `${facts(rule, ticket)} → ${rule.agent}/${rule.model} (rule ${rule.name})`;
  let pick: { agent: string; model: string } = rule;
  const off = unavailable.get(rule.agent);
  if (off) {
    reason += `; ${off} → fallback ${fallback.agent}/${fallback.model}`;
    const fallbackOff = unavailable.get(fallback.agent);
    if (fallbackOff) return userDecision(`${reason}; ${fallbackOff} → no agent available`);
    pick = fallback;
  } else if (!unavailable.has(fallback.agent)) {
    reason += `; fallback ${fallback.agent}/${fallback.model}`;
  }
  const model = table.models[pick.agent]?.[pick.model] ?? null;
  const effort = table.efforts[pick.agent] ?? null;
  return {
    state: "awaiting_approval",
    route: { agent: pick.agent, model, effort, minutes: null, usd: null, reason },
  };
}

/** What a last look's reason ends with, before what the user picked (again.ts). */
export const LOOKS_LAST = "; one last look";
/**
 * Where a route's own words end: what the user changes of the route comes after them. A route from before
 * the daily limit was the only one names a budget there.
 */
const OWN_END = /\(rule [^()]*\)|; one last look|; budget [\d.]+ min, \$[\d.]+/g;

/** What the user's reassignment adds to a route's reason (reassign, approval.ts). */
const REASSIGNED = "; reassigned by the user to ";
/** The same, and what changeEffort adds. */
export const pickedModel = (agent: string, key: string) => `${REASSIGNED}${agent}/${key}`;
export const pickedEffort = (effort: Effort) => `; effort ${effort}, set by the user`;
/** What the user's yes on a call adds to it (approveHeard, approval.ts). */
export const heardYes = (words: string) => `; approved by the user on a call: “${words}”`;
/** A route's reason once that yes is taken back. */
export const withoutHeard = (reason: string) =>
  reason.replace(/; approved by the user on a call: “[^”]*”/g, "");

interface Picks {
  /** The key of its agent's model. */
  model?: string;
  effort?: Effort;
  /** The two as a reason says them. */
  said: string;
}

/**
 * What the user picked for this one ticket, its model only while `agent` has it. Read only after the route's own words: what comes before
 * them may quote a run, which could have said anything.
 */
export function pickedFor(route: Pick<Route, "reason"> | null, agent: string): Picks {
  const [own] = [...(route?.reason ?? "").matchAll(OWN_END)].slice(-1);
  if (!own) return { said: "" };
  const after = own.input.slice(own.index + own[0].length);
  const sent = [...after.matchAll(/; reassigned by the user to ([\w.-]+)\/([\w.-]+)/g)].at(-1);
  const to = sent?.[1] === agent ? sent : undefined;
  const hard = [...after.matchAll(/; effort (\w+), set by the user/g)].at(-1);
  const effort = EFFORTS.find((one) => one === hard?.[1]);
  const said = [to?.[0], effort && pickedEffort(effort)].filter(Boolean).join("");
  return {
    ...(to && { model: to[2] as string }),
    ...(effort && { effort }),
    said,
  };
}

/** What the ticket's next run, by `agent`, runs on: what the user picked for it, else what that agent runs on now. */
export function termsNow(
  ticket: Labels & Pick<RoutedTicket, "route">,
  agent: string,
  { table }: RoutingInput,
): Pick<Route, "model" | "effort"> {
  const picks = pickedFor(ticket.route, agent);
  const rule = table.rules.find((one) => matches(one, ticket));
  const ruled = rule && [rule, rule.fallback].find((one) => one.agent === agent);
  const key = picks.model ?? ruled?.model ?? "default";
  return {
    model: table.models[agent]?.[key] ?? null,
    effort: picks.effort ?? table.efforts[agent] ?? null,
  };
}

/** Has a ticket that waits to run, for the user or for its turn, run on what termsNow says. */
export function refreshTerms(
  store: TicketStore,
  ticket: RoutedTicket,
  input: RoutingInput,
): RoutedTicket {
  const { repo, number, route } = ticket;
  if (!route?.agent) return ticket;
  const { model, effort } = termsNow(ticket, route.agent, input);
  if (!model || (model === route.model && effort === route.effort)) return ticket;
  store.updateRoute(repo, number, { agent: route.agent, model, effort, reason: route.reason });
  return store.routedTicket(repo, number) as RoutedTicket;
}

const WAITS: readonly TicketState[] = ["awaiting_approval", "approved"];

/** The same for every ticket of `repo` that waits, once what the builder runs on may have changed. */
export function refreshWaiting(store: TicketStore, repo: string, input: RoutingInput): void {
  for (const ticket of store.routedTickets()) {
    if (ticket.repo === repo && WAITS.includes(ticket.state)) refreshTerms(store, ticket, input);
  }
}

const SIZES: Record<string, string> = { S: "small", M: "medium-sized" };

/**
 * What the rule matched the ticket as, in words: "a small docs ticket", "a high-risk ticket". A rule
 * for any ticket says which are left for it when rules come before it (`first` is false).
 */
function kind(rule: Rule, ticket: Labels, first: boolean): string {
  const { size, risk, type, complexity } = rule.match;
  const words = [
    size && ticket.size ? (SIZES[ticket.size] ?? `size ${ticket.size}`) : "",
    risk ? `${ticket.risk}-risk` : "",
    complexity ? `${matchable(ticket).complexity}-complexity` : "",
    type ? ticket.type : "",
  ].filter(Boolean);
  const any = `${ticket.type ?? "unlabelled"} ticket${first ? "" : " no earlier rule covers"}`;
  const what = words.length ? `${words.join(" ")} ticket` : any;
  return `${/^[aeiou]/i.test(what) ? "an" : "a"} ${what}`;
}

/** An agent's model as the user sees it: "codex/cheap (sol)". */
const named = (table: RoutingTable, agent: string, model: string) =>
  `${agent}/${model} (${table.models[agent]?.[model] ?? "?"})`;

/** Whether the ticket's type is among the agent's strengths, else what they are. */
function strengthOf(table: RoutingTable, agent: string, ticket: Labels): string {
  const strengths = table.strengths?.[agent] ?? [];
  if (ticket.type && strengths.includes(ticket.type)) {
    return `${ticket.type} is one of ${agent}'s strengths`;
  }
  return strengths.length
    ? `${agent}'s strengths: ${strengths.join(", ")}`
    : `${agent} lists no strengths`;
}

/** Why each agent the explanation hasn't named got nothing. */
function others(input: RoutingInput, rule: Rule, named: string[]): string[] {
  return Object.keys(input.table.models)
    .filter((agent) => !named.includes(agent))
    .map(
      (agent) =>
        `Not ${agent}: ${input.unavailable.get(agent) ?? `rule ${rule.name} matched first and doesn't name it`}.`,
    );
}

/** The key under the agent's `models:` of a model id. */
const modelKey = (table: RoutingTable, agent: string, id: string | null) =>
  Object.entries(table.models[agent] ?? {}).find(([, one]) => one === id)?.[0];

/** Why the route went to its rule's agent, its fallback, or wherever the user sent it. */
function pickedBecause(
  ticket: Labels & Pick<RoutedTicket, "route">,
  rule: Rule,
  input: RoutingInput,
) {
  const { table } = input;
  const route = ticket.route as Route;
  const agent = route.agent as string;
  const what = kind(rule, ticket, rule === table.rules[0]);
  const is = ({ agent: one, model }: { agent: string; model: string }) =>
    one === agent && table.models[one]?.[model] === route.model;
  const pick = (choice: { agent: string; model: string }) =>
    named(table, choice.agent, choice.model);
  const strength = strengthOf(table, agent, ticket);
  const { fallback } = rule;
  if (!route.reason.includes(REASSIGNED) && is(rule)) {
    const why = `${what} → ${pick(rule)}, by rule ${rule.name}; ${strength}.`;
    if (input.unavailable.has(fallback.agent)) return why;
    return `${why} ${pick(fallback)} is the fallback, used only if ${rule.agent} can't take work.`;
  }
  if (!route.reason.includes(REASSIGNED) && is(fallback)) {
    const off =
      input.unavailable.get(rule.agent) ?? `${rule.agent} couldn't take work when it was routed`;
    return `${what} → ${pick(fallback)}, the fallback of rule ${rule.name}: that rule prefers ${pick(rule)}, but ${off}. ${strength}.`;
  }
  const chosen = named(table, agent, modelKey(table, agent, route.model) ?? "?");
  return `You picked ${chosen}; rule ${rule.name} would send ${what} to ${pick(rule)}. ${strength}.`;
}

/**
 * Why a waiting ticket goes to its agent and model and not the others, in plain words: the rule
 * and what it matched the ticket as, the agent's strengths, the fallback, and why every other
 * agent got nothing. "You picked" only when the user reassigned it (its reason says so). Empty
 * for a ticket with no agent or no matching rule.
 */
export function explainRoute(ticket: Labels & Pick<RoutedTicket, "route">, input: RoutingInput) {
  const rule = input.table.rules.find((one) => matches(one, ticket));
  const agent = ticket.route?.agent;
  if (!rule || !agent) return "";
  const why = pickedBecause(ticket, rule, input);
  const { fallback } = rule;
  const told = [agent, rule.agent, input.unavailable.has(fallback.agent) ? "" : fallback.agent];
  const text = [why, ...others(input, rule, told)].join(" ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** A ticket's need for the Mac, and what for ("Xcode"), when it says. */
export interface MacNeed {
  why: string | null;
}

/** Where a ticket says what it waits for: the plan's name for the section, and today's form's. */
const WAITS_FOR = ["### Waits for", "### Depends on"];
/** "needs the Mac: Xcode", with what for up to the end of the sentence or the brackets it is in. */
const MAC_FOR = new RegExp(
  String.raw`${NEEDS_MAC}[\s*:?]*((?:\([^)]*\)|\.(?!\s|$)|[^.;()])*)`,
  "gi",
);
/** What parts one thing a line says from the next. */
const CLAUSE = /[.,;()]|\b(?:and|but)\b/i;
/** A "no" in the words before it, in the same clause: "#12, which no longer needs the Mac". */
const DENIED = /\b(?:no|not|none|nothing|nobody|never|neither|nor)\b/i;
/** "needs the Mac: none" */
const ANSWERS_NO = /^(?:no|none|not|nothing|n\/a)\b(?!-)/i;

/** What one line says of the Mac, once for each time it says it needs it. */
const macNeeds = (line: string): MacNeed[] =>
  [...line.matchAll(MAC_FOR)]
    .filter(
      (said) =>
        !DENIED.test(line.slice(0, said.index).split(CLAUSE).at(-1) ?? "") &&
        !ANSWERS_NO.test(said[1] ?? ""),
    )
    .map((said) => ({ why: said[1]?.trim() || null }));

/** A rough version to look at stays on the Mac, so the agent that is to learn from it runs there. */
const ROUGH_NEED: MacNeed = { why: "the rough version it names" };

/**
 * Whether the ticket says, where it lists what it waits for, that it can only run on the Mac, or names a
 * rough version that is there; null when it doesn't, or its body was never synced. It chooses between the cloud and the Mac (inCloud
 * in dispatch.ts).
 */
export function macNeed(store: TicketStore, { repo, number }: TicketKey): MacNeed | null {
  const body = store.body(repo, number)?.text ?? "";
  const said = WAITS_FOR.flatMap((at) => section(body, at) ?? []).flatMap(macNeeds)[0];
  return said ?? (roughOn(store, { repo, number }, body).rough ? ROUGH_NEED : null);
}

/** An approved ticket whose issue isn't open or whose labels changed goes back to waiting. */
function unapproveChanged(store: TicketStore, ticket: Ticket, now: Date): TicketState {
  const { repo, number, state, github } = ticket;
  if (state !== "approved" || (github === "open" && !store.routeIsStale(repo, number))) {
    return state;
  }
  return store.setState(repo, number, "awaiting_approval", now).state;
}

/**
 * Puts a ticket away whose issue isn't open work any more: back to `new`, off the board, to be routed
 * afresh if it is ever opened again. One that came back to the user then starts with no failures.
 */
export function withdraw(store: TicketStore, { repo, number, state }: Ticket, now: Date): void {
  store.clearRoute(repo, number);
  if (state === "needs_user") store.forgetFailures(repo, number);
  store.dropWaiting({ repo, number }, now.toISOString()); // its small pull requests go too
  store.setState(repo, number, "new", now);
}

/**
 * Whether a ticket is put away here. One with the user whose runs opened a PR is left to the review
 * watch, which knows whether that PR is what closed the issue (reviews.ts).
 */
function isOver(store: TicketStore, { repo, number, github }: Ticket, state: TicketState): boolean {
  if (github === "open") return false;
  if (state === "awaiting_approval") return true;
  return state === "needs_user" && !store.attempts(repo, number).some((run) => run.pr !== null);
}

/**
 * Withdraws or routes one ticket, if it is due, noting what it did in `result`. A waiting ticket
 * whose labels changed since it was routed is routed again, dropping the user's changes to it.
 * An approved ticket that hasn't started is treated as waiting once its issue isn't open or its
 * labels changed: the approval was for what the user saw then.
 */
function settle(
  store: TicketStore,
  ticket: Ticket,
  input: RoutingInput,
  now: Date,
  result: RouteResult,
) {
  const { repo, number, github } = ticket;
  const state = unapproveChanged(store, ticket, now);
  const waiting = state === "awaiting_approval";
  if (isOver(store, ticket, state)) {
    withdraw(store, ticket, now);
    result.withdrawn.push(number);
  } else if (
    (state === "new" && github === "open") ||
    (waiting && store.routeIsStale(repo, number))
  ) {
    const decision = decideRoute(ticket, input);
    store.setRoute(repo, number, { ...decision.route, routed_at: now.toISOString() });
    if (decision.state !== state) store.setState(repo, number, decision.state, now);
    result[decision.state === "needs_user" ? "needs_user" : "routed"].push(number);
  }
}

/**
 * Routes the repo's `new` tickets whose issue is open, and its `awaiting_approval` (or not yet
 * started `approved`) tickets whose labels changed since they were routed; withdraws its
 * `awaiting_approval`, `approved` and `needs_user` tickets whose issue isn't open (closed, unlabelled or
 * gone) back to `new`, dropping their route (`isOver`). One transaction; routing again changes nothing.
 */
export function routeTickets(
  store: TicketStore,
  repo: string,
  input: RoutingInput,
  now: Date,
): RouteResult {
  const result: RouteResult = { repo, routed: [], needs_user: [], withdrawn: [], tickets: [] };
  store.transaction(() => {
    for (const ticket of store.tickets().filter((t) => t.repo === repo)) {
      settle(store, ticket, input, now, result);
    }
    refreshWaiting(store, repo, input);
  });
  result.tickets = store.routedTickets();
  return result;
}

/**
 * Sends a `needs_user` ticket back to `new`, without its route, so it is routed again, and with
 * its failed attempts so far no longer counted. Refuses
 * (`Refusal`) an unknown ticket or one in any other state.
 */
export function requeue(store: TicketStore, repo: string, number: number, now: Date): RoutedTicket {
  return onTicket(
    store,
    { repo, number },
    "needs_user",
    "only a needs_user ticket goes back to new",
    () => {
      store.clearRoute(repo, number);
      store.forgetFailures(repo, number);
      store.dropWaiting({ repo, number }, now.toISOString());
      store.setState(repo, number, "new", now);
    },
  );
}
